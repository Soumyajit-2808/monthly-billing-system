/**
 * Test Suite for Standalone Disposable Integration Runner
 * Milestone 8G-6H: Verification of Runner Safety Invariants, Assertions, and Lifecycle
 *
 * All tests use mocked clients and factories. Zero PostgreSQL or network connections.
 */

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const {
	CANONICAL_MIGRATIONS,
	ALL_EXPECTED_TABLES,
	EXPECTED_VIEWS,
	MIGRATION_ALTERED_COLUMNS,
	computeFileChecksum,
	createTargetClient,
	verifySchemaState,
	verifyBaselineRerun,
	verifyPostCleanupAbsence,
	verifyRetainedDatabase,
	runStandaloneIntegration,
} = require("./run_disposable_integration");
const {
	resolveHarnessConfig,
	HarnessSession,
	executeDisposableHarness,
} = require("./disposable_db_harness");

/**
 * Independently derived list of the 21 actual base tables from:
 * - backend/schema/baseline_schema.sql (8 tables)
 * - backend/migrations/001..017 + milestone7a (12 tables)
 * - backend/src/migrate.js (schema_migrations)
 * Used in mocks instead of echoing ALL_EXPECTED_TABLES verbatim.
 */
const DDL_ACTUAL_BASE_TABLES = Object.freeze([
	"users",
	"schedules",
	"schedule_days",
	"form_1_rates",
	"form_2_rates",
	"months",
	"daily_records",
	"holidays",
	"user_profiles",
	"schema_migrations",
	"operational_incidents",
	"inventory_events",
	"borrowed_stock_liabilities",
	"audit_logs",
	"admin_audit_log",
	"form_2_rate_batches",
	"documentary_evidence",
	"documentary_evidence_events",
	"form_1_norm_sets",
	"schedule_evidence_bindings",
	"schedule_active_governance",
	"app_rate_configurations",
	"app_rate_config_history",
]);

const DDL_ACTUAL_VIEWS = Object.freeze([
	"v_borrowed_liability_reconciliation",
]);

// ============================================================================
// 1. Constants & Checksum Invariants
// ============================================================================

test("8G-6H - 1. CANONICAL_MIGRATIONS contains all 23 canonical migrations in exact order", () => {
	assert.strictEqual(CANONICAL_MIGRATIONS.length, 23);
	assert.strictEqual(CANONICAL_MIGRATIONS[0], "001_create_user_profiles.sql");
	assert.strictEqual(CANONICAL_MIGRATIONS[7], "milestone7a_lifecycle_and_inventory.sql");
	assert.strictEqual(CANONICAL_MIGRATIONS[8], "008_schedule_and_confirmation_architecture.sql");
	assert.strictEqual(CANONICAL_MIGRATIONS[13], "013_account_lifecycle.sql");
	assert.strictEqual(CANONICAL_MIGRATIONS[14], "014_form2_rates_menu_group.sql");
	assert.strictEqual(CANONICAL_MIGRATIONS[15], "015_immutable_billing_rate_snapshot.sql");
	assert.strictEqual(CANONICAL_MIGRATIONS[16], "016_form2_rate_provenance.sql");
	assert.strictEqual(CANONICAL_MIGRATIONS[17], "017_documentary_provenance_governance.sql");
	assert.strictEqual(CANONICAL_MIGRATIONS[18], "018_evidence_sod_hardening.sql");
	assert.strictEqual(CANONICAL_MIGRATIONS[19], "019_transactional_evidence_activation.sql");
	assert.strictEqual(CANONICAL_MIGRATIONS[20], "020_persistent_rates_weights_config.sql");
	assert.strictEqual(CANONICAL_MIGRATIONS[21], "021_billing_func_owner_governance_select.sql");
	assert.strictEqual(CANONICAL_MIGRATIONS[22], "022_billing_func_owner_form2_rates_seq.sql");
	assert.ok(Object.isFrozen(CANONICAL_MIGRATIONS));
});

test("8G-6H - 2. ALL_EXPECTED_TABLES contains 23 actual base tables and excludes non-existent table names", () => {
	assert.strictEqual(ALL_EXPECTED_TABLES.length, 23);
	const baselineTables = [
		"users", "schedules", "schedule_days", "form_1_rates",
		"form_2_rates", "months", "daily_records", "holidays",
	];
	const migrationTables = [
		"user_profiles", "schema_migrations", "operational_incidents",
		"inventory_events", "borrowed_stock_liabilities", "audit_logs",
		"admin_audit_log",
	];
	const nonExistentTables = [
		"inventory_items",
		"inventory_balances",
		"daily_issue_confirmations",
	];

	for (const tbl of baselineTables) {
		assert.ok(ALL_EXPECTED_TABLES.includes(tbl), `Missing baseline table: ${tbl}`);
	}
	for (const tbl of migrationTables) {
		assert.ok(ALL_EXPECTED_TABLES.includes(tbl), `Missing migration table: ${tbl}`);
	}
	for (const fakeTbl of nonExistentTables) {
		assert.ok(!ALL_EXPECTED_TABLES.includes(fakeTbl), `Non-existent table must not be expected: ${fakeTbl}`);
	}
	assert.ok(!ALL_EXPECTED_TABLES.includes("v_borrowed_liability_reconciliation"), "View must not be in base table list");
	assert.deepStrictEqual(EXPECTED_VIEWS, ["v_borrowed_liability_reconciliation"]);
	assert.ok(Object.isFrozen(ALL_EXPECTED_TABLES));
});

test("8G-6H - 3. computeFileChecksum produces identical SHA-256 hex digest to migrate.js", () => {
	const sampleContent = "  CREATE TABLE test (id SERIAL PRIMARY KEY);  \n";
	const expectedHash = crypto.createHash("sha256").update(sampleContent.trim()).digest("hex");
	assert.strictEqual(computeFileChecksum(sampleContent), expectedHash);

	// Throws TypeError on non-string
	assert.throws(() => computeFileChecksum(null), { name: "TypeError" });
	assert.throws(() => computeFileChecksum(123), { name: "TypeError" });
});

// ============================================================================
// 2. Target Client Factory & Socket Verification
// ============================================================================

test("8G-6H - 4. createTargetClient connects and enforces socket loopback verification", async () => {
	let connectCalled = false;
	let endCalled = false;

	class MockClient {
		constructor(cfg) {
			this.config = cfg;
			this.connection = { stream: { remoteAddress: "127.0.0.1" } };
		}
		async connect() {
			connectCalled = true;
		}
		async end() {
			endCalled = true;
		}
	}

	const config = { host: "127.0.0.1", port: 5432, user: "postgres", password: "pwd" };
	const client = await createTargetClient(config, "disposable_test_bootstrap_11223344", {
		Client: MockClient,
	});

	assert.strictEqual(connectCalled, true);
	assert.strictEqual(endCalled, false);
	assert.strictEqual(client.config.database, "disposable_test_bootstrap_11223344");
});

test("8G-6H - 5. createTargetClient closes client and destroys stream on non-local socket failure", async () => {
	let endCalled = false;
	let destroyCalled = false;

	class MockRemoteClient {
		constructor(cfg) {
			this.config = cfg;
			this.connection = { stream: { remoteAddress: "192.168.1.100" } }; // Remote IP
		}
		async connect() {}
		async end() {
			endCalled = true;
		}
		destroy() {
			destroyCalled = true;
		}
	}

	const config = { host: "127.0.0.1", port: 5432, user: "postgres", password: "pwd" };
	await assert.rejects(
		async () => {
			await createTargetClient(config, "disposable_test_bootstrap_11223344", {
				Client: MockRemoteClient,
			});
		},
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			return true;
		},
	);

	assert.strictEqual(endCalled, true, "Client must be closed on socket failure");
	assert.strictEqual(destroyCalled, true, "Stream must be destroyed on socket failure");
});

// ============================================================================
// 3. Schema Verification Logic
// ============================================================================

test("8G-6H - 6. verifySchemaState passes when all 15 base tables, view, columns, triggers, and checksums match", async () => {
	const mockRows = {
		tables: DDL_ACTUAL_BASE_TABLES.map((t) => ({ table_name: t })),
		views: DDL_ACTUAL_VIEWS.map((v) => ({ table_name: v })),
		columns: MIGRATION_ALTERED_COLUMNS.map((c) => ({
			table_name: c.table,
			column_name: c.column,
		})),
		triggers: [{ trigger_name: "trg_audit_logs_no_update_delete" }],
		routines: [{ routine_name: "fn_validate_month_for_submission" }],
		migrations: CANONICAL_MIGRATIONS.map((m) => {
			const filePath = path.resolve(__dirname, "../../migrations", m);
			const checksum = fs.existsSync(filePath)
				? computeFileChecksum(fs.readFileSync(filePath, "utf8"))
				: "dummy_checksum_64_characters_long_for_test_purposes_only_1234567890";
			return { version: m, checksum };
		}),
	};

	const mockTargetClient = {
		query: async (sql, params) => {
			if (sql.includes("information_schema.tables")) return { rows: mockRows.tables };
			if (sql.includes("information_schema.views")) return { rows: mockRows.views };
			if (sql.includes("information_schema.columns")) return { rows: mockRows.columns };
			if (sql.includes("information_schema.triggers")) return { rows: mockRows.triggers };
			if (sql.includes("information_schema.routines")) return { rows: mockRows.routines };
			if (sql.includes("schema_migrations")) return { rows: mockRows.migrations };
			throw new Error(`Unexpected query: ${sql}`);
		},
	};

	const migrationRunResult = {
		success: true,
		applied: [...CANONICAL_MIGRATIONS],
	};

	let logOutput = "";
	await verifySchemaState(mockTargetClient, {
		logger: { log: (msg) => { logOutput += msg; } },
		migrationRunResult,
	});

	assert.ok(logOutput.includes("[SCHEMA_VERIFIED]"));
});

test("8G-6H - 7. verifySchemaState fails when an expected actual base table is missing", async () => {
	const incompleteTables = DDL_ACTUAL_BASE_TABLES.filter((t) => t !== "operational_incidents");
	const mockTargetClient = {
		query: async (sql) => {
			if (sql.includes("information_schema.tables")) {
				return { rows: incompleteTables.map((t) => ({ table_name: t })) };
			}
			return { rows: [] };
		},
	};

	await assert.rejects(
		async () => {
			await verifySchemaState(mockTargetClient, { logger: { log: () => {} } });
		},
		/Missing expected table in schema public: operational_incidents/,
	);
});

test("8G-6H - 8. verifySchemaState fails when migration execution sequence is out of order", async () => {
	const mockTargetClient = {
		query: async (sql) => {
			if (sql.includes("information_schema.tables")) {
				return { rows: DDL_ACTUAL_BASE_TABLES.map((t) => ({ table_name: t })) };
			}
			if (sql.includes("information_schema.views")) {
				return { rows: DDL_ACTUAL_VIEWS.map((v) => ({ table_name: v })) };
			}
			if (sql.includes("information_schema.columns")) {
				return { rows: MIGRATION_ALTERED_COLUMNS.map((c) => ({ table_name: c.table, column_name: c.column })) };
			}
			if (sql.includes("information_schema.triggers")) {
				return { rows: [{ trigger_name: "trg_audit_logs_no_update_delete" }] };
			}
			if (sql.includes("information_schema.routines")) {
				return { rows: [{ routine_name: "fn_validate_month_for_submission" }] };
			}
			return { rows: [] };
		},
	};

	// Swap 001 and 002
	const swappedApplied = [...CANONICAL_MIGRATIONS];
	swappedApplied[0] = CANONICAL_MIGRATIONS[1];
	swappedApplied[1] = CANONICAL_MIGRATIONS[0];

	await assert.rejects(
		async () => {
			await verifySchemaState(mockTargetClient, {
				logger: { log: () => {} },
				migrationRunResult: { success: true, applied: swappedApplied },
			});
		},
		/Migration runner did not execute migrations in exact canonical sequence/,
	);
});

// ============================================================================
// 4. Baseline Rerun Verification
// ============================================================================

test("8G-6H - 9. verifyBaselineRerun passes on NON_EMPTY_CATALOG error", async () => {
	let rerunLogged = false;
	const mockTargetClient = {};
	const mockTargetConfig = { databaseName: "disposable_test_bootstrap_11223344" };

	await verifyBaselineRerun(mockTargetClient, mockTargetConfig, {
		executeBaselineBootstrap: async () => {
			const err = new Error("NON_EMPTY_CATALOG: Schema 'public' contains pre-existing relations: [users (r)]");
			err.code = "NON_EMPTY_CATALOG";
			throw err;
		},
		logger: { log: () => { rerunLogged = true; } },
	});

	assert.strictEqual(rerunLogged, true);
});

test("8G-6H - 10. verifyBaselineRerun fails if bootstrap unexpectedly succeeds", async () => {
	const mockTargetClient = {};
	const mockTargetConfig = { databaseName: "disposable_test_bootstrap_11223344" };

	await assert.rejects(
		async () => {
			await verifyBaselineRerun(mockTargetClient, mockTargetConfig, {
				executeBaselineBootstrap: async () => ({ success: true }), // Did not throw!
				logger: { log: () => {} },
			});
		},
		/Baseline bootstrap rerun must fail on non-empty database/,
	);
});

test("8G-6H - 11. verifyBaselineRerun rejects unrelated error codes", async () => {
	const mockTargetClient = {};
	const mockTargetConfig = { databaseName: "disposable_test_bootstrap_11223344" };

	await assert.rejects(
		async () => {
			await verifyBaselineRerun(mockTargetClient, mockTargetConfig, {
				executeBaselineBootstrap: async () => {
					const err = new Error("CONNECTION_LOST");
					err.code = "ECONNRESET";
					throw err;
				},
				logger: { log: () => {} },
			});
		},
		/Expected NON_EMPTY_CATALOG on rerun, got: ECONNRESET/,
	);
});

// ============================================================================
// 5. Post-Cleanup Absence Verification
// ============================================================================

test("8G-6H - 12. verifyPostCleanupAbsence passes when database is absent and server is primary", async () => {
	let adminEndCalled = false;
	const mockAdminClient = {
		query: async (sql, params) => {
			if (sql.includes("pg_database")) {
				return { rows: [] }; // 0 rows -> absent!
			}
			throw new Error(`Unexpected query: ${sql}`);
		},
		end: async () => {
			adminEndCalled = true;
		},
	};

	const verified = await verifyPostCleanupAbsence(
		{ host: "127.0.0.1", port: 5432 },
		"disposable_test_bootstrap_11223344",
		{
			createAdminClient: async () => mockAdminClient,
			captureServerIdentity: async () => ({
				systemIdentifier: "1234567890",
				inRecovery: false,
			}),
			expectedServerIdentity: { systemIdentifier: "1234567890" },
			logger: { log: () => {} },
		},
	);

	assert.strictEqual(verified, true);
	assert.strictEqual(adminEndCalled, true, "Admin client must be closed");
});

test("8G-6H - 13. verifyPostCleanupAbsence fails if database still exists in pg_database", async () => {
	let adminEndCalled = false;
	const mockAdminClient = {
		query: async (sql) => {
			if (sql.includes("pg_database")) {
				return { rows: [{ 1: 1 }] }; // Database still exists!
			}
			return { rows: [] };
		},
		end: async () => {
			adminEndCalled = true;
		},
	};

	await assert.rejects(
		async () => {
			await verifyPostCleanupAbsence(
				{ host: "127.0.0.1", port: 5432 },
				"disposable_test_bootstrap_11223344",
				{
					createAdminClient: async () => mockAdminClient,
					captureServerIdentity: async () => ({ systemIdentifier: "1234567890", inRecovery: false }),
					logger: { log: () => {} },
				},
			);
		},
		/still exists in catalog after teardown!/,
	);

	assert.strictEqual(adminEndCalled, true, "Admin client must be closed on assertion failure");
});

test("8G-6H - 14. verifyPostCleanupAbsence fails if target server is in recovery (standby)", async () => {
	const mockAdminClient = { end: async () => {} };

	await assert.rejects(
		async () => {
			await verifyPostCleanupAbsence(
				{ host: "127.0.0.1", port: 5432 },
				"disposable_test_bootstrap_11223344",
				{
					createAdminClient: async () => mockAdminClient,
					captureServerIdentity: async () => ({ systemIdentifier: "1234567890", inRecovery: true }),
					logger: { log: () => {} },
				},
			);
		},
		/Standby server prohibited for administrative verification!/,
	);
});

// ============================================================================
// 6. Full Pipeline Orchestrator & Error Preservation
// ============================================================================

test("8G-6H - 15. runStandaloneIntegration executes full pipeline and confirms absence", async () => {
	const mockConfig = { host: "127.0.0.1", port: 5432, user: "postgres", password: "pwd" };
	let absenceCheckRan = false;
	let bootstrapCallCount = 0;

	const result = await runStandaloneIntegration({
		config: mockConfig,
		harnessExecutor: async ({ adminClientFactory, targetClientFactory, bootstrapRunner, migrationRunner, schemaVerifier, rerunVerifier }) => {
			await adminClientFactory(mockConfig);
			const dbName = "disposable_test_bootstrap_aabbccdd";
			const mockTargetClient = {
				query: async (sql) => {
					if (sql.includes("information_schema.tables")) {
						return { rows: DDL_ACTUAL_BASE_TABLES.map((t) => ({ table_name: t })) };
					}
					if (sql.includes("information_schema.views")) {
						return { rows: DDL_ACTUAL_VIEWS.map((v) => ({ table_name: v })) };
					}
					if (sql.includes("information_schema.columns")) {
						return { rows: MIGRATION_ALTERED_COLUMNS.map((c) => ({ table_name: c.table, column_name: c.column })) };
					}
					if (sql.includes("information_schema.triggers")) {
						return { rows: [{ trigger_name: "trg_audit_logs_no_update_delete" }] };
					}
					if (sql.includes("information_schema.routines")) {
						return { rows: [{ routine_name: "fn_validate_month_for_submission" }] };
					}
					if (sql.includes("schema_migrations")) {
						return {
							rows: CANONICAL_MIGRATIONS.map((m) => {
								const filePath = path.resolve(__dirname, "../../migrations", m);
								const checksum = fs.existsSync(filePath)
									? computeFileChecksum(fs.readFileSync(filePath, "utf8"))
									: "test_checksum";
								return { version: m, checksum };
							}),
						};
					}
					return { rows: [] };
				},
			};

			await targetClientFactory(dbName);
			await bootstrapRunner(dbName, mockTargetClient);
			await migrationRunner(dbName, mockTargetClient);
			await schemaVerifier(dbName, mockTargetClient);
			await rerunVerifier(dbName, mockTargetClient);

			return {
				success: true,
				dbName,
				session: { creationState: "DROPPED", serverIdentity: { systemIdentifier: "98765" } },
			};
		},
		createTargetClient: async () => ({ connect: async () => {}, end: async () => {} }),
		createAdminClient: async () => ({
			query: async () => {
				absenceCheckRan = true;
				return { rows: [] }; // absent
			},
			end: async () => {},
		}),
		captureServerIdentity: async () => ({ systemIdentifier: "98765", inRecovery: false }),
		createIsolatedMigrationRunnerAdapter: () => async () => ({
			success: true,
			applied: [...CANONICAL_MIGRATIONS],
		}),
		executeBaselineBootstrap: async () => {
			bootstrapCallCount++;
			if (bootstrapCallCount === 1) {
				return { success: true };
			}
			const err = new Error("NON_EMPTY_CATALOG: Schema 'public' contains pre-existing relations: [users (r)]");
			err.code = "NON_EMPTY_CATALOG";
			throw err;
		},
		logger: { log: () => {}, error: () => {} },
	});

	assert.strictEqual(result.success, true);
	assert.strictEqual(result.postCleanupConfirmed, true);
	assert.strictEqual(result.sessionState, "DROPPED");
	assert.strictEqual(absenceCheckRan, true, "Absence check must run on success");
});

test("8G-6H - 16. runStandaloneIntegration executes absence check even when pipeline throws, preserving root error", async () => {
	const mockConfig = { host: "127.0.0.1", port: 5432, user: "postgres", password: "pwd" };
	let absenceCheckRan = false;

	await assert.rejects(
		async () => {
			await runStandaloneIntegration({
				config: mockConfig,
				harnessExecutor: async ({ adminClientFactory, targetClientFactory }) => {
					await adminClientFactory(mockConfig);
					const dbName = "disposable_test_bootstrap_aabbccdd";
					await targetClientFactory(dbName); // captures dbName

					// Simulate failure during schema verifier
					const schemaErr = new Error("MIGRATION_SCHEMA_VALIDATION_FAILED: Column missing");
					schemaErr.code = "SCHEMA_FAILED";
					throw schemaErr;
				},
				createTargetClient: async () => ({ connect: async () => {}, end: async () => {} }),
				createAdminClient: async () => ({
					query: async () => {
						absenceCheckRan = true;
						return { rows: [] }; // absent
					},
					end: async () => {},
				}),
				captureServerIdentity: async () => ({ systemIdentifier: "98765", inRecovery: false }),
				createIsolatedMigrationRunnerAdapter: () => async () => ({}),
				logger: { log: () => {}, error: () => {} },
			});
		},
		(err) => {
			// Root cause error MUST be preserved
			assert.strictEqual(err.code, "SCHEMA_FAILED");
			assert.ok(err.message.includes("MIGRATION_SCHEMA_VALIDATION_FAILED"));
			return true;
		},
	);

	// Absence check MUST have executed despite the failure
	assert.strictEqual(absenceCheckRan, true, "Absence check must run even when pipeline throws");
});

test("8G-6H - 17. runStandaloneIntegration avoids top-level dotenv loading", () => {
	// Verify that loading run_disposable_integration does not require dotenv or backend/db.js
	const runnerPath = path.resolve(__dirname, "run_disposable_integration.js");
	const fileContent = fs.readFileSync(runnerPath, "utf8");

	assert.ok(!fileContent.includes("require('dotenv')") && !fileContent.includes('require("dotenv")'), "Runner file must not import dotenv");
	assert.ok(
		!fileContent.includes("require('../../src/migrate')") &&
		!fileContent.includes("require('./../../src/migrate')") &&
		!fileContent.includes("require('../src/migrate')"),
		"Runner file must not import migrate.js at top level",
	);
	assert.ok(
		!fileContent.includes("require('../../db')") &&
		!fileContent.includes("require('../db')"),
		"Runner file must not import db.js",
	);
});

// ============================================================================
// 7. Audit Findings Remediation Verification (FINDING-8G6H-01, 02, 03)
// ============================================================================

test("8G-6H - 18. (FINDING-8G6H-03) runStandaloneIntegration rejects with absence-verification error if database still exists after successful run", async () => {
	const mockConfig = { host: "127.0.0.1", port: 5432, user: "postgres", password: "pwd" };

	await assert.rejects(
		async () => {
			await runStandaloneIntegration({
				config: mockConfig,
				harnessExecutor: async ({ adminClientFactory, targetClientFactory }) => {
					await adminClientFactory(mockConfig);
					const dbName = "disposable_test_bootstrap_aabbccdd";
					await targetClientFactory(dbName);
					return {
						success: true,
						dbName,
						session: { creationState: "DROPPED", serverIdentity: { systemIdentifier: "98765", inRecovery: false } },
					};
				},
				createTargetClient: async () => ({ connect: async () => {}, end: async () => {} }),
				createAdminClient: async () => ({
					query: async (sql) => {
						if (sql.includes("pg_database")) {
							return { rows: [{ 1: 1 }] }; // Database still exists!
						}
						return { rows: [] };
					},
					end: async () => {},
				}),
				captureServerIdentity: async () => ({ systemIdentifier: "98765", inRecovery: false }),
				createIsolatedMigrationRunnerAdapter: () => async () => ({
					success: true,
					applied: [...CANONICAL_MIGRATIONS],
				}),
				logger: { log: () => {}, error: () => {} },
			});
		},
		(err) => {
			assert.ok(
				err.message.includes("still exists in catalog after teardown!"),
				`Expected teardown failure message, got: ${err.message}`,
			);
			return true;
		},
	);
});

test("8G-6H - 19. (FINDING-8G6H-03) runStandaloneIntegration retains precedence of original execution error when both pipeline and absence verification fail", async () => {
	const mockConfig = { host: "127.0.0.1", port: 5432, user: "postgres", password: "pwd" };
	let absenceVerificationLogged = false;

	await assert.rejects(
		async () => {
			await runStandaloneIntegration({
				config: mockConfig,
				harnessExecutor: async ({ adminClientFactory, targetClientFactory }) => {
					await adminClientFactory(mockConfig);
					const dbName = "disposable_test_bootstrap_aabbccdd";
					await targetClientFactory(dbName);
					const primaryFailure = new Error("PIPELINE_SCHEMA_ASSERTION_FAILED");
					primaryFailure.code = "PRIMARY_SCHEMA_FAILED";
					throw primaryFailure;
				},
				createTargetClient: async () => ({ connect: async () => {}, end: async () => {} }),
				createAdminClient: async () => ({
					query: async (sql) => {
						if (sql.includes("pg_database")) {
							// Teardown failed: database still exists in catalog
							return { rows: [{ 1: 1 }] };
						}
						return { rows: [] };
					},
					end: async () => {},
				}),
				captureServerIdentity: async () => ({ systemIdentifier: "98765", inRecovery: false }),
				createIsolatedMigrationRunnerAdapter: () => async () => ({}),
				logger: {
					log: () => {},
					error: (msg) => {
						if (msg && msg.includes("POST_CLEANUP_VERIFICATION_ERROR")) {
							absenceVerificationLogged = true;
						}
					},
				},
			});
		},
		(err) => {
			// The primary execution error MUST retain precedence and be thrown
			assert.strictEqual(err.code, "PRIMARY_SCHEMA_FAILED");
			assert.strictEqual(err.message, "PIPELINE_SCHEMA_ASSERTION_FAILED");
			return true;
		},
	);

	// Absence verification failure MUST have been logged separately
	assert.strictEqual(
		absenceVerificationLogged,
		true,
		"Absence verification error must be logged when both pipeline and absence verification fail",
	);
});

test("8G-6H - 20. (FINDING-8G6H-01) verifySchemaState fails if any canonical migration file is missing from disk", async () => {
	const mockTargetClient = {
		query: async (sql) => {
			if (sql.includes("information_schema.tables")) {
				return { rows: DDL_ACTUAL_BASE_TABLES.map((t) => ({ table_name: t })) };
			}
			if (sql.includes("information_schema.views")) {
				return { rows: DDL_ACTUAL_VIEWS.map((v) => ({ table_name: v })) };
			}
			if (sql.includes("information_schema.columns")) {
				return { rows: MIGRATION_ALTERED_COLUMNS.map((c) => ({ table_name: c.table, column_name: c.column })) };
			}
			if (sql.includes("information_schema.triggers")) {
				return { rows: [{ trigger_name: "trg_audit_logs_no_update_delete" }] };
			}
			if (sql.includes("information_schema.routines")) {
				return { rows: [{ routine_name: "fn_validate_month_for_submission" }] };
			}
			if (sql.includes("schema_migrations")) {
				return { rows: CANONICAL_MIGRATIONS.map((m) => ({ version: m, checksum: "dummy_checksum" })) };
			}
			return { rows: [] };
		},
	};

	await assert.rejects(
		async () => {
			await verifySchemaState(mockTargetClient, {
				logger: { log: () => {} },
				migrationsDir: "/nonexistent/migrations/dir", // Force missing files on disk
				migrationRunResult: { success: true, applied: [...CANONICAL_MIGRATIONS] },
			});
		},
		/Canonical migration file missing from disk at:/,
	);
});

test("8G-6H - 21. (FINDING-8G6H-02) runStandaloneIntegration captures cluster identity early and asserts identity match on abort", async () => {
	const mockConfig = { host: "127.0.0.1", port: 5432, user: "postgres", password: "pwd" };
	let absenceCheckIdentityVerified = false;

	await assert.rejects(
		async () => {
			await runStandaloneIntegration({
				config: mockConfig,
				harnessExecutor: async ({ adminClientFactory, targetClientFactory }) => {
					// Harness initializes admin client at Step 1
					const admin = await adminClientFactory(mockConfig);
					const dbName = "disposable_test_bootstrap_aabbccdd";
					await targetClientFactory(dbName);

					// Simulate pipeline abort at Step 3
					const err = new Error("BOOTSTRAP_EXECUTION_FAILED");
					err.code = "BOOTSTRAP_FAILED";
					throw err;
				},
				createTargetClient: async () => ({ connect: async () => {}, end: async () => {} }),
				createAdminClient: async () => ({
					query: async () => ({ rows: [] }), // Absent from pg_database
					end: async () => {},
				}),
				captureServerIdentity: async () => {
					absenceCheckIdentityVerified = true;
					return { systemIdentifier: "INITIAL_CLUSTER_ID_7777", inRecovery: false };
				},
				createIsolatedMigrationRunnerAdapter: () => async () => ({}),
				logger: { log: () => {}, error: () => {} },
			});
		},
		(err) => {
			assert.strictEqual(err.code, "BOOTSTRAP_FAILED");
			return true;
		},
	);

	assert.strictEqual(
		absenceCheckIdentityVerified,
		true,
		"Server identity must be verified on post-cleanup even when pipeline aborts early",
	);
});

// ============================================================================
// 8. Fail-Closed Identity Capture Regression Tests (FINDING-8G6H-02 Remediation)
// ============================================================================

test("8G-6H - 22. Identity capture query failure prevents database creation and preserves original error", async () => {
	const mockConfig = { host: "127.0.0.1", port: 5432, user: "postgres", password: "pwd" };
	let dbCreated = false;
	let adminEndCalled = false;
	let adminDestroyCalled = false;

	await assert.rejects(
		async () => {
			await runStandaloneIntegration({
				config: mockConfig,
				harnessExecutor: async ({ adminClientFactory, targetClientFactory }) => {
					await adminClientFactory(mockConfig);
					// Must never reach DB creation or targetClientFactory
					dbCreated = true;
					await targetClientFactory("disposable_test_bootstrap_aabbccdd");
				},
				createAdminClient: async () => ({
					query: async () => ({ rows: [] }),
					end: async () => { adminEndCalled = true; },
					destroy: () => { adminDestroyCalled = true; },
				}),
				captureServerIdentity: async () => {
					const queryErr = new Error("PG_CONTROL_SYSTEM_PERMISSION_DENIED");
					queryErr.code = "42501";
					throw queryErr;
				},
				createIsolatedMigrationRunnerAdapter: () => async () => ({}),
				logger: { log: () => {}, error: () => {} },
			});
		},
		(err) => {
			assert.strictEqual(err.code, "42501");
			assert.strictEqual(err.message, "PG_CONTROL_SYSTEM_PERMISSION_DENIED");
			return true;
		},
	);

	assert.strictEqual(dbCreated, false, "Database creation must be aborted when identity capture throws");
	assert.strictEqual(adminEndCalled, true, "Administrative client must be closed when identity capture throws");
	assert.strictEqual(adminDestroyCalled, true, "Administrative client stream must be destroyed when identity capture throws");
});

test("8G-6H - 23. Missing or malformed server identity prevents database creation and closes admin client", async () => {
	const mockConfig = { host: "127.0.0.1", port: 5432, user: "postgres", password: "pwd" };
	const malformedIdentities = [
		null,
		undefined,
		{},
		{ systemIdentifier: "", inRecovery: false },
		{ systemIdentifier: "   ", inRecovery: false },
		{ systemIdentifier: null, inRecovery: false },
	];

	for (const badIdentity of malformedIdentities) {
		let dbCreated = false;
		let adminEndCalled = false;

		await assert.rejects(
			async () => {
				await runStandaloneIntegration({
					config: mockConfig,
					harnessExecutor: async ({ adminClientFactory, targetClientFactory }) => {
						await adminClientFactory(mockConfig);
						dbCreated = true;
						await targetClientFactory("disposable_test_bootstrap_aabbccdd");
					},
					createAdminClient: async () => ({
						end: async () => { adminEndCalled = true; },
					}),
					captureServerIdentity: async () => badIdentity,
					createIsolatedMigrationRunnerAdapter: () => async () => ({}),
					logger: { log: () => {}, error: () => {} },
				});
			},
			(err) => {
				assert.strictEqual(err.code, "SERVER_IDENTITY_UNAVAILABLE");
				return true;
			},
		);

		assert.strictEqual(dbCreated, false, "Malformed identity must prevent database creation");
		assert.strictEqual(adminEndCalled, true, "Admin client must be closed on malformed identity");
	}
});

test("8G-6H - 24. inRecovery === true (standby) prevents database creation and closes admin client", async () => {
	const mockConfig = { host: "127.0.0.1", port: 5432, user: "postgres", password: "pwd" };
	let dbCreated = false;
	let adminEndCalled = false;

	await assert.rejects(
		async () => {
			await runStandaloneIntegration({
				config: mockConfig,
				harnessExecutor: async ({ adminClientFactory, targetClientFactory }) => {
					await adminClientFactory(mockConfig);
					dbCreated = true;
					await targetClientFactory("disposable_test_bootstrap_aabbccdd");
				},
				createAdminClient: async () => ({
					end: async () => { adminEndCalled = true; },
				}),
				captureServerIdentity: async () => ({
					systemIdentifier: "74123456789012345",
					inRecovery: true,
				}),
				createIsolatedMigrationRunnerAdapter: () => async () => ({}),
				logger: { log: () => {}, error: () => {} },
			});
		},
		(err) => {
			assert.strictEqual(err.code, "STANDBY_TARGET_PROHIBITED");
			return true;
		},
	);

	assert.strictEqual(dbCreated, false, "Standby server must prevent database creation");
	assert.strictEqual(adminEndCalled, true, "Admin client must be closed on standby rejection");
});

test("8G-6H - 25. Valid identity is captured before database creation and compared against post-cleanup identity", async () => {
	const mockConfig = { host: "127.0.0.1", port: 5432, user: "postgres", password: "pwd" };
	const events = [];
	let captureCallCount = 0;

	await assert.rejects(
		async () => {
			await runStandaloneIntegration({
				config: mockConfig,
				harnessExecutor: async ({ adminClientFactory, targetClientFactory }) => {
					events.push("harness_start");
					await adminClientFactory(mockConfig);
					events.push("db_created");
					await targetClientFactory("disposable_test_bootstrap_aabbccdd");
					const err = new Error("ABORT_AFTER_CREATE");
					err.code = "TEST_ABORT";
					throw err;
				},
				createTargetClient: async () => ({ connect: async () => {}, end: async () => {} }),
				createAdminClient: async () => ({
					query: async () => ({ rows: [] }),
					end: async () => {},
				}),
				captureServerIdentity: async () => {
					captureCallCount++;
					if (captureCallCount === 1) {
						events.push("identity_captured");
						return { systemIdentifier: "CLUSTER_A_1111", inRecovery: false };
					}
					events.push("post_cleanup_identity_checked");
					// Simulate cluster redirection to a different systemIdentifier on post-cleanup!
					return { systemIdentifier: "CLUSTER_B_2222", inRecovery: false };
				},
				createIsolatedMigrationRunnerAdapter: () => async () => ({}),
				logger: {
					log: () => {},
					error: (msg) => {
						if (msg && msg.includes("Post-cleanup server cluster identity mismatch!")) {
							events.push("post_cleanup_identity_mismatch_detected");
						}
					},
				},
			});
		},
		(err) => {
			assert.strictEqual(err.code, "TEST_ABORT");
			return true;
		},
	);

	assert.deepStrictEqual(events, [
		"harness_start",
		"identity_captured",
		"db_created",
		"post_cleanup_identity_checked",
		"post_cleanup_identity_mismatch_detected",
	]);
});

test("8G-6H - 26. Integration pipeline refuses to proceed if capturedServerIdentity is unset", async () => {
	const mockConfig = { host: "127.0.0.1", port: 5432, user: "postgres", password: "pwd" };
	let targetFactoryCalled = false;

	await assert.rejects(
		async () => {
			await runStandaloneIntegration({
				config: mockConfig,
				harnessExecutor: async ({ targetClientFactory }) => {
					// Bypass adminClientFactory intentionally
					await targetClientFactory("disposable_test_bootstrap_aabbccdd");
				},
				createTargetClient: async () => {
					targetFactoryCalled = true;
					return { connect: async () => {}, end: async () => {} };
				},
				createAdminClient: async () => ({
					query: async () => ({ rows: [] }),
					end: async () => {},
				}),
				captureServerIdentity: async () => ({ systemIdentifier: "123", inRecovery: false }),
				createIsolatedMigrationRunnerAdapter: () => async () => ({}),
				logger: { log: () => {}, error: () => {} },
			});
		},
		(err) => {
			assert.strictEqual(err.code, "SERVER_IDENTITY_UNAVAILABLE");
			return true;
		},
	);

	assert.strictEqual(targetFactoryCalled, false, "Target client factory must not execute when cluster identity is unset");
});

// ============================================================================
// 9. DDL-Aligned Table & View Verification Regression Tests
// ============================================================================

test("8G-6H - 27. verifySchemaState requires all 15 actual base tables (missing operational_incidents, borrowed_stock_liabilities, admin_audit_log, or any other fails)", async () => {
	for (const omittedTable of DDL_ACTUAL_BASE_TABLES) {
		const partialTables = DDL_ACTUAL_BASE_TABLES.filter((t) => t !== omittedTable);
		const mockTargetClient = {
			query: async (sql) => {
				if (sql.includes("information_schema.tables")) {
					return { rows: partialTables.map((t) => ({ table_name: t })) };
				}
				return { rows: [] };
			},
		};

		await assert.rejects(
			async () => {
				await verifySchemaState(mockTargetClient, { logger: { log: () => {} } });
			},
			new RegExp(`Missing expected table in schema public: ${omittedTable}`),
		);
	}
});

test("8G-6H - 28. verifySchemaState fails when reconciliation view v_borrowed_liability_reconciliation is missing", async () => {
	const mockTargetClient = {
		query: async (sql) => {
			if (sql.includes("information_schema.tables")) {
				return { rows: DDL_ACTUAL_BASE_TABLES.map((t) => ({ table_name: t })) };
			}
			if (sql.includes("information_schema.views")) {
				return { rows: [] }; // View missing!
			}
			return { rows: [] };
		},
	};

	await assert.rejects(
		async () => {
			await verifySchemaState(mockTargetClient, { logger: { log: () => {} } });
		},
		/Missing expected view in schema public: v_borrowed_liability_reconciliation/,
	);
});

// ============================================================================
// 10. Opt-In Database Retention Mode Tests (TEST_PG_RETAIN_DATABASE)
// ============================================================================

test("Retention Mode - 29. resolveHarnessConfig parses TEST_PG_RETAIN_DATABASE enabled, disabled, and rejects invalid values", () => {
	const enabled = resolveHarnessConfig({}, { TEST_PG_OPT_IN: "1", TEST_PG_RETAIN_DATABASE: "1" });
	assert.strictEqual(enabled.retainDatabase, true);

	const enabledTrue = resolveHarnessConfig({}, { TEST_PG_OPT_IN: "1", TEST_PG_RETAIN_DATABASE: "true" });
	assert.strictEqual(enabledTrue.retainDatabase, true);

	const omitted = resolveHarnessConfig({}, { TEST_PG_OPT_IN: "1" });
	assert.strictEqual(omitted.retainDatabase, false);

	const disabledZero = resolveHarnessConfig({}, { TEST_PG_OPT_IN: "1", TEST_PG_RETAIN_DATABASE: "0" });
	assert.strictEqual(disabledZero.retainDatabase, false);

	const disabledFalse = resolveHarnessConfig({}, { TEST_PG_OPT_IN: "1", TEST_PG_RETAIN_DATABASE: "false" });
	assert.strictEqual(disabledFalse.retainDatabase, false);

	for (const bad of ["yes", "2", "retain", "on"]) {
		assert.throws(
			() => resolveHarnessConfig({}, { TEST_PG_OPT_IN: "1", TEST_PG_RETAIN_DATABASE: bad }),
			(err) => err.code === "INVALID_RETENTION_FLAG",
		);
	}
});

test("Retention Mode - 30. executeDisposableHarness in retention mode never drops DB, skips destructive cleanup opt-in, and verifies identity", async () => {
	const prevHarness = process.env.TEST_PG_INTEGRATION_HARNESS;
	const prevOptIn = process.env.TEST_PG_OPT_IN;
	const prevCleanup = process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP;
	process.env.TEST_PG_INTEGRATION_HARNESS = "1";
	process.env.TEST_PG_OPT_IN = "1";
	delete process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP;

	const adminQueries = [];
	const mockAdminClient = {
		query: async (sql, params) => {
			adminQueries.push({ sql, params });
			if (sql.includes("pg_control_system")) {
				return { rows: [{ system_identifier: "999888777", in_recovery: false }] };
			}
			if (sql.includes("FROM pg_database")) {
				return { rows: [{ oid: 45678 }] };
			}
			if (sql.startsWith("CREATE DATABASE")) {
				return { rows: [] };
			}
			throw new Error(`Unexpected admin query in retention mode: ${sql}`);
		},
		end: async () => {},
	};

	const origAssertCanDrop = HarnessSession.prototype.assertCanDrop;
	let assertCanDropCalled = false;
	HarnessSession.prototype.assertCanDrop = function () {
		assertCanDropCalled = true;
		throw new Error("assertCanDrop must not be invoked in retention mode");
	};

	try {
		const res = await executeDisposableHarness({
			config: {
				host: "127.0.0.1",
				port: 5432,
				user: "postgres",
				password: "secret_should_not_appear",
				adminDb: "postgres",
				optIn: true,
				allowDestructiveCleanup: false,
				retainDatabase: true,
			},
			adminClient: mockAdminClient,
			targetClientFactory: async () => ({ end: async () => {} }),
			logger: { log: () => {}, error: () => {} },
		});

		assert.strictEqual(res.success, true);
		assert.strictEqual(res.retained, true);
		assert.strictEqual(res.session.creationState, "RETAINED");
		assert.strictEqual(res.identity.dbName, res.dbName);
		assert.strictEqual(res.identity.databaseOid, "45678");
		assert.strictEqual(res.identity.serverIdentity.systemIdentifier, "999888777");
		assert.strictEqual(assertCanDropCalled, false);
		assert.ok(!adminQueries.some((q) => q.sql.includes("DROP DATABASE")));
	} finally {
		HarnessSession.prototype.assertCanDrop = origAssertCanDrop;
		if (prevHarness === undefined) delete process.env.TEST_PG_INTEGRATION_HARNESS;
		else process.env.TEST_PG_INTEGRATION_HARNESS = prevHarness;
		if (prevOptIn === undefined) delete process.env.TEST_PG_OPT_IN;
		else process.env.TEST_PG_OPT_IN = prevOptIn;
		if (prevCleanup === undefined) delete process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP;
		else process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP = prevCleanup;
	}
});

test("Retention Mode - 31. Existing cleanup mode still enforces TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP when retention is disabled", async () => {
	const prevHarness = process.env.TEST_PG_INTEGRATION_HARNESS;
	const prevOptIn = process.env.TEST_PG_OPT_IN;
	const prevCleanup = process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP;
	process.env.TEST_PG_INTEGRATION_HARNESS = "1";
	process.env.TEST_PG_OPT_IN = "1";
	delete process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP;

	const mockAdminClient = {
		query: async (sql) => {
			if (sql.includes("pg_control_system")) {
				return { rows: [{ system_identifier: "999888777", in_recovery: false }] };
			}
			if (sql.includes("FROM pg_database")) {
				return { rows: [{ oid: 45678 }] };
			}
			if (sql.startsWith("CREATE DATABASE")) {
				return { rows: [] };
			}
			throw new Error(`Unexpected query: ${sql}`);
		},
		end: async () => {},
	};

	try {
		await assert.rejects(
			() =>
				executeDisposableHarness({
					config: {
						host: "127.0.0.1",
						port: 5432,
						user: "postgres",
						password: "",
						adminDb: "postgres",
						optIn: true,
						allowDestructiveCleanup: false,
						retainDatabase: false,
					},
					adminClient: mockAdminClient,
					targetClientFactory: async () => ({ end: async () => {} }),
					logger: { log: () => {}, error: () => {} },
				}),
			(err) => err.code === "MISSING_CLEANUP_OPT_IN",
		);
	} finally {
		if (prevHarness === undefined) delete process.env.TEST_PG_INTEGRATION_HARNESS;
		else process.env.TEST_PG_INTEGRATION_HARNESS = prevHarness;
		if (prevOptIn === undefined) delete process.env.TEST_PG_OPT_IN;
		else process.env.TEST_PG_OPT_IN = prevOptIn;
		if (prevCleanup === undefined) delete process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP;
		else process.env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP = prevCleanup;
	}
});

test("Retention Mode - 32. Failed execution after DB creation in retention mode preserves DB and rethrows primary error", async () => {
	const prevHarness = process.env.TEST_PG_INTEGRATION_HARNESS;
	const prevOptIn = process.env.TEST_PG_OPT_IN;
	process.env.TEST_PG_INTEGRATION_HARNESS = "1";
	process.env.TEST_PG_OPT_IN = "1";

	const adminQueries = [];
	const mockAdminClient = {
		query: async (sql) => {
			adminQueries.push(sql);
			if (sql.includes("pg_control_system")) {
				return { rows: [{ system_identifier: "999888777", in_recovery: false }] };
			}
			if (sql.includes("FROM pg_database")) {
				return { rows: [{ oid: 77777 }] };
			}
			if (sql.startsWith("CREATE DATABASE")) {
				return { rows: [] };
			}
			throw new Error(`Unexpected query: ${sql}`);
		},
		end: async () => {},
	};

	const logs = [];
	try {
		await assert.rejects(
			() =>
				executeDisposableHarness({
					config: {
						host: "127.0.0.1",
						port: 5432,
						user: "postgres",
						password: "",
						adminDb: "postgres",
						optIn: true,
						allowDestructiveCleanup: false,
						retainDatabase: true,
					},
					adminClient: mockAdminClient,
					targetClientFactory: async () => ({ end: async () => {} }),
					migrationRunner: async () => {
						throw new Error("MIGRATION_STEP_FAILED");
					},
					logger: {
						log: (m) => logs.push(m),
						error: (m) => logs.push(m),
					},
				}),
			/MIGRATION_STEP_FAILED/,
		);

		assert.ok(!adminQueries.some((sql) => sql.includes("DROP DATABASE")));
		assert.ok(logs.some((m) => m.includes("Retained disposable database") && m.includes("OID: 77777")));
	} finally {
		if (prevHarness === undefined) delete process.env.TEST_PG_INTEGRATION_HARNESS;
		else process.env.TEST_PG_INTEGRATION_HARNESS = prevHarness;
		if (prevOptIn === undefined) delete process.env.TEST_PG_OPT_IN;
		else process.env.TEST_PG_OPT_IN = prevOptIn;
	}
});

test("Retention Mode - 33. Standalone runner skips post-cleanup absence check and verifies retained identity", async () => {
	let absenceCheckCalled = false;
	const retainedDb = "disposable_test_bootstrap_1234abcd";

	const mockAdminClient = {
		query: async (sql) => {
			if (sql.includes("pg_control_system")) {
				return { rows: [{ system_identifier: "111222333", in_recovery: false }] };
			}
			if (sql.includes("FROM pg_database")) {
				return { rows: [{ oid: 88899 }] };
			}
			throw new Error(`Unexpected query: ${sql}`);
		},
		end: async () => {},
	};

	const result = await runStandaloneIntegration({
		config: {
			host: "127.0.0.1",
			port: 5432,
			user: "postgres",
			password: "",
			adminDb: "postgres",
			optIn: true,
			allowDestructiveCleanup: false,
			retainDatabase: true,
		},
		createAdminClient: async () => mockAdminClient,
		createTargetClient: async () => ({ end: async () => {} }),
		captureServerIdentity: async () => ({ systemIdentifier: "111222333", inRecovery: false }),
		captureDatabaseOid: async () => "88899",
		createIsolatedMigrationRunnerAdapter: () => async () => ({ applied: [...CANONICAL_MIGRATIONS] }),
		executeBaselineBootstrap: async () => {},
		harnessExecutor: async ({ adminClientFactory, targetClientFactory }) => {
			const admin = await adminClientFactory({});
			await targetClientFactory(retainedDb);
			await admin.end();
			return {
				success: true,
				dbName: retainedDb,
				retained: true,
				session: {
					creationState: "RETAINED",
					databaseOid: "88899",
					serverIdentity: { systemIdentifier: "111222333", inRecovery: false },
				},
			};
		},
		verifyPostCleanupAbsence: async () => {
			absenceCheckCalled = true;
			throw new Error("verifyPostCleanupAbsence must not be called in retention mode");
		},
		logger: { log: () => {}, error: () => {} },
	});

	assert.strictEqual(absenceCheckCalled, false);
	assert.strictEqual(result.success, true);
	assert.strictEqual(result.retained, true);
	assert.strictEqual(result.postCleanupConfirmed, false);
	assert.strictEqual(result.sessionState, "RETAINED");
	assert.strictEqual(result.dbName, retainedDb);
	assert.strictEqual(result.retainedIdentity.databaseOid, "88899");
	assert.strictEqual(result.retainedIdentity.serverIdentity.systemIdentifier, "111222333");

	// Also verify verifyRetainedDatabase rejects OID mismatch
	await assert.rejects(
		() =>
			verifyRetainedDatabase(
				{ host: "127.0.0.1", port: 5432 },
				retainedDb,
				{
					createAdminClient: async () => mockAdminClient,
					captureServerIdentity: async () => ({ systemIdentifier: "111222333", inRecovery: false }),
					captureDatabaseOid: async () => "99999",
					expectedServerIdentity: { systemIdentifier: "111222333" },
					expectedDatabaseOid: "88899",
					logger: { log: () => {}, error: () => {} },
				},
			),
		/OID mismatch/,
	);
});


