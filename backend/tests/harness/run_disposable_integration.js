/**
 * Standalone Integration Runner for Guarded Disposable Database Test
 * Milestone 8G-6H: Audit-Ready Runner Implementation
 *
 * SAFETY INVARIANTS:
 * 1. Dedicated TEST_PG_* environment variables only (resolved via resolveHarnessConfig).
 * 2. Never imports backend/src/migrate.js or backend/db.js at top level (prevents dotenv load and pool initialization).
 * 3. Enforces loopback socket validation on target and administrative clients.
 * 4. Verifies writable primary cluster identity (rejects physical standby).
 * 5. Verifies all 15 tables, migration columns, Milestone 7A routines/triggers, and 14 migration checksums.
 * 6. Asserts exact NON_EMPTY_CATALOG error on baseline bootstrap rerun.
 * 7. Guaranteed post-cleanup database absence check in pg_database, even if pipeline errors out.
 * 8. Error preservation: original execution errors are rethrown without masking.
 */

"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");

const {
	executeDisposableHarness,
	resolveHarnessConfig,
	createAdminClient,
	captureServerIdentity,
	captureDatabaseOid,
	verifySocketLoopback,
} = require("./disposable_db_harness");

const {
	createIsolatedMigrationRunnerAdapter,
} = require("./isolated_migration_adapter");

const {
	executeBaselineBootstrap,
	DEFAULT_SQL_PATH,
	formatCanonicalDestination,
} = require("../../scripts/bootstrap-schema");

/**
 * Authoritative, ordered sequence of the 16 canonical migrations.
 */
const CANONICAL_MIGRATIONS = Object.freeze([
	"001_create_user_profiles.sql",
	"002_update_months_table.sql",
	"003_add_localization_preferences.sql",
	"004_add_otp_cooldown.sql",
	"005_case_insensitive_email.sql",
	"006_holiday_categories_and_seed_wb_2026.sql",
	"007_remove_bank_details.sql",
	"milestone7a_lifecycle_and_inventory.sql",
	"008_schedule_and_confirmation_architecture.sql",
	"009_restore_submission_validation_invariants.sql",
	"010_fix_daily_issue_confirmation_schema_drift.sql",
	"011_harden_daily_issue_confirmation_defensive_lookup.sql",
	"012_admin_maintenance.sql",
	"013_account_lifecycle.sql",
	"014_form2_rates_menu_group.sql",
	"015_immutable_billing_rate_snapshot.sql",
	"016_form2_rate_provenance.sql",
	"017_documentary_provenance_governance.sql",
	"018_evidence_sod_hardening.sql",
	"019_transactional_evidence_activation.sql",
	"020_persistent_rates_weights_config.sql",
	"021_billing_func_owner_governance_select.sql",
	"022_billing_func_owner_form2_rates_seq.sql",
]);

/**
 * Expected 21 base tables in schema public post-bootstrap and migration.
 * 8 baseline foundation tables + 13 migration/registry tables.
 */
const ALL_EXPECTED_TABLES = Object.freeze([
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

/**
 * Expected views in schema public post-migration.
 */
const EXPECTED_VIEWS = Object.freeze([
	"v_borrowed_liability_reconciliation",
]);

/**
 * Sample migration-altered columns on foundation tables to verify physical DDL execution.
 */
const MIGRATION_ALTERED_COLUMNS = Object.freeze([
	{ table: "users", column: "verification_otp_sent_at", migration: "004" },
	{ table: "users", column: "role", migration: "012" },
	{ table: "users", column: "is_active", migration: "012" },
	{ table: "users", column: "token_version", migration: "013" },
	{ table: "months", column: "created_at", migration: "002" },
	{ table: "months", column: "status", migration: "Milestone 7A" },
	{ table: "months", column: "rate_snapshot", migration: "Milestone 7A" },
	{ table: "months", column: "schedule_id", migration: "008" },
	{ table: "daily_records", column: "rice_issued", migration: "Milestone 7A" },
	{ table: "daily_records", column: "dal_issued", migration: "Milestone 7A" },
	{ table: "holidays", column: "category", migration: "006" },
	{ table: "schedules", column: "code", migration: "008" },
	{ table: "schedules", column: "is_active", migration: "008" },
	{ table: "form_2_rates", column: "menu_group", migration: "014" },
]);

/**
 * Computes SHA-256 checksum of normalized file contents.
 * Exactly matches backend/src/migrate.js:computeFileChecksum without requiring that module.
 *
 * @param {string} content
 * @returns {string} hex digest
 */
function computeFileChecksum(content) {
	if (typeof content !== "string") {
		throw new TypeError("computeFileChecksum expects a string argument");
	}
	return crypto.createHash("sha256").update(content.trim()).digest("hex");
}

/**
 * Target client factory for disposable databases.
 * Connects and enforces socket loopback verification immediately.
 *
 * @param {Object} config
 * @param {string} dbName
 * @param {Object} [options]
 * @returns {Promise<Client>}
 */
async function createTargetClient(config, dbName, options = {}) {
	const ClientClass = options.Client || Client;
	const client = new ClientClass({
		host: config.host,
		port: config.port,
		user: config.user,
		password: config.password,
		database: dbName,
	});

	try {
		await client.connect();
		verifySocketLoopback(client, true);
		return client;
	} catch (connErr) {
		if (typeof client.end === "function") {
			await client.end().catch(() => {});
		}
		if (typeof client.destroy === "function") {
			try { client.destroy(); } catch {}
		}
		throw connErr;
	}
}

/**
 * Performs comprehensive schema and migration verification.
 *
 * @param {Object} targetClient
 * @param {Object} [options]
 * @returns {Promise<void>}
 */
async function verifySchemaState(targetClient, options = {}) {
	const logger = options.logger || console;
	const migrationsDir = options.migrationsDir || path.resolve(__dirname, "../../migrations");
	const migrationRunResult = options.migrationRunResult;

	// 1. Verify all 15 base tables exist in schema public
	const tablesRes = await targetClient.query(
		"SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE';",
		["public"],
	);
	const tableNames = new Set((tablesRes.rows || []).map((r) => r.table_name));
	for (const expectedTable of ALL_EXPECTED_TABLES) {
		assert.ok(
			tableNames.has(expectedTable),
			`Missing expected table in schema public: ${expectedTable}`,
		);
	}

	// 1b. Verify expected reconciliation view exists separately in schema public
	const viewsRes = await targetClient.query(
		"SELECT table_name FROM information_schema.views WHERE table_schema = $1;",
		["public"],
	);
	const viewNames = new Set((viewsRes.rows || []).map((r) => r.table_name));
	for (const expectedView of EXPECTED_VIEWS) {
		assert.ok(
			viewNames.has(expectedView),
			`Missing expected view in schema public: ${expectedView}`,
		);
	}

	// 2. Verify migration-altered columns on foundation tables
	const colsRes = await targetClient.query(
		"SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = $1;",
		["public"],
	);
	const colSet = new Set((colsRes.rows || []).map((r) => `${r.table_name}.${r.column_name}`));
	for (const expectedCol of MIGRATION_ALTERED_COLUMNS) {
		const key = `${expectedCol.table}.${expectedCol.column}`;
		assert.ok(
			colSet.has(key),
			`Missing migration-altered column: ${key} (from ${expectedCol.migration})`,
		);
	}

	// 3. Verify Milestone 7A immutability trigger on audit_logs
	const trigRes = await targetClient.query(
		"SELECT trigger_name FROM information_schema.triggers WHERE event_object_table = $1;",
		["audit_logs"],
	);
	const triggers = (trigRes.rows || []).map((r) => r.trigger_name);
	assert.ok(
		triggers.includes("trg_audit_logs_no_update_delete"),
		"Missing audit_logs immutability trigger 'trg_audit_logs_no_update_delete'",
	);

	// 4. Verify Milestone 7A validation routine in schema public
	const routRes = await targetClient.query(
		"SELECT routine_name FROM information_schema.routines WHERE routine_schema = $1;",
		["public"],
	);
	const routines = (routRes.rows || []).map((r) => r.routine_name);
	assert.ok(
		routines.includes("fn_validate_month_for_submission"),
		"Missing Milestone 7A validation function 'fn_validate_month_for_submission'",
	);

	// 5. Verify in-memory migration runner chronological execution order (if provided)
	if (migrationRunResult) {
		assert.strictEqual(
			migrationRunResult.success,
			true,
			"Migration runner reported failure",
		);
		assert.deepStrictEqual(
			migrationRunResult.applied,
			[...CANONICAL_MIGRATIONS],
			"Migration runner did not execute migrations in exact canonical sequence",
		);
	}

	// 6. Verify database schema_migrations registry set completeness & checksum integrity
	const migRes = await targetClient.query(
		"SELECT version, checksum FROM schema_migrations;",
	);
	const rows = migRes.rows || [];
	assert.strictEqual(
		rows.length,
		CANONICAL_MIGRATIONS.length,
		`Expected exactly ${CANONICAL_MIGRATIONS.length} migration records, found: ${rows.length}`,
	);

	const regMap = new Map(rows.map((r) => [r.version, r.checksum]));
	for (const mig of CANONICAL_MIGRATIONS) {
		assert.ok(
			regMap.has(mig),
			`schema_migrations registry missing record for canonical migration: ${mig}`,
		);
		const migFilePath = path.join(migrationsDir, mig);
		assert.ok(
			fs.existsSync(migFilePath),
			`Canonical migration file missing from disk at: ${migFilePath}`,
		);
		const fileSql = fs.readFileSync(migFilePath, "utf8");
		const expectedChecksum = computeFileChecksum(fileSql);
		assert.strictEqual(
			regMap.get(mig),
			expectedChecksum,
			`Checksum mismatch in schema_migrations for: ${mig}`,
		);
	}

	logger.log("[SCHEMA_VERIFIED] 15 base tables, reconciliation view, migration columns, M7A triggers/routines, and 14 migration checksums verified.");
}

/**
 * Verifies that re-running baseline bootstrap on a populated schema fails safely with NON_EMPTY_CATALOG.
 *
 * @param {Object} targetClient
 * @param {Object} targetConfig
 * @param {Object} [options]
 * @returns {Promise<void>}
 */
async function verifyBaselineRerun(targetClient, targetConfig, options = {}) {
	const logger = options.logger || console;
	const sqlFilePath = options.sqlFilePath || DEFAULT_SQL_PATH;
	const bootstrapFn = options.executeBaselineBootstrap || executeBaselineBootstrap;

	let threwExpected = false;
	try {
		await bootstrapFn({
			client: targetClient,
			targetConfig,
			sqlFilePath,
			logger: { log: () => {}, warn: () => {}, error: () => {} },
		});
	} catch (err) {
		assert.strictEqual(
			err.code,
			"NON_EMPTY_CATALOG",
			`Expected NON_EMPTY_CATALOG on rerun, got: ${err.code || err.message}`,
		);
		assert.ok(
			err.message && err.message.includes("NON_EMPTY_CATALOG"),
			`Error message must indicate pre-existing relations or functions/types, got: ${err.message}`,
		);
		threwExpected = true;
		logger.log("[RERUN_VERIFIED] Baseline bootstrap rerun correctly rejected with NON_EMPTY_CATALOG.");
	}

	assert.strictEqual(threwExpected, true, "Baseline bootstrap rerun must fail on non-empty database");
}

/**
 * Connects via administrative client to verify server identity and confirm database absence.
 *
 * @param {Object} validatedConfig
 * @param {string} dbName
 * @param {Object} [options]
 * @returns {Promise<boolean>}
 */
async function verifyPostCleanupAbsence(validatedConfig, dbName, options = {}) {
	const logger = options.logger || console;
	const adminFactory = options.createAdminClient || createAdminClient;
	const captureIdentity = options.captureServerIdentity || captureServerIdentity;
	const expectedServerIdentity = options.expectedServerIdentity;

	const verifyAdmin = await adminFactory(validatedConfig);
	try {
		const postIdentity = await captureIdentity(verifyAdmin);
		if (expectedServerIdentity && expectedServerIdentity.systemIdentifier) {
			assert.strictEqual(
				postIdentity.systemIdentifier,
				expectedServerIdentity.systemIdentifier,
				"Post-cleanup server cluster identity mismatch!",
			);
		}
		assert.strictEqual(
			postIdentity.inRecovery,
			false,
			"Standby server prohibited for administrative verification!",
		);

		const checkRes = await verifyAdmin.query(
			"SELECT 1 FROM pg_database WHERE datname = $1;",
			[dbName],
		);
		assert.strictEqual(
			(checkRes.rows || []).length,
			0,
			`Disposable database '${dbName}' still exists in catalog after teardown!`,
		);
		logger.log(`[ABSENCE_CONFIRMED] Database '${dbName}' confirmed absent from pg_database on verified cluster.`);
		return true;
	} finally {
		if (verifyAdmin && typeof verifyAdmin.end === "function") {
			await verifyAdmin.end().catch(() => {});
		}
	}
}

/**
 * Connects via administrative client to verify server identity and confirm retained database still exists
 * with matching cluster identity and OID.
 *
 * @param {Object} validatedConfig
 * @param {string} dbName
 * @param {Object} [options]
 * @returns {Promise<{ retainedConfirmed: boolean, dbName: string, serverIdentity: Object, databaseOid: string }>}
 */
async function verifyRetainedDatabase(validatedConfig, dbName, options = {}) {
	const logger = options.logger || console;
	const adminFactory = options.createAdminClient || createAdminClient;
	const captureIdentity = options.captureServerIdentity || captureServerIdentity;
	const captureDbOid = options.captureDatabaseOid || captureDatabaseOid;
	const expectedServerIdentity = options.expectedServerIdentity;
	const expectedDatabaseOid = options.expectedDatabaseOid;

	const verifyAdmin = await adminFactory(validatedConfig);
	try {
		const postIdentity = await captureIdentity(verifyAdmin);
		if (expectedServerIdentity && expectedServerIdentity.systemIdentifier) {
			assert.strictEqual(
				postIdentity.systemIdentifier,
				expectedServerIdentity.systemIdentifier,
				"Retained database server cluster identity mismatch!",
			);
		}
		assert.strictEqual(
			postIdentity.inRecovery,
			false,
			"Standby server prohibited for administrative verification!",
		);

		const currentDatabaseOid = await captureDbOid(verifyAdmin, dbName);
		if (expectedDatabaseOid) {
			assert.strictEqual(
				String(currentDatabaseOid),
				String(expectedDatabaseOid),
				`Retained database '${dbName}' OID mismatch!`,
			);
		}

		logger.log(
			`[RETENTION_CONFIRMED] Database '${dbName}' retained on verified cluster (OID: ${currentDatabaseOid}, system_identifier: ${postIdentity.systemIdentifier}).`,
		);
		return {
			retainedConfirmed: true,
			dbName,
			serverIdentity: postIdentity,
			databaseOid: String(currentDatabaseOid),
		};
	} finally {
		if (verifyAdmin && typeof verifyAdmin.end === "function") {
			await verifyAdmin.end().catch(() => {});
		}
	}
}

/**
 * Main standalone integration pipeline runner.
 *
 * @param {Object} [options]
 * @returns {Promise<{ success: boolean, dbName: string, postCleanupConfirmed: boolean, sessionState: string }>}
 */
async function runStandaloneIntegration(options = {}) {
	const logger = options.logger || console;
	const configResolver = options.resolveHarnessConfig || resolveHarnessConfig;
	const harnessExecutor = options.harnessExecutor || options.executeDisposableHarness || executeDisposableHarness;
	const targetFactory = options.createTargetClient || createTargetClient;
	const adminFactory = options.createAdminClient || createAdminClient;
	const adapterFactory = options.createIsolatedMigrationRunnerAdapter || createIsolatedMigrationRunnerAdapter;

	const validatedConfig = options.config || configResolver(options.configOverrides, options.env);

	let capturedDbName = null;
	let capturedServerIdentity = options.expectedServerIdentity || null;
	let migrationRunResult = null;
	let harnessResult = null;
	let primaryError = null;
	let absenceVerificationError = null;
	let retentionVerificationError = null;
	let postCleanupConfirmed = false;
	let retainedIdentity = null;

	try {
		const baseMigrationRunner = adapterFactory(validatedConfig);

		harnessResult = await harnessExecutor({
			config: validatedConfig,
			adminClientFactory: async (cfg) => {
				const client = await adminFactory(cfg, options.adminClientOptions);
				try {
					const identity = await (options.captureServerIdentity || captureServerIdentity)(client);
					if (
						!identity ||
						typeof identity !== "object" ||
						(typeof identity.systemIdentifier !== "string" &&
							typeof identity.systemIdentifier !== "number" &&
							typeof identity.systemIdentifier !== "bigint") ||
						String(identity.systemIdentifier).trim() === ""
					) {
						const err = new Error(
							"SERVER_IDENTITY_UNAVAILABLE: Captured server identity is missing or lacks a valid systemIdentifier.",
						);
						err.code = "SERVER_IDENTITY_UNAVAILABLE";
						throw err;
					}
					if (identity.inRecovery !== false) {
						const err = new Error(
							"STANDBY_TARGET_PROHIBITED: Connected server is not a confirmed writable primary (inRecovery must be false).",
						);
						err.code = "STANDBY_TARGET_PROHIBITED";
						throw err;
					}
					capturedServerIdentity = {
						systemIdentifier: String(identity.systemIdentifier).trim(),
						inRecovery: false,
					};
					return client;
				} catch (identityErr) {
					if (client && typeof client.end === "function") {
						await client.end().catch(() => {});
					}
					if (client && typeof client.destroy === "function") {
						try { client.destroy(); } catch {}
					}
					throw identityErr;
				}
			},
			targetClientFactory: async (dbName) => {
				capturedDbName = dbName;
				if (
					!capturedServerIdentity ||
					!capturedServerIdentity.systemIdentifier ||
					capturedServerIdentity.inRecovery !== false
				) {
					const err = new Error(
						"SERVER_IDENTITY_UNAVAILABLE: Initial writable-primary cluster identity was not captured before proceeding with pipeline.",
					);
					err.code = "SERVER_IDENTITY_UNAVAILABLE";
					throw err;
				}
				return targetFactory(validatedConfig, dbName, options.targetClientOptions);
			},
			bootstrapRunner: async (dbName, targetClient) => {
				capturedDbName = dbName;
				const targetConfig = {
					databaseName: dbName,
					host: validatedConfig.host,
					port: validatedConfig.port,
					isLocal: true,
					expectedConfirmation: formatCanonicalDestination(dbName, validatedConfig.host, validatedConfig.port),
				};
				await (options.executeBaselineBootstrap || executeBaselineBootstrap)({
					client: targetClient,
					targetConfig,
					sqlFilePath: options.sqlFilePath || DEFAULT_SQL_PATH,
					logger,
				});
			},
			migrationRunner: async (dbName, targetClient) => {
				migrationRunResult = await baseMigrationRunner(dbName, targetClient);
				return migrationRunResult;
			},
			schemaVerifier: async (dbName, targetClient) => {
				await verifySchemaState(targetClient, {
					logger,
					migrationsDir: options.migrationsDir,
					migrationRunResult,
				});
			},
			rerunVerifier: async (dbName, targetClient) => {
				const targetConfig = {
					databaseName: dbName,
					host: validatedConfig.host,
					port: validatedConfig.port,
					isLocal: true,
					expectedConfirmation: formatCanonicalDestination(dbName, validatedConfig.host, validatedConfig.port),
				};
				await verifyBaselineRerun(targetClient, targetConfig, {
					logger,
					sqlFilePath: options.sqlFilePath,
					executeBaselineBootstrap: options.executeBaselineBootstrap,
				});
			},
			logger,
		});

		if (harnessResult?.session?.serverIdentity) {
			capturedServerIdentity = harnessResult.session.serverIdentity;
		}
		if (harnessResult?.dbName) {
			capturedDbName = harnessResult.dbName;
		}
	} catch (err) {
		primaryError = err;
	} finally {
		if (capturedDbName) {
			if (validatedConfig.retainDatabase === true) {
				try {
					const retainVerifier = options.verifyRetainedDatabase || verifyRetainedDatabase;
					retainedIdentity = await retainVerifier(validatedConfig, capturedDbName, {
						logger,
						createAdminClient: adminFactory,
						captureServerIdentity: options.captureServerIdentity || captureServerIdentity,
						captureDatabaseOid: options.captureDatabaseOid || captureDatabaseOid,
						expectedServerIdentity: capturedServerIdentity,
						expectedDatabaseOid: harnessResult?.session?.databaseOid,
					});
				} catch (retainErr) {
					retentionVerificationError = retainErr;
					logger.error(`[RETENTION_VERIFICATION_ERROR] ${retainErr.message}`);
				}
			} else {
				// Post-cleanup absence verification:
				// Runs unconditionally if a disposable database name was captured,
				// guaranteeing external proof of deletion even if an earlier step threw.
				try {
					postCleanupConfirmed = await verifyPostCleanupAbsence(validatedConfig, capturedDbName, {
						logger,
						createAdminClient: adminFactory,
						captureServerIdentity: options.captureServerIdentity || captureServerIdentity,
						expectedServerIdentity: capturedServerIdentity,
					});
				} catch (absenceErr) {
					absenceVerificationError = absenceErr;
					logger.error(`[POST_CLEANUP_VERIFICATION_ERROR] ${absenceErr.message}`);
				}
			}
		}
	}

	// Error preservation logic:
	// If the pipeline encountered an execution/assertion error, rethrow that primary error
	// so the caller gets the root cause, but only after post-run verification has run.
	if (primaryError) {
		throw primaryError;
	}

	// If the pipeline passed but post-cleanup absence check failed, throw the absence error.
	if (absenceVerificationError) {
		throw absenceVerificationError;
	}

	// If retention verification failed, surface that error.
	if (retentionVerificationError) {
		throw retentionVerificationError;
	}

	if (validatedConfig.retainDatabase === true) {
		return {
			success: true,
			dbName: capturedDbName,
			retained: true,
			postCleanupConfirmed: false,
			retainedIdentity,
			sessionState: harnessResult?.session?.creationState || "RETAINED",
		};
	}

	return {
		success: true,
		dbName: capturedDbName,
		postCleanupConfirmed,
		sessionState: harnessResult?.session?.creationState || "DROPPED",
	};
}

/**
 * Pure handoff builder that validates retention confirmation before forwarding
 * creation-time identity to snapshot verification.
 *
 * @param {Object} integrationResult
 * @returns {Object}
 */
function buildTrustedSnapshotHandoff(integrationResult) {
	if (
		!integrationResult ||
		integrationResult.retained !== true ||
		!integrationResult.retainedIdentity ||
		integrationResult.retainedIdentity.retainedConfirmed !== true
	) {
		const err = new Error(
			"RETENTION_REQUIRED_FOR_SNAPSHOT_CHECKS: Integrated snapshot verification requires TEST_PG_RETAIN_DATABASE=1 and confirmed retainedIdentity.",
		);
		err.code = "RETENTION_REQUIRED_FOR_SNAPSHOT_CHECKS";
		throw err;
	}
	return integrationResult.retainedIdentity;
}

/**
 * Single trusted orchestration path:
 * 1. Creates and migrates a new retained disposable database via runStandaloneIntegration().
 * 2. Captures and re-verifies its creation-time system_identifier and database OID.
 * 3. Immediately forwards dbName and retainedIdentity programmatically to
 *    runSnapshotIntegrationChecks() without caller-overridable runner/verifier hooks.
 *
 * Trust boundary: The normal integrated command is bound to its own creation-and-retention
 * workflow; exported in-process JS APIs are not a security boundary against arbitrary code
 * already executing in the same Node.js process.
 *
 * @param {Object} [options]
 * @returns {Promise<Object>}
 */
async function runIntegratedSnapshotVerification(options = {}) {
	const integrationResult = await runStandaloneIntegration(options);
	const trustedRetainedIdentity = buildTrustedSnapshotHandoff(integrationResult);

	const { runSnapshotIntegrationChecks } = require("./verify_snapshot_integration");

	const snapshotResult = await runSnapshotIntegrationChecks(integrationResult.dbName, {
		trustedRetainedIdentity,
		configOverrides: options.configOverrides,
		targetClientFactory: options.snapshotTargetClientFactory || options.targetClientFactory,
		targetClientOptions: options.targetClientOptions,
	});

	return {
		...integrationResult,
		snapshotVerification: snapshotResult,
	};
}

// Allow direct CLI invocation
if (require.main === module) {
	const withSnapshotChecks = process.argv.includes("--with-snapshot-checks");
	const entry = withSnapshotChecks
		? runIntegratedSnapshotVerification()
		: runStandaloneIntegration();

	entry
		.then((result) => {
			console.log("[INTEGRATION_RUN_COMPLETE]", JSON.stringify(result, null, 2));
			process.exit(0);
		})
		.catch((err) => {
			console.error("[INTEGRATION_RUN_ABORTED]", err.code || err.name, err.message);
			process.exit(1);
		});
}

module.exports = {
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
	buildTrustedSnapshotHandoff,
	runStandaloneIntegration,
	runIntegratedSnapshotVerification,
};
