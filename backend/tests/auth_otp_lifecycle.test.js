"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const bcrypt = require("bcrypt");

process.env.JWT_SECRET = process.env.JWT_SECRET || "auth_otp_lifecycle_test_secret_123456";
process.env.EMAIL_PROVIDER = "mock";
process.env.NODE_ENV = "test";

const emailService = require("../src/services/email.service");
const { createUsersRouter } = require("../src/routes/users.routes");

function createInMemoryUsersPool() {
	const users = [];
	let nextId = 1;

	const runQuery = async (sql, params = []) => {
		const text = String(sql);

		if (text === "BEGIN" || text === "COMMIT" || text === "ROLLBACK") {
			return { rows: [], rowCount: 0 };
		}

		if (text.includes("SELECT id, email_verified") && text.includes("FOR UPDATE") && !text.includes("verification_otp_hash")) {
			const email = String(params[0]).toLowerCase();
			const found = users.filter((u) => u.email.toLowerCase() === email);
			return { rows: found.map((u) => ({ id: u.id, email_verified: u.email_verified })), rowCount: found.length };
		}

		if (text.includes("INSERT INTO users")) {
			const [name, email, password_hash, verification_otp_hash, verification_otp_expires_at] = params;
			if (users.some((u) => u.email.toLowerCase() === email.toLowerCase())) {
				const err = new Error("duplicate key");
				err.code = "23505";
				throw err;
			}
			const row = {
				id: nextId++,
				name,
				email,
				password_hash,
				email_verified: false,
				is_active: true,
				token_version: 1,
				verification_otp_hash,
				verification_otp_expires_at,
				verification_otp_attempts: 0,
				verification_otp_sent_at: new Date(),
			};
			users.push(row);
			return { rows: [{ id: row.id, name: row.name, email: row.email, email_verified: row.email_verified }], rowCount: 1 };
		}

		if (text.includes("SELECT id, name, email, password_hash, email_verified")) {
			const email = String(params[0]).toLowerCase();
			const found = users.filter((u) => u.email.toLowerCase() === email);
			return { rows: found.map((u) => ({ ...u })), rowCount: found.length };
		}

		if (text.includes("SELECT id, email_verified, verification_otp_hash, verification_otp_expires_at, verification_otp_attempts, verification_otp_sent_at")) {
			const email = String(params[0]).toLowerCase();
			const found = users.filter((u) => u.email.toLowerCase() === email);
			return { rows: found.map((u) => ({ ...u })), rowCount: found.length };
		}

		if (text.includes("verification_otp_attempts") && text.includes("SELECT")) {
			const email = String(params[0]).toLowerCase();
			const found = users.filter((u) => u.email.toLowerCase() === email);
			return { rows: found.map((u) => ({ ...u })), rowCount: found.length };
		}

		if (text.includes("UPDATE users") && text.includes("verification_otp_attempts = verification_otp_attempts + 1")) {
			const u = users.find((x) => x.id === params[0]);
			if (u) u.verification_otp_attempts += 1;
			return { rows: [], rowCount: u ? 1 : 0 };
		}

		if (text.includes("UPDATE users") && text.includes("email_verified = TRUE")) {
			const u = users.find((x) => x.id === params[0]);
			if (u) {
				u.email_verified = true;
				u.verification_otp_hash = null;
				u.verification_otp_expires_at = null;
				u.verification_otp_attempts = 0;
			}
			return { rows: [], rowCount: u ? 1 : 0 };
		}

		if (text.includes("UPDATE users") && text.includes("verification_otp_sent_at = CURRENT_TIMESTAMP")) {
			const [hash, exp, id] = params;
			const u = users.find((x) => x.id === id);
			if (u) {
				u.verification_otp_hash = hash;
				u.verification_otp_expires_at = exp;
				u.verification_otp_attempts = 0;
				u.verification_otp_sent_at = new Date();
			}
			return { rows: [], rowCount: u ? 1 : 0 };
		}

		if (text.includes("UPDATE users") && text.includes("AND verification_otp_hash = $6")) {
			const [oldHash, oldExp, oldAttempts, oldSentAt, id, expectedHash] = params;
			const u = users.find((x) => x.id === id && x.verification_otp_hash === expectedHash);
			if (u) {
				u.verification_otp_hash = oldHash;
				u.verification_otp_expires_at = oldExp;
				u.verification_otp_attempts = oldAttempts;
				u.verification_otp_sent_at = oldSentAt;
			}
			return { rows: [], rowCount: u ? 1 : 0 };
		}

		throw new Error(`Unexpected SQL: ${text}`);
	};

	const pool = {
		users,
		query: runQuery,
		connect: async () => {
			let snapshot = null;
			return {
				query: async (sql, params) => {
					if (String(sql) === "BEGIN") {
						snapshot = JSON.parse(JSON.stringify(users));
						return { rows: [], rowCount: 0 };
					}
					if (String(sql) === "ROLLBACK") {
						if (snapshot) {
							users.length = 0;
							for (const u of snapshot) {
								users.push({
									...u,
									verification_otp_expires_at: u.verification_otp_expires_at ? new Date(u.verification_otp_expires_at) : null,
									verification_otp_sent_at: u.verification_otp_sent_at ? new Date(u.verification_otp_sent_at) : null,
								});
							}
						}
						return { rows: [], rowCount: 0 };
					}
					if (String(sql) === "COMMIT") {
						snapshot = null;
						return { rows: [], rowCount: 0 };
					}
					return runQuery(sql, params);
				},
				release() {},
			};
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

test("AUTH-OTP-1: Registration email delivery failure rolls back user row and returns 502 EMAIL_DELIVERY_FAILED", async () => {
	const origProvider = process.env.EMAIL_PROVIDER;
	process.env.EMAIL_PROVIDER = "disabled"; // triggers delivery error without network
	const pool = createInMemoryUsersPool();
	const { server, baseUrl } = await startServer(pool);

	try {
		const res = await fetch(`${baseUrl}/api/users/register`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				name: "Fail User",
				email: "fail-reg@test.local",
				password: "password123",
			}),
		});
		assert.equal(res.status, 502);
		const body = await res.json();
		assert.equal(body.code, "EMAIL_DELIVERY_FAILED");
		assert.equal(pool.users.length, 0, "Failed email delivery must not leave a stranded unverified user row");
	} finally {
		process.env.EMAIL_PROVIDER = origProvider;
		await new Promise((resolve) => server.close(resolve));
	}
});

test("AUTH-OTP-2: Duplicate registration distinguishes unverified (EMAIL_UNVERIFIED) vs verified account", async () => {
	const pool = createInMemoryUsersPool();
	const { server, baseUrl } = await startServer(pool);
	emailService.clearMockSentEmails();

	try {
		const reg1 = await fetch(`${baseUrl}/api/users/register`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				name: "Worker One",
				email: "worker1@test.local",
				password: "password123",
			}),
		});
		assert.equal(reg1.status, 201);

		// Duplicate while unverified returns EMAIL_UNVERIFIED
		const dupUnverified = await fetch(`${baseUrl}/api/users/register`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				name: "Worker One",
				email: "worker1@test.local",
				password: "password123",
			}),
		});
		assert.equal(dupUnverified.status, 409);
		const dupBody = await dupUnverified.json();
		assert.equal(dupBody.code, "EMAIL_UNVERIFIED");

		// Unverified login returns 403 EMAIL_NOT_VERIFIED
		const unvLogin = await fetch(`${baseUrl}/api/users/login`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: "worker1@test.local", password: "password123" }),
		});
		assert.equal(unvLogin.status, 403);
		const unvLoginBody = await unvLogin.json();
		assert.equal(unvLoginBody.code, "EMAIL_NOT_VERIFIED");

		// Verify with valid OTP
		const sent = emailService.getMockSentEmails().find((e) => e.to === "worker1@test.local");
		assert.ok(sent && /^\d{6}$/.test(sent.otp));

		// Wrong OTP increments attempts
		const badOtp = await fetch(`${baseUrl}/api/users/verify-email`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: "worker1@test.local", otp: "000000" === sent.otp ? "111111" : "000000" }),
		});
		assert.equal(badOtp.status, 400);
		assert.equal(pool.users[0].verification_otp_attempts, 1);

		// Valid OTP succeeds
		const okOtp = await fetch(`${baseUrl}/api/users/verify-email`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: "worker1@test.local", otp: sent.otp }),
		});
		assert.equal(okOtp.status, 200);

		// Login now succeeds
		const okLogin = await fetch(`${baseUrl}/api/users/login`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: "worker1@test.local", password: "password123" }),
		});
		assert.equal(okLogin.status, 200);
		const loginBody = await okLogin.json();
		assert.ok(loginBody.token);

		// Duplicate after verified returns generic 409 without EMAIL_UNVERIFIED
		const dupVerified = await fetch(`${baseUrl}/api/users/register`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				name: "Worker One",
				email: "worker1@test.local",
				password: "password123",
			}),
		});
		assert.equal(dupVerified.status, 409);
		const dupVerifiedBody = await dupVerified.json();
		assert.equal(dupVerifiedBody.code, undefined);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

test("AUTH-OTP-3: Resend OTP compensates on email failure and enforces cooldown on success", async () => {
	const pool = createInMemoryUsersPool();
	const { server, baseUrl } = await startServer(pool);
	const origProvider = process.env.EMAIL_PROVIDER;

	try {
		const originalHash = await bcrypt.hash("123456", 10);
		const pastTime = new Date(Date.now() - 120 * 1000);
		pool.users.push({
			id: 1,
			name: "Resend User",
			email: "resend@test.local",
			password_hash: await bcrypt.hash("password123", 10),
			email_verified: false,
			is_active: true,
			token_version: 1,
			verification_otp_hash: originalHash,
			verification_otp_expires_at: new Date(Date.now() + 5 * 60 * 1000),
			verification_otp_attempts: 2,
			verification_otp_sent_at: pastTime,
		});

		// Simulate email delivery failure
		process.env.EMAIL_PROVIDER = "disabled";
		const failRes = await fetch(`${baseUrl}/api/users/resend-verification`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: "resend@test.local" }),
		});
		assert.equal(failRes.status, 502);
		const failBody = await failRes.json();
		assert.equal(failBody.code, "EMAIL_DELIVERY_FAILED");
		// Previous OTP hash and cooldown timestamp restored
		assert.equal(pool.users[0].verification_otp_hash, originalHash);
		assert.equal(pool.users[0].verification_otp_attempts, 2);

		// Restore mock provider — resend now succeeds and sets cooldown
		process.env.EMAIL_PROVIDER = "mock";
		const okRes = await fetch(`${baseUrl}/api/users/resend-verification`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: "resend@test.local" }),
		});
		assert.equal(okRes.status, 200);

		// Immediate second resend hits 429 cooldown
		const cooldownRes = await fetch(`${baseUrl}/api/users/resend-verification`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: "resend@test.local" }),
		});
		assert.equal(cooldownRes.status, 429);
	} finally {
		process.env.EMAIL_PROVIDER = origProvider;
		await new Promise((resolve) => server.close(resolve));
	}
});

test("AUTH-OTP-4: Expired OTP and max attempts (>= 5) are rejected with HTTP 400", async () => {
	const pool = createInMemoryUsersPool();
	const { server, baseUrl } = await startServer(pool);

	try {
		const hash = await bcrypt.hash("654321", 10);
		pool.users.push({
			id: 1,
			name: "Expired User",
			email: "expired@test.local",
			password_hash: await bcrypt.hash("password123", 10),
			email_verified: false,
			is_active: true,
			token_version: 1,
			verification_otp_hash: hash,
			verification_otp_expires_at: new Date(Date.now() - 60 * 1000),
			verification_otp_attempts: 0,
			verification_otp_sent_at: new Date(Date.now() - 120 * 1000),
		});

		const expRes = await fetch(`${baseUrl}/api/users/verify-email`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: "expired@test.local", otp: "654321" }),
		});
		assert.equal(expRes.status, 400);
		assert.match((await expRes.json()).message, /expired/i);

		// Max attempts
		pool.users[0].verification_otp_expires_at = new Date(Date.now() + 5 * 60 * 1000);
		pool.users[0].verification_otp_attempts = 5;
		const maxRes = await fetch(`${baseUrl}/api/users/verify-email`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: "expired@test.local", otp: "654321" }),
		});
		assert.equal(maxRes.status, 400);
		assert.match((await maxRes.json()).message, /too many incorrect attempts/i);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});
