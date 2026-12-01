const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const nodemailer = require("nodemailer");
const { Resend } = require("resend");

const {
	sendVerificationOtp,
	sendPasswordResetEmail,
	getActiveProvider,
	getMockSentEmails,
	clearMockSentEmails,
	resolveAppBaseUrl,
} = require("../src/services/email.service");

const { passwordResetConfirmLimiter } = require("../src/middleware/rate-limit.middleware");

// Helper to run ephemeral express server for non-database HTTP tests
async function withTestServer(app, fn) {
	const server = app.listen(0);
	await new Promise((resolve) => server.once("listening", resolve));
	const port = server.address().port;
	const baseUrl = `http://127.0.0.1:${port}`;
	try {
		await fn(baseUrl);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
}

// Save baseline process.env
const originalEnv = { ...process.env };

test.beforeEach(() => {
	clearMockSentEmails();
	process.env = { ...originalEnv };
	process.env.EMAIL_PROVIDER = "mock";
	process.env.NODE_ENV = "test";
	delete process.env.APP_URL;
	delete process.env.FRONTEND_URL;
});

test.afterEach(() => {
	clearMockSentEmails();
	process.env = { ...originalEnv };
});

// ============================================================================
// 1. MOCK PROVIDER & TOKEN SECURITY
// ============================================================================

test("EMAIL-1: Mock-provider sends password reset email successfully", async () => {
	const rawToken = "a1b2c3d4e5f67890123456789abcdef0123456789abcdef0123456789abcdef0";
	const result = await sendPasswordResetEmail("worker@test.local", rawToken, "Ananya Sharma");

	assert.strictEqual(result.status, "mock_delivered");
	assert.ok(result.id.startsWith("mock-"));

	const sentList = getMockSentEmails();
	assert.strictEqual(sentList.length, 1);
	const record = sentList[0];

	assert.strictEqual(record.to, "worker@test.local");
	assert.strictEqual(record.type, "password_reset");
	assert.strictEqual(record.subject, "Password Reset Request - Monthly Billing System");
	assert.strictEqual(record.hasToken, true);

	// SECURITY INVARIANT: Raw token must NEVER be stored or persisted in mock sent records
	assert.strictEqual(record.resetToken, undefined);
	assert.strictEqual(record.token, undefined);
	assert.strictEqual(record.rawToken, undefined);
	const recordJson = JSON.stringify(record);
	assert.strictEqual(recordJson.includes(rawToken), false, "Raw token must not appear in stored mock records");
});

test("EMAIL-2: Preservation of existing OTP email behavior", async () => {
	const result = await sendVerificationOtp("worker@test.local", "654321");
	assert.strictEqual(result.status, "mock_delivered");

	const sentList = getMockSentEmails();
	assert.strictEqual(sentList.length, 1);
	assert.strictEqual(sentList[0].otp, "654321");
	assert.strictEqual(sentList[0].to, "worker@test.local");

	clearMockSentEmails();
	assert.strictEqual(getMockSentEmails().length, 0);
});

test("EMAIL-3: Input validation rejects invalid recipient or token", async () => {
	await assert.rejects(
		async () => sendPasswordResetEmail("", "token123", "Worker"),
		{ message: /INVALID_EMAIL/i },
	);
	await assert.rejects(
		async () => sendPasswordResetEmail("not-an-email", "token123", "Worker"),
		{ message: /INVALID_EMAIL/i },
	);
	await assert.rejects(
		async () => sendPasswordResetEmail("user@test.local", "", "Worker"),
		{ message: /INVALID_RESET_TOKEN/i },
	);
	await assert.rejects(
		async () => sendPasswordResetEmail("user@test.local", "   ", "Worker"),
		{ message: /INVALID_RESET_TOKEN/i },
	);
});

// ============================================================================
// 2. APP_URL CONFIGURATION & ENVIRONMENT VALIDATION
// ============================================================================

test("APP_URL-1: Non-production development localhost fallback", () => {
	delete process.env.APP_URL;
	delete process.env.FRONTEND_URL;
	process.env.NODE_ENV = "development";

	const url = resolveAppBaseUrl();
	assert.strictEqual(url, "http://localhost:5173");
});

test("APP_URL-2: Non-production explicit APP_URL normalization", () => {
	process.env.NODE_ENV = "test";
	process.env.APP_URL = "http://localhost:3000/";

	const url = resolveAppBaseUrl();
	assert.strictEqual(url, "http://localhost:3000");
});

test("APP_URL-3: Production requires explicit HTTPS APP_URL", () => {
	process.env.NODE_ENV = "production";
	delete process.env.APP_URL;
	delete process.env.FRONTEND_URL;

	// Missing APP_URL in production must throw
	assert.throws(
		() => resolveAppBaseUrl(),
		{ message: /MISCONFIGURED_APP_URL/i },
	);

	// Empty string in production must throw
	process.env.APP_URL = "   ";
	assert.throws(
		() => resolveAppBaseUrl(),
		{ message: /MISCONFIGURED_APP_URL/i },
	);

	// Insecure http:// in production must throw
	process.env.APP_URL = "http://billing.wb.gov.in";
	assert.throws(
		() => resolveAppBaseUrl(),
		{ message: /INSECURE_APP_URL/i },
	);

	// Malformed URL in production must throw
	process.env.APP_URL = "not-a-valid-url";
	assert.throws(
		() => resolveAppBaseUrl(),
		{ message: /MALFORMED_APP_URL/i },
	);

	// Valid HTTPS URL in production succeeds
	process.env.APP_URL = "https://billing.wb.gov.in/app/";
	const validUrl = resolveAppBaseUrl();
	assert.strictEqual(validUrl, "https://billing.wb.gov.in/app");
});

test("APP_URL-4: Production strictly forbids mock provider", async () => {
	process.env.NODE_ENV = "production";
	process.env.APP_URL = "https://billing.wb.gov.in";
	process.env.EMAIL_PROVIDER = "mock";

	await assert.rejects(
		async () => sendPasswordResetEmail("worker@test.local", "token123", "Worker"),
		{ message: /Mock email provider is strictly forbidden in production/i },
	);
});

// ============================================================================
// 3. SMTP PROVIDER INTEGRATION & ERROR HANDLING
// ============================================================================

test("EMAIL-SMTP-1: SMTP provider formats email with reset link and 1-hour notice", async () => {
	process.env.EMAIL_PROVIDER = "smtp";
	process.env.SMTP_HOST = "smtp.mockrelay.local";
	process.env.SMTP_PORT = "587";
	process.env.APP_URL = "http://localhost:5173";

	let capturedOptions = null;
	const originalCreateTransport = nodemailer.createTransport;
	nodemailer.createTransport = () => ({
		sendMail: async (options) => {
			capturedOptions = options;
			return { messageId: "smtp-msg-001" };
		},
	});

	try {
		const rawToken = "rawToken_secret_xyz123";
		const res = await sendPasswordResetEmail("smtp.user@test.local", rawToken, "Aparna Roy");

		assert.strictEqual(res.status, "smtp_delivered");
		assert.strictEqual(res.id, "smtp-msg-001");
		assert.strictEqual(capturedOptions.to, "smtp.user@test.local");
		assert.strictEqual(capturedOptions.subject, "Password Reset Request - Monthly Billing System");
		assert.match(capturedOptions.html, /Hello Aparna Roy/i);
		assert.match(capturedOptions.html, /1 hour/i);
		assert.match(capturedOptions.html, /http:\/\/localhost:5173\/reset-password#token=rawToken_secret_xyz123/);
		assert.doesNotMatch(capturedOptions.html, /\?token=/);
	} finally {
		nodemailer.createTransport = originalCreateTransport;
	}
});

test("EMAIL-SMTP-2: SMTP timeout and delivery failure handling", async () => {
	process.env.EMAIL_PROVIDER = "smtp";
	process.env.SMTP_HOST = "smtp.mockrelay.local";

	const originalCreateTransport = nodemailer.createTransport;
	nodemailer.createTransport = () => ({
		sendMail: async () => {
			const err = new Error("Connection timed out after 10000ms");
			err.code = "ETIMEDOUT";
			throw err;
		},
	});

	try {
		await assert.rejects(
			async () => sendPasswordResetEmail("smtp.user@test.local", "tok999", "Worker"),
			{ message: /Unable to deliver password reset email/i },
		);
	} finally {
		nodemailer.createTransport = originalCreateTransport;
	}
});

// ============================================================================
// 4. RESEND PROVIDER INTEGRATION & ERROR HANDLING
// ============================================================================

test("EMAIL-RESEND-1: Resend provider delivery and API rejection handling", async () => {
	process.env.EMAIL_PROVIDER = "resend";
	process.env.RESEND_API_KEY = "re_test_dummy_key_123";

	const dummyResend = new Resend("re_test_dummy_key_123");
	const emailsProto = Object.getPrototypeOf(dummyResend.emails);
	const originalSend = emailsProto.send;

	try {
		// 1. Success case
		let capturedPayload = null;
		emailsProto.send = async (payload) => {
			capturedPayload = payload;
			return { data: { id: "resend-id-789" }, error: null };
		};

		const result = await sendPasswordResetEmail("resend.user@test.local", "tokenResend123", "Worker");
		assert.strictEqual(result.id, "resend-id-789");
		assert.deepStrictEqual(capturedPayload.to, ["resend.user@test.local"]);
		assert.match(capturedPayload.html, /1 hour/i);
		assert.match(capturedPayload.html, /token=tokenResend123/);

		const expectedGenericError =
			"Unable to deliver password reset email. Please verify email provider settings or try again later.";

		// 2. API Error case
		emailsProto.send = async () => {
			return {
				data: null,
				error: {
					message:
						"Daily quota exceeded for http://localhost:5173/reset-password#token=tokenResend123",
				},
			};
		};

		await assert.rejects(
			async () => sendPasswordResetEmail("resend.user@test.local", "tokenResend123", "Worker"),
			(err) => {
				assert.strictEqual(err.message, expectedGenericError);
				assert.ok(!/Daily quota exceeded/i.test(err.message));
				assert.ok(!err.message.includes("tokenResend123"));
				assert.ok(!err.message.includes("reset-password#token="));
				return true;
			},
		);

		// 3. Network thrown error case
		emailsProto.send = async () => {
			throw new Error(
				"Network connection dropped while sending http://localhost:5173/reset-password#token=tokenResend123",
			);
		};

		await assert.rejects(
			async () => sendPasswordResetEmail("resend.user@test.local", "tokenResend123", "Worker"),
			(err) => {
				assert.strictEqual(err.message, expectedGenericError);
				assert.ok(!/Network connection dropped/i.test(err.message));
				assert.ok(!err.message.includes("tokenResend123"));
				assert.ok(!err.message.includes("reset-password#token="));
				return true;
			},
		);
	} finally {
		emailsProto.send = originalSend;
	}
});

// ============================================================================
// 5. SENSITIVE DATA REDACTION IN LOGS
// ============================================================================

test("EMAIL-LOG-REDACTION: Console errors redact raw token and reset URL", async () => {
	process.env.EMAIL_PROVIDER = "smtp";
	const rawToken = "CRITICAL_SECRET_TOKEN_987654321";
	const expectedUrl = `http://localhost:5173/reset-password#token=${rawToken}`;

	const loggedErrors = [];
	const originalConsoleError = console.error;
	console.error = (...args) => {
		loggedErrors.push(args.map(String).join(" "));
	};

	const originalCreateTransport = nodemailer.createTransport;
	nodemailer.createTransport = () => ({
		sendMail: async () => {
			// Simulate a transport failure that leaks the request url/token in its error message
			throw new Error(`Failed to POST to ${expectedUrl} with token ${rawToken}`);
		},
	});

	try {
		await assert.rejects(
			async () => sendPasswordResetEmail("leak.test@test.local", rawToken, "Worker"),
		);

		assert.ok(loggedErrors.length > 0, "Expected at least one logged error");
		for (const log of loggedErrors) {
			assert.strictEqual(log.includes(rawToken), false, "Raw token must be redacted from console.error");
			assert.strictEqual(log.includes(expectedUrl), false, "Complete reset URL must be redacted from console.error");
			assert.ok(log.includes("[REDACTED]"), "Redacted placeholder must be present");
		}
	} finally {
		console.error = originalConsoleError;
		nodemailer.createTransport = originalCreateTransport;
	}
});

// ============================================================================
// 6. RATE LIMITER: passwordResetConfirmLimiter
// ============================================================================

test("RATE-LIMIT-1: passwordResetConfirmLimiter enforces default 5 attempts per window", async () => {
	const app = express();
	app.use(express.json());

	let hits = 0;
	app.post("/api/users/reset-password/confirm", passwordResetConfirmLimiter, (req, res) => {
		hits++;
		res.status(200).json({ status: "ok", count: hits });
	});

	await withTestServer(app, async (baseUrl) => {
		// Attempts 1 through 5 must succeed
		for (let i = 1; i <= 5; i++) {
			const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ token: "test", newPassword: "pass", confirmPassword: "pass" }),
			});
			assert.strictEqual(res.status, 200, `Attempt ${i} should succeed`);
			const body = await res.json();
			assert.strictEqual(body.status, "ok");
		}

		// Attempt 6 must be blocked with HTTP 429
		const blockedRes = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ token: "test", newPassword: "pass", confirmPassword: "pass" }),
		});

		assert.strictEqual(blockedRes.status, 429);
		const blockedBody = await blockedRes.json();
		assert.strictEqual(blockedBody.status, "error");
		assert.strictEqual(
			blockedBody.message,
			"Too many password reset attempts. Please try again after 15 minutes.",
		);
	});
});

test("RATE-LIMIT-2: Configurable max via RATE_LIMIT_PASSWORD_RESET_CONFIRM_MAX", () => {
	const { execFileSync } = require("node:child_process");
	const path = require("node:path");
	const script = `
		const express = require('express');
		process.env.RATE_LIMIT_PASSWORD_RESET_CONFIRM_MAX = '2';
		const { passwordResetConfirmLimiter } = require('./src/middleware/rate-limit.middleware');
		const app = express();
		app.use(express.json());
		app.post('/test', passwordResetConfirmLimiter, (req, res) => res.json({ ok: true }));
		const server = app.listen(0, async () => {
			const port = server.address().port;
			const url = 'http://127.0.0.1:' + port + '/test';
			const r1 = await fetch(url, { method: 'POST' });
			const r2 = await fetch(url, { method: 'POST' });
			const r3 = await fetch(url, { method: 'POST' });
			server.close(() => {
				console.log(JSON.stringify({ s1: r1.status, s2: r2.status, s3: r3.status }));
			});
		});
	`;

	const output = execFileSync(process.execPath, ["-e", script], {
		cwd: path.resolve(__dirname, ".."),
		encoding: "utf8",
	});
	const results = JSON.parse(output.trim().split("\n").pop());
	assert.strictEqual(results.s1, 200);
	assert.strictEqual(results.s2, 200);
	assert.strictEqual(results.s3, 429);
});
