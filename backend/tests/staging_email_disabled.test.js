"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { validateStartupConfig } = require("../src/utils/startupConfig");
const { sendVerificationOtp, sendPasswordResetEmail } = require("../src/services/email.service");

function baseProdEnv(overrides = {}) {
	return {
		NODE_ENV: "production",
		JWT_SECRET: "staging_test_secret_with_sufficient_entropy_123456",
		DATABASE_URL: "postgresql://user:pass@localhost:5432/staging_db?sslmode=require",
		CORS_ORIGIN: "https://staging.example.com",
		APP_URL: "https://staging.example.com",
		...overrides,
	};
}

test("valid staging configuration allows startup with EMAIL_PROVIDER=disabled", () => {
	assert.doesNotThrow(() =>
		validateStartupConfig(
			baseProdEnv({
				APP_ENV: "staging",
				EMAIL_PROVIDER: "disabled",
				ALLOW_DISABLED_EMAIL_IN_STAGING: "true",
			}),
		),
	);
});

test("rejects EMAIL_PROVIDER=disabled when APP_ENV is missing", () => {
	assert.throws(
		() =>
			validateStartupConfig(
				baseProdEnv({
					EMAIL_PROVIDER: "disabled",
					ALLOW_DISABLED_EMAIL_IN_STAGING: "true",
				}),
			),
		(err) => err.code === "DISABLED_EMAIL_FORBIDDEN",
	);
});

test("rejects EMAIL_PROVIDER=disabled when APP_ENV=production", () => {
	assert.throws(
		() =>
			validateStartupConfig(
				baseProdEnv({
					APP_ENV: "production",
					EMAIL_PROVIDER: "disabled",
					ALLOW_DISABLED_EMAIL_IN_STAGING: "true",
				}),
			),
		(err) => err.code === "DISABLED_EMAIL_FORBIDDEN",
	);
});

test("rejects EMAIL_PROVIDER=disabled when ALLOW_DISABLED_EMAIL_IN_STAGING is missing", () => {
	assert.throws(
		() =>
			validateStartupConfig(
				baseProdEnv({
					APP_ENV: "staging",
					EMAIL_PROVIDER: "disabled",
				}),
			),
		(err) => err.code === "DISABLED_EMAIL_FORBIDDEN",
	);
});

test("actual production still rejects EMAIL_PROVIDER=mock even in staging", () => {
	assert.throws(
		() =>
			validateStartupConfig(
				baseProdEnv({
					APP_ENV: "staging",
					EMAIL_PROVIDER: "mock",
					ALLOW_DISABLED_EMAIL_IN_STAGING: "true",
				}),
			),
		(err) => err.code === "MOCK_EMAIL_FORBIDDEN",
	);
});

test("disabled email delivery throws EMAIL_DELIVERY_DISABLED and never falsely reports success", async () => {
	const origProvider = process.env.EMAIL_PROVIDER;
	process.env.EMAIL_PROVIDER = "disabled";
	try {
		await assert.rejects(
			() => sendVerificationOtp("user@example.com", "123456"),
			(err) => err.code === "EMAIL_DELIVERY_DISABLED",
		);
		await assert.rejects(
			() => sendPasswordResetEmail("user@example.com", "reset-token-123", "Test User"),
			(err) => err.code === "EMAIL_DELIVERY_DISABLED",
		);
	} finally {
		if (origProvider === undefined) {
			delete process.env.EMAIL_PROVIDER;
		} else {
			process.env.EMAIL_PROVIDER = origProvider;
		}
	}
});
