"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "daily_records_validation_test_secret_123456";

const pool = require("../db");
const dailyRecordsRouter = require("../src/routes/daily-records.routes");

const AUTH_TOKEN = jwt.sign({ userId: 7, email: "worker@test.local", tokenVersion: 1 }, process.env.JWT_SECRET, {
	expiresIn: "1h",
});

function createHarness() {
	const writes = [];
	const origQuery = pool.query;
	const origConnect = pool.connect;

	pool.query = async (sql, params) => {
		if (String(sql).includes("SELECT id, is_active, token_version FROM users WHERE id = $1")) {
			return { rows: [{ id: Number(params[0]), is_active: true, token_version: 1 }], rowCount: 1 };
		}
		throw new Error(`Unexpected pool.query: ${sql}`);
	};

	pool.connect = async () => ({
		query: async (sql, params) => {
			const text = String(sql);
			if (text === "BEGIN" || text === "COMMIT" || text === "ROLLBACK") {
				return { rows: [], rowCount: 0 };
			}
			if (text.includes("pg_advisory_xact_lock")) {
				return { rows: [], rowCount: 0 };
			}
			if (text.includes("SELECT id, month, year, status FROM months")) {
				return { rows: [{ id: 1, month: 10, year: 2026, status: "DRAFT" }], rowCount: 1 };
			}
			if (text.includes("INSERT INTO daily_records")) {
				writes.push({ sql: text, params });
				return {
					rows: [
						{
							id: 101,
							month_id: params[0],
							date: params[1],
							status: params[2],
							pregnant_mothers: params[3],
							lactating_mothers: params[4],
							boys_6m_3y: params[5],
							girls_6m_3y: params[6],
							boys_3y_6y: params[7],
							girls_3y_6y: params[8],
							rice_received: params[9],
							dal_received: params[10],
							oil_received: params[11],
							salt_received: params[12],
						},
					],
					rowCount: 1,
				};
			}
			throw new Error(`Unexpected client.query: ${text}`);
		},
		release() {},
	});

	const app = express();
	app.use(express.json());
	app.use("/api/months/:monthId/daily-records", dailyRecordsRouter);

	const start = () =>
		new Promise((resolve, reject) => {
			const server = http.createServer(app);
			server.on("error", reject);
			server.listen(0, "127.0.0.1", () => {
				const { port } = server.address();
				resolve({
					server,
					baseUrl: `http://127.0.0.1:${port}`,
				});
			});
		});

	const restore = () => {
		pool.query = origQuery;
		pool.connect = origConnect;
	};

	return { writes, start, restore };
}

test("POST /daily-records rejects empty string, whitespace, booleans, null, arrays, objects, non-numeric strings", async () => {
	const harness = createHarness();
	const { server, baseUrl } = await harness.start();
	const badValues = ["", "   ", true, false, null, [], {}, "abc", "12kg"];

	try {
		for (const bad of badValues) {
			const resHead = await fetch(`${baseUrl}/api/months/1/daily-records`, {
				method: "POST",
				headers: { "Content-Type": "application/json", Authorization: `Bearer ${AUTH_TOKEN}` },
				body: JSON.stringify({
					date: "2026-10-01",
					status: "WORKING",
					pregnant_mothers: bad,
				}),
			});
			assert.equal(resHead.status, 400, `Expected 400 for headcount=${JSON.stringify(bad)}`);

			const resComm = await fetch(`${baseUrl}/api/months/1/daily-records`, {
				method: "POST",
				headers: { "Content-Type": "application/json", Authorization: `Bearer ${AUTH_TOKEN}` },
				body: JSON.stringify({
					date: "2026-10-01",
					status: "WORKING",
					rice_received: bad,
				}),
			});
			assert.equal(resComm.status, 400, `Expected 400 for commodity=${JSON.stringify(bad)}`);
		}
		assert.equal(harness.writes.length, 0, "Invalid values must never reach PostgreSQL INSERT");
	} finally {
		await new Promise((resolve) => server.close(resolve));
		harness.restore();
	}
});

test("POST /daily-records preserves zero, valid numeric strings, omitted defaults, and negative *_received", async () => {
	const harness = createHarness();
	const { server, baseUrl } = await harness.start();

	try {
		const res = await fetch(`${baseUrl}/api/months/1/daily-records`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${AUTH_TOKEN}` },
			body: JSON.stringify({
				date: "2026-10-02",
				status: "WORKING",
				pregnant_mothers: 0,
				lactating_mothers: "4",
				rice_received: "-2.5",
				dal_received: 0,
			}),
		});
		assert.equal(res.status, 201);
		assert.equal(harness.writes.length, 1);
		const params = harness.writes[0].params;
		assert.strictEqual(params[3], 0);
		assert.strictEqual(params[4], 4);
		assert.strictEqual(params[5], 0); // omitted defaults to 0
		assert.strictEqual(params[9], -2.5);
		assert.strictEqual(params[10], 0);
	} finally {
		await new Promise((resolve) => server.close(resolve));
		harness.restore();
	}
});

test("PUT /daily-records/batch rejects invalid numeric values and never writes any record on failure", async () => {
	const harness = createHarness();
	const { server, baseUrl } = await harness.start();
	const badValues = ["", "   ", true, false, null, [], {}, "nan"];

	try {
		for (const bad of badValues) {
			const res = await fetch(`${baseUrl}/api/months/1/daily-records/batch`, {
				method: "PUT",
				headers: { "Content-Type": "application/json", Authorization: `Bearer ${AUTH_TOKEN}` },
				body: JSON.stringify([
					{ date: "2026-10-01", status: "WORKING", pregnant_mothers: 2, rice_received: 1.5 },
					{ date: "2026-10-02", status: "WORKING", oil_received: bad },
				]),
			});
			assert.equal(res.status, 400, `Expected 400 for batch oil_received=${JSON.stringify(bad)}`);
		}
		assert.equal(harness.writes.length, 0, "Invalid batch must never write any rows");

		// Non-array / missing body returns 400 instead of 500
		const resMissing = await fetch(`${baseUrl}/api/months/1/daily-records/batch`, {
			method: "PUT",
			headers: { Authorization: `Bearer ${AUTH_TOKEN}` },
		});
		assert.equal(resMissing.status, 400);
	} finally {
		await new Promise((resolve) => server.close(resolve));
		harness.restore();
	}
});

test("PUT /daily-records/batch accepts zero, numeric strings, negative *_received, and rejects negative headcount", async () => {
	const harness = createHarness();
	const { server, baseUrl } = await harness.start();

	try {
		const resNegHead = await fetch(`${baseUrl}/api/months/1/daily-records/batch`, {
			method: "PUT",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${AUTH_TOKEN}` },
			body: JSON.stringify([{ date: "2026-10-01", status: "WORKING", boys_6m_3y: -1 }]),
		});
		assert.equal(resNegHead.status, 400);

		const resOk = await fetch(`${baseUrl}/api/months/1/daily-records/batch`, {
			method: "PUT",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${AUTH_TOKEN}` },
			body: JSON.stringify([
				{
					date: "2026-10-03",
					status: "WORKING",
					pregnant_mothers: "3",
					girls_3y_6y: 0,
					rice_received: -5,
					salt_received: "0.25",
				},
			]),
		});
		assert.equal(resOk.status, 200);
		assert.equal(harness.writes.length, 1);
		const params = harness.writes[0].params;
		assert.strictEqual(params[3], 3);
		assert.strictEqual(params[8], 0);
		assert.strictEqual(params[9], -5);
		assert.strictEqual(params[12], 0.25);
	} finally {
		await new Promise((resolve) => server.close(resolve));
		harness.restore();
	}
});

test("validateSingleRecord rejects non-finite numbers and non-object entries", () => {
	const monthRow = { month: 10, year: 2026 };
	assert.ok(dailyRecordsRouter.validateSingleRecord(null, monthRow));
	assert.ok(
		dailyRecordsRouter.validateSingleRecord(
			{ date: "2026-10-01", status: "WORKING", rice_received: Infinity },
			monthRow,
		),
	);
	assert.ok(
		dailyRecordsRouter.validateSingleRecord(
			{ date: "2026-10-01", status: "WORKING", pregnant_mothers: NaN },
			monthRow,
		),
	);
	assert.ok(
		dailyRecordsRouter.validateSingleRecord(
			{ date: "2026-10-01", status: "WORKING", pregnant_mothers: 2.5 },
			monthRow,
		),
	);
	assert.equal(
		dailyRecordsRouter.validateSingleRecord(
			{ date: "2026-10-01", status: "WORKING", pregnant_mothers: 0, rice_received: -1.5 },
			monthRow,
		),
		null,
	);
});
