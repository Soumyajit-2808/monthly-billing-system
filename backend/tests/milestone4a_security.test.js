const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const bcrypt = require("bcrypt");
const app = require("../src/app");
const pool = require("../db");
const { createPoolConfig } = require("../db");

let server;
let baseUrl;

test.before(async () => {
	await new Promise((resolve) => {
		server = app.listen(0, () => {
			const port = server.address().port;
			baseUrl = `http://127.0.0.1:${port}`;
			resolve();
		});
	});
});

test.after(async () => {
	await new Promise((resolve) => server.close(resolve));
	await pool.end();
});

test("Milestone 4A - 1. CORS allowlist allows approved local origin and blocks disallowed origin", async () => {
	// A. Allowed origin (localhost:5173)
	const allowedRes = await fetch(`${baseUrl}/api/health`, {
		method: "GET",
		headers: {
			Origin: "http://localhost:5173",
		},
	});
	assert.strictEqual(allowedRes.status, 200);
	assert.strictEqual(
		allowedRes.headers.get("access-control-allow-origin"),
		"http://localhost:5173",
	);

	// B. Disallowed origin (http://unauthorized-domain.com)
	const blockedRes = await fetch(`${baseUrl}/api/health`, {
		method: "GET",
		headers: {
			Origin: "http://unauthorized-domain.com",
		},
	});
	assert.strictEqual(blockedRes.status, 403);
	const blockedData = await blockedRes.json();
	assert.strictEqual(blockedData.status, "error");
	assert.match(blockedData.message, /not allowed by CORS/i);
});

test("Milestone 4A - 2. Helmet security headers are present", async () => {
	const res = await fetch(`${baseUrl}/api/health`);
	assert.strictEqual(res.status, 200);

	assert.strictEqual(res.headers.get("x-content-type-options"), "nosniff");
	assert.strictEqual(res.headers.get("x-frame-options"), "SAMEORIGIN");
	assert.ok(res.headers.get("content-security-policy"), "CSP header should be present");
});

test("Milestone 4A - 3. Minimum 8-character password validation on registration", async () => {
	const shortPasswords = ["123", "123456", "Pass12!"]; // lengths 3, 6, 7

	for (const pwd of shortPasswords) {
		const res = await fetch(`${baseUrl}/api/users/register`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				name: "Short Pwd Test",
				email: `pwd_short_${Date.now()}@example.com`,
				password: pwd,
			}),
		});

		assert.strictEqual(res.status, 400);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(
			data.message,
			"Password must be at least 8 characters long",
		);
	}
});

test("Milestone 4A - 4. Email format validation on registration, login, and resend-verification", async () => {
	const invalidEmails = ["notanemail", "user@", "@domain.com", "user name@domain.com"];

	// Register with invalid email
	for (const email of invalidEmails) {
		const regRes = await fetch(`${baseUrl}/api/users/register`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				name: "Invalid Email Test",
				email,
				password: "ValidPassword123!",
			}),
		});
		assert.strictEqual(regRes.status, 400);
		const regData = await regRes.json();
		assert.strictEqual(regData.status, "error");
		assert.strictEqual(regData.message, "Please provide a valid email address");
	}

	// Login with invalid email
	const loginRes = await fetch(`${baseUrl}/api/users/login`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			email: "invalid-email-format",
			password: "SomePassword123!",
		}),
	});
	assert.strictEqual(loginRes.status, 400);
	const loginData = await loginRes.json();
	assert.strictEqual(loginData.status, "error");
	assert.strictEqual(loginData.message, "Please provide a valid email address");

	// Resend OTP with invalid email
	const resendRes = await fetch(`${baseUrl}/api/users/resend-verification`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			email: "invalid-email-format",
		}),
	});
	assert.strictEqual(resendRes.status, 400);
	const resendData = await resendRes.json();
	assert.strictEqual(resendData.status, "error");
	assert.strictEqual(resendData.message, "Please provide a valid email address");
});

test("Milestone 4A - 5. Case-insensitive email uniqueness and login matching", async () => {
	const uniqueSeed = Date.now();
	const baseEmail = `case_test_${uniqueSeed}@example.com`;
	const upperEmail = `CASE_TEST_${uniqueSeed}@EXAMPLE.COM`;
	const mixedEmail = `Case_Test_${uniqueSeed}@Example.Com`;

	const passwordHash = await bcrypt.hash("ValidPassword123!", 10);
	const otpHash = await bcrypt.hash("123456", 10);

	// Insert user directly into DB with base email, verified=true
	await pool.query(
		`INSERT INTO users (name, email, password_hash, verification_otp_hash, verification_otp_expires_at, email_verified)
		 VALUES ($1, $2, $3, $4, NOW() + INTERVAL '10 minutes', true)`,
		["Case Test Worker", baseEmail, passwordHash, otpHash],
	);

	// Direct insert with uppercase email - database index idx_users_email_lower must reject with 23505
	await assert.rejects(
		async () => {
			await pool.query(
				`INSERT INTO users (name, email, password_hash, verification_otp_hash, verification_otp_expires_at, email_verified)
				 VALUES ($1, $2, $3, $4, NOW() + INTERVAL '10 minutes', false)`,
				["Duplicate Worker", upperEmail, passwordHash, otpHash],
			);
		},
		(err) => {
			assert.strictEqual(err.code, "23505");
			return true;
		},
	);

	// Registration via API with mixed case email - should return HTTP 409
	const regRes = await fetch(`${baseUrl}/api/users/register`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			name: "Duplicate Worker API",
			email: mixedEmail,
			password: "ValidPassword123!",
		}),
	});
	assert.strictEqual(regRes.status, 409);
	const regData = await regRes.json();
	assert.strictEqual(regData.status, "error");
	assert.strictEqual(regData.message, "Email already registered");

	// Login with uppercase email - should succeed case-insensitively
	const loginRes = await fetch(`${baseUrl}/api/users/login`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			email: upperEmail,
			password: "ValidPassword123!",
		}),
	});
	assert.strictEqual(loginRes.status, 200);
	const loginData = await loginRes.json();
	assert.strictEqual(loginData.status, "ok");
	assert.ok(loginData.token);
});

test("Milestone 4A - 6. 60-second database-backed OTP resend cooldown and concurrent request protection", async () => {
	const uniqueSeed = Date.now();
	const testEmail = `cooldown_atomic_${uniqueSeed}@example.com`;
	const passwordHash = await bcrypt.hash("ValidPassword123!", 10);
	const otpHash = await bcrypt.hash("123456", 10);

	// Create user with verification_otp_sent_at set to 70 seconds ago (cooldown eligible)
	const userRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, verification_otp_hash, verification_otp_expires_at, verification_otp_sent_at, email_verified)
		 VALUES ($1, $2, $3, $4, NOW() + INTERVAL '10 minutes', NOW() - INTERVAL '70 seconds', false)
		 RETURNING id`,
		["Atomic Cooldown Worker", testEmail, passwordHash, otpHash],
	);

	// A. Fire TWO concurrent resend requests at the exact same millisecond
	const [res1, res2] = await Promise.all([
		fetch(`${baseUrl}/api/users/resend-verification`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: testEmail }),
		}),
		fetch(`${baseUrl}/api/users/resend-verification`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: testEmail }),
		}),
	]);

	const statuses = [res1.status, res2.status];

	// One request must be rejected with HTTP 429 due to row lock and updated timestamp
	assert.ok(
		statuses.includes(429),
		`At least one concurrent request must be rejected with HTTP 429, got: ${statuses.join(", ")}`,
	);

	// The 429 response must contain remainingSeconds
	const rejectedRes = res1.status === 429 ? res1 : res2;
	const rejectedData = await rejectedRes.json();
	assert.strictEqual(rejectedData.status, "error");
	assert.ok(rejectedData.remainingSeconds > 0 && rejectedData.remainingSeconds <= 60);

	// B. Subsequent immediate resend request is also rejected with HTTP 429
	const res3 = await fetch(`${baseUrl}/api/users/resend-verification`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ email: testEmail }),
	});
	assert.strictEqual(res3.status, 429);
});

test("Milestone 4A - 7. Dedicated Rate Limiter coverage across all 5 endpoints", async () => {
	// A. Login Limiter (limit: 10 per 15 min per IP)
	const loginIp = "198.51.100.10";
	let loginHit429 = false;
	let loginLastData = null;
	for (let i = 0; i < 15; i++) {
		const res = await fetch(`${baseUrl}/api/users/login`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Forwarded-For": loginIp,
			},
			body: JSON.stringify({
				email: "nobody@example.com",
				password: "WrongPassword123!",
			}),
		});
		if (res.status === 429) {
			loginHit429 = true;
			loginLastData = await res.json();
			break;
		}
	}
	assert.strictEqual(loginHit429, true, "loginLimiter should trigger 429");
	assert.strictEqual(loginLastData.status, "error");
	assert.match(loginLastData.message, /Too many login attempts/i);

	// B. Registration Limiter (limit: 10 per hour per IP)
	const regIp = "198.51.100.11";
	let regHit429 = false;
	let regLastData = null;
	for (let i = 0; i < 15; i++) {
		const res = await fetch(`${baseUrl}/api/users/register`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Forwarded-For": regIp,
			},
			body: JSON.stringify({
				name: "Rate Worker",
				email: "invalid-email-format",
				password: "ValidPassword123!",
			}),
		});
		if (res.status === 429) {
			regHit429 = true;
			regLastData = await res.json();
			break;
		}
	}
	assert.strictEqual(regHit429, true, "registerLimiter should trigger 429");
	assert.strictEqual(regLastData.status, "error");
	assert.match(regLastData.message, /Too many registration attempts/i);

	// C. OTP Verification Limiter (limit: 20 per 15 min per IP)
	const verifyIp = "198.51.100.12";
	let verifyHit429 = false;
	let verifyLastData = null;
	for (let i = 0; i < 25; i++) {
		const res = await fetch(`${baseUrl}/api/users/verify-email`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Forwarded-For": verifyIp,
			},
			body: JSON.stringify({
				email: "verify_rate@example.com",
				otp: "123456",
			}),
		});
		if (res.status === 429) {
			verifyHit429 = true;
			verifyLastData = await res.json();
			break;
		}
	}
	assert.strictEqual(verifyHit429, true, "verifyOtpLimiter should trigger 429");
	assert.strictEqual(verifyLastData.status, "error");
	assert.match(verifyLastData.message, /Too many verification attempts/i);

	// D. OTP Resend Limiter (limit: 5 per 15 min per IP)
	const resendIp = "198.51.100.13";
	let resendHit429 = false;
	let resendLastData = null;
	for (let i = 0; i < 10; i++) {
		const res = await fetch(`${baseUrl}/api/users/resend-verification`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Forwarded-For": resendIp,
			},
			body: JSON.stringify({
				email: "notanemail",
			}),
		});
		if (res.status === 429) {
			resendHit429 = true;
			resendLastData = await res.json();
			break;
		}
	}
	assert.strictEqual(resendHit429, true, "resendOtpLimiter should trigger 429");
	assert.strictEqual(resendLastData.status, "error");
	assert.match(resendLastData.message, /Too many OTP resend requests/i);

	// E. Guest Summary Limiter (limit: 60 per min per IP)
	const guestIp = "198.51.100.14";
	let guestHit429 = false;
	let guestLastData = null;
	for (let i = 0; i < 65; i++) {
		const res = await fetch(`${baseUrl}/api/billing/guest-summary`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Forwarded-For": guestIp,
			},
			body: JSON.stringify({
				month: 10,
				year: 2026,
				rate_status: "CURRENT",
				daily_records: [],
			}),
		});
		if (res.status === 429) {
			guestHit429 = true;
			guestLastData = await res.json();
			break;
		}
	}
	assert.strictEqual(guestHit429, true, "guestSummaryLimiter should trigger 429");
	assert.strictEqual(guestLastData.status, "error");
	assert.match(guestLastData.message, /Too many calculation requests/i);
});

test("Milestone 4A - 8. Database configuration, SSL parsing, CA cert loading, and pooling limits", () => {
	// A. Default fallback to discrete variables
	const configA = createPoolConfig({
		DB_HOST: "db.internal",
		DB_PORT: "5433",
		DB_NAME: "test_db",
		DB_USER: "usr",
		DB_PASSWORD: "secret_password",
		DB_POOL_MAX: "25",
		DB_IDLE_TIMEOUT: "15000",
		DB_CONNECT_TIMEOUT: "4000",
	});
	assert.strictEqual(configA.host, "db.internal");
	assert.strictEqual(configA.port, 5433);
	assert.strictEqual(configA.database, "test_db");
	assert.strictEqual(configA.user, "usr");
	assert.strictEqual(configA.password, "secret_password");
	assert.strictEqual(configA.max, 25);
	assert.strictEqual(configA.idleTimeoutMillis, 15000);
	assert.strictEqual(configA.connectionTimeoutMillis, 4000);
	assert.strictEqual(configA.ssl, undefined);

	// B. DATABASE_URL with sslmode=require
	const configB = createPoolConfig({
		DATABASE_URL: "postgresql://usr:secret_password@db.cloud.com:5432/proddb?sslmode=require",
	});
	assert.strictEqual(
		configB.connectionString,
		"postgresql://usr:secret_password@db.cloud.com:5432/proddb?sslmode=require",
	);
	assert.deepStrictEqual(configB.ssl, { rejectUnauthorized: true });

	// C. DATABASE_URL with sslmode=disable
	const configC = createPoolConfig({
		DATABASE_URL: "postgresql://usr:secret_password@localhost:5432/localdb?sslmode=disable",
	});
	assert.strictEqual(configC.ssl, undefined);

	// D. DB_SSL=true with DB_SSL_REJECT_UNAUTHORIZED=false
	const configD = createPoolConfig({
		DB_SSL: "true",
		DB_SSL_REJECT_UNAUTHORIZED: "false",
	});
	assert.deepStrictEqual(configD.ssl, { rejectUnauthorized: false });

	// E. DB_SSL_CA file reading
	const tempCaPath = path.join(__dirname, "temp_ca.pem");
	fs.writeFileSync(tempCaPath, "-----BEGIN CERTIFICATE-----\nTEST_CA_DATA\n-----END CERTIFICATE-----");
	try {
		const configE = createPoolConfig({
			DB_SSL: "true",
			DB_SSL_CA: tempCaPath,
		});
		assert.strictEqual(configE.ssl.rejectUnauthorized, true);
		assert.match(configE.ssl.ca, /TEST_CA_DATA/);
	} finally {
		fs.unlinkSync(tempCaPath);
	}
});
