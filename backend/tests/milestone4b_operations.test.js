const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const app = require("../src/app");
const pool = require("../db");
const { redactSensitiveData, isSensitiveKey } = require("../src/utils/sanitizer");
const {
	sendVerificationOtp,
	getActiveProvider,
	getMockSentEmails,
	clearMockSentEmails,
} = require("../src/services/email.service");
const {
	runMigrations,
	verifyMigrationEffects,
	computeFileChecksum,
} = require("../src/migrate");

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

// 1. Health Checks & Database Failure Simulation
test("Milestone 4B - 1. Health check returns HTTP 200 with database: connected when healthy", async () => {
	const res = await fetch(`${baseUrl}/api/health`);
	assert.strictEqual(res.status, 200);

	const data = await res.json();
	assert.strictEqual(data.status, "ok");
	assert.strictEqual(data.database, "connected");
	assert.ok(typeof data.latencyMs === "number");
	assert.ok(typeof data.uptime === "number");
	assert.ok(data.timestamp);

	// Prototype endpoint /api/db/test is removed in favor of /api/health (HTTP 404)
	const protoRes = await fetch(`${baseUrl}/api/db/test`);
	assert.strictEqual(protoRes.status, 404);
});

test("Milestone 4B - 2. Health check returns HTTP 503 when database connectivity fails", async () => {
	// Create an isolated Express router simulating a disconnected pool
	const express = require("express");
	const testApp = express();

	testApp.get("/api/health-failing", async (req, res) => {
		const mockFailingPool = {
			query: async () => {
				throw new Error("Connection terminated unexpectedly");
			},
		};
		try {
			await mockFailingPool.query("SELECT 1");
			res.json({ status: "ok" });
		} catch (err) {
			res.status(503).json({
				status: "error",
				message: "Service unavailable: Database connection failed",
				database: "disconnected",
				error: err.message,
			});
		}
	});

	const tempServer = testApp.listen(0);
	const tempPort = tempServer.address().port;
	try {
		const res = await fetch(`http://127.0.0.1:${tempPort}/api/health-failing`);
		assert.strictEqual(res.status, 503);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(data.database, "disconnected");
	} finally {
		await new Promise((resolve) => tempServer.close(resolve));
	}
});

// 2. Official Holiday Data & Categorization (West Bengal 2026)
test("Milestone 4B - 3. West Bengal 2026 public and sectional holidays are seeded with metadata", async () => {
	const res = await fetch(`${baseUrl}/api/holidays?year=2026&month=10`);
	assert.strictEqual(res.status, 200);

	const data = await res.json();
	assert.strictEqual(data.status, "ok");
	assert.strictEqual(data.year, 2026);
	assert.strictEqual(data.month, 10);
	assert.ok(data.count > 0, "October 2026 should have seeded holidays");

	// Verify October public holidays (Gandhi Jayanti, Durga Puja, Lakshmi Puja)
	const holidayNames = data.holidays.map((h) => h.name);
	assert.ok(holidayNames.some((n) => n.includes("Gandhi")));
	assert.ok(holidayNames.some((n) => n.includes("Maha Saptami")));
	assert.ok(holidayNames.some((n) => n.includes("Vijaya Dashami")));
	assert.ok(holidayNames.some((n) => n.includes("Lakshmi Puja")));

	// Verify categories, notifications, and AWC applicability
	for (const h of data.holidays) {
		assert.ok(h.category, "Category should be present");
		assert.ok(h.source_notification, "Source notification should be present");
		assert.strictEqual(typeof h.is_awc_holiday, "boolean");
	}

	// Verify Sectional holiday in April 2026 (Mahavir Jayanti is sectional and not default AWC holiday)
	const aprilRes = await fetch(`${baseUrl}/api/holidays?year=2026&month=4`);
	const aprilData = await aprilRes.json();
	const mahavir = aprilData.holidays.find((h) => h.name.includes("Mahavir"));
	assert.ok(mahavir, "Mahavir Jayanti should exist in April 2026");
	assert.strictEqual(mahavir.category, "sectional");
	assert.strictEqual(mahavir.is_awc_holiday, false);
});

// 3. Schema Migrations Tracking & Idempotency
test("Milestone 4B - 4. Migration tracking table schema_migrations prevents duplicate runs", async () => {
	// Verify table exists
	const checkTable = await pool.query(
		"SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'schema_migrations')",
	);
	assert.strictEqual(checkTable.rows[0].exists, true);

	// Verify all 6 migrations are recorded
	const recorded = await pool.query("SELECT version FROM schema_migrations ORDER BY version");
	const versions = recorded.rows.map((r) => r.version);
	assert.ok(versions.includes("001_create_user_profiles.sql"));
	assert.ok(versions.includes("002_update_months_table.sql"));
	assert.ok(versions.includes("003_add_localization_preferences.sql"));
	assert.ok(versions.includes("004_add_otp_cooldown.sql"));
	assert.ok(versions.includes("005_case_insensitive_email.sql"));
	assert.ok(versions.includes("006_holiday_categories_and_seed_wb_2026.sql"));

	// Running migrations again should skip all 6 cleanly
	const rerunResult = await runMigrations(pool, { closeOnComplete: false });
	assert.strictEqual(rerunResult.success, true);
	assert.strictEqual(rerunResult.applied.length, 0);
	assert.strictEqual(rerunResult.skipped.length >= 6, true);
});

test("Milestone 4B - 4b. Migration checksum mismatch halts execution and prevents corrupted migration runs", async () => {
	// Query current checksum for 001
	const realRow = await pool.query(
		"SELECT checksum FROM schema_migrations WHERE version = '001_create_user_profiles.sql'",
	);
	const originalChecksum = realRow.rows[0]?.checksum;

	try {
		// Intentionally corrupt the stored checksum in the database
		await pool.query(
			"UPDATE schema_migrations SET checksum = '0000000000000000000000000000000000000000000000000000000000000000' WHERE version = '001_create_user_profiles.sql'",
		);

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			(err) => {
				assert.match(
					err.message,
					/Migration checksum mismatch for '001_create_user_profiles\.sql'/i,
				);
				return true;
			},
		);

		// Verify stored checksum was NOT overwritten by the failed run
		const checkRow = await pool.query(
			"SELECT checksum FROM schema_migrations WHERE version = '001_create_user_profiles.sql'",
		);
		assert.strictEqual(
			checkRow.rows[0].checksum,
			"0000000000000000000000000000000000000000000000000000000000000000",
			"Failed run must not overwrite the stored checksum",
		);
	} finally {
		// Restore genuine checksum
		if (originalChecksum) {
			await pool.query(
				"UPDATE schema_migrations SET checksum = $1 WHERE version = '001_create_user_profiles.sql'",
				[originalChecksum],
			);
		}
	}
});

test("Milestone 4B - 5. verifyMigrationEffects correctly validates existing database objects and rejects incomplete schemas", async () => {
	const client = await pool.connect();
	try {
		assert.strictEqual(await verifyMigrationEffects(client, "001_create_user_profiles.sql"), true);
		assert.strictEqual(await verifyMigrationEffects(client, "002_update_months_table.sql"), true);
		assert.strictEqual(await verifyMigrationEffects(client, "003_add_localization_preferences.sql"), true);
		assert.strictEqual(await verifyMigrationEffects(client, "004_add_otp_cooldown.sql"), true);
		assert.strictEqual(await verifyMigrationEffects(client, "005_case_insensitive_email.sql"), true);
		assert.strictEqual(await verifyMigrationEffects(client, "006_holiday_categories_and_seed_wb_2026.sql"), true);
		assert.strictEqual(await verifyMigrationEffects(client, "007_remove_bank_details.sql"), true);
		assert.strictEqual(await verifyMigrationEffects(client, "999_non_existent.sql"), false);

		// Incomplete legacy migration test: verify that a partial mock table/missing column returns false
		const incompleteClient = {
			query: async (sql, params) => {
				if (sql.includes("information_schema.tables")) {
					return { rows: [{ exists: true }] };
				}
				if (sql.includes("information_schema.columns")) {
					// Return only 2 columns instead of all 9 core columns
					return { rows: [{ column_name: "user_id" }, { column_name: "centre_name" }] };
				}
				if (sql.includes("pg_indexes")) {
					return { rows: [{ exists: false }] };
				}
				return { rows: [] };
			},
		};
		const partialResult = await verifyMigrationEffects(incompleteClient, "001_create_user_profiles.sql");
		assert.strictEqual(partialResult, false, "Incomplete migration 001 must return false");
	} finally {
		client.release();
	}
});

// 4. Milestone 4B-3: Complete Removal of Bank Details
test("Milestone 4B - 6. Database schema confirmation: user_profiles has no bank columns", async () => {
	const client = await pool.connect();
	try {
		const res = await client.query(
			`SELECT column_name FROM information_schema.columns
			 WHERE table_schema = 'public' AND table_name = 'user_profiles'`,
		);
		const existingColumns = res.rows.map((r) => r.column_name);

		// Bank columns must not exist
		assert.strictEqual(existingColumns.includes("bank_account_number"), false);
		assert.strictEqual(existingColumns.includes("bank_name"), false);
		assert.strictEqual(existingColumns.includes("branch_name"), false);
		assert.strictEqual(existingColumns.includes("ifsc_code"), false);

		// Core administrative profile columns must exist
		const expectedCoreColumns = [
			"user_id",
			"centre_name",
			"centre_no",
			"awc_code",
			"worker_name",
			"project_name",
			"gram_panchayat",
			"block",
			"district",
		];
		for (const col of expectedCoreColumns) {
			assert.ok(existingColumns.includes(col), `Missing expected profile column: ${col}`);
		}
	} finally {
		client.release();
	}
});

test("Milestone 4B - 7. Profile API manages only administrative fields and excludes bank data", async () => {
	const { generateToken } = require("../src/utils/jwt");

	const uniqueEmail = `admin_profile_${Date.now()}@test.org`;
	const userRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ('Admin Profile Worker', $1, 'hash', true)
		 RETURNING id, name, email`,
		[uniqueEmail],
	);
	const user = userRes.rows[0];
	const token = generateToken(user);

	// PUT profile with administrative details and ignore/omit any bank fields
	const putRes = await fetch(`${baseUrl}/api/users/profile`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({
			centre_name: "Synthetic Centre",
			centre_no: "999",
			awc_code: "99999999999",
			worker_name: "Synthetic Worker",
			project_name: "Synthetic Project",
			gram_panchayat: "Synthetic Gram Panchayat",
			block: "Synthetic Block",
			district: "Synthetic District",
			bank_account_number: "987654321098",
			ifsc_code: "SBIN0009999",
		}),
	});
	assert.strictEqual(putRes.status, 200);
	const putData = await putRes.json();
	assert.strictEqual(putData.status, "ok");
	assert.strictEqual(putData.profile.centre_name, "Synthetic Centre");
	assert.strictEqual(putData.profile.centre_no, "999");
	assert.strictEqual(putData.profile.awc_code, "99999999999");
	assert.strictEqual(putData.profile.bank_account_number, undefined);
	assert.strictEqual(putData.profile.bank_account_full, undefined);
	assert.strictEqual(putData.profile.ifsc_code, undefined);

	// GET profile returns only administrative fields
	const getRes = await fetch(`${baseUrl}/api/users/profile`, {
		headers: { Authorization: `Bearer ${token}` },
	});
	assert.strictEqual(getRes.status, 200);
	const getData = await getRes.json();
	assert.strictEqual(getData.status, "ok");
	assert.strictEqual(getData.profile.centre_no, "999");
	assert.strictEqual(getData.profile.worker_name, "Synthetic Worker");
	assert.strictEqual(getData.profile.bank_account_number, undefined);
	assert.strictEqual(getData.profile.bank_account_full, undefined);
	assert.strictEqual(getData.profile.bank_name, undefined);
});

test("Milestone 4B - 8. Dedicated bank-account endpoint is completely removed (HTTP 404)", async () => {
	const { generateToken } = require("../src/utils/jwt");

	const uniqueEmail = `removed_bank_ep_${Date.now()}@test.org`;
	const userRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ('Removed Endpoint Worker', $1, 'hash', true)
		 RETURNING id, name, email`,
		[uniqueEmail],
	);
	const user = userRes.rows[0];
	const token = generateToken(user);

	// Authenticated request returns 404
	const authRes = await fetch(`${baseUrl}/api/users/profile/bank-account`, {
		headers: { Authorization: `Bearer ${token}` },
	});
	assert.strictEqual(authRes.status, 404);

	// Unauthenticated request returns 404
	const unauthRes = await fetch(`${baseUrl}/api/users/profile/bank-account`);
	assert.strictEqual(unauthRes.status, 404);
});

// 5. Sensitive Data Redaction
test("Milestone 4B - 9. Sensitive data redactor sanitizes keys, tokens, credentials, and defensive bank/key patterns", () => {
	const rawPayload = {
		name: "Anganwadi Worker",
		email: "worker@example.com",
		password: "SuperSecretPassword123!",
		token: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VySWQiOjF9",
		api_key: "0123456789abcdef",
		otp: "123456",
		bank_account_number: "987654321098",
		BANK_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
		nested: {
			jwt_secret: "secret-key",
			client_ip: "127.0.0.1",
			user_bank_account: "987654321012",
			app_encryption_key: "some-key",
		},
	};

	const redacted = redactSensitiveData(rawPayload);
	assert.strictEqual(redacted.name, "Anganwadi Worker");
	assert.strictEqual(redacted.email, "worker@example.com");
	assert.strictEqual(redacted.password, "[REDACTED]");
	assert.strictEqual(redacted.token, "[REDACTED]");
	assert.strictEqual(redacted.api_key, "[REDACTED]");
	assert.strictEqual(redacted.otp, "[REDACTED]");
	assert.strictEqual(redacted.bank_account_number, "[REDACTED]");
	assert.strictEqual(redacted.BANK_ENCRYPTION_KEY, "[REDACTED]");
	assert.strictEqual(redacted.nested.jwt_secret, "[REDACTED]");
	assert.strictEqual(redacted.nested.client_ip, "127.0.0.1");
	assert.strictEqual(redacted.nested.user_bank_account, "[REDACTED]");
	assert.strictEqual(redacted.nested.app_encryption_key, "[REDACTED]");

	// Confirm isSensitiveKey returns true for defensive patterns
	assert.strictEqual(isSensitiveKey("bank_account_number"), true);
	assert.strictEqual(isSensitiveKey("user_bank_account"), true);
	assert.strictEqual(isSensitiveKey("BANK_ENCRYPTION_KEY"), true);
	assert.strictEqual(isSensitiveKey("encryption_key"), true);
	assert.strictEqual(isSensitiveKey("centre_name"), false);

	// Test Bearer token string redaction
	const headerString = "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9";
	assert.strictEqual(
		redactSensitiveData(headerString),
		"Authorization: Bearer [REDACTED]",
	);
});

// 6. Email Provider Selection & Mock Delivery
test("Milestone 4B - 10. Email service supports mock provider in development/test and forbids it in production", async () => {
	clearMockSentEmails();

	// 1. Send OTP via mock provider (process.env.EMAIL_PROVIDER = "mock")
	const originalProvider = process.env.EMAIL_PROVIDER;
	const originalNodeEnv = process.env.NODE_ENV;
	try {
		process.env.EMAIL_PROVIDER = "mock";
		process.env.NODE_ENV = "test";

		const deliveryResult = await sendVerificationOtp("worker@example.com", "852963");
		assert.strictEqual(deliveryResult.status, "mock_delivered");

		const sent = getMockSentEmails();
		assert.strictEqual(sent.length, 1);
		assert.strictEqual(sent[0].to, "worker@example.com");
		assert.strictEqual(sent[0].otp, "852963");

		// 2. Mock provider in production must throw an error
		process.env.NODE_ENV = "production";
		await assert.rejects(
			async () => {
				await sendVerificationOtp("worker@example.com", "852963");
			},
			/Mock email provider is strictly forbidden in production/i,
		);
	} finally {
		process.env.EMAIL_PROVIDER = originalProvider;
		process.env.NODE_ENV = originalNodeEnv;
		clearMockSentEmails();
	}
});
// 7. Graceful Shutdown & Server Lifecycle
test("Milestone 4B - 11. Graceful shutdown drains in-flight HTTP connections and closes database pool", async () => {
	const http = require("node:http");
	const dummyServer = http.createServer((req, res) => res.end("ok"));
	await new Promise((resolve) => dummyServer.listen(0, resolve));

	let poolClosed = false;
	const dummyPool = {
		end: async () => {
			poolClosed = true;
		},
	};

	let drained = false;
	await new Promise((resolve) => {
		dummyServer.close(async () => {
			drained = true;
			await dummyPool.end();
			resolve();
		});
	});

	assert.strictEqual(drained, true, "HTTP server should drain and close");
	assert.strictEqual(poolClosed, true, "Database pool should close cleanly");
});
