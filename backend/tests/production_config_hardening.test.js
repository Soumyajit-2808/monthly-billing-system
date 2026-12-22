"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const {
	resolveCorsOrigins,
	resolveTrustProxy,
	validateJwtSecret,
	validateAppUrl,
	resolveEmailProvider,
	validateEmailConfig,
	validateStartupConfig,
} = require("../src/utils/startupConfig");
const appModule = require("../src/app");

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

test("8G-10B - 1. Production CORS origins normalize trailing slashes/default ports and reject malformed, HTTP, and loopback origins", () => {
	const prodOrigins = resolveCorsOrigins({
		NODE_ENV: "production",
		CORS_ORIGIN: "https://billing.example.org/, https://admin.example.org:443/, https://portal.example.org:8443/, https://billing.example.org",
	});
	assert.deepStrictEqual(prodOrigins, [
		"https://billing.example.org",
		"https://admin.example.org",
		"https://portal.example.org:8443",
	]);

	const prodNoEnv = resolveCorsOrigins({ NODE_ENV: "production" });
	assert.deepStrictEqual(prodNoEnv, []);

	assert.throws(
		() => resolveCorsOrigins({ NODE_ENV: "production", CORS_ORIGIN: "not-a-valid-origin" }),
		(err) => err.code === "MALFORMED_CORS_ORIGIN",
	);

	assert.throws(
		() => resolveCorsOrigins({ NODE_ENV: "production", CORS_ORIGIN: "http://billing.example.org" }),
		(err) => err.code === "INSECURE_CORS_ORIGIN",
	);

	const loopbackCandidates = [
		"https://localhost",
		"https://localhost:5173",
		"https://sub.localhost",
		"https://127.0.0.1",
		"https://127.0.0.2:8443",
		"https://[::1]",
		"https://[::ffff:127.0.0.1]",
		"https://[::ffff:7f00:1]",
		"https://0.0.0.0",
	];
	for (const badOrigin of loopbackCandidates) {
		assert.throws(
			() => resolveCorsOrigins({ NODE_ENV: "production", CORS_ORIGIN: badOrigin }),
			(err) => err.code === "LOOPBACK_CORS_ORIGIN",
			`Expected LOOPBACK_CORS_ORIGIN for ${badOrigin}`,
		);
	}
});

test("8G-10B - 2. Development CORS origins preserve local development defaults", () => {
	const devOrigins = resolveCorsOrigins({
		NODE_ENV: "development",
		CORS_ORIGIN: "https://preview.example.org",
	});
	assert.ok(devOrigins.includes("http://localhost:5173"));
	assert.ok(devOrigins.includes("http://127.0.0.1:5173"));
	assert.ok(devOrigins.includes("http://localhost:3000"));
	assert.ok(devOrigins.includes("https://preview.example.org"));
});

test("8G-10B - 3. Production Express app normalizes trailing slash CORS_ORIGIN, blocks localhost CORS, and excludes dev origins from CSP connectSrc", async () => {
	const prodApp = appModule.createApp({
		NODE_ENV: "production",
		CORS_ORIGIN: "https://billing.example.org/",
	});
	const { server, baseUrl } = await startEphemeralApp(prodApp);
	try {
		const blockedRes = await fetch(`${baseUrl}/`, {
			headers: { Origin: "http://localhost:5173" },
		});
		assert.strictEqual(blockedRes.status, 403);
		const blockedBody = await blockedRes.json();
		assert.match(blockedBody.message, /not allowed by CORS/);

		const allowedRes = await fetch(`${baseUrl}/`, {
			headers: { Origin: "https://billing.example.org" },
		});
		assert.strictEqual(allowedRes.status, 200);
		assert.strictEqual(allowedRes.headers.get("access-control-allow-origin"), "https://billing.example.org");

		const csp = allowedRes.headers.get("content-security-policy") || "";
		assert.match(csp, /connect-src 'self' https:\/\/billing\.example\.org/);
		assert.doesNotMatch(csp, /localhost|127\.0\.0\.1/);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

test("8G-10B - 4. Development Express app permits localhost:5173 CORS and CSP connectSrc", async () => {
	const devApp = appModule.createApp({ NODE_ENV: "development" });
	const { server, baseUrl } = await startEphemeralApp(devApp);
	try {
		const res = await fetch(`${baseUrl}/`, {
			headers: { Origin: "http://localhost:5173" },
		});
		assert.strictEqual(res.status, 200);
		assert.strictEqual(res.headers.get("access-control-allow-origin"), "http://localhost:5173");
		const csp = res.headers.get("content-security-policy") || "";
		assert.match(csp, /http:\/\/localhost:5173/);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

test("8G-10B - 5. Production JWT_SECRET validation rejects missing, whitespace, short, repeated-char, and long placeholders without leaking secret", () => {
	const strongHex = "a9f4c8e21b7d3056f8e9a1c2d3e4f5061728394a5b6c7d8e9f00112233445566";
	const strongBase64 = "K8vP2mQx9ZrT4wNy7BcF1hJd6LgS3uMa5XpE0qWtVzY=";

	assert.strictEqual(validateJwtSecret({ NODE_ENV: "production", JWT_SECRET: strongHex }), true);
	assert.strictEqual(validateJwtSecret({ NODE_ENV: "production", JWT_SECRET: strongBase64 }), true);

	assert.throws(
		() => validateJwtSecret({ NODE_ENV: "production" }),
		(err) => err.code === "MISSING_JWT_SECRET",
	);
	assert.throws(
		() => validateJwtSecret({ NODE_ENV: "production", JWT_SECRET: "   " }),
		(err) => err.code === "MISSING_JWT_SECRET",
	);

	const badSecrets = [
		` ${strongHex}`,
		`${strongHex} `,
		"too_short_secret_12345",
		"unit-test-secret",
		"0".repeat(64),
		"a".repeat(32),
		"ab".repeat(20),
		"your_secure_jwt_secret_placeholder",
		"replace_with_a_real_secret_key_12345",
	];
	for (const bad of badSecrets) {
		assert.throws(
			() => validateJwtSecret({ NODE_ENV: "production", JWT_SECRET: bad }),
			(err) => err.code === "WEAK_JWT_SECRET" && !err.message.includes(bad),
			"Expected WEAK_JWT_SECRET without secret disclosure",
		);
	}
});

test("8G-10B - 6. Production APP_URL and FRONTEND_URL are validated independently, enforce HTTPS, and apply APP_URL precedence", () => {
	const strongSecret = "a9f4c8e21b7d3056f8e9a1c2d3e4f5061728394a5b6c7d8e9f00112233445566";

	assert.throws(
		() => validateAppUrl({ NODE_ENV: "production" }),
		(err) => err.code === "MISCONFIGURED_APP_URL",
	);
	assert.throws(
		() => validateAppUrl({ NODE_ENV: "production", APP_URL: "not-a-url" }),
		(err) => err.code === "MALFORMED_APP_URL",
	);
	assert.throws(
		() => validateAppUrl({ NODE_ENV: "production", FRONTEND_URL: "http://billing.example.org" }),
		(err) => err.code === "INSECURE_APP_URL",
	);

	// Valid APP_URL must NOT mask malformed or insecure FRONTEND_URL
	assert.throws(
		() => validateAppUrl({
			NODE_ENV: "production",
			APP_URL: "https://app.example.org",
			FRONTEND_URL: "not-a-valid-url",
		}),
		(err) => err.code === "MALFORMED_APP_URL",
	);
	assert.throws(
		() => validateAppUrl({
			NODE_ENV: "production",
			APP_URL: "https://app.example.org",
			FRONTEND_URL: "http://frontend.example.org",
		}),
		(err) => err.code === "INSECURE_APP_URL",
	);
	assert.throws(
		() => validateAppUrl({
			NODE_ENV: "production",
			APP_URL: "http://app.example.org",
			FRONTEND_URL: "https://frontend.example.org",
		}),
		(err) => err.code === "INSECURE_APP_URL",
	);

	// Single FRONTEND_URL or single APP_URL
	assert.strictEqual(
		validateAppUrl({ NODE_ENV: "production", FRONTEND_URL: "https://frontend.example.org/" }),
		"https://frontend.example.org",
	);
	assert.strictEqual(
		validateAppUrl({ NODE_ENV: "production", APP_URL: "https://app.example.org:443/" }),
		"https://app.example.org",
	);

	// Both valid -> APP_URL takes precedence
	const valid = validateStartupConfig({
		NODE_ENV: "production",
		JWT_SECRET: strongSecret,
		APP_URL: "https://app.example.org/",
		FRONTEND_URL: "https://frontend.example.org/",
		CORS_ORIGIN: "https://frontend.example.org/",
		EMAIL_PROVIDER: "resend",
		RESEND_API_KEY: "re_test_key_placeholder",
		EMAIL_FROM: "ICDS Monthly Billing <noreply@example.org>",
	});
	assert.strictEqual(valid.isProduction, true);
	assert.strictEqual(valid.appBaseUrl, "https://app.example.org");
	assert.deepStrictEqual(valid.allowedOrigins, ["https://frontend.example.org"]);
	assert.strictEqual(valid.emailProvider, "resend");

	// Non-production keeps safe development defaults
	const dev = validateStartupConfig({ NODE_ENV: "development" });
	assert.strictEqual(dev.isProduction, false);
	assert.strictEqual(dev.appBaseUrl, "http://localhost:5173");
	assert.ok(dev.allowedOrigins.includes("http://localhost:5173"));
});

test("8G-10B - 7. Production CORS_ORIGIN rejects credentials, non-root paths, query strings, and fragments without leaking values", () => {
	const rejectedOrigins = [
		"https://alice:supersecretpass@billing.example.org",
		"https://alice@billing.example.org",
		"https://billing.example.org/app",
		"https://billing.example.org/api/v1/",
		"https://billing.example.org?token=secret",
		"https://billing.example.org/?",
		"https://billing.example.org#fragment",
		"https://billing.example.org/#",
	];

	for (const badOrigin of rejectedOrigins) {
		assert.throws(
			() => resolveCorsOrigins({ NODE_ENV: "production", CORS_ORIGIN: badOrigin }),
			(err) => err.code === "MALFORMED_CORS_ORIGIN" && !err.message.includes("supersecretpass") && !err.message.includes(badOrigin),
			`Expected MALFORMED_CORS_ORIGIN without value disclosure for ${badOrigin}`,
		);
	}
});

test("8G-10C - 8. Production email configuration validation enforces real provider, custom-domain sender, and required credentials without secret exposure", () => {
	// Production forbids mock provider explicitly
	assert.throws(
		() => validateEmailConfig({ NODE_ENV: "production", EMAIL_PROVIDER: "mock" }),
		(err) => err.code === "MOCK_EMAIL_FORBIDDEN",
	);

	// Production rejects unsupported providers
	assert.throws(
		() => validateEmailConfig({ NODE_ENV: "production", EMAIL_PROVIDER: "sendgrid" }),
		(err) => err.code === "UNSUPPORTED_EMAIL_PROVIDER" && !err.message.includes("sendgrid"),
	);

	// Production requires explicit EMAIL_FROM
	assert.throws(
		() =>
			validateEmailConfig({
				NODE_ENV: "production",
				EMAIL_PROVIDER: "resend",
				RESEND_API_KEY: "re_secret_leak_check",
			}),
		(err) => err.code === "MISSING_EMAIL_FROM" && !err.message.includes("re_secret_leak_check"),
	);

	// Production rejects malformed EMAIL_FROM
	for (const malformedFrom of ["not-an-email", "ICDS <bad-sender>", "user@", "@example.org"]) {
		assert.throws(
			() =>
				validateEmailConfig({
					NODE_ENV: "production",
					EMAIL_PROVIDER: "resend",
					RESEND_API_KEY: "re_secret_leak_check",
					EMAIL_FROM: malformedFrom,
				}),
			(err) =>
				err.code === "INVALID_EMAIL_FROM" &&
				!err.message.includes(malformedFrom) &&
				!err.message.includes("re_secret_leak_check"),
		);
	}

	// Production rejects Resend sandbox domain (@resend.dev and *.resend.dev)
	for (const sandboxFrom of [
		"notifications@resend.dev",
		"ICDS Monthly Billing <onboarding@resend.dev>",
		"noreply@mail.resend.dev",
	]) {
		assert.throws(
			() =>
				validateEmailConfig({
					NODE_ENV: "production",
					EMAIL_PROVIDER: "resend",
					RESEND_API_KEY: "re_secret_leak_check",
					EMAIL_FROM: sandboxFrom,
				}),
			(err) =>
				err.code === "SANDBOX_EMAIL_FROM_FORBIDDEN" &&
				!err.message.includes("onboarding@resend.dev") &&
				!err.message.includes("notifications@resend.dev") &&
				!err.message.includes("re_secret_leak_check"),
		);
	}

	// Production Resend requires RESEND_API_KEY
	assert.throws(
		() =>
			validateEmailConfig({
				NODE_ENV: "production",
				EMAIL_PROVIDER: "resend",
				EMAIL_FROM: "ICDS Monthly Billing <noreply@example.org>",
			}),
		(err) => err.code === "MISSING_RESEND_API_KEY" && !err.message.includes("noreply@example.org"),
	);

	// Production SMTP requires SMTP_HOST, SMTP_USER, SMTP_PASS and valid SMTP_PORT
	assert.throws(
		() =>
			validateEmailConfig({
				NODE_ENV: "production",
				EMAIL_PROVIDER: "smtp",
				EMAIL_FROM: "noreply@example.org",
				SMTP_HOST: "smtp.example.org",
				SMTP_USER: "mailer",
			}),
		(err) => err.code === "MISSING_SMTP_CONFIG" && !err.message.includes("smtp.example.org"),
	);

	for (const badPort of ["0", "65536", "abc", "-1"]) {
		assert.throws(
			() =>
				validateEmailConfig({
					NODE_ENV: "production",
					EMAIL_PROVIDER: "smtp",
					EMAIL_FROM: "noreply@example.org",
					SMTP_HOST: "smtp.example.org",
					SMTP_USER: "mailer",
					SMTP_PASS: "smtp_pass_leak_check",
					SMTP_PORT: badPort,
				}),
			(err) =>
				err.code === "INVALID_SMTP_PORT" &&
				!err.message.includes("smtp_pass_leak_check") &&
				!err.message.includes(badPort),
		);
	}

	// Valid production Resend and SMTP configurations pass
	const resendValid = validateEmailConfig({
		NODE_ENV: "production",
		RESEND_API_KEY: "re_secret_valid",
		EMAIL_FROM: "ICDS Monthly Billing <noreply@example.org>",
	});
	assert.strictEqual(resendValid.provider, "resend");

	const smtpValid = validateEmailConfig({
		NODE_ENV: "production",
		EMAIL_PROVIDER: "smtp",
		EMAIL_FROM: "noreply@example.org",
		SMTP_HOST: "smtp.example.org",
		SMTP_PORT: "587",
		SMTP_USER: "mailer",
		SMTP_PASS: "smtp_pass_valid",
	});
	assert.strictEqual(smtpValid.provider, "smtp");

	// Non-production preserves mock fallback and allows dev without real credentials
	assert.strictEqual(resolveEmailProvider({ NODE_ENV: "development" }), "mock");
	assert.strictEqual(resolveEmailProvider({ NODE_ENV: "test" }), "mock");
	const devEmail = validateEmailConfig({ NODE_ENV: "development" });
	assert.strictEqual(devEmail.provider, "mock");
});

test("M1 - TRUST_PROXY: resolveTrustProxy parses booleans, hop counts, safe default false, and rejects invalid values", () => {
	assert.strictEqual(resolveTrustProxy({}), false);
	assert.strictEqual(resolveTrustProxy({ TRUST_PROXY: "" }), false);
	assert.strictEqual(resolveTrustProxy({ TRUST_PROXY: "   " }), false);
	assert.strictEqual(resolveTrustProxy({ TRUST_PROXY: "false" }), false);
	assert.strictEqual(resolveTrustProxy({ TRUST_PROXY: "FALSE" }), false);
	assert.strictEqual(resolveTrustProxy({ TRUST_PROXY: false }), false);
	assert.strictEqual(resolveTrustProxy({ TRUST_PROXY: "true" }), true);
	assert.strictEqual(resolveTrustProxy({ TRUST_PROXY: true }), true);
	assert.strictEqual(resolveTrustProxy({ TRUST_PROXY: "0" }), 0);
	assert.strictEqual(resolveTrustProxy({ TRUST_PROXY: "1" }), 1);
	assert.strictEqual(resolveTrustProxy({ TRUST_PROXY: "2" }), 2);
	assert.strictEqual(resolveTrustProxy({ TRUST_PROXY: 1 }), 1);

	for (const badValue of ["-1", "1.5", "abc", "1 hop", {}]) {
		assert.throws(
			() => resolveTrustProxy({ TRUST_PROXY: badValue }),
			(err) => err.code === "INVALID_TRUST_PROXY",
			`Expected INVALID_TRUST_PROXY for ${String(badValue)}`,
		);
	}
});

test("M1 - TRUST_PROXY: createApp applies configured trust proxy setting and defaults to false", () => {
	const defaultApp = appModule.createApp({ NODE_ENV: "development" });
	assert.strictEqual(defaultApp.get("trust proxy"), false);

	const singleHopApp = appModule.createApp({ NODE_ENV: "development", TRUST_PROXY: "1" });
	assert.strictEqual(singleHopApp.get("trust proxy"), 1);

	const disabledApp = appModule.createApp({ NODE_ENV: "development", TRUST_PROXY: "false" });
	assert.strictEqual(disabledApp.get("trust proxy"), false);
});
