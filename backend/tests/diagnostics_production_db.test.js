"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

const { createDiagnosticsRouter } = require("../src/routes/diagnostics.routes");

const TEST_SECRET = "diag_test_secret_with_sufficient_entropy_987654";

function startApp(router) {
	const app = express();
	app.use("/api/diagnostics", router);
	return new Promise((resolve, reject) => {
		const server = http.createServer(app);
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
		});
	});
}

test("DIAG-1: Returns 404 when DIAGNOSTIC_DB_SECRET is unset or too short", async () => {
	const queries = [];
	const mockPool = {
		query: async (sql) => {
			queries.push(sql);
			return { rows: [] };
		},
	};

	for (const env of [{}, { DIAGNOSTIC_DB_SECRET: "" }, { DIAGNOSTIC_DB_SECRET: "short" }]) {
		const { server, baseUrl } = await startApp(createDiagnosticsRouter(mockPool, env));
		try {
			const res = await fetch(`${baseUrl}/api/diagnostics/production-db`, {
				headers: { "x-diagnostic-secret": "short" },
			});
			assert.equal(res.status, 404);
			assert.equal(queries.length, 0);
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	}
});

test("DIAG-2: Rejects missing, invalid, or query-string secret with 401 and executes no SQL", async () => {
	const queries = [];
	const mockPool = {
		query: async (sql) => {
			queries.push(sql);
			return { rows: [] };
		},
	};

	const { server, baseUrl } = await startApp(
		createDiagnosticsRouter(mockPool, { DIAGNOSTIC_DB_SECRET: TEST_SECRET }),
	);
	try {
		assert.equal((await fetch(`${baseUrl}/api/diagnostics/production-db`)).status, 401);
		assert.equal(
			(
				await fetch(`${baseUrl}/api/diagnostics/production-db`, {
					headers: { "x-diagnostic-secret": "wrong_secret_value" },
				})
			).status,
			401,
		);
		assert.equal(
			(
				await fetch(
					`${baseUrl}/api/diagnostics/production-db?secret=${encodeURIComponent(TEST_SECRET)}`,
				)
			).status,
			401,
		);
		assert.equal(queries.length, 0);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

test("DIAG-3: Authorized request returns DB identity, target migration records only, and runs only SELECT queries", async () => {
	const executedSql = [];
	const mockPool = {
		query: async (sql, params) => {
			const text = String(sql);
			executedSql.push(text);
			if (text.includes("current_database()")) {
				return {
					rows: [
						{
							current_database: "neondb",
							current_user: "neondb_owner",
							server_addr: "10.0.0.1",
							server_port: 5432,
							pg_version: "PostgreSQL 16.4",
						},
					],
				};
			}
			if (text.includes("to_regclass('public.schema_migrations')")) {
				return { rows: [{ exists: true }] };
			}
			if (text.includes("FROM public.schema_migrations")) {
				assert.deepEqual(params, [
					["024_months_opening_stock_non_negative.sql", "025_user_quick_fill_defaults.sql"],
				]);
				return {
					rows: [
						{
							version: "024_months_opening_stock_non_negative.sql",
							checksum: "cf94c551c021c89fc9ebf5ecc143a26f3584acfaaf9748e640a034a2207e4cbc",
							applied_at: new Date("2026-12-23T01:00:00.000Z"),
						},
					],
				};
			}
			throw new Error(`Unexpected SQL: ${text}`);
		},
	};

	const { server, baseUrl } = await startApp(
		createDiagnosticsRouter(mockPool, { DIAGNOSTIC_DB_SECRET: TEST_SECRET }),
	);
	try {
		const res = await fetch(`${baseUrl}/api/diagnostics/production-db`, {
			headers: { "x-diagnostic-secret": TEST_SECRET },
		});
		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.status, "ok");
		assert.equal(body.database.current_database, "neondb");
		assert.equal(body.database.current_user, "neondb_owner");
		assert.equal(body.database.server_addr, "10.0.0.1");
		assert.equal(body.database.server_port, 5432);
		assert.equal(body.schema_migrations_exists, true);
		assert.deepEqual(Object.keys(body.migrations).sort(), [
			"024_months_opening_stock_non_negative.sql",
			"025_user_quick_fill_defaults.sql",
		]);
		assert.equal(body.migrations["024_months_opening_stock_non_negative.sql"].exists, true);
		assert.equal(
			body.migrations["024_months_opening_stock_non_negative.sql"].checksum,
			"cf94c551c021c89fc9ebf5ecc143a26f3584acfaaf9748e640a034a2207e4cbc",
		);
		assert.equal(body.migrations["025_user_quick_fill_defaults.sql"].exists, false);
		assert.equal(body.migrations["025_user_quick_fill_defaults.sql"].checksum, null);

		// Verify strictly read-only SELECT statements
		assert.equal(executedSql.length, 3);
		for (const q of executedSql) {
			assert.match(q.trim(), /^SELECT\b/i);
			assert.doesNotMatch(q, /\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE)\b/i);
		}
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

test("DIAG-4: Handles missing public.schema_migrations safely without throwing", async () => {
	const mockPool = {
		query: async (sql) => {
			if (String(sql).includes("current_database()")) {
				return {
					rows: [{ current_database: "neondb", current_user: "owner", server_addr: null, server_port: null, pg_version: "PostgreSQL 16" }],
				};
			}
			if (String(sql).includes("to_regclass")) {
				return { rows: [{ exists: false }] };
			}
			throw new Error("Should not query schema_migrations when absent");
		},
	};

	const { server, baseUrl } = await startApp(
		createDiagnosticsRouter(mockPool, { DIAGNOSTIC_DB_SECRET: TEST_SECRET }),
	);
	try {
		const res = await fetch(`${baseUrl}/api/diagnostics/production-db`, {
			headers: { "x-diagnostic-secret": TEST_SECRET },
		});
		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.schema_migrations_exists, false);
		assert.equal(body.migrations["024_months_opening_stock_non_negative.sql"].exists, false);
		assert.equal(body.migrations["025_user_quick_fill_defaults.sql"].exists, false);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

test("DIAG-5: Database errors never leak connection strings, credentials, or internal messages", async () => {
	const mockPool = {
		query: async () => {
			throw new Error("password authentication failed for postgres://user:supersecret@ep-123.neon.tech/neondb");
		},
	};

	const { server, baseUrl } = await startApp(
		createDiagnosticsRouter(mockPool, { DIAGNOSTIC_DB_SECRET: TEST_SECRET }),
	);
	try {
		const res = await fetch(`${baseUrl}/api/diagnostics/production-db`, {
			headers: { "x-diagnostic-secret": TEST_SECRET },
		});
		assert.equal(res.status, 500);
		assert.equal(res.headers.get("cache-control"), "no-store");
		const text = await res.text();
		assert.doesNotMatch(text, /supersecret|ep-123|postgres:\/\//i);
		assert.deepEqual(JSON.parse(text), {
			status: "error",
			message: "Diagnostic query failed",
		});
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

test("DIAG-6: Mounted createApp() passes env, sets Cache-Control: no-store, enforces auth, and returns read-only response", async () => {
	const dbPool = require("../db");
	const appModule = require("../src/app");
	const origQuery = dbPool.query;
	const executedSql = [];

	dbPool.query = async (sql, params) => {
		const text = String(sql);
		executedSql.push(text);
		if (text.includes("current_database()")) {
			return {
				rows: [
					{
						current_database: "neondb",
						current_user: "neondb_owner",
						server_addr: "10.0.0.2",
						server_port: 5432,
						pg_version: "PostgreSQL 16.4",
					},
				],
			};
		}
		if (text.includes("to_regclass('public.schema_migrations')")) {
			return { rows: [{ exists: true }] };
		}
		if (text.includes("FROM public.schema_migrations")) {
			assert.deepEqual(params, [
				["024_months_opening_stock_non_negative.sql", "025_user_quick_fill_defaults.sql"],
			]);
			return {
				rows: [
					{
						version: "025_user_quick_fill_defaults.sql",
						checksum: "3c00b94492212d9081cb4eb6f8d063dce30377ac177cbd327548e59e5f46060d",
						applied_at: new Date("2026-12-30T09:00:00.000Z"),
					},
				],
			};
		}
		throw new Error(`Unexpected SQL: ${text}`);
	};

	const mountedAppUnconfigured = appModule.createApp({ NODE_ENV: "test" });
	const mountedApp = appModule.createApp({
		NODE_ENV: "test",
		DIAGNOSTIC_DB_SECRET: TEST_SECRET,
	});

	const startExpress = (instance) =>
		new Promise((resolve, reject) => {
			const server = http.createServer(instance);
			server.on("error", reject);
			server.listen(0, "127.0.0.1", () => {
				const { port } = server.address();
				resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
			});
		});

	const unconf = await startExpress(mountedAppUnconfigured);
	const conf = await startExpress(mountedApp);

	try {
		// 1. Unconfigured createApp({}) returns 404 with no-store
		const r404 = await fetch(`${unconf.baseUrl}/api/diagnostics/production-db`);
		assert.equal(r404.status, 404);
		assert.equal(r404.headers.get("cache-control"), "no-store");
		assert.equal(executedSql.length, 0);

		// 2. Configured createApp(env) rejects unauthorized with 401 and no-store
		const r401 = await fetch(`${conf.baseUrl}/api/diagnostics/production-db`);
		assert.equal(r401.status, 401);
		assert.equal(r401.headers.get("cache-control"), "no-store");
		assert.equal(executedSql.length, 0);

		// 3. Configured createApp(env) serves authorized read-only response with no-store
		const r200 = await fetch(`${conf.baseUrl}/api/diagnostics/production-db`, {
			headers: { "x-diagnostic-secret": TEST_SECRET },
		});
		assert.equal(r200.status, 200);
		assert.equal(r200.headers.get("cache-control"), "no-store");
		const body = await r200.json();
		assert.equal(body.status, "ok");
		assert.equal(body.database.current_database, "neondb");
		assert.equal(body.migrations["024_months_opening_stock_non_negative.sql"].exists, false);
		assert.equal(body.migrations["025_user_quick_fill_defaults.sql"].exists, true);
		assert.equal(executedSql.length, 3);
		for (const q of executedSql) {
			assert.match(q.trim(), /^SELECT\b/i);
		}
	} finally {
		dbPool.query = origQuery;
		await new Promise((resolve) => unconf.server.close(resolve));
		await new Promise((resolve) => conf.server.close(resolve));
	}
});
