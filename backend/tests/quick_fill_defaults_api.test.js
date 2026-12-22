"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "quick_fill_api_test_secret_123456";

const { CANONICAL_MIGRATION_SEQUENCE, computeFileChecksum } = require("../src/migrate");
const { createUsersRouter } = require("../src/routes/users.routes");

function makeToken(userId) {
	return jwt.sign({ userId, email: `u${userId}@test.local`, tokenVersion: 1 }, process.env.JWT_SECRET, {
		expiresIn: "1h",
	});
}

function createMockPool({ missingTable = false } = {}) {
	const store = new Map();

	const pool = {
		store,
		async query(sql, params = []) {
			const text = String(sql);
			if (text.includes("SELECT id, is_active, token_version FROM users WHERE id = $1")) {
				return { rows: [{ id: Number(params[0]), is_active: true, token_version: 1 }], rowCount: 1 };
			}
			if (missingTable && text.includes("user_quick_fill_defaults")) {
				const err = new Error('relation "user_quick_fill_defaults" does not exist');
				err.code = "42P01";
				throw err;
			}
			if (text.includes("FROM user_quick_fill_defaults") && text.startsWith("\n\t\t\t\tSELECT") || text.includes("SELECT\n\t\t\t\t\tpregnant_mothers")) {
				const row = store.get(Number(params[0]));
				return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
			}
			if (text.includes("INSERT INTO user_quick_fill_defaults")) {
				const [userId, pregnant_mothers, lactating_mothers, boys_6m_3y, girls_6m_3y, boys_3y_6y, girls_3y_6y] = params;
				const row = {
					pregnant_mothers,
					lactating_mothers,
					boys_6m_3y,
					girls_6m_3y,
					boys_3y_6y,
					girls_3y_6y,
					updated_at: new Date().toISOString(),
				};
				store.set(Number(userId), row);
				return { rows: [row], rowCount: 1 };
			}
			if (text.includes("DELETE FROM user_quick_fill_defaults")) {
				const existed = store.delete(Number(params[0]));
				return { rows: [], rowCount: existed ? 1 : 0 };
			}
			throw new Error(`Unexpected SQL: ${text}`);
		},
	};

	return pool;
}

async function startServer(pool) {
	const app = express();
	app.use(express.json());
	app.use("/api/users", createUsersRouter(pool));
	return new Promise((resolve, reject) => {
		const server = http.createServer(app);
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
		});
	});
}

test("QF-API-1: Migration 025 is registered with valid checksum and no top-level transaction control", () => {
	const name = "025_user_quick_fill_defaults.sql";
	assert.equal(CANONICAL_MIGRATION_SEQUENCE.at(-1), name);
	const sql = fs.readFileSync(path.resolve(__dirname, "../migrations", name), "utf8");
	assert.match(computeFileChecksum(sql), /^[0-9a-f]{64}$/);
	assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)\s*;/im);
	assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.user_quick_fill_defaults/i);
});

test("QF-API-2: Endpoints require authentication (401 without token)", async () => {
	const pool = createMockPool();
	const { server, baseUrl } = await startServer(pool);
	try {
		assert.equal((await fetch(`${baseUrl}/api/users/quick-fill-defaults`)).status, 401);
		assert.equal((await fetch(`${baseUrl}/api/users/quick-fill-defaults`, { method: "PUT" })).status, 401);
		assert.equal((await fetch(`${baseUrl}/api/users/quick-fill-defaults`, { method: "DELETE" })).status, 401);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

test("QF-API-3: Fresh user is blank, save/reload/edit/clear work, and client user_id is ignored (strict isolation)", async () => {
	const pool = createMockPool();
	const { server, baseUrl } = await startServer(pool);
	const tokenA = makeToken(10);
	const tokenB = makeToken(20);

	try {
		// Fresh user A gets null
		const emptyA = await (await fetch(`${baseUrl}/api/users/quick-fill-defaults`, {
			headers: { Authorization: `Bearer ${tokenA}` },
		})).json();
		assert.equal(emptyA.defaults, null);

		// User A saves defaults while trying to spoof user_id=20 (User B)
		const saveA = await fetch(`${baseUrl}/api/users/quick-fill-defaults`, {
			method: "PUT",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
			body: JSON.stringify({
				user_id: 20,
				pregnant_mothers: 3,
				lactating_mothers: 2,
				boys_6m_3y: 5,
				girls_6m_3y: "",
				boys_3y_6y: 4,
				girls_3y_6y: 0,
			}),
		});
		assert.equal(saveA.status, 200);
		assert.equal(pool.store.has(10), true);
		assert.equal(pool.store.has(20), false, "Spoofed user_id must be ignored");

		// User B still sees blank (null)
		const getB = await (await fetch(`${baseUrl}/api/users/quick-fill-defaults`, {
			headers: { Authorization: `Bearer ${tokenB}` },
		})).json();
		assert.equal(getB.defaults, null);

		// User A sees their saved defaults
		const getA = await (await fetch(`${baseUrl}/api/users/quick-fill-defaults`, {
			headers: { Authorization: `Bearer ${tokenA}` },
		})).json();
		assert.equal(getA.defaults.pregnant_mothers, 3);
		assert.equal(getA.defaults.girls_6m_3y, null);
		assert.equal(getA.defaults.girls_3y_6y, 0);

		// User B deleting does not affect User A
		await fetch(`${baseUrl}/api/users/quick-fill-defaults`, {
			method: "DELETE",
			headers: { Authorization: `Bearer ${tokenB}` },
		});
		assert.equal(pool.store.has(10), true);

		// User A clears own defaults
		const delA = await fetch(`${baseUrl}/api/users/quick-fill-defaults`, {
			method: "DELETE",
			headers: { Authorization: `Bearer ${tokenA}` },
		});
		assert.equal(delA.status, 200);
		assert.equal(pool.store.has(10), false);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

test("QF-API-4: Rejects invalid inputs (negative, float, boolean, objects, all-blank) with 400", async () => {
	const pool = createMockPool();
	const { server, baseUrl } = await startServer(pool);
	const token = makeToken(10);

	try {
		for (const badPayload of [
			{},
			{ pregnant_mothers: "" },
			{ pregnant_mothers: -1 },
			{ pregnant_mothers: 2.5 },
			{ boys_6m_3y: true },
			{ girls_3y_6y: {} },
			{ lactating_mothers: [] },
			{ boys_3y_6y: "abc" },
		]) {
			const res = await fetch(`${baseUrl}/api/users/quick-fill-defaults`, {
				method: "PUT",
				headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
				body: JSON.stringify(badPayload),
			});
			assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(badPayload)}`);
		}
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

test("QF-API-5: Graceful behavior before migration 025 is applied (42P01)", async () => {
	const pool = createMockPool({ missingTable: true });
	const { server, baseUrl } = await startServer(pool);
	const token = makeToken(10);

	try {
		const getRes = await fetch(`${baseUrl}/api/users/quick-fill-defaults`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.equal(getRes.status, 200);
		const getBody = await getRes.json();
		assert.equal(getBody.defaults, null);
		assert.equal(getBody.migrationPending, true);

		const putRes = await fetch(`${baseUrl}/api/users/quick-fill-defaults`, {
			method: "PUT",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
			body: JSON.stringify({ pregnant_mothers: 2 }),
		});
		assert.equal(putRes.status, 503);
		const putBody = await putRes.json();
		assert.equal(putBody.code, "MIGRATION_PENDING");
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});
