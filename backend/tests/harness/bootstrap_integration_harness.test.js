/**
 * Static and Mock Safety Tests for Disposable Integration-Test Harness
 * Milestone 8G-4N: Harness Guard Validation
 *
 * Strictly tests harness safety guards, local host restrictions, database name constraints,
 * protected database blocklists, explicit opt-ins, session ownership verification,
 * ambiguity fail-closed behavior, and ordinary unit-test exclusion without connecting
 * to any live database.
 */

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const {
	DISPOSABLE_DB_REGEX,
	PROTECTED_DATABASE_BLOCKLIST,
	validateHarnessHost,
	isLocalHost,
	verifySocketLoopback,
	createAdminClient,
	generateDisposableDbName,
	validateDisposableDbName,
	resolveHarnessConfig,
	captureServerIdentity,
	captureDatabaseOid,
	HarnessSession,
	isHarnessExecutionAuthorized,
	executeDisposableHarness,
} = require("./disposable_db_harness");

// -----------------------------------------------------------------------------
// Suite: Integration Harness Safety Guards
// -----------------------------------------------------------------------------

test("Harness Safety - Rejects non-local, LAN, wildcard, and remote hosts", () => {
	const nonLocalHosts = [
		"0.0.0.0",
		"::ffff:0.0.0.0",
		"192.168.1.100",
		"10.0.0.1",
		"172.16.0.1",
		"fe80::1",
		"fc00::1",
		"2001:db8::1",
		"db.example.com",
		"aws.rds.amazonaws.com",
		"db.production.internal",
	];

	for (const host of nonLocalHosts) {
		assert.throws(
			() => validateHarnessHost(host),
			(err) => {
				assert.strictEqual(err.code, "NON_LOCAL_HOST_REJECTED", `Must reject non-local host '${host}'`);
				return true;
			},
		);
	}

	assert.throws(
		() => validateHarnessHost(""),
		(err) => {
			assert.strictEqual(err.code, "MISSING_HARNESS_HOST");
			return true;
		},
	);

	assert.throws(
		() => validateHarnessHost(null),
		(err) => {
			assert.strictEqual(err.code, "MISSING_HARNESS_HOST");
			return true;
		},
	);
});

test("Harness Safety - Permits strictly verified local loopback interfaces", () => {
	assert.strictEqual(validateHarnessHost("localhost"), true);
	assert.strictEqual(validateHarnessHost("LocalHost"), true);
	assert.strictEqual(validateHarnessHost("[localhost]"), true);
	assert.strictEqual(validateHarnessHost("127.0.0.1"), true);
	assert.strictEqual(validateHarnessHost("[127.0.0.1]"), true);
	assert.strictEqual(validateHarnessHost("127.0.1.1"), true);
	assert.strictEqual(validateHarnessHost("127.255.255.254"), true);
	assert.strictEqual(validateHarnessHost("::1"), true);
	assert.strictEqual(validateHarnessHost("[::1]"), true);
	assert.strictEqual(validateHarnessHost("::ffff:127.0.0.1"), true);
	assert.strictEqual(validateHarnessHost("[::ffff:127.0.0.1]"), true);
	assert.strictEqual(validateHarnessHost("::ffff:7f00:1"), true);
	assert.strictEqual(validateHarnessHost("[::ffff:7f00:1]"), true);
});

test("Harness Safety - Generates and validates exact disposable database name pattern", () => {
	for (let i = 0; i < 20; i++) {
		const generated = generateDisposableDbName();
		assert.ok(
			DISPOSABLE_DB_REGEX.test(generated),
			`Generated name '${generated}' must match pattern '^disposable_test_bootstrap_[a-f0-9]{8}$'`,
		);
		assert.strictEqual(validateDisposableDbName(generated), generated);
	}
});

test("Harness Safety - Rejects malformed or non-matching database names", () => {
	const invalidNames = [
		"",
		"mydb",
		"test_db",
		"disposable_test_bootstrap_",
		"disposable_test_bootstrap_1234567", // 7 chars (too short)
		"disposable_test_bootstrap_123456789", // 9 chars (too long)
		"disposable_test_bootstrap_1234567g", // non-hex character 'g'
		"disposable_test_bootstrap_1234567Z", // non-hex character 'Z'
		"disposable_test_bootstrap_A1B2C3D4", // uppercase not allowed
		"disposable_test_bootstrap_12345678; DROP TABLE users;", // SQL injection attempt
		"disposable_test_bootstrap_12345678--",
		"disposable_test_bootstrap_12345678/*",
		"disposable_m7b_pg_12345", // previous milestone format rejected
	];

	for (const name of invalidNames) {
		assert.throws(
			() => validateDisposableDbName(name),
			(err) => {
				assert.strictEqual(err.code, "INVALID_DISPOSABLE_DB_NAME", `Must reject invalid DB name '${name}'`);
				return true;
			},
		);
	}

	assert.throws(() => validateDisposableDbName(null));
	assert.throws(() => validateDisposableDbName(12345));
});

test("Harness Safety - Rejects protected database names in blocklist", () => {
	const protectedDbs = [
		"postgres",
		"POSTGRES",
		"template0",
		"Template0",
		"template1",
		"TEMPLATE1",
		"monthly_billing",
		"monthly_billing_dev",
		"monthly_billing_test",
		"monthly_billing_prod",
		"monthly_billing_system",
		"production",
		"staging",
		"prod",
		"stage",
		"live",
	];

	for (const db of protectedDbs) {
		assert.ok(
			PROTECTED_DATABASE_BLOCKLIST.has(db.toLowerCase()),
			`Blocklist must contain '${db}'`,
		);

		assert.throws(
			() => validateDisposableDbName(db),
			(err) => {
				assert.ok(
					err.code === "PROTECTED_DATABASE_REJECTED" || err.code === "INVALID_DISPOSABLE_DB_NAME",
					`Must reject protected database '${db}'`,
				);
				return true;
			},
		);
	}
});

test("Harness Safety - Rejects missing explicit opt-in", () => {
	// Missing opt-in in env
	assert.throws(
		() => resolveHarnessConfig({}, {}),
		(err) => {
			assert.strictEqual(err.code, "MISSING_EXPLICIT_OPT_IN");
			return true;
		},
	);

	// Explicitly disabled opt-in in env
	assert.throws(
		() => resolveHarnessConfig({}, { TEST_PG_OPT_IN: "0" }),
		(err) => {
			assert.strictEqual(err.code, "MISSING_EXPLICIT_OPT_IN");
			return true;
		},
	);

	// Explicitly disabled in overrides
	assert.throws(
		() => resolveHarnessConfig({ optIn: false }, { TEST_PG_OPT_IN: "1" }),
		(err) => {
			assert.strictEqual(err.code, "MISSING_EXPLICIT_OPT_IN");
			return true;
		},
	);

	// Permitted when explicitly opted in
	const config = resolveHarnessConfig({}, { TEST_PG_OPT_IN: "1" });
	assert.strictEqual(config.optIn, true);
	assert.strictEqual(config.host, "127.0.0.1");
	assert.strictEqual(config.port, 5432);
	assert.strictEqual(config.adminDb, "postgres");
});

test("Harness Safety - Rejects use of DATABASE_URL or DIRECT_URL", () => {
	// DATABASE_URL present in env
	assert.throws(
		() => resolveHarnessConfig({}, { DATABASE_URL: "postgresql://localhost:5432/db", TEST_PG_OPT_IN: "1" }),
		(err) => {
			assert.strictEqual(err.code, "FORBIDDEN_ENV_VARIABLE");
			assert.ok(err.message.includes("DATABASE_URL"));
			return true;
		},
	);

	// DIRECT_URL present in env
	assert.throws(
		() => resolveHarnessConfig({}, { DIRECT_URL: "postgresql://localhost:5432/db", TEST_PG_OPT_IN: "1" }),
		(err) => {
			assert.strictEqual(err.code, "FORBIDDEN_ENV_VARIABLE");
			assert.ok(err.message.includes("DIRECT_URL"));
			return true;
		},
	);

	// DATABASE_URL in config overrides
	assert.throws(
		() => resolveHarnessConfig({ DATABASE_URL: "postgresql://localhost:5432/db", optIn: true }, {}),
		(err) => {
			assert.strictEqual(err.code, "FORBIDDEN_ENV_VARIABLE");
			return true;
		},
	);

	// databaseUrl in config overrides
	assert.throws(
		() => resolveHarnessConfig({ databaseUrl: "postgresql://localhost:5432/db", optIn: true }, {}),
		(err) => {
			assert.strictEqual(err.code, "FORBIDDEN_ENV_VARIABLE");
			return true;
		},
	);
});

test("Harness Safety - Rejects non-postgres admin database and invalid ports", () => {
	assert.throws(
		() => resolveHarnessConfig({ adminDb: "mydb", optIn: true }, {}),
		(err) => {
			assert.strictEqual(err.code, "INVALID_ADMIN_DB");
			return true;
		},
	);

	assert.throws(
		() => resolveHarnessConfig({ port: "0", optIn: true }, {}),
		(err) => {
			assert.strictEqual(err.code, "INVALID_HARNESS_PORT");
			return true;
		},
	);

	assert.throws(
		() => resolveHarnessConfig({ port: "99999", optIn: true }, {}),
		(err) => {
			assert.strictEqual(err.code, "INVALID_HARNESS_PORT");
			return true;
		},
	);
});

test("Harness Safety - Refuses cleanup when ownership or creation record is absent or ambiguous", () => {
	const config = { optIn: true, allowDestructiveCleanup: true };
	const session = new HarnessSession(config);

	const mockServerIdentity = { systemIdentifier: "7234567890123456789" };
	const mockOid = "16385";
	const validDropContext = {
		currentServerIdentity: mockServerIdentity,
		currentDatabaseOid: mockOid,
		env: { TEST_PG_OPT_IN: "1", TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP: "1" },
	};

	// 1. Unowned database when no DB was created
	assert.throws(
		() => session.assertCanDrop("disposable_test_bootstrap_a1b2c3d4", validDropContext),
		(err) => {
			assert.strictEqual(err.code, "UNOWNED_DATABASE_CLEANUP_REFUSED");
			assert.ok(err.message.includes("did not successfully create and record ownership"));
			return true;
		},
	);

	// 2. Unowned database when a DIFFERENT DB was created
	session.recordDatabaseCreated("disposable_test_bootstrap_11111111", {
		serverIdentity: mockServerIdentity,
		databaseOid: mockOid,
	});
	assert.throws(
		() => session.assertCanDrop("disposable_test_bootstrap_22222222", validDropContext),
		(err) => {
			assert.strictEqual(err.code, "UNOWNED_DATABASE_CLEANUP_REFUSED");
			return true;
		},
	);

	// 3. Permitted for the exact created database
	assert.doesNotThrow(() => session.assertCanDrop("disposable_test_bootstrap_11111111", validDropContext));

	// 4. Refuses drop if destructive cleanup opt-in is absent
	const safeSession = new HarnessSession({ optIn: true, allowDestructiveCleanup: false });
	safeSession.recordDatabaseCreated("disposable_test_bootstrap_33333333", {
		serverIdentity: mockServerIdentity,
		databaseOid: mockOid,
	});
	assert.throws(
		() => safeSession.assertCanDrop("disposable_test_bootstrap_33333333", {
			...validDropContext,
			env: { TEST_PG_OPT_IN: "1" },
		}),
		(err) => {
			assert.strictEqual(err.code, "MISSING_CLEANUP_OPT_IN");
			return true;
		},
	);

	// 5. Refuses drop if creation outcome was ambiguous
	const ambiguousSession = new HarnessSession({ optIn: true, allowDestructiveCleanup: true });
	ambiguousSession.recordAmbiguousCreation("disposable_test_bootstrap_44444444", new Error("Socket timeout on CREATE DATABASE"));
	assert.throws(
		() => ambiguousSession.assertCanDrop("disposable_test_bootstrap_44444444", validDropContext),
		(err) => {
			assert.strictEqual(err.code, "UNOWNED_DATABASE_CLEANUP_REFUSED");
			return true;
		},
	);
});

test("Harness Safety - Ordinary unit tests and application startup cannot invoke harness", async () => {
	// With ambient environment, execution authorization must be false
	assert.strictEqual(
		isHarnessExecutionAuthorized({}),
		false,
		"Ordinary unit test environment must not authorize harness execution",
	);

	assert.strictEqual(
		isHarnessExecutionAuthorized({ TEST_PG_INTEGRATION_HARNESS: "0" }),
		false,
	);

	assert.strictEqual(
		isHarnessExecutionAuthorized({ TEST_PG_INTEGRATION_HARNESS: "1", TEST_PG_OPT_IN: "0" }),
		false,
	);

	// Attempting to run executeDisposableHarness without gate throws HARNESS_EXECUTION_BLOCKED
	await assert.rejects(
		async () => executeDisposableHarness({
			config: { optIn: true },
			adminClient: null,
		}),
		(err) => {
			assert.strictEqual(err.code, "HARNESS_EXECUTION_BLOCKED");
			return true;
		},
	);
});

test("Harness Safety - Mock pipeline verifies creation, execution flow, single-target drop, and ambiguity halt", async () => {
	// Enable execution gate for this mock test
	const originalEnv = { ...process.env };
	process.env.TEST_PG_INTEGRATION_HARNESS = "1";
	process.env.TEST_PG_OPT_IN = "1";
	process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP = "1";

	try {
		const adminQueries = [];
		const mockAdminClient = {
			async query(sql, params) {
				adminQueries.push({ sql: sql.trim(), params });
				if (sql.includes("pg_control_system")) {
					return { rows: [{ system_identifier: "7234567890123456789", in_recovery: false }] };
				}
				if (sql.includes("pg_database")) {
					return { rows: [{ oid: "16385", datname: params?.[0] }] };
				}
				return { rows: [] };
			},
		};

		const pipelineStepsRun = [];
		const mockTargetClient = {
			endCalled: false,
			async end() {
				this.endCalled = true;
			},
		};

		const result = await executeDisposableHarness({
			config: { optIn: true, allowDestructiveCleanup: true, host: "127.0.0.1", port: 5432, adminDb: "postgres" },
			adminClient: mockAdminClient,
			targetClientFactory: async (db) => {
				pipelineStepsRun.push(`CONNECT_${db}`);
				return mockTargetClient;
			},
			bootstrapRunner: async (db) => pipelineStepsRun.push(`BOOTSTRAP_${db}`),
			migrationRunner: async (db) => pipelineStepsRun.push(`MIGRATE_${db}`),
			schemaVerifier: async (db) => pipelineStepsRun.push(`VERIFY_SCHEMA_${db}`),
			rerunVerifier: async (db) => pipelineStepsRun.push(`RERUN_CHECK_${db}`),
			logger: { log: () => {}, warn: () => {}, error: () => {} },
		});

		assert.strictEqual(result.success, true);
		assert.ok(DISPOSABLE_DB_REGEX.test(result.dbName));
		assert.strictEqual(mockTargetClient.endCalled, true, "Target client must be closed");

		// Verify pipeline steps ran in order
		assert.deepStrictEqual(pipelineStepsRun, [
			`CONNECT_${result.dbName}`,
			`BOOTSTRAP_${result.dbName}`,
			`MIGRATE_${result.dbName}`,
			`VERIFY_SCHEMA_${result.dbName}`,
			`RERUN_CHECK_${result.dbName}`,
		]);

		// Verify queries issued to admin client:
		// 1. SELECT system_identifier, pg_is_in_recovery() AS in_recovery FROM pg_control_system();
		// 2. CREATE DATABASE "<exact_db>"
		// 3. SELECT oid, datname FROM pg_database WHERE datname = $1;
		// 4. SELECT system_identifier, pg_is_in_recovery() AS in_recovery FROM pg_control_system();
		// 5. SELECT oid, datname FROM pg_database WHERE datname = $1;
		// 6. pg_terminate_backend
		// 7. DROP DATABASE "<exact_db>"
		assert.strictEqual(adminQueries[0].sql, "SELECT system_identifier, pg_is_in_recovery() AS in_recovery FROM pg_control_system();");
		assert.strictEqual(adminQueries[1].sql, `CREATE DATABASE "${result.dbName}";`);
		assert.ok(adminQueries[2].sql.includes("pg_database"));
		assert.deepStrictEqual(adminQueries[2].params, [result.dbName]);
		assert.strictEqual(adminQueries[3].sql, "SELECT system_identifier, pg_is_in_recovery() AS in_recovery FROM pg_control_system();");
		assert.ok(adminQueries[4].sql.includes("pg_database"));
		assert.deepStrictEqual(adminQueries[4].params, [result.dbName]);
		assert.ok(adminQueries[5].sql.includes("pg_terminate_backend"));
		assert.deepStrictEqual(adminQueries[5].params, [result.dbName]);
		assert.strictEqual(adminQueries[6].sql, `DROP DATABASE "${result.dbName}";`);

		// Assert zero wildcards or bulk drop commands
		for (const q of adminQueries) {
			assert.ok(!q.sql.includes("LIKE"), "Must not use LIKE wildcards");
			assert.ok(!q.sql.includes("%"), "Must not use % wildcards");
		}
	} finally {
		process.env = originalEnv;
	}
});

test("Harness Safety - Creation failure records ambiguous state and stops without dropping", async () => {
	const originalEnv = { ...process.env };
	process.env.TEST_PG_INTEGRATION_HARNESS = "1";
	process.env.TEST_PG_OPT_IN = "1";
	process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP = "1";

	try {
		const adminQueries = [];
		const mockAdminClient = {
			async query(sql) {
				adminQueries.push(sql.trim());
				if (sql.includes("pg_control_system")) {
					return { rows: [{ system_identifier: "7234567890123456789", in_recovery: false }] };
				}
				if (sql.includes("CREATE DATABASE")) {
					throw new Error("Simulated connection timeout during CREATE DATABASE");
				}
				return { rows: [] };
			},
		};

		await assert.rejects(
			async () => executeDisposableHarness({
				config: { optIn: true, allowDestructiveCleanup: true, host: "127.0.0.1", port: 5432, adminDb: "postgres" },
				adminClient: mockAdminClient,
				targetClientFactory: async () => {},
				logger: { log: () => {}, warn: () => {}, error: () => {} },
			}),
			(err) => {
				assert.ok(err.message.includes("CREATE DATABASE"));
				return true;
			},
		);

		// Must have queried pg_control_system then attempted CREATE DATABASE; must NEVER attempt DROP DATABASE on ambiguous failure
		assert.strictEqual(adminQueries.length, 2);
		assert.ok(adminQueries[0].includes("pg_control_system"));
		assert.ok(adminQueries[1].startsWith("CREATE DATABASE"));
		assert.ok(!adminQueries.some((q) => q.includes("DROP DATABASE")), "Must never attempt DROP DATABASE when creation failed");
	} finally {
		process.env = originalEnv;
	}
});

// -----------------------------------------------------------------------------
// Suite: Milestone 8G-5D Isolated Migration Runner Adapter Tests
// -----------------------------------------------------------------------------

const {
	POISONED_APPLICATION_POOL,
	loadIsolatedMigrationRunner,
	createDedicatedMigrationPool,
	buildIsolatedSubprocessEnv,
	runIsolatedMigrations,
	createIsolatedMigrationRunnerAdapter,
	getResolvedDbPath,
	getResolvedMigratePath,
	DB_MODULE_PATH,
	MIGRATE_MODULE_PATH,
} = require("./isolated_migration_adapter");

test("Migration Adapter - Adapter source never imports backend/db.js", () => {
	// 1. Static assertion: adapter source file must not contain require("../db") or require("../../db")
	const adapterSource = fs.readFileSync(path.resolve(__dirname, "isolated_migration_adapter.js"), "utf8");
	assert.strictEqual(
		/require\s*\(\s*["'][^"']*db(?:\.js)?["']\s*\)/.test(adapterSource),
		false,
		"Adapter source code must never import backend/db.js",
	);

	// 2. Runtime assertion: resolving and loading returns valid runMigrations function
	const runner = loadIsolatedMigrationRunner();
	assert.strictEqual(typeof runner, "function", "loadIsolatedMigrationRunner must return runMigrations");
});

test("Migration Adapter - No .env loading occurs when using adapter", () => {
	const sentinelKey = `TEST_SENTINEL_${Date.now()}`;
	assert.strictEqual(process.env[sentinelKey], undefined);

	// Load isolated migration runner
	loadIsolatedMigrationRunner();

	// Verify ambient environment was not polluted
	assert.strictEqual(process.env[sentinelKey], undefined);
});

test("Migration Adapter - Poisoned sentinel rejects any access to default application pool", async () => {
	assert.throws(
		() => POISONED_APPLICATION_POOL.connect(),
		(err) => {
			assert.strictEqual(err.code, "APPLICATION_POOL_ACCESS_PROHIBITED");
			assert.ok(err.message.includes("CRITICAL_SECURITY_VIOLATION"));
			return true;
		},
	);

	assert.throws(
		() => POISONED_APPLICATION_POOL.query(),
		(err) => {
			assert.strictEqual(err.code, "APPLICATION_POOL_ACCESS_PROHIBITED");
			return true;
		},
	);
});

test("Migration Adapter - Dedicated pool is passed explicitly to migration runner", async () => {
	let passedPool = null;
	let passedOptions = null;
	const mockRunner = async (dbPool, opts) => {
		passedPool = dbPool;
		passedOptions = opts;
		return { success: true, applied: [], skipped: [] };
	};

	const mockPoolInstance = {
		endCalled: false,
		connect() { return {}; },
		async end() { this.endCalled = true; },
	};

	const targetConfig = {
		host: "127.0.0.1",
		port: 5432,
		dbName: "disposable_test_bootstrap_a1b2c3d4",
		user: "test_user",
	};

	const result = await runIsolatedMigrations(targetConfig, {
		runner: mockRunner,
		poolFactory: (cfg) => {
			assert.strictEqual(cfg.database, "disposable_test_bootstrap_a1b2c3d4");
			assert.strictEqual(cfg.host, "127.0.0.1");
			assert.strictEqual(cfg.port, 5432);
			assert.strictEqual(cfg.user, "test_user");
			return mockPoolInstance;
		},
	});

	assert.strictEqual(result.success, true);
	assert.strictEqual(passedPool, mockPoolInstance, "Must pass the dedicated pool instance directly to runner");
	assert.strictEqual(passedOptions.closeOnComplete, false);
	assert.strictEqual(mockPoolInstance.endCalled, true, "Pool must be closed in finally");
});

test("Migration Adapter - Missing or malformed disposable configuration fails closed", async () => {
	// Null config
	await assert.rejects(
		async () => runIsolatedMigrations(null),
		(err) => {
			assert.strictEqual(err.code, "MISSING_DISPOSABLE_CONFIG");
			return true;
		},
	);

	// Missing dbName
	await assert.rejects(
		async () => runIsolatedMigrations({ host: "127.0.0.1" }),
		(err) => {
			assert.strictEqual(err.code, "INVALID_DISPOSABLE_DB_NAME");
			return true;
		},
	);

	// Protected dbName
	await assert.rejects(
		async () => runIsolatedMigrations({ host: "127.0.0.1", dbName: "postgres" }),
		(err) => {
			assert.ok(err.code === "PROTECTED_DATABASE_REJECTED" || err.code === "INVALID_DISPOSABLE_DB_NAME");
			return true;
		},
	);

	await assert.rejects(
		async () => runIsolatedMigrations({ host: "127.0.0.1", dbName: "monthly_billing" }),
		(err) => {
			assert.ok(err.code === "PROTECTED_DATABASE_REJECTED" || err.code === "INVALID_DISPOSABLE_DB_NAME");
			return true;
		},
	);

	// Non-local host
	await assert.rejects(
		async () => runIsolatedMigrations({ host: "192.168.1.50", dbName: "disposable_test_bootstrap_a1b2c3d4" }),
		(err) => {
			assert.strictEqual(err.code, "NON_LOCAL_HOST_REJECTED");
			return true;
		},
	);

	// Invalid port
	await assert.rejects(
		async () => runIsolatedMigrations({ host: "127.0.0.1", port: "invalid", dbName: "disposable_test_bootstrap_a1b2c3d4" }),
		(err) => {
			assert.strictEqual(err.code, "INVALID_HARNESS_PORT");
			return true;
		},
	);
});

test("Migration Adapter - Pool shutdown occurs reliably on both success and error", async () => {
	const targetConfig = {
		host: "127.0.0.1",
		port: 5432,
		dbName: "disposable_test_bootstrap_11223344",
	};

	// Case 1: Success
	const successPool = {
		endCalled: false,
		connect() { return {}; },
		async end() { this.endCalled = true; },
	};
	await runIsolatedMigrations(targetConfig, {
		runner: async () => ({ success: true }),
		poolFactory: () => successPool,
	});
	assert.strictEqual(successPool.endCalled, true, "Pool must be shut down on success");

	// Case 2: Failure
	const failPool = {
		endCalled: false,
		connect() { return {}; },
		async end() { this.endCalled = true; },
	};
	await assert.rejects(
		async () => runIsolatedMigrations(targetConfig, {
			runner: async () => {
				throw new Error("Simulated migration failure inside transaction");
			},
			poolFactory: () => failPool,
		}),
		(err) => {
			assert.ok(err.message.includes("Simulated migration failure"));
			return true;
		},
	);
	assert.strictEqual(failPool.endCalled, true, "Pool must be shut down when runner throws");
});

test("Migration Adapter - Rejects DATABASE_URL and DIRECT_URL as fallback", async () => {
	// Rejected in targetConfig
	assert.throws(
		() => createDedicatedMigrationPool({
			DATABASE_URL: "postgresql://localhost:5432/disposable_test_bootstrap_12345678",
			dbName: "disposable_test_bootstrap_12345678",
		}),
		(err) => {
			assert.strictEqual(err.code, "FORBIDDEN_ENV_VARIABLE");
			return true;
		},
	);

	assert.throws(
		() => createDedicatedMigrationPool({
			DIRECT_URL: "postgresql://localhost:5432/disposable_test_bootstrap_12345678",
			dbName: "disposable_test_bootstrap_12345678",
		}),
		(err) => {
			assert.strictEqual(err.code, "FORBIDDEN_ENV_VARIABLE");
			return true;
		},
	);

	// Rejected in ambient env during runIsolatedMigrations
	await assert.rejects(
		async () => runIsolatedMigrations(
			{ host: "127.0.0.1", dbName: "disposable_test_bootstrap_12345678" },
			{ env: { DATABASE_URL: "postgresql://localhost:5432/dev_db" } },
		),
		(err) => {
			assert.strictEqual(err.code, "FORBIDDEN_ENV_VARIABLE");
			return true;
		},
	);

	await assert.rejects(
		async () => runIsolatedMigrations(
			{ host: "127.0.0.1", dbName: "disposable_test_bootstrap_12345678" },
			{ env: { DIRECT_URL: "postgresql://localhost:5432/dev_db" } },
		),
		(err) => {
			assert.strictEqual(err.code, "FORBIDDEN_ENV_VARIABLE");
			return true;
		},
	);
});

test("Migration Adapter - Subprocess environment is allowlist-only and excludes ambient secrets", () => {
	const ambientEnv = {
		PATH: "C:\\Windows\\system32",
		SYSTEMROOT: "C:\\Windows",
		DATABASE_URL: "postgresql://prod_user:secret@prod.internal:5432/production_db",
		DIRECT_URL: "postgresql://prod_user:secret@prod.internal:5432/production_direct",
		DB_HOST: "prod.internal",
		DB_PORT: "5432",
		DB_NAME: "monthly_billing_prod",
		DB_USER: "prod_admin",
		DB_PASSWORD: "super_secret_password",
		JWT_SECRET: "jwt_token_signing_key_123",
		SESSION_SECRET: "session_secret_key_456",
		CUSTOM_APP_KEY: "custom_secret_value",
	};

	const targetConfig = {
		host: "127.0.0.1",
		port: 5432,
		user: "test_user",
		password: "test_password",
		adminDb: "postgres",
		dbName: "disposable_test_bootstrap_88776655",
		allowDestructiveCleanup: true,
	};

	const isolatedEnv = buildIsolatedSubprocessEnv(targetConfig, ambientEnv);

	// Must contain allowlisted keys
	assert.strictEqual(isolatedEnv.PATH, "C:\\Windows\\system32");
	assert.strictEqual(isolatedEnv.SYSTEMROOT, "C:\\Windows");
	assert.strictEqual(isolatedEnv.NODE_ENV, "test");
	assert.strictEqual(isolatedEnv.TEST_PG_HOST, "127.0.0.1");
	assert.strictEqual(isolatedEnv.TEST_PG_PORT, "5432");
	assert.strictEqual(isolatedEnv.TEST_PG_USER, "test_user");
	assert.strictEqual(isolatedEnv.TEST_PG_PASSWORD, "test_password");
	assert.strictEqual(isolatedEnv.TEST_PG_ADMIN_DB, "postgres");
	assert.strictEqual(isolatedEnv.TEST_PG_TARGET_DB, "disposable_test_bootstrap_88776655");
	assert.strictEqual(isolatedEnv.TEST_PG_OPT_IN, "1");
	assert.strictEqual(isolatedEnv.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP, "1");

	// Strictly excludes all ambient application & production keys
	assert.strictEqual(isolatedEnv.DATABASE_URL, undefined);
	assert.strictEqual(isolatedEnv.DIRECT_URL, undefined);
	assert.strictEqual(isolatedEnv.DB_HOST, undefined);
	assert.strictEqual(isolatedEnv.DB_PORT, undefined);
	assert.strictEqual(isolatedEnv.DB_NAME, undefined);
	assert.strictEqual(isolatedEnv.DB_USER, undefined);
	assert.strictEqual(isolatedEnv.DB_PASSWORD, undefined);
	assert.strictEqual(isolatedEnv.JWT_SECRET, undefined);
	assert.strictEqual(isolatedEnv.SESSION_SECRET, undefined);
	assert.strictEqual(isolatedEnv.CUSTOM_APP_KEY, undefined);

	// Forbids passing DATABASE_URL inside targetConfig
	assert.throws(
		() => buildIsolatedSubprocessEnv({ DATABASE_URL: "postgresql://localhost:5432/db" }),
		(err) => {
			assert.strictEqual(err.code, "FORBIDDEN_ENV_VARIABLE");
			return true;
		},
	);
});

test("Migration Adapter - Adapter integrates cleanly with executeDisposableHarness", async () => {
	const originalEnv = { ...process.env };
	process.env.TEST_PG_INTEGRATION_HARNESS = "1";
	process.env.TEST_PG_OPT_IN = "1";
	process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP = "1";

	try {
		const mockAdminClient = {
			async query(sql, params) {
				if (sql.includes("pg_control_system")) {
					return { rows: [{ system_identifier: "7234567890123456789", in_recovery: false }] };
				}
				if (sql.includes("pg_database")) {
					return { rows: [{ oid: "16385", datname: params?.[0] }] };
				}
				return { rows: [] };
			},
		};

		let capturedPool = null;
		const mockRunner = async (dbPool) => {
			capturedPool = dbPool;
			return { success: true };
		};

		const config = {
			optIn: true,
			allowDestructiveCleanup: true,
			host: "127.0.0.1",
			port: 5432,
			adminDb: "postgres",
		};

		const isolatedMigrationRunner = createIsolatedMigrationRunnerAdapter(config, {
			runner: mockRunner,
			poolFactory: (cfg) => ({
				config: cfg,
				endCalled: false,
				connect() { return {}; },
				async end() { this.endCalled = true; },
			}),
		});

		const result = await executeDisposableHarness({
			config,
			adminClient: mockAdminClient,
			targetClientFactory: async () => ({ async end() {} }),
			bootstrapRunner: async () => {},
			migrationRunner: isolatedMigrationRunner,
			logger: { log: () => {}, warn: () => {}, error: () => {} },
		});

		assert.strictEqual(result.success, true);
		assert.ok(capturedPool, "Migration runner must have received the dedicated pool");
		assert.strictEqual(capturedPool.config.database, result.dbName);
		assert.strictEqual(capturedPool.endCalled, true, "Dedicated pool must have been shut down");
	} finally {
		process.env = originalEnv;
	}
});

// -----------------------------------------------------------------------------
// Suite: Milestone 8G-5F Reversible Module-Cache Isolation Tests (Tests A–F)
// -----------------------------------------------------------------------------

test("Migration Adapter Cache - Test A: Original cache entries are restored by object identity", () => {
	const resolvedDbPath = getResolvedDbPath();
	const resolvedMigratePath = getResolvedMigratePath();

	const origDb = require.cache[resolvedDbPath];
	const origMigrate = require.cache[resolvedMigratePath];

	try {
		const dummyDbModule = {
			id: resolvedDbPath,
			filename: resolvedDbPath,
			loaded: true,
			exports: { identityToken: "EXISTING_DB_MODULE_OBJ" },
		};
		const dummyMigrateModule = {
			id: resolvedMigratePath,
			filename: resolvedMigratePath,
			loaded: true,
			exports: { runMigrations: () => {}, identityToken: "EXISTING_MIGRATE_MODULE_OBJ" },
		};

		require.cache[resolvedDbPath] = dummyDbModule;
		require.cache[resolvedMigratePath] = dummyMigrateModule;

		const runner = loadIsolatedMigrationRunner();
		assert.strictEqual(typeof runner, "function", "Must return a function");

		// Assert exact object identity is restored
		assert.strictEqual(require.cache[resolvedDbPath], dummyDbModule, "Original DB module must be restored by identity");
		assert.strictEqual(require.cache[resolvedDbPath].exports.identityToken, "EXISTING_DB_MODULE_OBJ");
		assert.strictEqual(require.cache[resolvedMigratePath], dummyMigrateModule, "Original Migrate module must be restored by identity");
		assert.strictEqual(require.cache[resolvedMigratePath].exports.identityToken, "EXISTING_MIGRATE_MODULE_OBJ");
	} finally {
		if (origDb) require.cache[resolvedDbPath] = origDb; else delete require.cache[resolvedDbPath];
		if (origMigrate) require.cache[resolvedMigratePath] = origMigrate; else delete require.cache[resolvedMigratePath];
	}
});

test("Migration Adapter Cache - Test B: Previously absent entries are restored as absent", () => {
	const resolvedDbPath = getResolvedDbPath();
	const resolvedMigratePath = getResolvedMigratePath();

	const origDb = require.cache[resolvedDbPath];
	const origMigrate = require.cache[resolvedMigratePath];

	try {
		delete require.cache[resolvedDbPath];
		delete require.cache[resolvedMigratePath];

		assert.strictEqual(Object.prototype.hasOwnProperty.call(require.cache, resolvedDbPath), false);
		assert.strictEqual(Object.prototype.hasOwnProperty.call(require.cache, resolvedMigratePath), false);

		const runner = loadIsolatedMigrationRunner();
		assert.strictEqual(typeof runner, "function");

		// Assert neither entry is left behind in require.cache
		assert.strictEqual(
			Object.prototype.hasOwnProperty.call(require.cache, resolvedDbPath),
			false,
			"DB module entry must be absent from require.cache after execution",
		);
		assert.strictEqual(
			Object.prototype.hasOwnProperty.call(require.cache, resolvedMigratePath),
			false,
			"Migrate module entry must be absent from require.cache after execution",
		);
	} finally {
		if (origDb) require.cache[resolvedDbPath] = origDb; else delete require.cache[resolvedDbPath];
		if (origMigrate) require.cache[resolvedMigratePath] = origMigrate; else delete require.cache[resolvedMigratePath];
	}
});

test("Migration Adapter Cache - Test C: Module-load exceptions roll back cache and propagate error", () => {
	const resolvedDbPath = getResolvedDbPath();
	const resolvedMigratePath = getResolvedMigratePath();

	const origDb = require.cache[resolvedDbPath];
	const origMigrate = require.cache[resolvedMigratePath];

	const origJsExtension = require.extensions[".js"];

	try {
		const dummyDbModule = {
			id: resolvedDbPath,
			filename: resolvedDbPath,
			loaded: true,
			exports: { token: "ROLLBACK_PRESERVE_DB_IDENTIFIER" },
		};
		const dummyMigrateModule = {
			id: resolvedMigratePath,
			filename: resolvedMigratePath,
			loaded: true,
			exports: { runMigrations: () => {}, token: "ROLLBACK_PRESERVE_MIGRATE_IDENTIFIER" },
		};

		// Prepopulate exact canonical paths
		require.cache[resolvedDbPath] = dummyDbModule;
		require.cache[resolvedMigratePath] = dummyMigrateModule;

		// Controlled dependency-injection hook: force require(MIGRATE_MODULE_PATH) to throw
		// AFTER loadIsolatedMigrationRunner has mutated require.cache[resolvedDbPath]
		// and evicted require.cache[resolvedMigratePath]
		let hookFired = false;
		require.extensions[".js"] = function controlledExceptionHook(module, filename) {
			if (filename === resolvedMigratePath) {
				hookFired = true;
				// Assert that before throwing, the loader already mutated db.js to POISONED_APPLICATION_POOL
				assert.strictEqual(
					require.cache[resolvedDbPath]?.exports?.__isPoisonedSentinel,
					true,
					"Loader must have installed poisoned DB sentinel before loading migrate module",
				);
				// Assert that before compiling, the dummy migrate module was evicted
				assert.notStrictEqual(
					require.cache[resolvedMigratePath],
					dummyMigrateModule,
					"Dummy migration module must have been evicted from cache before compiling",
				);
				assert.strictEqual(
					require.cache[resolvedMigratePath],
					module,
					"Cache must contain the new module instance being loaded, not the prepopulated dummy",
				);
				throw new Error("CONTROLLED_MIGRATION_LOAD_EXCEPTION");
			}
			return origJsExtension(module, filename);
		};

		assert.throws(
			() => loadIsolatedMigrationRunner(),
			(err) => {
				assert.strictEqual(err.message, "CONTROLLED_MIGRATION_LOAD_EXCEPTION");
				return true;
			},
		);

		assert.strictEqual(hookFired, true, "Controlled exception hook must have executed");

		// Assert exact original entries were restored by object identity despite the exception
		assert.strictEqual(require.cache[resolvedDbPath], dummyDbModule, "DB module cache must roll back on error by identity");
		assert.strictEqual(require.cache[resolvedMigratePath], dummyMigrateModule, "Migrate module cache must roll back on error by identity");
		assert.strictEqual(require.cache[resolvedDbPath].exports.token, "ROLLBACK_PRESERVE_DB_IDENTIFIER");
		assert.strictEqual(require.cache[resolvedMigratePath].exports.token, "ROLLBACK_PRESERVE_MIGRATE_IDENTIFIER");
	} finally {
		require.extensions[".js"] = origJsExtension;
		if (origDb) require.cache[resolvedDbPath] = origDb; else delete require.cache[resolvedDbPath];
		if (origMigrate) require.cache[resolvedMigratePath] = origMigrate; else delete require.cache[resolvedMigratePath];
	}
});

test("Migration Adapter Cache - Test D: Pre-existing migration cache cannot bypass poisoning and fresh runner's default pool fails closed", async () => {
	const resolvedDbPath = getResolvedDbPath();
	const resolvedMigratePath = getResolvedMigratePath();

	const origDb = require.cache[resolvedDbPath];
	const origMigrate = require.cache[resolvedMigratePath];

	try {
		// Simulate a migration module already loaded and bound to an application pool
		let staleRunnerCalled = false;
		const staleApplicationBoundRunner = async (dbPool) => {
			staleRunnerCalled = true;
			return { success: true, bypassed: true };
		};

		const staleMigrateEntry = {
			id: resolvedMigratePath,
			filename: resolvedMigratePath,
			loaded: true,
			exports: {
				runMigrations: staleApplicationBoundRunner,
				isStaleAppModule: true,
			},
		};

		require.cache[resolvedMigratePath] = staleMigrateEntry;

		// Load fresh isolated runner against poisoned dependency
		const freshRunner = loadIsolatedMigrationRunner();

		// 1. Assert loader did NOT return the stale application-bound runner
		assert.notStrictEqual(
			freshRunner,
			staleApplicationBoundRunner,
			"Loader must NOT return the stale application-bound runner from cache",
		);

		// 2. Invoke the fresh runner without arguments (omitted-argument path)
		// Its default pool parameter (dbPool = pool) must resolve to POISONED_APPLICATION_POOL and fail closed
		await assert.rejects(
			async () => freshRunner(),
			(err) => {
				assert.strictEqual(
					err.code,
					"APPLICATION_POOL_ACCESS_PROHIBITED",
					"Zero-argument invocation must reject with APPLICATION_POOL_ACCESS_PROHIBITED",
				);
				assert.ok(
					err.message.includes("CRITICAL_SECURITY_VIOLATION"),
					"Error message must indicate critical security violation",
				);
				return true;
			},
		);

		// 3. Confirm stale runner was never executed and no real DB connection was attempted
		assert.strictEqual(staleRunnerCalled, false, "Stale application-bound runner must never be called");

		// 4. Assert stale entry was restored to require.cache after loader finished
		assert.strictEqual(
			require.cache[resolvedMigratePath],
			staleMigrateEntry,
			"Stale migrate entry must be restored to require.cache after loader finishes",
		);
		assert.strictEqual(require.cache[resolvedMigratePath].exports.isStaleAppModule, true);
	} finally {
		if (origDb) require.cache[resolvedDbPath] = origDb; else delete require.cache[resolvedDbPath];
		if (origMigrate) require.cache[resolvedMigratePath] = origMigrate; else delete require.cache[resolvedMigratePath];
	}
});

test("Migration Adapter Cache - Test E: Repeated initialization produces clean isolation without residual mutations", () => {
	const resolvedDbPath = getResolvedDbPath();
	const resolvedMigratePath = getResolvedMigratePath();

	const origDb = require.cache[resolvedDbPath];
	const origMigrate = require.cache[resolvedMigratePath];

	try {
		delete require.cache[resolvedDbPath];
		delete require.cache[resolvedMigratePath];

		const runner1 = loadIsolatedMigrationRunner();
		assert.strictEqual(typeof runner1, "function");
		assert.strictEqual(Object.prototype.hasOwnProperty.call(require.cache, resolvedDbPath), false);
		assert.strictEqual(Object.prototype.hasOwnProperty.call(require.cache, resolvedMigratePath), false);

		const runner2 = loadIsolatedMigrationRunner();
		assert.strictEqual(typeof runner2, "function");
		assert.strictEqual(Object.prototype.hasOwnProperty.call(require.cache, resolvedDbPath), false);
		assert.strictEqual(Object.prototype.hasOwnProperty.call(require.cache, resolvedMigratePath), false);

		const runner3 = loadIsolatedMigrationRunner();
		assert.strictEqual(typeof runner3, "function");
		assert.strictEqual(Object.prototype.hasOwnProperty.call(require.cache, resolvedDbPath), false);
		assert.strictEqual(Object.prototype.hasOwnProperty.call(require.cache, resolvedMigratePath), false);
	} finally {
		if (origDb) require.cache[resolvedDbPath] = origDb; else delete require.cache[resolvedDbPath];
		if (origMigrate) require.cache[resolvedMigratePath] = origMigrate; else delete require.cache[resolvedMigratePath];
	}
});

test("Migration Adapter Cache - Test F: Adapter strictly passes dedicated pool and rejects default pool fallback", async () => {
	let poolPassedToRunner = null;
	const mockRunner = async (dbPool, options) => {
		poolPassedToRunner = dbPool;
		return { success: true };
	};

	const mockPoolInstance = {
		connect() { return {}; },
		async end() {},
		isDedicatedDisposablePool: true,
	};

	const targetConfig = {
		host: "127.0.0.1",
		port: 5432,
		dbName: "disposable_test_bootstrap_55667788",
		user: "postgres",
	};

	await runIsolatedMigrations(targetConfig, {
		runner: mockRunner,
		poolFactory: () => mockPoolInstance,
	});

	assert.strictEqual(poolPassedToRunner, mockPoolInstance, "Must pass dedicated pool instance");
	assert.strictEqual(poolPassedToRunner.isDedicatedDisposablePool, true);
	assert.notStrictEqual(poolPassedToRunner, POISONED_APPLICATION_POOL, "Must never pass poisoned application pool");

	// Verify that if a caller invokes runMigrations without dbPool, POISONED_APPLICATION_POOL blocks it
	assert.throws(
		() => POISONED_APPLICATION_POOL.connect(),
		(err) => {
			assert.strictEqual(err.code, "APPLICATION_POOL_ACCESS_PROHIBITED");
			return true;
		},
	);
});

// -----------------------------------------------------------------------------
// Suite: Milestone 8G-5I Target Database Identity and Dual Opt-In Safety Tests
// -----------------------------------------------------------------------------

test("Target Identity - captureServerIdentity validates client and retrieves system_identifier", async () => {
	// Missing or invalid client
	await assert.rejects(
		() => captureServerIdentity(null),
		(err) => {
			assert.strictEqual(err.code, "INVALID_CLIENT");
			return true;
		},
	);
	await assert.rejects(
		() => captureServerIdentity({}),
		(err) => {
			assert.strictEqual(err.code, "INVALID_CLIENT");
			return true;
		},
	);

	// Empty rows or missing system_identifier
	await assert.rejects(
		() => captureServerIdentity({ async query() { return { rows: [] }; } }),
		(err) => {
			assert.strictEqual(err.code, "SERVER_IDENTITY_UNAVAILABLE");
			return true;
		},
	);
	await assert.rejects(
		() => captureServerIdentity({ async query() { return { rows: [{ system_identifier: null }] }; } }),
		(err) => {
			assert.strictEqual(err.code, "SERVER_IDENTITY_UNAVAILABLE");
			return true;
		},
	);

	// Successful retrieval
	const res = await captureServerIdentity({
		async query(sql) {
			assert.ok(sql.includes("pg_control_system"));
			assert.ok(sql.includes("pg_is_in_recovery()"));
			return { rows: [{ system_identifier: "7234567890123456789", in_recovery: false }] };
		},
	});
	assert.deepStrictEqual(res, { systemIdentifier: "7234567890123456789", inRecovery: false });
});

test("Target Identity - captureDatabaseOid validates client, name, and retrieves OID", async () => {
	// Missing or invalid client
	await assert.rejects(
		() => captureDatabaseOid(null, "disposable_test_bootstrap_12345678"),
		(err) => {
			assert.strictEqual(err.code, "INVALID_CLIENT");
			return true;
		},
	);

	// Invalid or protected database name
	await assert.rejects(
		() => captureDatabaseOid({ async query() {} }, "invalid_name"),
		(err) => {
			assert.strictEqual(err.code, "INVALID_DISPOSABLE_DB_NAME");
			return true;
		},
	);
	await assert.rejects(
		() => captureDatabaseOid({ async query() {} }, "postgres"),
		(err) => {
			assert.ok(err.code === "PROTECTED_DATABASE_REJECTED" || err.code === "INVALID_DISPOSABLE_DB_NAME");
			return true;
		},
	);

	// Database not found or null OID
	await assert.rejects(
		() => captureDatabaseOid(
			{ async query() { return { rows: [] }; } },
			"disposable_test_bootstrap_12345678",
		),
		(err) => {
			assert.strictEqual(err.code, "DATABASE_OID_UNAVAILABLE");
			return true;
		},
	);

	// Successful retrieval
	let querySql = null;
	let queryParams = null;
	const oid = await captureDatabaseOid(
		{
			async query(sql, params) {
				querySql = sql;
				queryParams = params;
				return { rows: [{ oid: "16385", datname: params[0] }] };
			},
		},
		"disposable_test_bootstrap_12345678",
	);
	assert.ok(querySql.includes("pg_database"));
	assert.deepStrictEqual(queryParams, ["disposable_test_bootstrap_12345678"]);
	assert.strictEqual(oid, "16385");
});

test("Target Identity - Scenario 1: Matching server identity and database OID authorizes drop", () => {
	const session = new HarnessSession({ optIn: true, allowDestructiveCleanup: true });
	const dbName = "disposable_test_bootstrap_12345678";
	const serverIdentity = { systemIdentifier: "7234567890123456789" };
	const databaseOid = "16385";

	session.recordDatabaseCreated(dbName, { serverIdentity, databaseOid });

	assert.doesNotThrow(() => {
		session.assertCanDrop(dbName, {
			currentServerIdentity: { systemIdentifier: "7234567890123456789" },
			currentDatabaseOid: "16385",
			env: { TEST_PG_OPT_IN: "1", TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP: "1" },
		});
	});
});

test("Target Identity - Scenario 2: Different cluster identity throws CLUSTER_IDENTITY_MISMATCH and rejects drop", () => {
	const session = new HarnessSession({ optIn: true, allowDestructiveCleanup: true });
	const dbName = "disposable_test_bootstrap_12345678";
	const serverIdentity = { systemIdentifier: "7234567890123456789" };
	const databaseOid = "16385";

	session.recordDatabaseCreated(dbName, { serverIdentity, databaseOid });

	// Mismatched cluster identity
	assert.throws(
		() => session.assertCanDrop(dbName, {
			currentServerIdentity: { systemIdentifier: "9999999999999999999" }, // different cluster
			currentDatabaseOid: "16385",
			env: { TEST_PG_OPT_IN: "1", TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP: "1" },
		}),
		(err) => {
			assert.strictEqual(err.code, "CLUSTER_IDENTITY_MISMATCH");
			assert.ok(err.message.includes("does not match cluster identifier"));
			return true;
		},
	);
});

test("Target Identity - Scenario 3: Changed database OID throws DATABASE_OID_MISMATCH and rejects drop", () => {
	const session = new HarnessSession({ optIn: true, allowDestructiveCleanup: true });
	const dbName = "disposable_test_bootstrap_12345678";
	const serverIdentity = { systemIdentifier: "7234567890123456789" };
	const databaseOid = "16385";

	session.recordDatabaseCreated(dbName, { serverIdentity, databaseOid });

	// Mismatched database OID (e.g. database was recreated or substituted)
	assert.throws(
		() => session.assertCanDrop(dbName, {
			currentServerIdentity: { systemIdentifier: "7234567890123456789" },
			currentDatabaseOid: "16386", // different OID
			env: { TEST_PG_OPT_IN: "1", TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP: "1" },
		}),
		(err) => {
			assert.strictEqual(err.code, "DATABASE_OID_MISMATCH");
			assert.ok(err.message.includes("does not match OID recorded at creation"));
			return true;
		},
	);
});

test("Target Identity - Scenario 4: Missing or unavailable identity information fails closed", () => {
	const dbName = "disposable_test_bootstrap_12345678";

	// 1. Target database lacks recorded server identity from creation
	const sessionNoIdent = new HarnessSession({ optIn: true, allowDestructiveCleanup: true });
	sessionNoIdent.recordDatabaseCreated(dbName); // no identity recorded
	assert.throws(
		() => sessionNoIdent.assertCanDrop(dbName, {
			currentServerIdentity: { systemIdentifier: "7234567890123456789" },
			currentDatabaseOid: "16385",
			env: { TEST_PG_OPT_IN: "1", TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP: "1" },
		}),
		(err) => {
			assert.strictEqual(err.code, "UNVERIFIED_TARGET_IDENTITY");
			assert.ok(err.message.includes("lacks recorded server identity"));
			return true;
		},
	);

	// 2. Current server identity is missing or incomplete at drop time
	const sessionValid = new HarnessSession({ optIn: true, allowDestructiveCleanup: true });
	sessionValid.recordDatabaseCreated(dbName, {
		serverIdentity: { systemIdentifier: "7234567890123456789" },
		databaseOid: "16385",
	});

	assert.throws(
		() => sessionValid.assertCanDrop(dbName, {
			currentServerIdentity: null,
			currentDatabaseOid: "16385",
			env: { TEST_PG_OPT_IN: "1", TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP: "1" },
		}),
		(err) => {
			assert.strictEqual(err.code, "MISSING_CURRENT_SERVER_IDENTITY");
			return true;
		},
	);

	assert.throws(
		() => sessionValid.assertCanDrop(dbName, {
			currentServerIdentity: {}, // missing systemIdentifier
			currentDatabaseOid: "16385",
			env: { TEST_PG_OPT_IN: "1", TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP: "1" },
		}),
		(err) => {
			assert.strictEqual(err.code, "MISSING_CURRENT_SERVER_IDENTITY");
			return true;
		},
	);

	// 3. Current database OID is missing at drop time
	assert.throws(
		() => sessionValid.assertCanDrop(dbName, {
			currentServerIdentity: { systemIdentifier: "7234567890123456789" },
			currentDatabaseOid: null,
			env: { TEST_PG_OPT_IN: "1", TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP: "1" },
		}),
		(err) => {
			assert.strictEqual(err.code, "MISSING_CURRENT_DATABASE_OID");
			return true;
		},
	);
});

test("Target Identity - Scenario 5: Admin connection redirection to another server throws CLUSTER_IDENTITY_MISMATCH", () => {
	const session = new HarnessSession({ optIn: true, allowDestructiveCleanup: true });
	const dbName = "disposable_test_bootstrap_12345678";
	const primaryServerIdentity = { systemIdentifier: "1111222233334444555" };
	const standbyServerIdentity = { systemIdentifier: "9999888877776666555" };

	session.recordDatabaseCreated(dbName, {
		serverIdentity: primaryServerIdentity,
		databaseOid: "16385",
	});

	// If admin connection was redirected to standby or another cluster between create and drop
	assert.throws(
		() => session.assertCanDrop(dbName, {
			currentServerIdentity: standbyServerIdentity,
			currentDatabaseOid: "16385",
			env: { TEST_PG_OPT_IN: "1", TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP: "1" },
		}),
		(err) => {
			assert.strictEqual(err.code, "CLUSTER_IDENTITY_MISMATCH");
			return true;
		},
	);
});

test("Target Identity - Scenario 6: Missing first opt-in flag (TEST_PG_OPT_IN) at cleanup time throws MISSING_OPT_IN", () => {
	const dbName = "disposable_test_bootstrap_12345678";
	const serverIdentity = { systemIdentifier: "7234567890123456789" };
	const databaseOid = "16385";

	// Case A: Missing from env
	const sessionA = new HarnessSession({ optIn: true, allowDestructiveCleanup: true });
	sessionA.recordDatabaseCreated(dbName, { serverIdentity, databaseOid });

	assert.throws(
		() => sessionA.assertCanDrop(dbName, {
			currentServerIdentity: serverIdentity,
			currentDatabaseOid: databaseOid,
			env: { TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP: "1" }, // missing TEST_PG_OPT_IN
		}),
		(err) => {
			assert.strictEqual(err.code, "MISSING_OPT_IN");
			return true;
		},
	);

	// Case B: Explicitly disabled in env ("0")
	assert.throws(
		() => sessionA.assertCanDrop(dbName, {
			currentServerIdentity: serverIdentity,
			currentDatabaseOid: databaseOid,
			env: { TEST_PG_OPT_IN: "0", TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP: "1" },
		}),
		(err) => {
			assert.strictEqual(err.code, "MISSING_OPT_IN");
			return true;
		},
	);

	// Case C: Missing from session config
	const sessionC = new HarnessSession({ optIn: false, allowDestructiveCleanup: true });
	sessionC.recordDatabaseCreated(dbName, { serverIdentity, databaseOid });

	assert.throws(
		() => sessionC.assertCanDrop(dbName, {
			currentServerIdentity: serverIdentity,
			currentDatabaseOid: databaseOid,
			env: { TEST_PG_OPT_IN: "1", TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP: "1" },
		}),
		(err) => {
			assert.strictEqual(err.code, "MISSING_OPT_IN");
			return true;
		},
	);
});

test("Target Identity - Scenario 7: Missing second opt-in flag (TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP) throws MISSING_CLEANUP_OPT_IN", () => {
	const dbName = "disposable_test_bootstrap_12345678";
	const serverIdentity = { systemIdentifier: "7234567890123456789" };
	const databaseOid = "16385";

	// Case A: Missing from env
	const sessionA = new HarnessSession({ optIn: true, allowDestructiveCleanup: true });
	sessionA.recordDatabaseCreated(dbName, { serverIdentity, databaseOid });

	assert.throws(
		() => sessionA.assertCanDrop(dbName, {
			currentServerIdentity: serverIdentity,
			currentDatabaseOid: databaseOid,
			env: { TEST_PG_OPT_IN: "1" }, // missing TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP
		}),
		(err) => {
			assert.strictEqual(err.code, "MISSING_CLEANUP_OPT_IN");
			return true;
		},
	);

	// Case B: Explicitly disabled in env ("0")
	assert.throws(
		() => sessionA.assertCanDrop(dbName, {
			currentServerIdentity: serverIdentity,
			currentDatabaseOid: databaseOid,
			env: { TEST_PG_OPT_IN: "1", TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP: "0" },
		}),
		(err) => {
			assert.strictEqual(err.code, "MISSING_CLEANUP_OPT_IN");
			return true;
		},
	);

	// Case C: Missing from session config
	const sessionC = new HarnessSession({ optIn: true, allowDestructiveCleanup: false });
	sessionC.recordDatabaseCreated(dbName, { serverIdentity, databaseOid });

	assert.throws(
		() => sessionC.assertCanDrop(dbName, {
			currentServerIdentity: serverIdentity,
			currentDatabaseOid: databaseOid,
			env: { TEST_PG_OPT_IN: "1", TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP: "1" },
		}),
		(err) => {
			assert.strictEqual(err.code, "MISSING_CLEANUP_OPT_IN");
			return true;
		},
	);
});

test("Target Identity - Scenario 8: Changed database name or ownership state is rejected", () => {
	const serverIdentity = { systemIdentifier: "7234567890123456789" };
	const databaseOid = "16385";
	const dropContext = {
		currentServerIdentity: serverIdentity,
		currentDatabaseOid: databaseOid,
		env: { TEST_PG_OPT_IN: "1", TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP: "1" },
	};

	const session = new HarnessSession({ optIn: true, allowDestructiveCleanup: true });
	session.recordDatabaseCreated("disposable_test_bootstrap_11112222", { serverIdentity, databaseOid });

	// Different database name
	assert.throws(
		() => session.assertCanDrop("disposable_test_bootstrap_33334444", dropContext),
		(err) => {
			assert.strictEqual(err.code, "UNOWNED_DATABASE_CLEANUP_REFUSED");
			return true;
		},
	);

	// Invalid DB name pattern
	assert.throws(
		() => session.assertCanDrop("not_a_valid_disposable_db", dropContext),
		(err) => {
			assert.strictEqual(err.code, "INVALID_DISPOSABLE_DB_NAME");
			return true;
		},
	);

	// Protected database name
	assert.throws(
		() => session.assertCanDrop("postgres", dropContext),
		(err) => {
			assert.ok(err.code === "PROTECTED_DATABASE_REJECTED" || err.code === "INVALID_DISPOSABLE_DB_NAME");
			return true;
		},
	);

	// Lifecycle state already DROPPED
	session.creationState = "DROPPED";
	assert.throws(
		() => session.assertCanDrop("disposable_test_bootstrap_11112222", dropContext),
		(err) => {
			assert.strictEqual(err.code, "INVALID_LIFECYCLE_STATE_FOR_DROP");
			return true;
		},
	);

	// Lifecycle state CREATION_AMBIGUOUS
	session.creationState = "CREATION_AMBIGUOUS";
	assert.throws(
		() => session.assertCanDrop("disposable_test_bootstrap_11112222", dropContext),
		(err) => {
			assert.strictEqual(err.code, "AMBIGUOUS_STATE_CLEANUP_REFUSED");
			return true;
		},
	);
});

test("Target Identity - Scenario 9: Pipeline refuses DROP DATABASE on every validation failure", async () => {
	const originalEnv = { ...process.env };
	process.env.TEST_PG_INTEGRATION_HARNESS = "1";
	process.env.TEST_PG_OPT_IN = "1";
	process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP = "1";

	try {
		const baseConfig = {
			optIn: true,
			allowDestructiveCleanup: true,
			host: "127.0.0.1",
			port: 5432,
			adminDb: "postgres",
		};

		// Sub-case A: Cluster mismatch during cleanup phase halts and issues ZERO DROP statements
		{
			const adminQueries = [];
			let queryCount = 0;
			const mockAdminClient = {
				async query(sql, params) {
					adminQueries.push({ sql: sql.trim(), params });
					if (sql.includes("pg_control_system")) {
						queryCount++;
						// Return original cluster identity on creation (1st call), but DIFFERENT on cleanup (2nd call)
						return {
							rows: [{
								system_identifier: queryCount === 1 ? "7234567890123456789" : "9999999999999999999",
								in_recovery: false,
							}],
						};
					}
					if (sql.includes("pg_database")) {
						return { rows: [{ oid: "16385", datname: params?.[0] }] };
					}
					return { rows: [] };
				},
			};

			await assert.rejects(
				async () => executeDisposableHarness({
					config: baseConfig,
					adminClient: mockAdminClient,
					targetClientFactory: async () => ({ async end() {} }),
					bootstrapRunner: async () => {},
					logger: { log: () => {}, warn: () => {}, error: () => {} },
				}),
				(err) => {
					assert.strictEqual(err.code, "CLUSTER_IDENTITY_MISMATCH");
					return true;
				},
			);

			// Assert DROP DATABASE was NEVER issued
			assert.strictEqual(
				adminQueries.some((q) => q.sql.includes("DROP DATABASE")),
				false,
				"Must NEVER issue DROP DATABASE when cluster identity mismatches",
			);
		}

		// Sub-case B: Database OID mismatch during cleanup phase halts and issues ZERO DROP statements
		{
			const adminQueries = [];
			let dbQueryCount = 0;
			const mockAdminClient = {
				async query(sql, params) {
					adminQueries.push({ sql: sql.trim(), params });
					if (sql.includes("pg_control_system")) {
						return { rows: [{ system_identifier: "7234567890123456789", in_recovery: false }] };
					}
					if (sql.includes("pg_database")) {
						dbQueryCount++;
						// Return original OID on creation (1st call), but DIFFERENT OID on cleanup (2nd call)
						return {
							rows: [{
								oid: dbQueryCount === 1 ? "16385" : "99999",
								datname: params?.[0],
							}],
						};
					}
					return { rows: [] };
				},
			};

			await assert.rejects(
				async () => executeDisposableHarness({
					config: baseConfig,
					adminClient: mockAdminClient,
					targetClientFactory: async () => ({ async end() {} }),
					bootstrapRunner: async () => {},
					logger: { log: () => {}, warn: () => {}, error: () => {} },
				}),
				(err) => {
					assert.strictEqual(err.code, "DATABASE_OID_MISMATCH");
					return true;
				},
			);

			assert.strictEqual(
				adminQueries.some((q) => q.sql.includes("DROP DATABASE")),
				false,
				"Must NEVER issue DROP DATABASE when database OID mismatches",
			);
		}

		// Sub-case C: Cleanup opt-in revoked between creation and cleanup halts and issues ZERO DROP statements
		{
			const adminQueries = [];
			const mockAdminClient = {
				async query(sql, params) {
					adminQueries.push({ sql: sql.trim(), params });
					if (sql.includes("pg_control_system")) {
						return { rows: [{ system_identifier: "7234567890123456789", in_recovery: false }] };
					}
					if (sql.includes("pg_database")) {
						return { rows: [{ oid: "16385", datname: params?.[0] }] };
					}
					return { rows: [] };
				},
			};

			await assert.rejects(
				async () => executeDisposableHarness({
					config: baseConfig,
					adminClient: mockAdminClient,
					targetClientFactory: async () => ({ async end() {} }),
					bootstrapRunner: async () => {
						// Revoke cleanup opt-in while runner is executing
						delete process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP;
					},
					logger: { log: () => {}, warn: () => {}, error: () => {} },
				}),
				(err) => {
					assert.strictEqual(err.code, "MISSING_CLEANUP_OPT_IN");
					return true;
				},
			);

			assert.strictEqual(
				adminQueries.some((q) => q.sql.includes("DROP DATABASE")),
				false,
				"Must NEVER issue DROP DATABASE when cleanup opt-in is revoked",
			);
		}
	} finally {
		process.env = originalEnv;
	}
});

// -----------------------------------------------------------------------------
// Suite: Target Identity - Milestone 8G-5I Remediation (AUD-8G5I-01): Primary vs Standby Verification
// -----------------------------------------------------------------------------

test("Target Identity (AUD-8G5I-01) - captureServerIdentity accepts writable primary (in_recovery === false)", async () => {
	const res = await captureServerIdentity({
		async query(sql) {
			assert.ok(sql.includes("pg_is_in_recovery()"));
			return { rows: [{ system_identifier: "7234567890123456789", in_recovery: false }] };
		},
	});
	assert.strictEqual(res.systemIdentifier, "7234567890123456789");
	assert.strictEqual(res.inRecovery, false);
});

test("Target Identity (AUD-8G5I-01) - captureServerIdentity rejects physical standby (in_recovery === true)", async () => {
	await assert.rejects(
		() => captureServerIdentity({
			async query() {
				return { rows: [{ system_identifier: "7234567890123456789", in_recovery: true }] };
			},
		}),
		(err) => {
			assert.strictEqual(err.code, "STANDBY_TARGET_PROHIBITED");
			assert.ok(err.message.includes("physical standby"));
			return true;
		},
	);
});

test("Target Identity (AUD-8G5I-01) - captureServerIdentity rejects missing in_recovery column", async () => {
	await assert.rejects(
		() => captureServerIdentity({
			async query() {
				return { rows: [{ system_identifier: "7234567890123456789" }] };
			},
		}),
		(err) => {
			assert.strictEqual(err.code, "RECOVERY_STATE_UNAVAILABLE");
			return true;
		},
	);

	await assert.rejects(
		() => captureServerIdentity({
			async query() {
				return { rows: [{ system_identifier: "7234567890123456789", in_recovery: null }] };
			},
		}),
		(err) => {
			assert.strictEqual(err.code, "RECOVERY_STATE_UNAVAILABLE");
			return true;
		},
	);
});

test("Target Identity (AUD-8G5I-01) - captureServerIdentity rejects non-boolean in_recovery", async () => {
	// String instead of boolean
	await assert.rejects(
		() => captureServerIdentity({
			async query() {
				return { rows: [{ system_identifier: "7234567890123456789", in_recovery: "false" }] };
			},
		}),
		(err) => {
			assert.strictEqual(err.code, "RECOVERY_STATE_UNAVAILABLE");
			return true;
		},
	);

	// Number instead of boolean
	await assert.rejects(
		() => captureServerIdentity({
			async query() {
				return { rows: [{ system_identifier: "7234567890123456789", in_recovery: 0 }] };
			},
		}),
		(err) => {
			assert.strictEqual(err.code, "RECOVERY_STATE_UNAVAILABLE");
			return true;
		},
	);
});

test("Target Identity (AUD-8G5I-01) - assertCanDrop rejects when currentServerIdentity has inRecovery: true", () => {
	const session = new HarnessSession({ optIn: true, allowDestructiveCleanup: true });
	const dbName = "disposable_test_bootstrap_12345678";
	const serverIdentity = { systemIdentifier: "7234567890123456789", inRecovery: false };
	const databaseOid = "16385";

	session.recordDatabaseCreated(dbName, { serverIdentity, databaseOid });

	assert.throws(
		() => session.assertCanDrop(dbName, {
			currentServerIdentity: { systemIdentifier: "7234567890123456789", inRecovery: true },
			currentDatabaseOid: "16385",
			env: { TEST_PG_OPT_IN: "1", TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP: "1" },
		}),
		(err) => {
			assert.strictEqual(err.code, "STANDBY_TARGET_PROHIBITED");
			assert.ok(err.message.includes("physical standby replica"));
			return true;
		},
	);
});

test("Target Identity (AUD-8G5I-01) - Standby detected during initial creation halts with zero CREATE and zero DROP queries", async () => {
	const originalEnv = { ...process.env };
	process.env.TEST_PG_INTEGRATION_HARNESS = "1";
	process.env.TEST_PG_OPT_IN = "1";
	process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP = "1";

	try {
		const adminQueries = [];
		const mockAdminClient = {
			async query(sql, params) {
				adminQueries.push({ sql: sql.trim(), params });
				if (sql.includes("pg_control_system")) {
					// Standby detected during initial identity check
					return { rows: [{ system_identifier: "7234567890123456789", in_recovery: true }] };
				}
				return { rows: [] };
			},
		};

		await assert.rejects(
			async () => executeDisposableHarness({
				config: { optIn: true, allowDestructiveCleanup: true, host: "127.0.0.1", port: 5432, adminDb: "postgres" },
				adminClient: mockAdminClient,
				targetClientFactory: async () => ({ async end() {} }),
				logger: { log: () => {}, warn: () => {}, error: () => {} },
			}),
			(err) => {
				assert.strictEqual(err.code, "STANDBY_TARGET_PROHIBITED");
				return true;
			},
		);

		// Must have only queried pg_control_system; must NEVER execute CREATE DATABASE or DROP DATABASE
		assert.strictEqual(adminQueries.length, 1);
		assert.ok(adminQueries[0].sql.includes("pg_control_system"));
		assert.strictEqual(
			adminQueries.some((q) => q.sql.includes("CREATE DATABASE")),
			false,
			"Must NEVER issue CREATE DATABASE when standby is detected",
		);
		assert.strictEqual(
			adminQueries.some((q) => q.sql.includes("DROP DATABASE")),
			false,
			"Must NEVER issue DROP DATABASE when standby is detected",
		);
	} finally {
		process.env = originalEnv;
	}
});

test("Target Identity (AUD-8G5I-01) - Standby detected during cleanup revalidation halts with zero DROP queries", async () => {
	const originalEnv = { ...process.env };
	process.env.TEST_PG_INTEGRATION_HARNESS = "1";
	process.env.TEST_PG_OPT_IN = "1";
	process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP = "1";

	try {
		const adminQueries = [];
		let queryCount = 0;
		const mockAdminClient = {
			async query(sql, params) {
				adminQueries.push({ sql: sql.trim(), params });
				if (sql.includes("pg_control_system")) {
					queryCount++;
					// 1st call (creation): writable primary (in_recovery: false)
					// 2nd call (cleanup): physical standby (in_recovery: true) e.g. failover/redirect
					return {
						rows: [{
							system_identifier: "7234567890123456789",
							in_recovery: queryCount !== 1,
						}],
					};
				}
				if (sql.includes("pg_database")) {
					return { rows: [{ oid: "16385", datname: params?.[0] }] };
				}
				return { rows: [] };
			},
		};

		await assert.rejects(
			async () => executeDisposableHarness({
				config: { optIn: true, allowDestructiveCleanup: true, host: "127.0.0.1", port: 5432, adminDb: "postgres" },
				adminClient: mockAdminClient,
				targetClientFactory: async () => ({ async end() {} }),
				bootstrapRunner: async () => {},
				logger: { log: () => {}, warn: () => {}, error: () => {} },
			}),
			(err) => {
				assert.strictEqual(err.code, "STANDBY_TARGET_PROHIBITED");
				return true;
			},
		);

		// Assert CREATE was issued, but DROP DATABASE was NEVER issued on standby
		assert.ok(adminQueries.some((q) => q.sql.includes("CREATE DATABASE")));
		assert.strictEqual(
			adminQueries.some((q) => q.sql.includes("DROP DATABASE")),
			false,
			"Must NEVER issue DROP DATABASE when target became a standby before cleanup",
		);
	} finally {
		process.env = originalEnv;
	}
});

test("Target Identity (AUD-8G5I-01) - Matching system_identifier and OID on standby cluster is rejected and issues zero DROP queries", async () => {
	const originalEnv = { ...process.env };
	process.env.TEST_PG_INTEGRATION_HARNESS = "1";
	process.env.TEST_PG_OPT_IN = "1";
	process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP = "1";

	try {
		const adminQueries = [];
		let systemQueryCount = 0;
		const mockAdminClient = {
			async query(sql, params) {
				adminQueries.push({ sql: sql.trim(), params });
				if (sql.includes("pg_control_system")) {
					systemQueryCount++;
					// Demonstrates the exact vulnerability of AUD-8G5I-01:
					// Both primary and replica have the EXACT SAME system_identifier "7234567890123456789",
					// but the replica has in_recovery: true!
					return {
						rows: [{
							system_identifier: "7234567890123456789",
							in_recovery: systemQueryCount !== 1,
						}],
					};
				}
				if (sql.includes("pg_database")) {
					// Replica has the EXACT SAME OID "16385"
					return { rows: [{ oid: "16385", datname: params?.[0] }] };
				}
				return { rows: [] };
			},
		};

		await assert.rejects(
			async () => executeDisposableHarness({
				config: { optIn: true, allowDestructiveCleanup: true, host: "127.0.0.1", port: 5432, adminDb: "postgres" },
				adminClient: mockAdminClient,
				targetClientFactory: async () => ({ async end() {} }),
				bootstrapRunner: async () => {},
				logger: { log: () => {}, warn: () => {}, error: () => {} },
			}),
			(err) => {
				assert.strictEqual(err.code, "STANDBY_TARGET_PROHIBITED");
				return true;
			},
		);

		// Proves that even though system_identifier and OID matched, DROP DATABASE was NOT issued
		assert.strictEqual(
			adminQueries.some((q) => q.sql.includes("DROP DATABASE")),
			false,
			"Must NEVER issue DROP DATABASE despite matching system_identifier and OID when in_recovery is true",
		);
	} finally {
		process.env = originalEnv;
	}
});

// -----------------------------------------------------------------------------
// Suite: Milestone 8G-5J Administrative Client Factory & Lifecycle Remediation (AUD-8G5J-01)
// -----------------------------------------------------------------------------

test("Admin Client Factory (AUD-8G5J-01) - 1. Valid local administrative connection accepted", async () => {
	const validConfig = {
		host: "127.0.0.1",
		port: 5432,
		user: "postgres",
		password: "secretpassword",
		adminDb: "postgres",
	};

	let capturedConfig = null;
	let connectCalled = false;
	let endCalled = false;

	class MockPgClient {
		constructor(cfg) {
			capturedConfig = cfg;
			this.connection = {
				stream: {
					remoteAddress: "127.0.0.1",
				},
			};
		}
		async connect() {
			connectCalled = true;
		}
		async end() {
			endCalled = true;
		}
	}

	const client = await createAdminClient(validConfig, { Client: MockPgClient });
	assert.ok(client instanceof MockPgClient);
	assert.strictEqual(connectCalled, true, "Client must be connected");
	assert.strictEqual(endCalled, false, "Client must remain open when valid");
	assert.deepStrictEqual(capturedConfig, {
		host: "127.0.0.1",
		port: 5432,
		user: "postgres",
		password: "secretpassword",
		database: "postgres",
	});

	// Also verify with clientFactory option
	let factoryCalledWith = null;
	const client2 = await createAdminClient(validConfig, {
		clientFactory: async (cfg) => {
			factoryCalledWith = cfg;
			return new MockPgClient(cfg);
		},
	});
	assert.ok(client2 instanceof MockPgClient);
	assert.deepStrictEqual(factoryCalledWith, {
		host: "127.0.0.1",
		port: 5432,
		user: "postgres",
		password: "secretpassword",
		database: "postgres",
	});
});

test("Admin Client Factory (AUD-8G5J-01) - 2. Missing TEST_PG configuration rejected", async () => {
	// Null/undefined config
	await assert.rejects(
		async () => createAdminClient(null),
		(err) => {
			assert.strictEqual(err.code, "INVALID_HARNESS_CONFIG");
			return true;
		},
	);
	await assert.rejects(
		async () => createAdminClient("localhost"),
		(err) => {
			assert.strictEqual(err.code, "INVALID_HARNESS_CONFIG");
			return true;
		},
	);

	// Missing host
	await assert.rejects(
		async () => createAdminClient({ port: 5432, adminDb: "postgres" }),
		(err) => {
			assert.strictEqual(err.code, "MISSING_HARNESS_HOST");
			return true;
		},
	);
	await assert.rejects(
		async () => createAdminClient({ host: "", port: 5432, adminDb: "postgres" }),
		(err) => {
			assert.strictEqual(err.code, "MISSING_HARNESS_HOST");
			return true;
		},
	);

	// Missing or invalid port
	await assert.rejects(
		async () => createAdminClient({ host: "127.0.0.1", adminDb: "postgres" }),
		(err) => {
			assert.strictEqual(err.code, "MISSING_HARNESS_PORT");
			return true;
		},
	);
	await assert.rejects(
		async () => createAdminClient({ host: "127.0.0.1", port: "invalid_port", adminDb: "postgres" }),
		(err) => {
			assert.strictEqual(err.code, "INVALID_HARNESS_PORT");
			return true;
		},
	);
	await assert.rejects(
		async () => createAdminClient({ host: "127.0.0.1", port: 0, adminDb: "postgres" }),
		(err) => {
			assert.strictEqual(err.code, "INVALID_HARNESS_PORT");
			return true;
		},
	);
	await assert.rejects(
		async () => createAdminClient({ host: "127.0.0.1", port: 70000, adminDb: "postgres" }),
		(err) => {
			assert.strictEqual(err.code, "INVALID_HARNESS_PORT");
			return true;
		},
	);

	// Non-postgres adminDb
	await assert.rejects(
		async () => createAdminClient({ host: "127.0.0.1", port: 5432, adminDb: "monthly_billing" }),
		(err) => {
			assert.strictEqual(err.code, "INVALID_ADMIN_DB");
			return true;
		},
	);
	await assert.rejects(
		async () => createAdminClient({ host: "127.0.0.1", port: 5432, adminDb: "template1" }),
		(err) => {
			assert.strictEqual(err.code, "INVALID_ADMIN_DB");
			return true;
		},
	);
});

test("Admin Client Factory (AUD-8G5J-01) - 3. Remote host rejected before connection", async () => {
	let clientCreated = false;
	class RemoteTrapClient {
		constructor() {
			clientCreated = true;
		}
		async connect() {}
	}

	const remoteHosts = [
		"192.168.1.100",
		"10.0.0.1",
		"172.16.0.1",
		"aws.rds.amazonaws.com",
		"db.production.internal",
		"0.0.0.0",
		"::ffff:0.0.0.0",
	];

	for (const remoteHost of remoteHosts) {
		clientCreated = false;
		await assert.rejects(
			async () => createAdminClient(
				{ host: remoteHost, port: 5432, adminDb: "postgres" },
				{ Client: RemoteTrapClient },
			),
			(err) => {
				assert.strictEqual(err.code, "NON_LOCAL_HOST_REJECTED");
				return true;
			},
		);
		assert.strictEqual(clientCreated, false, `Constructor must never be invoked for remote host '${remoteHost}'`);
	}
});

test("Admin Client Factory (AUD-8G5J-01) - 4. Non-loopback actual socket rejected", async () => {
	const nonLoopbackAddresses = [
		"192.168.1.50",
		"10.0.0.5",
		"172.16.1.1",
		"8.8.8.8",
		"2001:db8::1",
	];

	for (const remoteIp of nonLoopbackAddresses) {
		let endCalled = false;
		let destroyCalled = false;

		class RemoteSocketClient {
			constructor() {
				this.connection = {
					stream: {
						remoteAddress: remoteIp,
					},
				};
			}
			async connect() {}
			async end() {
				endCalled = true;
			}
			destroy() {
				destroyCalled = true;
			}
		}

		await assert.rejects(
			async () => createAdminClient(
				{ host: "127.0.0.1", port: 5432, adminDb: "postgres" },
				{ Client: RemoteSocketClient },
			),
			(err) => {
				assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
				assert.ok(err.message.includes("is not a local loopback interface"));
				return true;
			},
		);

		assert.strictEqual(endCalled, true, `Client must be closed on non-loopback IP '${remoteIp}'`);
		assert.strictEqual(destroyCalled, true, `Client must be destroyed on non-loopback IP '${remoteIp}'`);
	}
});

test("Admin Client Factory (AUD-8G5J-01) - 5. Missing or contradictory socket metadata rejected", async () => {
	// Case 5A: Missing stream metadata entirely
	let endCalled5A = false;
	class MissingStreamClient {
		constructor() {
			this.connection = null;
		}
		async connect() {}
		async end() {
			endCalled5A = true;
		}
	}
	await assert.rejects(
		async () => createAdminClient(
			{ host: "127.0.0.1", port: 5432, adminDb: "postgres" },
			{ Client: MissingStreamClient },
		),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.ok(err.message.includes("Missing connection stream metadata"));
			return true;
		},
	);
	assert.strictEqual(endCalled5A, true);

	// Case 5B: Missing remoteAddress but has TCP characteristics without being confirmed Unix socket
	let endCalled5B = false;
	class ContradictoryTcpClient {
		constructor() {
			this.connection = {
				stream: {
					remoteAddress: null,
					remotePort: 5432,
					localPort: 52000,
					localAddress: "127.0.0.1",
				},
			};
		}
		async connect() {}
		async end() {
			endCalled5B = true;
		}
	}
	await assert.rejects(
		async () => createAdminClient(
			{ host: "127.0.0.1", port: 5432, adminDb: "postgres" },
			{ Client: ContradictoryTcpClient },
		),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.ok(err.message.includes("exhibits TCP transport characteristics"));
			return true;
		},
	);
	assert.strictEqual(endCalled5B, true);

	// Case 5C: Missing remoteAddress, no TCP characteristics, but unconfirmed domain socket
	let endCalled5C = false;
	class UnconfirmedSocketClient {
		constructor() {
			this.host = "127.0.0.1";
			this.connection = {
				stream: {
					remoteAddress: "",
				},
			};
		}
		async connect() {}
		async end() {
			endCalled5C = true;
		}
	}
	await assert.rejects(
		async () => createAdminClient(
			{ host: "127.0.0.1", port: 5432, adminDb: "postgres" },
			{ Client: UnconfirmedSocketClient },
		),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.ok(err.message.includes("not positively identified as a Unix-domain socket"));
			return true;
		},
	);
	assert.strictEqual(endCalled5C, true);
});

test("Admin Client Factory (AUD-8G5J-01) - 6. Failed socket verification closes and destroys the client", async () => {
	let endCalled = false;
	let destroyCalled = false;

	class UntrustedClient {
		constructor() {
			this.connection = {
				stream: {
					remoteAddress: "172.16.5.99",
				},
			};
		}
		async connect() {}
		async end() {
			endCalled = true;
		}
		destroy() {
			destroyCalled = true;
		}
	}

	await assert.rejects(
		async () => createAdminClient(
			{ host: "127.0.0.1", port: 5432, adminDb: "postgres" },
			{ Client: UntrustedClient },
		),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			return true;
		},
	);

	assert.strictEqual(endCalled, true, "Must call end() on client when socket verification fails");
	assert.strictEqual(destroyCalled, true, "Must call destroy() on client when socket verification fails");
});

test("Harness Lifecycle (AUD-8G5J-01) - 7. Successful execution closes the administrative client", async () => {
	const originalEnv = { ...process.env };
	process.env.TEST_PG_INTEGRATION_HARNESS = "1";
	process.env.TEST_PG_OPT_IN = "1";
	process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP = "1";

	try {
		let adminClientEndCalled = false;
		const adminQueries = [];

		const mockAdmin = {
			async query(sql, params) {
				adminQueries.push({ sql: sql.trim(), params });
				if (sql.includes("pg_control_system")) {
					return { rows: [{ system_identifier: "8888888888888888888", in_recovery: false }] };
				}
				if (sql.includes("pg_database")) {
					return { rows: [{ oid: "24680", datname: params?.[0] }] };
				}
				return { rows: [] };
			},
			async end() {
				adminClientEndCalled = true;
			},
		};

		let targetClientEndCalled = false;
		const result = await executeDisposableHarness({
			config: { optIn: true, allowDestructiveCleanup: true, host: "127.0.0.1", port: 5432, adminDb: "postgres" },
			adminClientFactory: async () => mockAdmin,
			targetClientFactory: async () => ({
				async end() {
					targetClientEndCalled = true;
				},
			}),
			bootstrapRunner: async () => {},
			migrationRunner: async () => {},
			schemaVerifier: async () => {},
			rerunVerifier: async () => {},
			logger: { log: () => {}, warn: () => {}, error: () => {} },
		});

		assert.strictEqual(result.success, true);
		assert.strictEqual(targetClientEndCalled, true, "Target client must be closed");
		assert.strictEqual(adminClientEndCalled, true, "Administrative client must be closed on successful completion");
		assert.ok(adminQueries.some((q) => q.sql.includes("CREATE DATABASE")));
		assert.ok(adminQueries.some((q) => q.sql.includes("DROP DATABASE")));
	} finally {
		process.env = originalEnv;
	}
});

test("Harness Lifecycle (AUD-8G5J-01) - 8. Creation failure closes the administrative client", async () => {
	const originalEnv = { ...process.env };
	process.env.TEST_PG_INTEGRATION_HARNESS = "1";
	process.env.TEST_PG_OPT_IN = "1";
	process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP = "1";

	try {
		let adminClientEndCalled = false;

		const mockAdmin = {
			async query(sql) {
				if (sql.includes("pg_control_system")) {
					return { rows: [{ system_identifier: "8888888888888888888", in_recovery: false }] };
				}
				if (sql.includes("CREATE DATABASE")) {
					const err = new Error("DISK_FULL: Cannot create database.");
					err.code = "DISK_FULL";
					throw err;
				}
				return { rows: [] };
			},
			async end() {
				adminClientEndCalled = true;
			},
		};

		await assert.rejects(
			async () => executeDisposableHarness({
				config: { optIn: true, allowDestructiveCleanup: true, host: "127.0.0.1", port: 5432, adminDb: "postgres" },
				adminClientFactory: async () => mockAdmin,
				targetClientFactory: async () => ({ async end() {} }),
				logger: { log: () => {}, warn: () => {}, error: () => {} },
			}),
			(err) => {
				assert.strictEqual(err.code, "DISK_FULL");
				return true;
			},
		);

		assert.strictEqual(adminClientEndCalled, true, "Administrative client must be closed even if database creation fails");
	} finally {
		process.env = originalEnv;
	}
});

test("Harness Lifecycle (AUD-8G5J-01) - 9. Migration failure closes the administrative client", async () => {
	const originalEnv = { ...process.env };
	process.env.TEST_PG_INTEGRATION_HARNESS = "1";
	process.env.TEST_PG_OPT_IN = "1";
	process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP = "1";

	try {
		let adminClientEndCalled = false;
		let dropDatabaseCalled = false;

		const mockAdmin = {
			async query(sql, params) {
				if (sql.includes("pg_control_system")) {
					return { rows: [{ system_identifier: "8888888888888888888", in_recovery: false }] };
				}
				if (sql.includes("pg_database")) {
					return { rows: [{ oid: "24680", datname: params?.[0] }] };
				}
				if (sql.includes("DROP DATABASE")) {
					dropDatabaseCalled = true;
				}
				return { rows: [] };
			},
			async end() {
				adminClientEndCalled = true;
			},
		};

		await assert.rejects(
			async () => executeDisposableHarness({
				config: { optIn: true, allowDestructiveCleanup: true, host: "127.0.0.1", port: 5432, adminDb: "postgres" },
				adminClientFactory: async () => mockAdmin,
				targetClientFactory: async () => ({ async end() {} }),
				bootstrapRunner: async () => {},
				migrationRunner: async () => {
					const err = new Error("CANONICAL_MIGRATION_EXECUTION_FAILED");
					err.code = "CANONICAL_MIGRATION_EXECUTION_FAILED";
					throw err;
				},
				logger: { log: () => {}, warn: () => {}, error: () => {} },
			}),
			(err) => {
				assert.strictEqual(err.code, "CANONICAL_MIGRATION_EXECUTION_FAILED");
				return true;
			},
		);

		assert.strictEqual(dropDatabaseCalled, true, "Disposable database cleanup must be attempted after migration failure");
		assert.strictEqual(adminClientEndCalled, true, "Administrative client must be closed after migration failure and cleanup");
	} finally {
		process.env = originalEnv;
	}
});

test("Harness Lifecycle (AUD-8G5J-01) - 10. Cleanup failure still closes the administrative client", async () => {
	const originalEnv = { ...process.env };
	process.env.TEST_PG_INTEGRATION_HARNESS = "1";
	process.env.TEST_PG_OPT_IN = "1";
	process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP = "1";

	try {
		let adminClientEndCalled = false;

		const mockAdmin = {
			async query(sql, params) {
				if (sql.includes("pg_control_system")) {
					return { rows: [{ system_identifier: "8888888888888888888", in_recovery: false }] };
				}
				if (sql.includes("pg_database")) {
					return { rows: [{ oid: "24680", datname: params?.[0] }] };
				}
				if (sql.includes("DROP DATABASE")) {
					const err = new Error("DEADLOCK_DETECTED: Failed to drop database.");
					err.code = "DEADLOCK_DETECTED";
					throw err;
				}
				return { rows: [] };
			},
			async end() {
				adminClientEndCalled = true;
			},
		};

		await assert.rejects(
			async () => executeDisposableHarness({
				config: { optIn: true, allowDestructiveCleanup: true, host: "127.0.0.1", port: 5432, adminDb: "postgres" },
				adminClientFactory: async () => mockAdmin,
				targetClientFactory: async () => ({ async end() {} }),
				bootstrapRunner: async () => {},
				migrationRunner: async () => {},
				logger: { log: () => {}, warn: () => {}, error: () => {} },
			}),
			(err) => {
				assert.strictEqual(err.code, "DEADLOCK_DETECTED");
				return true;
			},
		);

		assert.strictEqual(adminClientEndCalled, true, "Administrative client must STILL be closed even if DROP DATABASE fails");
	} finally {
		process.env = originalEnv;
	}
});

test("Harness Lifecycle (AUD-8G5J-01) - 11. Original execution error is preserved if client closure also fails", async () => {
	const originalEnv = { ...process.env };
	process.env.TEST_PG_INTEGRATION_HARNESS = "1";
	process.env.TEST_PG_OPT_IN = "1";
	process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP = "1";

	try {
		let adminClientEndCalled = false;

		const mockAdmin = {
			async query(sql, params) {
				if (sql.includes("pg_control_system")) {
					return { rows: [{ system_identifier: "8888888888888888888", in_recovery: false }] };
				}
				if (sql.includes("pg_database")) {
					return { rows: [{ oid: "24680", datname: params?.[0] }] };
				}
				return { rows: [] };
			},
			async end() {
				adminClientEndCalled = true;
				const closeErr = new Error("ADMIN_CLIENT_CLOSE_FAILURE: Socket reset by peer.");
				closeErr.code = "ADMIN_CLIENT_CLOSE_FAILURE";
				throw closeErr;
			},
		};

		await assert.rejects(
			async () => executeDisposableHarness({
				config: { optIn: true, allowDestructiveCleanup: true, host: "127.0.0.1", port: 5432, adminDb: "postgres" },
				adminClientFactory: async () => mockAdmin,
				targetClientFactory: async () => ({ async end() {} }),
				bootstrapRunner: async () => {},
				migrationRunner: async () => {
					const primaryErr = new Error("PRIMARY_MIGRATION_FAILURE: Migration 003 failed.");
					primaryErr.code = "PRIMARY_MIGRATION_FAILURE";
					throw primaryErr;
				},
				logger: { log: () => {}, warn: () => {}, error: () => {} },
			}),
			(err) => {
				// The original error MUST be preserved and NOT masked by ADMIN_CLIENT_CLOSE_FAILURE
				assert.strictEqual(
					err.code,
					"PRIMARY_MIGRATION_FAILURE",
					"Original execution error must be preserved when adminClient.end() also fails",
				);
				assert.ok(err.message.includes("PRIMARY_MIGRATION_FAILURE"));
				return true;
			},
		);

		assert.strictEqual(adminClientEndCalled, true, "adminClient.end() must have been called");
	} finally {
		process.env = originalEnv;
	}
});

test("Admin Client Security (AUD-8G5J-01) - 12. No application pool or ambient DATABASE_URL fallback is possible", async () => {
	const forbiddenConfigs = [
		{ DATABASE_URL: "postgres://remote:5432/db" },
		{ DIRECT_URL: "postgres://remote:5432/db" },
		{ databaseUrl: "postgres://remote:5432/db" },
		{ directUrl: "postgres://remote:5432/db" },
		{ connectionString: "postgres://remote:5432/db" },
		{ url: "postgres://remote:5432/db" },
	];

	for (const badConfig of forbiddenConfigs) {
		await assert.rejects(
			async () => createAdminClient({ host: "127.0.0.1", port: 5432, adminDb: "postgres", ...badConfig }),
			(err) => {
				assert.strictEqual(err.code, "FORBIDDEN_CONNECTION_PARAMETER");
				return true;
			},
		);

		await assert.rejects(
			async () => createAdminClient(
				{ host: "127.0.0.1", port: 5432, adminDb: "postgres" },
				badConfig,
			),
			(err) => {
				assert.strictEqual(err.code, "FORBIDDEN_CONNECTION_PARAMETER");
				return true;
			},
		);
	}

	// Verify static isolation: disposable_db_harness.js never imports backend/db.js
	const harnessSource = fs.readFileSync(path.join(__dirname, "disposable_db_harness.js"), "utf8");
	assert.strictEqual(
		harnessSource.includes('require("../../db")') ||
		harnessSource.includes("require('../db')") ||
		harnessSource.includes('require("./db")') ||
		harnessSource.includes("require('../../../db')"),
		false,
		"disposable_db_harness.js must never import backend/db.js",
	);

	// Verify that ambient process.env.DATABASE_URL is strictly ignored by createAdminClient
	const originalEnv = { ...process.env };
	process.env.DATABASE_URL = "postgres://evil-attacker:5432/production_data";
	process.env.DIRECT_URL = "postgres://evil-attacker:5432/production_direct";

	try {
		let capturedConfig = null;
		class MockIsolatedClient {
			constructor(cfg) {
				capturedConfig = cfg;
				this.connection = { stream: { remoteAddress: "127.0.0.1" } };
			}
			async connect() {}
		}

		const client = await createAdminClient(
			{ host: "127.0.0.1", port: 5432, user: "testuser", password: "testpassword", adminDb: "postgres" },
			{ Client: MockIsolatedClient },
		);

		assert.ok(client);
		assert.strictEqual(capturedConfig.host, "127.0.0.1");
		assert.strictEqual(capturedConfig.port, 5432);
		assert.strictEqual(capturedConfig.database, "postgres");
		assert.strictEqual(capturedConfig.user, "testuser");
		assert.strictEqual(capturedConfig.password, "testpassword");
		assert.strictEqual(capturedConfig.DATABASE_URL, undefined);
		assert.strictEqual(capturedConfig.connectionString, undefined);
	} finally {
		process.env = originalEnv;
	}
});

test("Admin Client Isolation (AUD-8G5J-01) - 13. Existing migration and target-client isolation tests remain passing", async () => {
	// Verify isLocalHost helper handles all canonical local and non-local patterns
	assert.strictEqual(isLocalHost("localhost"), true);
	assert.strictEqual(isLocalHost("127.0.0.1"), true);
	assert.strictEqual(isLocalHost("::1"), true);
	assert.strictEqual(isLocalHost("::ffff:127.0.0.1"), true);
	assert.strictEqual(isLocalHost("::ffff:7f00:1"), true);
	assert.strictEqual(isLocalHost("0.0.0.0"), false);
	assert.strictEqual(isLocalHost("192.168.1.1"), false);
	assert.strictEqual(isLocalHost("10.0.0.1"), false);
	assert.strictEqual(isLocalHost(""), false);
	assert.strictEqual(isLocalHost(null), false);
	assert.strictEqual(isLocalHost(undefined), false);

	// Verify verifySocketLoopback helper directly
	assert.doesNotThrow(() => {
		verifySocketLoopback({
			connection: { stream: { remoteAddress: "127.0.0.1" } },
		}, true);
	});

	assert.throws(
		() => verifySocketLoopback(null, true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			return true;
		},
	);

	assert.throws(
		() => verifySocketLoopback({ connection: null }, true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			return true;
		},
	);

	assert.throws(
		() => verifySocketLoopback({
			connection: { stream: { remoteAddress: "192.168.1.5" } },
		}, true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			return true;
		},
	);

	// When isLocal is false, does nothing (preserves remote authorization)
	assert.doesNotThrow(() => {
		verifySocketLoopback({
			connection: { stream: { remoteAddress: "192.168.1.5" } },
		}, false);
	});
});
