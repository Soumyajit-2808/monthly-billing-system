"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const {
	EXPECTED_CURRENT_RATES,
	EXPECTED_PREVIOUS_RATES,
	assertSafeDisposableTarget,
	validateExpectedIdentity,
	verifyTargetDatabaseIdentity,
	assertAllSnapshotRateKeys,
	seedUser,
	verifyNullScheduleRejected,
	runSnapshotIntegrationChecks,
} = require("./verify_snapshot_integration");
const {
	buildTrustedSnapshotHandoff,
	runIntegratedSnapshotVerification,
} = require("./run_disposable_integration");

test("8G-9D - 1. assertSafeDisposableTarget blocks protected DBs, retained DBs, and invalid names", () => {
	for (const bad of [
		"",
		null,
		undefined,
		"monthly_billing",
		"postgres",
		"template1",
		"disposable_test_bootstrap_375acc04",
		"disposable_test_bootstrap_e5cff9eb",
		"disposable_test_bootstrap_xyz",
		"disposable_test_bootstrap_123456789",
	]) {
		assert.throws(
			() => assertSafeDisposableTarget(bad),
			(err) => err.code === "INVALID_DISPOSABLE_TARGET" || err.code === "FORBIDDEN_TARGET_DATABASE",
		);
	}
	assert.doesNotThrow(() => assertSafeDisposableTarget("disposable_test_bootstrap_a1b2c3d4"));
});

test("8G-9D - 2. validateExpectedIdentity requires trustedRetainedIdentity and rejects missing, unconfirmed, standby, or mismatched handoffs", () => {
	const dbName = "disposable_test_bootstrap_a1b2c3d4";

	assert.throws(
		() => validateExpectedIdentity(dbName, null),
		(err) => err.code === "MISSING_TRUSTED_IDENTITY",
	);
	assert.throws(
		() => validateExpectedIdentity(dbName, {
			retainedConfirmed: false,
			dbName,
			serverIdentity: { systemIdentifier: "7399123456789", inRecovery: false },
			databaseOid: "16389",
		}),
		(err) => err.code === "UNCONFIRMED_RETENTION_IDENTITY",
	);
	assert.throws(
		() => validateExpectedIdentity(dbName, {
			retainedConfirmed: true,
			dbName: "disposable_test_bootstrap_deadbeef",
			serverIdentity: { systemIdentifier: "7399123456789", inRecovery: false },
			databaseOid: "16389",
		}),
		(err) => err.code === "TRUSTED_IDENTITY_DB_MISMATCH",
	);
	assert.throws(
		() => validateExpectedIdentity(dbName, {
			retainedConfirmed: true,
			dbName,
			serverIdentity: { systemIdentifier: "7399123456789", inRecovery: true },
			databaseOid: "16389",
		}),
		(err) => err.code === "STANDBY_TARGET_PROHIBITED",
	);
	assert.throws(
		() => validateExpectedIdentity(dbName, {
			retainedConfirmed: true,
			dbName,
			serverIdentity: { systemIdentifier: "0", inRecovery: false },
			databaseOid: "16389",
		}),
		(err) => err.code === "INVALID_EXPECTED_IDENTITY",
	);
	assert.throws(
		() => validateExpectedIdentity(dbName, {
			retainedConfirmed: true,
			dbName,
			serverIdentity: { systemIdentifier: "7399123456789", inRecovery: false },
			databaseOid: "abc",
		}),
		(err) => err.code === "INVALID_EXPECTED_IDENTITY",
	);

	const ok = validateExpectedIdentity(dbName, {
		retainedConfirmed: true,
		dbName,
		serverIdentity: { systemIdentifier: "7399123456789", inRecovery: false },
		databaseOid: "16390",
	});
	assert.deepStrictEqual(ok, {
		expectedSystemIdentifier: "7399123456789",
		expectedDatabaseOid: "16390",
	});
});

test("8G-9D - 3. verifyTargetDatabaseIdentity enforces in_recovery=false, current_database, system_identifier, and OID", async () => {
	const expected = { expectedSystemIdentifier: "7399123456789", expectedDatabaseOid: "16389" };
	const dbName = "disposable_test_bootstrap_a1b2c3d4";

	const makeMockClient = (row) => ({
		query: async () => ({ rows: [row] }),
	});

	await assert.rejects(
		() => verifyTargetDatabaseIdentity(
			makeMockClient({ in_recovery: true, system_identifier: "7399123456789", current_db: dbName, database_oid: "16389" }),
			dbName,
			expected,
		),
		(err) => err.code === "STANDBY_TARGET_PROHIBITED",
	);

	await assert.rejects(
		() => verifyTargetDatabaseIdentity(
			makeMockClient({ in_recovery: false, system_identifier: "7399123456789", current_db: "monthly_billing", database_oid: "16389" }),
			dbName,
			expected,
		),
		(err) => err.code === "TARGET_DATABASE_MISMATCH",
	);

	await assert.rejects(
		() => verifyTargetDatabaseIdentity(
			makeMockClient({ in_recovery: false, system_identifier: "9999999999999", current_db: dbName, database_oid: "16389" }),
			dbName,
			expected,
		),
		(err) => err.code === "SERVER_IDENTITY_MISMATCH",
	);

	await assert.rejects(
		() => verifyTargetDatabaseIdentity(
			makeMockClient({ in_recovery: false, system_identifier: "7399123456789", current_db: dbName, database_oid: "99999" }),
			dbName,
			expected,
		),
		(err) => err.code === "DATABASE_OID_MISMATCH",
	);

	const ok = await verifyTargetDatabaseIdentity(
		makeMockClient({ in_recovery: false, system_identifier: "7399123456789", current_db: dbName, database_oid: "16389" }),
		dbName,
		expected,
	);
	assert.deepStrictEqual(ok, {
		inRecovery: false,
		systemIdentifier: "7399123456789",
		databaseOid: "16389",
		currentDatabase: dbName,
	});
});

test("8G-9D - 4. Manual env/CLI identity cannot authorize target, identity mismatch fails before integration SQL, and no failure path drops DB", async () => {
	const origHarness = process.env.TEST_PG_INTEGRATION_HARNESS;
	const origOptIn = process.env.TEST_PG_OPT_IN;
	const origDbUrl = process.env.DATABASE_URL;
	const origTargetDb = process.env.TEST_PG_TARGET_DB;
	const origSysId = process.env.TEST_PG_EXPECTED_SYSTEM_IDENTIFIER;
	const origOid = process.env.TEST_PG_EXPECTED_DATABASE_OID;

	process.env.TEST_PG_INTEGRATION_HARNESS = "1";
	process.env.TEST_PG_OPT_IN = "1";
	delete process.env.DATABASE_URL;
	// Attempt to supply manual env overrides (must be ignored/rejected)
	process.env.TEST_PG_TARGET_DB = "disposable_test_bootstrap_a1b2c3d4";
	process.env.TEST_PG_EXPECTED_SYSTEM_IDENTIFIER = "7399123456789";
	process.env.TEST_PG_EXPECTED_DATABASE_OID = "16389";

	try {
		let factoryCalled = false;
		await assert.rejects(
			() => runSnapshotIntegrationChecks("disposable_test_bootstrap_a1b2c3d4", {
				// Even passing legacy expectedSystemIdentifier/expectedDatabaseOid options without trustedRetainedIdentity must fail
				expectedSystemIdentifier: "7399123456789",
				expectedDatabaseOid: "16389",
				targetClientFactory: async () => {
					factoryCalled = true;
					return {};
				},
			}),
			(err) => err.code === "MISSING_TRUSTED_IDENTITY",
		);
		assert.strictEqual(factoryCalled, false, "Must reject missing trusted identity before connecting");

		// All 4 identity mismatch modes must fail end-to-end through runSnapshotIntegrationChecks
		// BEFORE pg_roles or any integration-test SQL, and issue zero DROP/DELETE/cleanup queries
		const mismatchCases = [
			{
				label: "STANDBY_TARGET_PROHIBITED",
				row: {
					in_recovery: true,
					system_identifier: "7399123456789",
					current_db: "disposable_test_bootstrap_a1b2c3d4",
					database_oid: "16389",
				},
			},
			{
				label: "TARGET_DATABASE_MISMATCH",
				row: {
					in_recovery: false,
					system_identifier: "7399123456789",
					current_db: "monthly_billing",
					database_oid: "16389",
				},
			},
			{
				label: "SERVER_IDENTITY_MISMATCH",
				row: {
					in_recovery: false,
					system_identifier: "9999999999999",
					current_db: "disposable_test_bootstrap_a1b2c3d4",
					database_oid: "16389",
				},
			},
			{
				label: "DATABASE_OID_MISMATCH",
				row: {
					in_recovery: false,
					system_identifier: "7399123456789",
					current_db: "disposable_test_bootstrap_a1b2c3d4",
					database_oid: "99999",
				},
			},
		];

		for (const mc of mismatchCases) {
			const executedQueries = [];
			let closedOnMismatch = false;
			await assert.rejects(
				() => runSnapshotIntegrationChecks("disposable_test_bootstrap_a1b2c3d4", {
					trustedRetainedIdentity: {
						retainedConfirmed: true,
						dbName: "disposable_test_bootstrap_a1b2c3d4",
						serverIdentity: { systemIdentifier: "7399123456789", inRecovery: false },
						databaseOid: "16389",
					},
					targetClientFactory: async () => ({
						query: async (sql) => {
							executedQueries.push(sql);
							if (sql.includes("pg_is_in_recovery")) {
								return { rows: [mc.row] };
							}
							throw new Error(`Integration SQL must not run after ${mc.label}: ${sql}`);
						},
						end: async () => { closedOnMismatch = true; },
					}),
				}),
				(err) => err.code === mc.label,
				`Expected error code ${mc.label}`,
			);
			assert.strictEqual(closedOnMismatch, true, `${mc.label} must close client`);
			assert.strictEqual(executedQueries.length, 1, `${mc.label}: only identity query may run before failing closed`);
			assert.ok(!executedQueries.some((q) => /\b(DROP|DELETE)\b/i.test(q)), `${mc.label} must not issue DROP or DELETE`);
		}

		// Missing required role fails explicitly without dropping DB
		let closedOnMissingRole = false;
		const roleQueries = [];
		await assert.rejects(
			() => runSnapshotIntegrationChecks("disposable_test_bootstrap_a1b2c3d4", {
				trustedRetainedIdentity: {
					retainedConfirmed: true,
					dbName: "disposable_test_bootstrap_a1b2c3d4",
					serverIdentity: { systemIdentifier: "7399123456789", inRecovery: false },
					databaseOid: "16389",
				},
				targetClientFactory: async () => ({
					query: async (sql) => {
						roleQueries.push(sql);
						if (sql.includes("pg_is_in_recovery")) {
							return {
								rows: [{
									in_recovery: false,
									system_identifier: "7399123456789",
									current_db: "disposable_test_bootstrap_a1b2c3d4",
									database_oid: "16389",
								}],
							};
						}
						if (sql.includes("FROM pg_roles")) {
							return { rows: [{ rolname: "billing_func_owner" }] }; // missing app_user
						}
						throw new Error(`Unexpected query: ${sql}`);
					},
					end: async () => { closedOnMissingRole = true; },
				}),
			}),
			(err) => err.message.includes("MISSING_REQUIRED_ROLE"),
		);
		assert.strictEqual(closedOnMissingRole, true);
		assert.ok(!roleQueries.some((q) => /DROP\s+/i.test(q)));
	} finally {
		if (origHarness === undefined) delete process.env.TEST_PG_INTEGRATION_HARNESS;
		else process.env.TEST_PG_INTEGRATION_HARNESS = origHarness;
		if (origOptIn === undefined) delete process.env.TEST_PG_OPT_IN;
		else process.env.TEST_PG_OPT_IN = origOptIn;
		if (origDbUrl !== undefined) process.env.DATABASE_URL = origDbUrl;
		if (origTargetDb === undefined) delete process.env.TEST_PG_TARGET_DB;
		else process.env.TEST_PG_TARGET_DB = origTargetDb;
		if (origSysId === undefined) delete process.env.TEST_PG_EXPECTED_SYSTEM_IDENTIFIER;
		else process.env.TEST_PG_EXPECTED_SYSTEM_IDENTIFIER = origSysId;
		if (origOid === undefined) delete process.env.TEST_PG_EXPECTED_DATABASE_OID;
		else process.env.TEST_PG_EXPECTED_DATABASE_OID = origOid;
	}
});

test("8G-9D - 5. Standalone CLI invocation of verify_snapshot_integration.js is prohibited and cannot select a pre-existing DB", () => {
	const verifierPath = path.resolve(__dirname, "verify_snapshot_integration.js");
	const res = spawnSync(
		process.execPath,
		[
			verifierPath,
			"--db",
			"disposable_test_bootstrap_a1b2c3d4",
			"--system-id",
			"7399123456789",
			"--oid",
			"16389",
		],
		{
			env: {
				...process.env,
				TEST_PG_INTEGRATION_HARNESS: "1",
				TEST_PG_OPT_IN: "1",
				TEST_PG_TARGET_DB: "disposable_test_bootstrap_a1b2c3d4",
				TEST_PG_EXPECTED_SYSTEM_IDENTIFIER: "7399123456789",
				TEST_PG_EXPECTED_DATABASE_OID: "16389",
			},
			encoding: "utf8",
		},
	);
	assert.strictEqual(res.status, 1);
	assert.match(res.stderr, /STANDALONE_VERIFIER_PROHIBITED/);
});

test("8G-9D - 6. buildTrustedSnapshotHandoff enforces retention and runIntegratedSnapshotVerification ignores caller-injected runner/verifier hooks", async () => {
	const createdDb = "disposable_test_bootstrap_cafe1234";
	const retainedIdentity = {
		retainedConfirmed: true,
		dbName: createdDb,
		serverIdentity: { systemIdentifier: "7399888777666", inRecovery: false },
		databaseOid: "24680",
	};

	const forwarded = buildTrustedSnapshotHandoff({
		success: true,
		dbName: createdDb,
		retained: true,
		postCleanupConfirmed: false,
		retainedIdentity,
		sessionState: "RETAINED",
	});
	assert.deepStrictEqual(forwarded, retainedIdentity);

	// Must fail closed if retention was not enabled
	assert.throws(
		() => buildTrustedSnapshotHandoff({
			success: true,
			dbName: createdDb,
			retained: false,
			postCleanupConfirmed: true,
		}),
		(err) => err.code === "RETENTION_REQUIRED_FOR_SNAPSHOT_CHECKS",
	);

	// Caller-supplied runStandaloneIntegration / runSnapshotIntegrationChecks hooks must be ignored
	// (normal harness execution gate blocks before any DB connection when TEST_PG_INTEGRATION_HARNESS is unset)
	const origHarness = process.env.TEST_PG_INTEGRATION_HARNESS;
	const origOptIn = process.env.TEST_PG_OPT_IN;
	delete process.env.TEST_PG_INTEGRATION_HARNESS;
	delete process.env.TEST_PG_OPT_IN;
	let fakeRunnerCalled = false;
	let fakeVerifierCalled = false;
	try {
		await assert.rejects(
			() => runIntegratedSnapshotVerification({
				runStandaloneIntegration: async () => {
					fakeRunnerCalled = true;
					return { success: true, dbName: createdDb, retained: true, retainedIdentity };
				},
				runSnapshotIntegrationChecks: async () => {
					fakeVerifierCalled = true;
					return { success: true };
				},
			}),
			(err) => err.code === "MISSING_EXPLICIT_OPT_IN",
		);
		assert.strictEqual(fakeRunnerCalled, false);
		assert.strictEqual(fakeVerifierCalled, false);
	} finally {
		if (origHarness !== undefined) process.env.TEST_PG_INTEGRATION_HARNESS = origHarness;
		if (origOptIn !== undefined) process.env.TEST_PG_OPT_IN = origOptIn;
	}
});

test("8G-9D - 7. assertAllSnapshotRateKeys validates all 12 top-level, 12 CURRENT, and 12 PREVIOUS keys", () => {
	const fullSnap = {
		...EXPECTED_CURRENT_RATES,
		rates_by_status: {
			CURRENT: { ...EXPECTED_CURRENT_RATES },
			PREVIOUS: { ...EXPECTED_PREVIOUS_RATES },
		},
	};
	assert.doesNotThrow(() => assertAllSnapshotRateKeys(fullSnap));

	const missingTop = { ...fullSnap, g1_potato_mother: 9.99 };
	assert.throws(() => assertAllSnapshotRateKeys(missingTop), /Top-level snapshot key 'g1_potato_mother'/);

	const badCur = {
		...fullSnap,
		rates_by_status: {
			CURRENT: { ...EXPECTED_CURRENT_RATES, g2_vegetable_child: 9.99 },
			PREVIOUS: { ...EXPECTED_PREVIOUS_RATES },
		},
	};
	assert.throws(() => assertAllSnapshotRateKeys(badCur), /rates_by_status\.CURRENT\['g2_vegetable_child'\]/);

	const badPrev = {
		...fullSnap,
		rates_by_status: {
			CURRENT: { ...EXPECTED_CURRENT_RATES },
			PREVIOUS: { ...EXPECTED_PREVIOUS_RATES, g1_egg_mother: 9.99 },
		},
	};
	assert.throws(() => assertAllSnapshotRateKeys(badPrev), /rates_by_status\.PREVIOUS\['g1_egg_mother'\]/);
});

test("8G-9D - 8. seedUser uses only canonical users columns and WORKER role without phone, is_verified, or AWW", async () => {
	let capturedSql = null;
	let capturedParams = null;
	const mockClient = {
		query: async (sql, params) => {
			capturedSql = sql;
			capturedParams = params;
			return { rows: [{ id: 42 }] };
		},
	};

	const userId = await seedUser(mockClient, "suffix_1");
	assert.strictEqual(userId, 42);
	assert.match(
		capturedSql,
		/INSERT INTO users \(name, email, password_hash, role, is_active, email_verified\)/,
	);
	assert.match(capturedSql, /VALUES \(\$1, \$2, \$3, 'WORKER', TRUE, TRUE\)/);
	assert.deepStrictEqual(capturedParams, [
		"Test Worker suffix_1",
		"worker_suffix_1@example.test",
		"non_auth_placeholder_hash",
	]);

	const source = fs.readFileSync(path.resolve(__dirname, "verify_snapshot_integration.js"), "utf8");
	assert.doesNotMatch(source, /\bphone\b/);
	assert.doesNotMatch(source, /\bis_verified\b/);
	assert.doesNotMatch(source, /\bAWW\b/);
});

test("8G-9D - 9. verifyNullScheduleRejected asserts PostgreSQL 23502 and rolls back cleanly", async () => {
	// Case A: PostgreSQL rejects NULL schedule_id with 23502
	const opsA = [];
	await verifyNullScheduleRejected(
		{
			query: async (sql, params) => {
				opsA.push({ sql, params });
				if (sql.includes("INSERT INTO months")) {
					assert.strictEqual(params[3], null);
					const err = new Error("null value in column \"schedule_id\" violates not-null constraint");
					err.code = "23502";
					throw err;
				}
				return { rows: [] };
			},
		},
		7,
	);
	assert.strictEqual(opsA[0].sql, "BEGIN");
	assert.match(opsA[1].sql, /INSERT INTO months/);
	assert.strictEqual(opsA[opsA.length - 1].sql, "ROLLBACK");

	// Case B: If NULL insert unexpectedly succeeds, verifyNullScheduleRejected fails and still rolls back
	const opsB = [];
	await assert.rejects(
		() => verifyNullScheduleRejected(
			{
				query: async (sql) => {
					opsB.push(sql);
					if (sql.includes("INSERT INTO months")) {
						return { rows: [{ id: 101 }] };
					}
					return { rows: [] };
				},
			},
			7,
		),
	);
	assert.strictEqual(opsB[0], "BEGIN");
	assert.strictEqual(opsB[opsB.length - 1], "ROLLBACK");
});
