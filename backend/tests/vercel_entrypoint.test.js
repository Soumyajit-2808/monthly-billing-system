"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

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
