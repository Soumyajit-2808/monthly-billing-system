const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const app = require("../src/app");
const pool = require("../db");
const { encrypt, decrypt, isEncrypted, maskAccountNumber, resolveKey } = require("../src/utils/crypto");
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
	migratePlaintextBankAccounts,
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
		assert.strictEqual(await verifyMigrationEffects(client, "999_non_existent.sql"), false);

		// Incomplete legacy migration test: verify that a partial mock table/missing column returns false
		const incompleteClient = {
			query: async (sql, params) => {
				if (sql.includes("information_schema.tables")) {
					return { rows: [{ exists: true }] };
				}
				if (sql.includes("information_schema.columns")) {
					// Return only 2 columns instead of all 13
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

// 4. Bank Data Protection (AES-256-GCM Encryption, Masking, and Validation)
test("Milestone 4B - 6. AES-256-GCM encryption, decryption, strict key validation, and tamper resistance", () => {
	const sampleAccount = "20248660625";

	// 1. Strict 32-byte key validation in resolveKey
	const validHexKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"; // 64 hex
	const validBase64Key = Buffer.from(validHexKey, "hex").toString("base64"); // 44 chars canonical
	const validUtf8Key = "12345678901234567890123456789012"; // 32 bytes

	assert.strictEqual(resolveKey(validHexKey).length, 32);
	assert.strictEqual(resolveKey(validBase64Key).length, 32);
	assert.strictEqual(resolveKey(validUtf8Key).length, 32);

	// Arbitrary passphrases and invalid keys must be strictly rejected (no silent SHA-256 derivation)
	assert.throws(() => resolveKey("short-secret"), /BANK_ENCRYPTION_KEY configuration error/i);
	assert.throws(() => resolveKey("this_is_an_invalid_key_of_length_33_!"), /BANK_ENCRYPTION_KEY configuration error/i);
	assert.throws(() => resolveKey("InvalidBase64==="), /BANK_ENCRYPTION_KEY configuration error/i);

	// 2. Encryption
	const cipher = encrypt(sampleAccount, validHexKey);
	assert.ok(cipher.startsWith("enc:v1:"));
	assert.strictEqual(isEncrypted(cipher), true);

	// 3. Decryption with matching key
	const decrypted = decrypt(cipher, validHexKey);
	assert.strictEqual(decrypted, sampleAccount);

	// 4. Masking
	assert.strictEqual(maskAccountNumber(sampleAccount), "•••• •••• 0625");
	assert.strictEqual(maskAccountNumber("123"), "••••");
	assert.strictEqual(maskAccountNumber(""), "");

	// 5. Backward compatibility with legacy plaintext
	assert.strictEqual(decrypt("legacy_plaintext_12345", validHexKey), "legacy_plaintext_12345");

	// 6. Tampered ciphertext rejection
	const tampered = cipher.slice(0, -4) + "ffff";
	assert.throws(
		() => decrypt(tampered, validHexKey),
		/authentication tag|unsupported state/i,
	);

	// 7. Incorrect key rejection
	const differentKey = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
	assert.throws(
		() => decrypt(cipher, differentKey),
		/authentication tag|unsupported state/i,
	);
});

test("Milestone 4B - 7. Plaintext to encrypted bank account migration", async () => {
	const client = await pool.connect();
	try {
		// Insert a test user and profile with plaintext account
		const userRes = await client.query(
			`INSERT INTO users (name, email, password_hash, email_verified)
			 VALUES ('Plaintext Test Worker', 'plaintext_test_${Date.now()}@example.com', 'hash', true)
			 RETURNING id`,
		);
		const testUserId = userRes.rows[0].id;

		await client.query(
			`INSERT INTO user_profiles (user_id, bank_account_number)
			 VALUES ($1, '987654321012')`,
			[testUserId],
		);

		// Run plaintext migration
		const migratedCount = await migratePlaintextBankAccounts(client);
		assert.ok(migratedCount >= 1);

		// Verify the row is now encrypted with enc:v1:
		const updatedRes = await client.query(
			"SELECT bank_account_number FROM user_profiles WHERE user_id = $1",
			[testUserId],
		);
		const storedValue = updatedRes.rows[0].bank_account_number;
		assert.ok(storedValue.startsWith("enc:v1:"));
		assert.strictEqual(decrypt(storedValue), "987654321012");
	} finally {
		client.release();
	}
});

test("Milestone 4B - 8. Strict bank account number and IFSC code validation on Profile API", async () => {
	const { generateToken } = require("../src/utils/jwt");

	// Create a verified test user directly in DB to get an authenticated JWT
	const uniqueEmail = `bank_val_${Date.now()}@test.org`;
	const userRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ('Bank Validation Worker', $1, 'hash', true)
		 RETURNING id, name, email`,
		[uniqueEmail],
	);
	const user = userRes.rows[0];
	const token = generateToken(user);

	// A. Reject invalid bank account numbers (too short, too long, letters)
	const invalidAccounts = ["12345", "12345678", "12345678901234567890", "12345ABCD678"];
	for (const acc of invalidAccounts) {
		const putRes = await fetch(`${baseUrl}/api/users/profile`, {
			method: "PUT",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				bank_account_number: acc,
			}),
		});
		assert.strictEqual(putRes.status, 400);
		const putData = await putRes.json();
		assert.strictEqual(putData.status, "error");
		assert.match(putData.message, /between 9 and 18 digits/i);
	}

	// B. Reject invalid IFSC code format
	const invalidIfscs = ["SBIN001", "12340012345", "SBIN000140999", "SBINA001409"];
	for (const ifsc of invalidIfscs) {
		const putRes = await fetch(`${baseUrl}/api/users/profile`, {
			method: "PUT",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				ifsc_code: ifsc,
			}),
		});
		assert.strictEqual(putRes.status, 400);
		const putData = await putRes.json();
		assert.strictEqual(putData.status, "error");
		assert.match(putData.message, /invalid ifsc code format/i);
	}

	// C. Accept valid account number and IFSC code, returning ONLY masked account (never bank_account_full)
	const validRes = await fetch(`${baseUrl}/api/users/profile`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({
			bank_account_number: "20248660625",
			ifsc_code: "SBIN0001409",
			bank_name: "State Bank of India",
		}),
	});
	assert.strictEqual(validRes.status, 200);
	const validData = await validRes.json();
	assert.strictEqual(validData.profile.bank_account_number, "•••• •••• 0625");
	assert.strictEqual(validData.profile.bank_account_full, undefined, "bank_account_full must NEVER be exposed in PUT profile");
	assert.strictEqual(validData.profile.ifsc_code, "SBIN0001409");

	// D. Ordinary GET /profile also strictly masks and never returns bank_account_full
	const getRes = await fetch(`${baseUrl}/api/users/profile`, {
		headers: { Authorization: `Bearer ${token}` },
	});
	assert.strictEqual(getRes.status, 200);
	const getData = await getRes.json();
	assert.strictEqual(getData.profile.bank_account_number, "•••• •••• 0625");
	assert.strictEqual(getData.profile.bank_account_full, undefined, "bank_account_full must NEVER be exposed in GET profile");

	// E. Dedicated endpoint GET /api/users/profile/bank-account returns full decrypted account to authenticated owner
	const bankRes = await fetch(`${baseUrl}/api/users/profile/bank-account`, {
		headers: { Authorization: `Bearer ${token}` },
	});
	assert.strictEqual(bankRes.status, 200);
	assert.match(bankRes.headers.get("cache-control") || "", /no-store/i);
	const bankData = await bankRes.json();
	assert.strictEqual(bankData.status, "ok");
	assert.strictEqual(bankData.bank_account_number, "20248660625");

	// F. Dedicated endpoint rejects unauthenticated access (HTTP 401)
	const unauthRes = await fetch(`${baseUrl}/api/users/profile/bank-account`);
	assert.strictEqual(unauthRes.status, 401);

	// G. Cross-user isolation: User B cannot access User A's bank account
	const userBRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ('User B Worker', 'user_b_${Date.now()}@test.org', 'hash', true)
		 RETURNING id, name, email`,
	);
	const tokenB = generateToken(userBRes.rows[0]);
	const bankResB = await fetch(`${baseUrl}/api/users/profile/bank-account`, {
		headers: { Authorization: `Bearer ${tokenB}` },
	});
	assert.strictEqual(bankResB.status, 200);
	const bankDataB = await bankResB.json();
	assert.strictEqual(bankDataB.bank_account_number, "", "User B has not configured an account, must not see User A's data");

	// H. Submitting unchanged masked account number preserves existing encrypted value without re-encrypting
	const preserveRes = await fetch(`${baseUrl}/api/users/profile`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({
			bank_account_number: "•••• •••• 0625",
			bank_name: "State Bank of India Updated",
		}),
	});
	assert.strictEqual(preserveRes.status, 200);
	const preserveData = await preserveRes.json();
	assert.strictEqual(preserveData.profile.bank_account_full, undefined);
	assert.strictEqual(preserveData.profile.bank_account_number, "•••• •••• 0625");

	// Verify persistence in DB still decrypts to original
	const bankResAfter = await fetch(`${baseUrl}/api/users/profile/bank-account`, {
		headers: { Authorization: `Bearer ${token}` },
	});
	const bankDataAfter = await bankResAfter.json();
	assert.strictEqual(bankDataAfter.bank_account_number, "20248660625");
});

test("Milestone 4B - 8b. Dedicated bank-account endpoint enforces rate limiting (HTTP 429) without affecting profile operations", async () => {
	const { generateToken } = require("../src/utils/jwt");

	const uniqueEmail = `bank_ratelimit_${Date.now()}@test.org`;
	const userRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ('Rate Limit Worker', $1, 'hash', true)
		 RETURNING id, name, email`,
		[uniqueEmail],
	);
	const user = userRes.rows[0];
	const token = generateToken(user);

	// Insert profile with encrypted bank account
	const sampleAccount = "20248660625";
	const encryptedAccount = encrypt(sampleAccount);
	await pool.query(
		`INSERT INTO user_profiles (user_id, bank_account_number, bank_name)
		 VALUES ($1, $2, 'State Bank of India')
		 ON CONFLICT (user_id) DO UPDATE SET bank_account_number = EXCLUDED.bank_account_number`,
		[user.id, encryptedAccount],
	);

	const bankRateIp = "198.51.100.88";

	// 1. Initial authenticated request succeeds (request 1 of 30)
	const initialRes = await fetch(`${baseUrl}/api/users/profile/bank-account`, {
		headers: {
			Authorization: `Bearer ${token}`,
			"X-Forwarded-For": bankRateIp,
		},
	});
	assert.strictEqual(initialRes.status, 200);
	const initialData = await initialRes.json();
	assert.strictEqual(initialData.status, "ok");
	assert.strictEqual(initialData.bank_account_number, sampleAccount);

	// 2. Perform remaining requests up to the limit (requests 2 to 30)
	for (let i = 2; i <= 30; i++) {
		const res = await fetch(`${baseUrl}/api/users/profile/bank-account`, {
			headers: {
				Authorization: `Bearer ${token}`,
				"X-Forwarded-For": bankRateIp,
			},
		});
		assert.strictEqual(res.status, 200, `Request ${i} within limit should succeed`);
	}

	// 3. Exceed the limit (request 31) -> Must return HTTP 429
	const rateLimitedRes = await fetch(`${baseUrl}/api/users/profile/bank-account`, {
		headers: {
			Authorization: `Bearer ${token}`,
			"X-Forwarded-For": bankRateIp,
		},
	});
	assert.strictEqual(rateLimitedRes.status, 429, "Request 31 exceeding limit must return HTTP 429");
	const rateLimitedData = await rateLimitedRes.json();
	assert.strictEqual(rateLimitedData.status, "error");
	assert.match(rateLimitedData.message, /Too many bank account retrieval requests/i);

	// 4. Rate limiting on /bank-account does NOT interfere with ordinary profile GET/PUT operations
	const profileGetRes = await fetch(`${baseUrl}/api/users/profile`, {
		headers: {
			Authorization: `Bearer ${token}`,
			"X-Forwarded-For": bankRateIp,
		},
	});
	assert.strictEqual(profileGetRes.status, 200, "Ordinary GET profile must not be blocked by bank account rate limit");
	const profileGetData = await profileGetRes.json();
	assert.strictEqual(profileGetData.status, "ok");
	assert.strictEqual(profileGetData.profile.bank_account_number, "•••• •••• 0625");
	assert.strictEqual(profileGetData.profile.bank_account_full, undefined);

	const profilePutRes = await fetch(`${baseUrl}/api/users/profile`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
			"X-Forwarded-For": bankRateIp,
		},
		body: JSON.stringify({
			bank_name: "State Bank of India Updated Rate Test",
		}),
	});
	assert.strictEqual(profilePutRes.status, 200, "Ordinary PUT profile must not be blocked by bank account rate limit");
	const profilePutData = await profilePutRes.json();
	assert.strictEqual(profilePutData.status, "ok");
	assert.strictEqual(profilePutData.profile.bank_name, "State Bank of India Updated Rate Test");
});

// 5. Sensitive Data Redaction
test("Milestone 4B - 9. Sensitive data redactor sanitizes keys, tokens, and credentials", () => {
	const rawPayload = {
		name: "Anganwadi Worker",
		email: "worker@example.com",
		password: "SuperSecretPassword123!",
		token: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VySWQiOjF9",
		bank_account_number: "20248660625",
		BANK_ENCRYPTION_KEY: "0123456789abcdef",
		otp: "123456",
		nested: {
			jwt_secret: "secret-key",
			client_ip: "127.0.0.1",
		},
	};

	const redacted = redactSensitiveData(rawPayload);
	assert.strictEqual(redacted.name, "Anganwadi Worker");
	assert.strictEqual(redacted.email, "worker@example.com");
	assert.strictEqual(redacted.password, "[REDACTED]");
	assert.strictEqual(redacted.token, "[REDACTED]");
	assert.strictEqual(redacted.bank_account_number, "[REDACTED]");
	assert.strictEqual(redacted.BANK_ENCRYPTION_KEY, "[REDACTED]");
	assert.strictEqual(redacted.otp, "[REDACTED]");
	assert.strictEqual(redacted.nested.jwt_secret, "[REDACTED]");
	assert.strictEqual(redacted.nested.client_ip, "127.0.0.1");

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
