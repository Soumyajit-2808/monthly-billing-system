"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

function startEphemeralApp(expressApp) {
	return new Promise((resolve, reject) => {
		const server = http.createServer(expressApp);
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const addr = server.address();
			resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
		});
	});
}

test("Vercel entrypoint exports Express app after startup validation without calling listen", () => {
	const entrypointPath = path.resolve(__dirname, "../api/index.js");
	const expressPath = require.resolve("express");
	const originalListen = require(expressPath).application.listen;

	let listenCalled = false;
	require(expressPath).application.listen = function () {
		listenCalled = true;
		throw new Error("app.listen() must not be called by Vercel entrypoint");
	};

	const origEnv = { ...process.env };
	process.env.NODE_ENV = "test";
	process.env.JWT_SECRET = "vercel_test_secret_with_sufficient_entropy_123456";
	process.env.DATABASE_URL = "postgresql://user:pass@localhost:5432/test_db";

	try {
		delete require.cache[entrypointPath];
		const app = require(entrypointPath);
		assert.equal(typeof app, "function");
		assert.equal(typeof app.handle, "function");
		assert.equal(listenCalled, false);
	} finally {
		require(expressPath).application.listen = originalListen;
		process.env = origEnv;
		delete require.cache[entrypointPath];
	}
});

test("Vercel backend rewrite preserves /api single-function routing target", () => {
	const vercelConfigPath = path.resolve(__dirname, "../vercel.json");
	const config = JSON.parse(fs.readFileSync(vercelConfigPath, "utf8"));
	assert.equal(config.version, 2);
	assert.ok(Array.isArray(config.rewrites));
	assert.ok(
		config.rewrites.some((rule) => rule.source === "/(.*)" && rule.destination === "/api"),
		"Expected /(.*) rewrite targeting /api serverless entrypoint",
	);
});

test("Vercel entrypoint dispatches health, auth, billing, and daily-record routes without dropping suffixes", async () => {
	const entrypointPath = path.resolve(__dirname, "../api/index.js");
	const origEnv = { ...process.env };
	process.env.NODE_ENV = "test";
	process.env.JWT_SECRET = "vercel_test_secret_with_sufficient_entropy_123456";
	process.env.DATABASE_URL = "postgresql://user:pass@localhost:5432/test_db";

	delete require.cache[entrypointPath];
	const app = require(entrypointPath);
	const { server, baseUrl } = await startEphemeralApp(app);

	try {
		// Root health message
		const rootRes = await fetch(`${baseUrl}/`);
		assert.equal(rootRes.status, 200);
		assert.match(await rootRes.text(), /Monthly Billing System API is running/i);

		// /api/health dispatches to health router (200 if DB connected or 503 if offline — never 404)
		const healthRes = await fetch(`${baseUrl}/api/health`);
		assert.notEqual(healthRes.status, 404, "/api/health must not 404");
		assert.ok([200, 503].includes(healthRes.status));

		// Auth route dispatches to users router (400 missing fields, never 404)
		const loginRes = await fetch(`${baseUrl}/api/users/login`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({}),
		});
		assert.equal(loginRes.status, 400);

		// Billing guest summary dispatches to billing router (400 invalid input, never 404)
		const guestRes = await fetch(`${baseUrl}/api/billing/guest-summary`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({}),
		});
		assert.equal(guestRes.status, 400);

		// Daily records route dispatches to daily-records router (401 auth required, never 404)
		const dailyRes = await fetch(`${baseUrl}/api/months/1/daily-records`);
		assert.equal(dailyRes.status, 401);

		// Month summary route dispatches to billing router (401 auth required, never 404)
		const summaryRes = await fetch(`${baseUrl}/api/months/1/summary`);
		assert.equal(summaryRes.status, 401);

		// Unknown path returns 404
		const missingRes = await fetch(`${baseUrl}/api/definitely-nonexistent-route`);
		assert.equal(missingRes.status, 404);
	} finally {
		await new Promise((resolve) => server.close(resolve));
		process.env = origEnv;
		delete require.cache[entrypointPath];
	}
});
