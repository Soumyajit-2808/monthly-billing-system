/**
 * Milestone 8E-1 Comprehensive Automated Test Suite
 * Monthly Billing System — ICDS West Bengal, Centre 236
 *
 * Exercises all 20 test scenarios (T1–T20) specified in Section 8 of milestone8e1_implementation_spec.md:
 * - Deterministic Canonical Migration Sequence (001–007, 7A, 008–011)
 * - Closed-World Migration Discovery
 * - Checksum Contract Preservation (content.trim() SHA-256)
 * - SQL-Aware Lexical Statement Scanner & Safe Transaction Normalizer
 * - Milestone 7A Prerequisite Verification Gate (Roles, Tables, Columns, Constraints, Triggers, Routines, Views)
 *
 * All database scenarios execute exclusively against dynamically created disposable PostgreSQL 18.4 databases.
 * The production database 'monthly_billing' is NEVER connected to or modified.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { Client, Pool } = require("pg");

require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const {
	runMigrations,
	verifyMigrationEffects,
	computeFileChecksum,
	scanSqlStatements,
	prepareMigrationExecutionSql,
	verifyMilestone7aPrerequisites,
	CANONICAL_MIGRATION_SEQUENCE,
	EXPECTED_M7A_ROUTINES,
	EXPECTED_M7A_TRIGGERS,
} = require("../src/migrate");

const DB_HOST = process.env.DB_HOST || "localhost";
const DB_PORT = parseInt(process.env.DB_PORT || "5432", 10);
const DB_USER = process.env.DB_USER || "postgres";
const DB_PASSWORD = process.env.DB_PASSWORD;

const PROTECTED_DBS = Object.freeze([
	"monthly_billing",
	"postgres",
	"auth_db",
	"taskflow_db",
	"taskflow_test_db",
	"todo_db",
]);

const MIGRATIONS_DIR = path.resolve(__dirname, "../migrations");

// Baseline schema DDL for ICDS WB application
const BASELINE_SCHEMA_SQL = `
CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    email_verified BOOLEAN DEFAULT false NOT NULL
);

CREATE TABLE schedules (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL UNIQUE
);

CREATE TABLE schedule_days (
    id SERIAL PRIMARY KEY,
    schedule_id INTEGER REFERENCES schedules(id),
    weekday INTEGER NOT NULL,
    UNIQUE (schedule_id, weekday)
);

CREATE TABLE form_1_rates (
    id SERIAL PRIMARY KEY,
    category VARCHAR(50) NOT NULL,
    mother_rate NUMERIC NOT NULL,
    child_rate NUMERIC NOT NULL,
    unit VARCHAR(10) NOT NULL,
    schedule_id INTEGER REFERENCES schedules(id)
);

CREATE TABLE form_2_rates (
    id SERIAL PRIMARY KEY,
    category VARCHAR(50) NOT NULL,
    rate_status VARCHAR(10) NOT NULL,
    schedule_id INTEGER REFERENCES schedules(id),
    mother_rate NUMERIC NOT NULL,
    child_rate NUMERIC NOT NULL,
    UNIQUE (category, rate_status, schedule_id)
);

CREATE TABLE months (
    id SERIAL PRIMARY KEY,
    month INTEGER NOT NULL,
    year INTEGER NOT NULL,
    opening_rice NUMERIC NOT NULL,
    opening_dal NUMERIC NOT NULL,
    opening_oil NUMERIC NOT NULL,
    opening_salt NUMERIC NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE daily_records (
    id SERIAL PRIMARY KEY,
    month_id INTEGER NOT NULL REFERENCES months(id),
    date DATE NOT NULL,
    status VARCHAR(10) NOT NULL,
    pregnant_mothers INTEGER DEFAULT 0 NOT NULL,
    lactating_mothers INTEGER DEFAULT 0 NOT NULL,
    boys_6m_3y INTEGER DEFAULT 0 NOT NULL,
    girls_6m_3y INTEGER DEFAULT 0 NOT NULL,
    boys_3y_6y INTEGER DEFAULT 0 NOT NULL,
    girls_3y_6y INTEGER DEFAULT 0 NOT NULL,
    rice_received NUMERIC DEFAULT 0 NOT NULL,
    dal_received NUMERIC DEFAULT 0 NOT NULL,
    oil_received NUMERIC DEFAULT 0 NOT NULL,
    salt_received NUMERIC DEFAULT 0 NOT NULL
);

CREATE TABLE holidays (
    id SERIAL PRIMARY KEY,
    holiday_date DATE NOT NULL UNIQUE,
    name VARCHAR(100) NOT NULL,
    is_default BOOLEAN DEFAULT true NOT NULL
);
`;

let testCounter = 0;

/**
 * Creates an isolated disposable database for a test scenario.
 */
async function createDisposableDb(scenarioTag) {
	testCounter++;
	const dbName = `disposable_m8e1_${scenarioTag.toLowerCase()}_${Date.now()}_${testCounter}`;

	if (PROTECTED_DBS.includes(dbName)) {
		throw new Error(`CRITICAL SECURITY ABORT: Proposed test database '${dbName}' collides with protected database!`);
	}

	const adminClient = new Client({
		host: DB_HOST,
		port: DB_PORT,
		user: DB_USER,
		password: DB_PASSWORD,
		database: "postgres",
	});

	await adminClient.connect();
	try {
		await adminClient.query(`CREATE DATABASE ${dbName}`);
	} finally {
		await adminClient.end();
	}

	const pool = new Pool({
		host: DB_HOST,
		port: DB_PORT,
		user: DB_USER,
		password: DB_PASSWORD,
		database: dbName,
	});

	const drop = async () => {
		try {
			await pool.end();
		} catch {
			// Pool might already be ended
		}

		const cleanupClient = new Client({
			host: DB_HOST,
			port: DB_PORT,
			user: DB_USER,
			password: DB_PASSWORD,
			database: "postgres",
		});

		await cleanupClient.connect();
		try {
			await cleanupClient.query(`
				SELECT pg_terminate_backend(pid) 
				FROM pg_stat_activity 
				WHERE datname = $1 AND pid <> pg_backend_pid()
			`, [dbName]);
			await cleanupClient.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
		} finally {
			await cleanupClient.end();
		}
	};

	return { dbName, pool, drop };
}

/**
 * Sets up disposable DB at state 007 (baseline schema + migrations 001–007 applied and recorded).
 */
async function setupDbAt007(pool) {
	await pool.query(BASELINE_SCHEMA_SQL);

	// Ensure schema_migrations exists
	await pool.query(`
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version VARCHAR(255) PRIMARY KEY,
			applied_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			checksum VARCHAR(64)
		)
	`);

	const migrationsUpTo007 = [
		"001_create_user_profiles.sql",
		"002_update_months_table.sql",
		"003_add_localization_preferences.sql",
		"004_add_otp_cooldown.sql",
		"005_case_insensitive_email.sql",
		"006_holiday_categories_and_seed_wb_2026.sql",
		"007_remove_bank_details.sql",
	];

	for (const file of migrationsUpTo007) {
		const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
		const checksum = computeFileChecksum(sql);
		await pool.query(sql);
		await pool.query(
			"INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2) ON CONFLICT (version) DO UPDATE SET checksum = EXCLUDED.checksum",
			[file, checksum],
		);
	}
}

/**
 * Sets up disposable DB at state 7A (baseline schema + 001–007 + milestone7a applied and recorded).
 */
async function setupDbAt7A(pool) {
	await setupDbAt007(pool);

	const m7aFile = "milestone7a_lifecycle_and_inventory.sql";
	const rawSql = fs.readFileSync(path.join(MIGRATIONS_DIR, m7aFile), "utf8");
	const checksum = computeFileChecksum(rawSql);
	const execSql = prepareMigrationExecutionSql(m7aFile, rawSql);

	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await client.query(execSql);
		await client.query(
			"INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2) ON CONFLICT (version) DO UPDATE SET checksum = EXCLUDED.checksum",
			[m7aFile, checksum],
		);
		await client.query("COMMIT");
	} catch (err) {
		await client.query("ROLLBACK");
		throw err;
	} finally {
		client.release();
	}
}

// ============================================================================
// COMPREHENSIVE 20-SCENARIO AUTOMATED TEST MATRIX (T1–T20)
// ============================================================================

test("T1: Fresh Database Execution applies all canonical migrations", async () => {
	const { pool, drop } = await createDisposableDb("t1");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const result = await runMigrations(pool, { closeOnComplete: false });

		assert.equal(result.success, true);
		// In a fresh baseline DB, 002 is detected as pre-existing effects and recorded, remaining 12 are applied
		assert.equal(result.applied.length + result.skipped.length, 13);

		// Verify schema_migrations has all 13 entries
		const regRes = await pool.query("SELECT version FROM schema_migrations ORDER BY version");
		const recordedVersions = regRes.rows.map((r) => r.version);
		for (const file of CANONICAL_MIGRATION_SEQUENCE) {
			assert.ok(recordedVersions.includes(file), `Expected ${file} in schema_migrations`);
		}

		// Verify key objects from milestone7a and 008–012
		const statusColRes = await pool.query(`
			SELECT column_name FROM information_schema.columns 
			WHERE table_name = 'months' AND column_name = 'status'
		`);
		assert.equal(statusColRes.rows.length, 1, "months.status must exist");

		const invTableRes = await pool.query(`
			SELECT table_name FROM information_schema.tables 
			WHERE table_name = 'inventory_events'
		`);
		assert.equal(invTableRes.rows.length, 1, "inventory_events table must exist");

		// Verify users.role, users.is_active, and admin_audit_log from migration 012
		const userColRes = await pool.query(`
			SELECT column_name FROM information_schema.columns 
			WHERE table_name = 'users' AND column_name IN ('role', 'is_active')
		`);
		assert.equal(userColRes.rows.length, 2, "users.role and users.is_active must exist");

		const auditTableRes = await pool.query(`
			SELECT table_name FROM information_schema.tables 
			WHERE table_name = 'admin_audit_log'
		`);
		assert.equal(auditTableRes.rows.length, 1, "admin_audit_log table must exist");

		// Verify sp_confirm_daily_issue procedure is callable / exists with 3 arguments
		const procRes = await pool.query(`
			SELECT p.proname, pg_get_function_identity_arguments(p.oid) as args
			FROM pg_proc p
			JOIN pg_namespace n ON p.pronamespace = n.oid
			WHERE n.nspname = 'public' AND p.proname = 'sp_confirm_daily_issue'
		`);
		assert.equal(procRes.rows.length, 1, "sp_confirm_daily_issue procedure must exist");
		assert.ok(
			procRes.rows[0].args.includes("p_record_id") &&
			procRes.rows[0].args.includes("p_requesting_user_id") &&
			procRes.rows[0].args.includes("p_actor_user_id"),
			"sp_confirm_daily_issue arguments must match 3-argument signature",
		);
	} finally {
		await drop();
	}
});

test("T2: Disposable Existing DB at 007 upgrades safely through 7A and 008–012", async () => {
	const { pool, drop } = await createDisposableDb("t2");
	try {
		await setupDbAt007(pool);

		const result = await runMigrations(pool, { closeOnComplete: false });
		assert.equal(result.success, true);
		assert.equal(result.skipped.length, 7, "Migrations 001–007 must be skipped");
		assert.equal(result.applied.length, 6, "Migrations 7A and 008–012 must be applied");
		assert.deepEqual(result.applied, [
			"milestone7a_lifecycle_and_inventory.sql",
			"008_schedule_and_confirmation_architecture.sql",
			"009_restore_submission_validation_invariants.sql",
			"010_fix_daily_issue_confirmation_schema_drift.sql",
			"011_harden_daily_issue_confirmation_defensive_lookup.sql",
			"012_admin_maintenance.sql",
		]);

		const regRes = await pool.query("SELECT COUNT(*) FROM schema_migrations");
		assert.equal(parseInt(regRes.rows[0].count, 10), 13);
	} finally {
		await drop();
	}
});

test("T3: Existing DB with 7A Recorded skips 001–007 and 7A, applies 008–012 with zero duplicates", async () => {
	const { pool, drop } = await createDisposableDb("t3");
	try {
		await setupDbAt7A(pool);

		const result = await runMigrations(pool, { closeOnComplete: false });
		assert.equal(result.success, true);
		assert.equal(result.skipped.length, 8, "001–007 and 7A must be skipped");
		assert.equal(result.applied.length, 5, "008–012 must be applied");
		assert.deepEqual(result.applied, [
			"008_schedule_and_confirmation_architecture.sql",
			"009_restore_submission_validation_invariants.sql",
			"010_fix_daily_issue_confirmation_schema_drift.sql",
			"011_harden_daily_issue_confirmation_defensive_lookup.sql",
			"012_admin_maintenance.sql",
		]);
	} finally {
		await drop();
	}
});

test("T4: Missing Prerequisite Object (months.status) triggers FATAL_PREFLIGHT_ABORT and halts before 008", async () => {
	const { pool, drop } = await createDisposableDb("t4");
	try {
		await setupDbAt7A(pool);

		// Drop required prerequisite column
		await pool.query("ALTER TABLE months DROP COLUMN status CASCADE");

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			(err) => {
				assert.ok(
					err.message.includes("FATAL_PREFLIGHT_ABORT") && err.message.includes("Columns in 'months' missing"),
					`Expected FATAL_PREFLIGHT_ABORT for months.status, got: ${err.message}`,
				);
				return true;
			},
		);

		// Assert 008 is NOT recorded
		const check008 = await pool.query(
			"SELECT 1 FROM schema_migrations WHERE version = '008_schedule_and_confirmation_architecture.sql'",
		);
		assert.equal(check008.rows.length, 0, "008 must NOT be recorded in schema_migrations");
	} finally {
		await drop();
	}
});

test("T5: Pre-existing Migration Checksum Mismatch halts immediately before executing pending SQL", async () => {
	const { pool, drop } = await createDisposableDb("t5");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		await pool.query(`
			CREATE TABLE schema_migrations (
				version VARCHAR(255) PRIMARY KEY,
				applied_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
				checksum VARCHAR(64)
			)
		`);
		// Inject invalid hash for 001
		await pool.query(
			"INSERT INTO schema_migrations (version, checksum) VALUES ('001_create_user_profiles.sql', '0000000000000000000000000000000000000000000000000000000000000000')",
		);

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			(err) => {
				assert.ok(
					err.message.includes("Migration checksum mismatch for '001_create_user_profiles.sql'"),
					`Expected checksum mismatch error, got: ${err.message}`,
				);
				return true;
			},
		);
	} finally {
		await drop();
	}
});

test("T6: Duplicate Migration Record in schema_migrations aborts with CORRUPTED_MIGRATION_REGISTRY", async () => {
	const { pool, drop } = await createDisposableDb("t6");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		// Create schema_migrations without primary key to allow duplicate injection
		await pool.query(`
			CREATE TABLE schema_migrations (
				version VARCHAR(255),
				applied_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
				checksum VARCHAR(64)
			)
		`);
		await pool.query(`
			INSERT INTO schema_migrations (version, checksum) VALUES 
			('002_update_months_table.sql', 'hash_a'),
			('002_update_months_table.sql', 'hash_b')
		`);

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			(err) => {
				assert.ok(
					err.message.includes("CORRUPTED_MIGRATION_REGISTRY") && err.message.includes("002_update_months_table.sql"),
					`Expected CORRUPTED_MIGRATION_REGISTRY, got: ${err.message}`,
				);
				return true;
			},
		);
	} finally {
		await drop();
	}
});

test("T7: Unexpected Candidate File rejects execution under closed-world discovery", async () => {
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "m8e1_t7_"));
	try {
		// Copy canonical migrations to tempDir
		for (const file of CANONICAL_MIGRATION_SEQUENCE) {
			fs.copyFileSync(path.join(MIGRATIONS_DIR, file), path.join(tempDir, file));
		}
		// Introduce rogue unapproved candidate file
		fs.writeFileSync(path.join(tempDir, "unapproved_scratch.sql"), "SELECT 1;");

		const { pool, drop } = await createDisposableDb("t7");
		try {
			await assert.rejects(
				async () => {
					await runMigrations(pool, { migrationsDir: tempDir, closeOnComplete: false });
				},
				(err) => {
					assert.ok(
						err.message.includes("UNAPPROVED_MIGRATION_FILE") && err.message.includes("unapproved_scratch.sql"),
						`Expected UNAPPROVED_MIGRATION_FILE error, got: ${err.message}`,
					);
					return true;
				},
			);
		} finally {
			await drop();
		}
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
});

test("T8: 008 Attempted with 7A Absent intercepts execution and halts before 008 executes", async () => {
	const { pool, drop } = await createDisposableDb("t8");
	try {
		await setupDbAt007(pool);

		const client = await pool.connect();
		try {
			// Simulate runner having recordedMap containing only 001–007 (7A absent)
			const recordedRes = await client.query("SELECT version, checksum FROM schema_migrations");
			const recordedMap = new Map(recordedRes.rows.map((r) => [r.version, r.checksum]));

			await assert.rejects(
				async () => {
					await verifyMilestone7aPrerequisites(client, recordedMap);
				},
				(err) => {
					assert.ok(
						err.message.includes("FATAL_PREFLIGHT_ABORT") &&
						err.message.includes("milestone7a_lifecycle_and_inventory.sql"),
						`Expected FATAL_PREFLIGHT_ABORT for missing 7A registration, got: ${err.message}`,
					);
					return true;
				},
			);
		} finally {
			client.release();
		}
	} finally {
		await drop();
	}
});

test("T9: 7A Registry Checksum Mismatch halts before 008 begins", async () => {
	const { pool, drop } = await createDisposableDb("t9");
	try {
		await setupDbAt7A(pool);

		// Corrupt recorded checksum of milestone7a
		await pool.query(`
			UPDATE schema_migrations 
			SET checksum = 'badhash000000000000000000000000000000000000000000000000000000000' 
			WHERE version = 'milestone7a_lifecycle_and_inventory.sql'
		`);

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			(err) => {
				assert.ok(
					err.message.includes("Migration checksum mismatch for 'milestone7a_lifecycle_and_inventory.sql'"),
					`Expected 7A checksum mismatch error, got: ${err.message}`,
				);
				return true;
			},
		);

		// Verify 008 was never applied
		const check008 = await pool.query(
			"SELECT 1 FROM schema_migrations WHERE version = '008_schedule_and_confirmation_architecture.sql'",
		);
		assert.equal(check008.rows.length, 0, "008 must not be recorded");
	} finally {
		await drop();
	}
});

test("T10: Incorrect Routine Signature (fn_record_borrowed_inflow) triggers FATAL_PREFLIGHT_ABORT", async () => {
	const { pool, drop } = await createDisposableDb("t10");
	try {
		await setupDbAt7A(pool);

		const client = await pool.connect();
		try {
			// Alter fn_record_borrowed_inflow to 7 arguments instead of 8 (drop p_actor_id)
			await client.query(`
				DROP FUNCTION IF EXISTS fn_record_borrowed_inflow(integer, date, character varying, numeric, character varying, character varying, text, integer);
				CREATE OR REPLACE FUNCTION fn_record_borrowed_inflow(
					p_month_id integer,
					p_event_date date,
					p_commodity character varying,
					p_quantity numeric,
					p_unit character varying,
					p_lender character varying,
					p_notes text
				) RETURNS integer
				LANGUAGE plpgsql
				SECURITY DEFINER
				SET search_path = pg_catalog, public, pg_temp
				AS $$ BEGIN RETURN 1; END; $$;
				ALTER FUNCTION fn_record_borrowed_inflow(integer, date, character varying, numeric, character varying, character varying, text) OWNER TO billing_func_owner;
				REVOKE ALL ON FUNCTION fn_record_borrowed_inflow(integer, date, character varying, numeric, character varying, character varying, text) FROM PUBLIC;
				GRANT EXECUTE ON FUNCTION fn_record_borrowed_inflow(integer, date, character varying, numeric, character varying, character varying, text) TO app_user;
			`);

			const recordedRes = await client.query("SELECT version, checksum FROM schema_migrations");
			const recordedMap = new Map(recordedRes.rows.map((r) => [r.version, r.checksum]));

			await assert.rejects(
				async () => {
					await verifyMilestone7aPrerequisites(client, recordedMap);
				},
				(err) => {
					assert.ok(
						err.message.includes("FATAL_PREFLIGHT_ABORT") &&
						err.message.includes("identity args mismatch"),
						`Expected identity arguments mismatch error, got: ${err.message}`,
					);
					return true;
				},
			);
		} finally {
			client.release();
		}
	} finally {
		await drop();
	}
});

test("T11: Wrong Routine Owner (fn_submit_month) triggers FATAL_PREFLIGHT_ABORT", async () => {
	const { pool, drop } = await createDisposableDb("t11");
	try {
		await setupDbAt7A(pool);

		const client = await pool.connect();
		try {
			// Change owner of fn_submit_month to postgres
			await client.query("ALTER FUNCTION fn_submit_month(integer, integer) OWNER TO postgres");

			const recordedRes = await client.query("SELECT version, checksum FROM schema_migrations");
			const recordedMap = new Map(recordedRes.rows.map((r) => [r.version, r.checksum]));

			await assert.rejects(
				async () => {
					await verifyMilestone7aPrerequisites(client, recordedMap);
				},
				(err) => {
					assert.ok(
						err.message.includes("FATAL_PREFLIGHT_ABORT") &&
						err.message.includes("fn_submit_month' owner mismatch"),
						`Expected routine owner mismatch error, got: ${err.message}`,
					);
					return true;
				},
			);
		} finally {
			client.release();
		}
	} finally {
		await drop();
	}
});

test("T12: Incorrect SecDef Configuration (fn_validate_month_for_submission) triggers FATAL_PREFLIGHT_ABORT", async () => {
	const { pool, drop } = await createDisposableDb("t12");
	try {
		await setupDbAt7A(pool);

		const client = await pool.connect();
		try {
			// Alter fn_validate_month_for_submission to SECURITY INVOKER
			await client.query("ALTER FUNCTION fn_validate_month_for_submission(integer) SECURITY INVOKER");

			const recordedRes = await client.query("SELECT version, checksum FROM schema_migrations");
			const recordedMap = new Map(recordedRes.rows.map((r) => [r.version, r.checksum]));

			await assert.rejects(
				async () => {
					await verifyMilestone7aPrerequisites(client, recordedMap);
				},
				(err) => {
					assert.ok(
						err.message.includes("FATAL_PREFLIGHT_ABORT") &&
						err.message.includes("prosecdef mismatch"),
						`Expected prosecdef defect error, got: ${err.message}`,
					);
					return true;
				},
			);
		} finally {
			client.release();
		}
	} finally {
		await drop();
	}
});

test("T13: Missing or Unexpected Routine triggers closed-world routine count abort", async () => {
	const { pool, drop } = await createDisposableDb("t13");
	try {
		await setupDbAt7A(pool);

		const client = await pool.connect();
		try {
			// Create unexpected extra routine
			await client.query(`
				CREATE FUNCTION fn_extra_unapproved() RETURNS void 
				LANGUAGE plpgsql AS $$ BEGIN END; $$;
				ALTER FUNCTION fn_extra_unapproved() OWNER TO billing_func_owner;
			`);

			const recordedRes = await client.query("SELECT version, checksum FROM schema_migrations");
			const recordedMap = new Map(recordedRes.rows.map((r) => [r.version, r.checksum]));

			await assert.rejects(
				async () => {
					await verifyMilestone7aPrerequisites(client, recordedMap);
				},
				(err) => {
					assert.ok(
						err.message.includes("FATAL_PREFLIGHT_ABORT") &&
						err.message.includes("Routine count mismatch in schema public"),
						`Expected routine count mismatch error, got: ${err.message}`,
					);
					return true;
				},
			);
		} finally {
			client.release();
		}
	} finally {
		await drop();
	}
});

test("T14: Disabled / Misconfigured Trigger triggers FATAL_PREFLIGHT_ABORT", async () => {
	const { pool, drop } = await createDisposableDb("t14");
	try {
		await setupDbAt7A(pool);

		const client = await pool.connect();
		try {
			// Disable trg_daily_records_lifecycle
			await client.query("ALTER TABLE daily_records DISABLE TRIGGER trg_daily_records_lifecycle");

			const recordedRes = await client.query("SELECT version, checksum FROM schema_migrations");
			const recordedMap = new Map(recordedRes.rows.map((r) => [r.version, r.checksum]));

			await assert.rejects(
				async () => {
					await verifyMilestone7aPrerequisites(client, recordedMap);
				},
				(err) => {
					assert.ok(
						err.message.includes("FATAL_PREFLIGHT_ABORT") &&
						err.message.includes("trg_daily_records_lifecycle' is disabled"),
						`Expected trigger inactive error, got: ${err.message}`,
					);
					return true;
				},
			);
		} finally {
			client.release();
		}
	} finally {
		await drop();
	}
});

test("T15: Missing or Unexpected Trigger triggers closed-world trigger count abort", async () => {
	const { pool, drop } = await createDisposableDb("t15");
	try {
		await setupDbAt7A(pool);

		const client = await pool.connect();
		try {
			// Drop trg_months_lifecycle trigger
			await client.query("DROP TRIGGER trg_months_lifecycle ON months");

			const recordedRes = await client.query("SELECT version, checksum FROM schema_migrations");
			const recordedMap = new Map(recordedRes.rows.map((r) => [r.version, r.checksum]));

			await assert.rejects(
				async () => {
					await verifyMilestone7aPrerequisites(client, recordedMap);
				},
				(err) => {
					assert.ok(
						err.message.includes("FATAL_PREFLIGHT_ABORT") &&
						err.message.includes("Trigger count mismatch on target tables"),
						`Expected trigger count mismatch error, got: ${err.message}`,
					);
					return true;
				},
			);
		} finally {
			client.release();
		}
	} finally {
		await drop();
	}
});

test("T16: Transitive Role Membership triggers FATAL_PREFLIGHT_ABORT", async () => {
	const { pool, drop } = await createDisposableDb("t16");
	try {
		await setupDbAt7A(pool);

		const client = await pool.connect();
		try {
			await client.query(`
				DO $$ BEGIN
					IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ops_test_t16') THEN
						CREATE ROLE ops_test_t16;
					END IF;
				END $$;
				GRANT billing_func_owner TO ops_test_t16;
				GRANT ops_test_t16 TO app_user;
			`);

			const recordedRes = await client.query("SELECT version, checksum FROM schema_migrations");
			const recordedMap = new Map(recordedRes.rows.map((r) => [r.version, r.checksum]));

			await assert.rejects(
				async () => {
					await verifyMilestone7aPrerequisites(client, recordedMap);
				},
				(err) => {
					assert.ok(
						err.message.includes("FATAL_PREFLIGHT_ABORT") &&
						err.message.includes("transitive membership in 'billing_func_owner'"),
						`Expected transitive escalation abort, got: ${err.message}`,
					);
					return true;
				},
			);
		} finally {
			try {
				await client.query(`
					REVOKE ops_test_t16 FROM app_user;
					REVOKE billing_func_owner FROM ops_test_t16;
					DROP ROLE IF EXISTS ops_test_t16;
				`);
			} catch {
				// Cleanup attempt
			}
			client.release();
		}
	} finally {
		await drop();
	}
});

test("T17: Rogue PUBLIC ACL Grant triggers FATAL_PREFLIGHT_ABORT", async () => {
	const { pool, drop } = await createDisposableDb("t17");
	try {
		await setupDbAt7A(pool);

		const client = await pool.connect();
		try {
			const recordedRes = await client.query("SELECT version, checksum FROM schema_migrations");
			const recordedMap = new Map(recordedRes.rows.map((r) => [r.version, r.checksum]));

			// 17A: Schema public CREATE granted to PUBLIC
			await client.query("GRANT CREATE ON SCHEMA public TO PUBLIC");
			await assert.rejects(
				async () => {
					await verifyMilestone7aPrerequisites(client, recordedMap);
				},
				(err) => {
					assert.ok(
						err.message.includes("FATAL_PREFLIGHT_ABORT") &&
						err.message.includes("Schema 'public' privilege violation"),
						`Expected PUBLIC schema ACL violation error, got: ${err.message}`,
					);
					return true;
				},
			);
			await client.query("REVOKE CREATE ON SCHEMA public FROM PUBLIC");

			// 17B: Privileged routine EXECUTE granted to PUBLIC
			await client.query("GRANT EXECUTE ON FUNCTION fn_submit_month(integer, integer) TO PUBLIC");
			await assert.rejects(
				async () => {
					await verifyMilestone7aPrerequisites(client, recordedMap);
				},
				(err) => {
					assert.ok(
						err.message.includes("FATAL_PREFLIGHT_ABORT") &&
						err.message.includes("has EXECUTE granted to PUBLIC"),
						`Expected PUBLIC routine ACL violation error, got: ${err.message}`,
					);
					return true;
				},
			);
			await client.query("REVOKE EXECUTE ON FUNCTION fn_submit_month(integer, integer) FROM PUBLIC");
		} finally {
			client.release();
		}
	} finally {
		await drop();
	}
});

test("T18: Transaction Keywords in Comments and String Bodies are Preserved Cleanly", () => {
	const sqlWithKeywords = `
BEGIN;
-- BEGIN; inside single line comment
/*
  COMMIT; inside block comment
*/
CREATE OR REPLACE FUNCTION test_proc() RETURNS void AS $$
BEGIN
    -- inside function body
    RAISE NOTICE 'nested begin';
EXCEPTION
    WHEN OTHERS THEN
        NULL;
END;
$$ LANGUAGE plpgsql;
COMMIT;
`;
	const prepared = prepareMigrationExecutionSql("milestone7a_lifecycle_and_inventory.sql", sqlWithKeywords);

	assert.ok(prepared.includes("-- [runner outer transaction wrapper: BEGIN]"), "Outer BEGIN must be commented out");
	assert.ok(prepared.includes("-- [runner outer transaction wrapper: COMMIT]"), "Outer COMMIT must be commented out");
	assert.ok(prepared.includes("-- BEGIN; inside single line comment"), "Commented BEGIN must be untouched");
	assert.ok(prepared.includes("COMMIT; inside block comment"), "Block comment COMMIT must be untouched");
	assert.ok(prepared.includes("RAISE NOTICE 'nested begin';"), "Function body must be untouched");
	assert.ok(prepared.includes("WHEN OTHERS THEN"), "Exception block must be untouched");
});

test("T19: Rogue Top-Level Transaction Statement aborts with ILLEGAL_TRANSACTION_CONTROL", () => {
	const rogueRollbackSql = `
CREATE TABLE t (id int);
ROLLBACK;
`;
	assert.throws(
		() => {
			prepareMigrationExecutionSql("rogue.sql", rogueRollbackSql);
		},
		/(ILLEGAL|UNEXPECTED)_TRANSACTION_CONTROL.*ROLLBACK;/,
	);

	const rogueBeginSql = `
CREATE TABLE t (id int);
BEGIN;
`;
	assert.throws(
		() => {
			prepareMigrationExecutionSql("rogue.sql", rogueBeginSql);
		},
		/(ILLEGAL|UNEXPECTED)_TRANSACTION_CONTROL.*BEGIN;/,
	);
});

test("T20: Unexpected Future Numbered Migration rejects execution under closed-world policy", async () => {
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "m8e1_t20_"));
	try {
		for (const file of CANONICAL_MIGRATION_SEQUENCE) {
			fs.copyFileSync(path.join(MIGRATIONS_DIR, file), path.join(tempDir, file));
		}
		// Introduce unexpected 012 numbered migration
		fs.writeFileSync(path.join(tempDir, "012_unapproved_future.sql"), "SELECT 1;");

		const { pool, drop } = await createDisposableDb("t20");
		try {
			await assert.rejects(
				async () => {
					await runMigrations(pool, { migrationsDir: tempDir, closeOnComplete: false });
				},
				(err) => {
					assert.ok(
						err.message.includes("UNAPPROVED_MIGRATION_FILE") && err.message.includes("012_unapproved_future.sql"),
						`Expected UNAPPROVED_MIGRATION_FILE error, got: ${err.message}`,
					);
					return true;
				},
			);
		} finally {
			await drop();
		}
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
});

// ============================================================================
// HARDENED LEGACY MIGRATION EFFECT DETECTION TESTS (T21–T30)
// ============================================================================

test("T21: Correctly completed legacy migration (001) is verified and recorded without re-execution", async () => {
	const { pool, drop } = await createDisposableDb("t21");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql001 = fs.readFileSync(path.join(MIGRATIONS_DIR, "001_create_user_profiles.sql"), "utf8");
		await pool.query(sql001);

		const client = await pool.connect();
		try {
			const isEffective = await verifyMigrationEffects(client, "001_create_user_profiles.sql");
			assert.strictEqual(isEffective, true, "Genuinely completed 001 must return true");
		} finally {
			client.release();
		}

		// Run migrations runner: 001 and 002 should both be detected as effective and recorded
		const result = await runMigrations(pool, { closeOnComplete: false });
		assert.strictEqual(result.success, true);
		assert.ok(result.skipped.includes("001_create_user_profiles.sql"), "001 must be skipped");
		assert.ok(result.skipped.includes("002_update_months_table.sql"), "002 must be skipped");

		const regRes = await pool.query("SELECT checksum FROM schema_migrations WHERE version = '001_create_user_profiles.sql'");
		assert.strictEqual(regRes.rows.length, 1);
		assert.strictEqual(regRes.rows[0].checksum, computeFileChecksum(sql001));
	} finally {
		await drop();
	}
});

test("T22: Missing expected column in legacy migration 001 aborts with AMBIGUOUS_LEGACY_MIGRATION_STATE", async () => {
	const { pool, drop } = await createDisposableDb("t22");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		// Create user_profiles missing the 'district' column
		await pool.query(`
			CREATE TABLE user_profiles (
				id SERIAL PRIMARY KEY,
				user_id INTEGER UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				centre_name VARCHAR(255),
				centre_no VARCHAR(50),
				awc_code VARCHAR(50),
				worker_name VARCHAR(255),
				project_name VARCHAR(255),
				gram_panchayat VARCHAR(255),
				block VARCHAR(255),
				created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
				updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
			);
			CREATE INDEX idx_user_profiles_user_id ON user_profiles(user_id);
		`);

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "001_create_user_profiles.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE.*missing expected column 'district'/,
			);
		} finally {
			client.release();
		}

		// Runner must abort and NOT insert 001 into schema_migrations
		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE.*missing expected column 'district'/,
		);

		const regRes = await pool.query("SELECT * FROM schema_migrations WHERE version = '001_create_user_profiles.sql'");
		assert.strictEqual(regRes.rows.length, 0, "No false-positive registry insertion permitted");
	} finally {
		await drop();
	}
});

test("T23: Incorrect column type in legacy migration 004 aborts with AMBIGUOUS_LEGACY_MIGRATION_STATE", async () => {
	const { pool, drop } = await createDisposableDb("t23");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		// Add verification_otp_sent_at with incompatible TEXT type
		await pool.query("ALTER TABLE users ADD COLUMN verification_otp_sent_at TEXT;");

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "004_add_otp_cooldown.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE.*users\.verification_otp_sent_at.*incompatible type/,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE.*users\.verification_otp_sent_at.*incompatible type/,
		);

		const regRes = await pool.query("SELECT * FROM schema_migrations WHERE version = '004_add_otp_cooldown.sql'");
		assert.strictEqual(regRes.rows.length, 0, "No false-positive registry insertion permitted");
	} finally {
		await drop();
	}
});

test("T24: Incorrect nullability or default in legacy migration 003 aborts with AMBIGUOUS_LEGACY_MIGRATION_STATE", async () => {
	const { pool, drop } = await createDisposableDb("t24");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql001 = fs.readFileSync(path.join(MIGRATIONS_DIR, "001_create_user_profiles.sql"), "utf8");
		await pool.query(sql001);

		// Add language_preference and digit_preference but with wrong default ('fr' instead of 'bn')
		await pool.query(`
			ALTER TABLE user_profiles ADD COLUMN language_preference VARCHAR(10) DEFAULT 'fr';
			ALTER TABLE user_profiles ADD COLUMN digit_preference VARCHAR(10) DEFAULT 'en';
		`);

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "003_add_localization_preferences.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE.*language_preference.*incompatible default/,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE.*language_preference.*incompatible default/,
		);

		const regRes = await pool.query("SELECT * FROM schema_migrations WHERE version = '003_add_localization_preferences.sql'");
		assert.strictEqual(regRes.rows.length, 0, "No false-positive registry insertion permitted");
	} finally {
		await drop();
	}
});

test("T25: Same-named object in another schema aborts with AMBIGUOUS_LEGACY_MIGRATION_STATE", async () => {
	const { pool, drop } = await createDisposableDb("t25");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		await pool.query("CREATE SCHEMA staging;");
		// Create user_profiles exclusively in schema 'staging'
		await pool.query(`
			CREATE TABLE staging.user_profiles (
				id SERIAL PRIMARY KEY,
				user_id INTEGER UNIQUE NOT NULL,
				centre_name VARCHAR(255)
			);
		`);

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "001_create_user_profiles.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE.*Table 'user_profiles' exists in schema 'staging', but not in 'public'!/,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE.*Table 'user_profiles' exists in schema 'staging', but not in 'public'!/,
		);

		const regRes = await pool.query("SELECT * FROM schema_migrations WHERE version = '001_create_user_profiles.sql'");
		assert.strictEqual(regRes.rows.length, 0, "No false-positive registry insertion permitted");
	} finally {
		await drop();
	}
});

test("T26: Incorrect same-named index expression in legacy migration 005 aborts with AMBIGUOUS_LEGACY_MIGRATION_STATE", async () => {
	const { pool, drop } = await createDisposableDb("t26");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		// Create index with UPPER(email) instead of LOWER(email)
		await pool.query("CREATE UNIQUE INDEX idx_users_email_lower ON users (UPPER(email));");

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "005_case_insensitive_email.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE.*idx_users_email_lower.*incompatible expression.*expected LOWER\(email\)/,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE.*idx_users_email_lower.*incompatible expression/,
		);

		const regRes = await pool.query("SELECT * FROM schema_migrations WHERE version = '005_case_insensitive_email.sql'");
		assert.strictEqual(regRes.rows.length, 0, "No false-positive registry insertion permitted");
	} finally {
		await drop();
	}
});

test("T27: Partially applied legacy migration 002 (constraint not dropped) aborts with AMBIGUOUS_LEGACY_MIGRATION_STATE", async () => {
	const { pool, drop } = await createDisposableDb("t27");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		// Add obsolete constraint months_month_year_key to months table
		await pool.query("ALTER TABLE months ADD CONSTRAINT months_month_year_key UNIQUE (month, year);");

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "002_update_months_table.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE.*Migration 002 is partially applied: column 'months\.created_at' exists, but obsolete constraint 'months_month_year_key' was never dropped!/,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE.*months_month_year_key.*never dropped/,
		);

		const regRes = await pool.query("SELECT * FROM schema_migrations WHERE version = '002_update_months_table.sql'");
		assert.strictEqual(regRes.rows.length, 0, "No false-positive registry insertion permitted");
	} finally {
		await drop();
	}
});

test("T28: Partially applied legacy migration 003 (missing one column) aborts with AMBIGUOUS_LEGACY_MIGRATION_STATE", async () => {
	const { pool, drop } = await createDisposableDb("t28");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql001 = fs.readFileSync(path.join(MIGRATIONS_DIR, "001_create_user_profiles.sql"), "utf8");
		await pool.query(sql001);

		// Add language_preference but OMIT digit_preference
		await pool.query("ALTER TABLE user_profiles ADD COLUMN language_preference VARCHAR(10) DEFAULT 'bn';");

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "003_add_localization_preferences.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE.*Migration 003 is partially applied: 'language_preference' exists.*'digit_preference' is missing!/,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE.*digit_preference.*missing/,
		);

		const regRes = await pool.query("SELECT * FROM schema_migrations WHERE version = '003_add_localization_preferences.sql'");
		assert.strictEqual(regRes.rows.length, 0, "No false-positive registry insertion permitted");
	} finally {
		await drop();
	}
});

test("T29: Existing mismatching checksum in schema_migrations halts execution without overwriting", async () => {
	const { pool, drop } = await createDisposableDb("t29");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		// Pre-populate schema_migrations with corrupted checksum for 001
		await pool.query(`
			CREATE TABLE IF NOT EXISTS schema_migrations (
				version VARCHAR(255) PRIMARY KEY,
				applied_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
				checksum VARCHAR(64)
			);
			INSERT INTO schema_migrations (version, checksum)
			VALUES ('001_create_user_profiles.sql', 'corrupted_mismatching_checksum_00000000000000000000000000000000');
		`);

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/Migration checksum mismatch for '001_create_user_profiles\.sql'/,
		);

		// Verify stored checksum was strictly preserved and NOT overwritten
		const checkRow = await pool.query(
			"SELECT checksum FROM schema_migrations WHERE version = '001_create_user_profiles.sql'",
		);
		assert.strictEqual(
			checkRow.rows[0].checksum,
			"corrupted_mismatching_checksum_00000000000000000000000000000000",
			"Mismatched checksum must never be overwritten",
		);
	} finally {
		await drop();
	}
});

test("T30: Cleanly unapplied legacy migrations return false without error", async () => {
	const { pool, drop } = await createDisposableDb("t30");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const client = await pool.connect();
		try {
			assert.strictEqual(await verifyMigrationEffects(client, "001_create_user_profiles.sql"), false);
			assert.strictEqual(await verifyMigrationEffects(client, "004_add_otp_cooldown.sql"), false);
			assert.strictEqual(await verifyMigrationEffects(client, "005_case_insensitive_email.sql"), false);
			assert.strictEqual(await verifyMigrationEffects(client, "999_unknown.sql"), false);
		} finally {
			client.release();
		}
	} finally {
		await drop();
	}
});

test("T31: Migration 001 with all four bank columns present is accepted", async () => {
	const { pool, drop } = await createDisposableDb("t31");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql001 = fs.readFileSync(path.join(MIGRATIONS_DIR, "001_create_user_profiles.sql"), "utf8");
		await pool.query(sql001);

		const client = await pool.connect();
		try {
			const res = await verifyMigrationEffects(client, "001_create_user_profiles.sql");
			assert.strictEqual(res, true, "Pre-007 state with all 4 bank columns must be accepted as completed");
		} finally {
			client.release();
		}
	} finally {
		await drop();
	}
});

test("T32: Migration 001 with all four bank columns absent (post-007 state) is accepted", async () => {
	const { pool, drop } = await createDisposableDb("t32");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql001 = fs.readFileSync(path.join(MIGRATIONS_DIR, "001_create_user_profiles.sql"), "utf8");
		await pool.query(sql001);

		// Drop all 4 bank columns as 007 does
		await pool.query(`
			ALTER TABLE user_profiles
				DROP COLUMN bank_account_number,
				DROP COLUMN bank_name,
				DROP COLUMN branch_name,
				DROP COLUMN ifsc_code;
		`);

		const client = await pool.connect();
		try {
			const res = await verifyMigrationEffects(client, "001_create_user_profiles.sql");
			assert.strictEqual(res, true, "Post-007 state with all 4 bank columns absent must be accepted as completed");
		} finally {
			client.release();
		}
	} finally {
		await drop();
	}
});

test("T33: Migration 001 with only one bank column present is rejected with AMBIGUOUS_LEGACY_MIGRATION_STATE", async () => {
	const { pool, drop } = await createDisposableDb("t33");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql001 = fs.readFileSync(path.join(MIGRATIONS_DIR, "001_create_user_profiles.sql"), "utf8");
		await pool.query(sql001);

		// Drop 3 bank columns, leaving only 1
		await pool.query(`
			ALTER TABLE user_profiles
				DROP COLUMN bank_name,
				DROP COLUMN branch_name,
				DROP COLUMN ifsc_code;
		`);

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "001_create_user_profiles.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE.*partial bank columns/i,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE.*partial bank columns/i,
		);
	} finally {
		await drop();
	}
});

test("T34: Migration 001 with two bank columns present is rejected with AMBIGUOUS_LEGACY_MIGRATION_STATE", async () => {
	const { pool, drop } = await createDisposableDb("t34");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql001 = fs.readFileSync(path.join(MIGRATIONS_DIR, "001_create_user_profiles.sql"), "utf8");
		await pool.query(sql001);

		// Drop 2 bank columns, leaving only 2
		await pool.query(`
			ALTER TABLE user_profiles
				DROP COLUMN branch_name,
				DROP COLUMN ifsc_code;
		`);

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "001_create_user_profiles.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE.*partial bank columns/i,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE.*partial bank columns/i,
		);
	} finally {
		await drop();
	}
});

test("T35: Migration 001 foreign key with ON DELETE CASCADE is accepted", async () => {
	const { pool, drop } = await createDisposableDb("t35");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql001 = fs.readFileSync(path.join(MIGRATIONS_DIR, "001_create_user_profiles.sql"), "utf8");
		await pool.query(sql001);

		const client = await pool.connect();
		try {
			const res = await verifyMigrationEffects(client, "001_create_user_profiles.sql");
			assert.strictEqual(res, true, "Foreign key with ON DELETE CASCADE must be accepted");
		} finally {
			client.release();
		}
	} finally {
		await drop();
	}
});

test("T36: Migration 001 foreign key with NO ACTION is rejected with AMBIGUOUS_LEGACY_MIGRATION_STATE", async () => {
	const { pool, drop } = await createDisposableDb("t36");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql001 = fs.readFileSync(path.join(MIGRATIONS_DIR, "001_create_user_profiles.sql"), "utf8");
		await pool.query(sql001);

		// Drop CASCADE constraint and replace with NO ACTION
		await pool.query(`
			ALTER TABLE user_profiles DROP CONSTRAINT user_profiles_user_id_fkey;
			ALTER TABLE user_profiles ADD CONSTRAINT user_profiles_user_id_fkey
				FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE NO ACTION;
		`);

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "001_create_user_profiles.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE.*referential delete action 'a'/i,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE.*referential delete action 'a'/i,
		);
	} finally {
		await drop();
	}
});

test("T37: Migration 005 correct non-partial single-expression unique index is accepted", async () => {
	const { pool, drop } = await createDisposableDb("t37");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql005 = fs.readFileSync(path.join(MIGRATIONS_DIR, "005_case_insensitive_email.sql"), "utf8");
		await pool.query(sql005);

		const client = await pool.connect();
		try {
			const res = await verifyMigrationEffects(client, "005_case_insensitive_email.sql");
			assert.strictEqual(res, true, "Correct non-partial single-expression unique index on lower(email) must be accepted");
		} finally {
			client.release();
		}
	} finally {
		await drop();
	}
});

test("T38: Migration 005 partial unique index is rejected with AMBIGUOUS_LEGACY_MIGRATION_STATE", async () => {
	const { pool, drop } = await createDisposableDb("t38");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		// Create partial index with WHERE clause
		await pool.query("CREATE UNIQUE INDEX idx_users_email_lower ON users (LOWER(email)) WHERE id > 10;");

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "005_case_insensitive_email.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE.*partial index/i,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE.*partial index/i,
		);
	} finally {
		await drop();
	}
});

test("T39: Migration 005 multi-column unique index is rejected with AMBIGUOUS_LEGACY_MIGRATION_STATE", async () => {
	const { pool, drop } = await createDisposableDb("t39");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		// Create multi-column index
		await pool.query("CREATE UNIQUE INDEX idx_users_email_lower ON users (LOWER(email), id);");

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "005_case_insensitive_email.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE.*unexpected attribute count/i,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE.*unexpected attribute count/i,
		);
	} finally {
		await drop();
	}
});

test("T40: Migration 005 invalid or not-ready index is rejected with AMBIGUOUS_LEGACY_MIGRATION_STATE", async () => {
	const { pool, drop } = await createDisposableDb("t40");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql005 = fs.readFileSync(path.join(MIGRATIONS_DIR, "005_case_insensitive_email.sql"), "utf8");
		await pool.query(sql005);

		// Directly mark the index as invalid in pg_index
		await pool.query("UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'idx_users_email_lower'::regclass;");

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "005_case_insensitive_email.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE.*not valid or ready/i,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE.*not valid or ready/i,
		);
	} finally {
		await drop();
	}
});

test("T41: Migration 002 correct completed structure and default is accepted", async () => {
	const { pool, drop } = await createDisposableDb("t41");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql002 = fs.readFileSync(path.join(MIGRATIONS_DIR, "002_update_months_table.sql"), "utf8");
		await pool.query(sql002);

		const client = await pool.connect();
		try {
			const res = await verifyMigrationEffects(client, "002_update_months_table.sql");
			assert.strictEqual(res, true, "Correct structure and default on months.created_at must be accepted");
		} finally {
			client.release();
		}
	} finally {
		await drop();
	}
});

test("T42: Migration 002 missing or incorrect default is rejected with AMBIGUOUS_LEGACY_MIGRATION_STATE", async () => {
	const { pool, drop } = await createDisposableDb("t42");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		// Drop default to simulate missing default on created_at
		await pool.query("ALTER TABLE months ALTER COLUMN created_at DROP DEFAULT;");

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "002_update_months_table.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE.*missing expected default/i,
			);

			// Change to incorrect default
			await client.query("ALTER TABLE months ALTER COLUMN created_at SET DEFAULT '2026-01-01 00:00:00';");

			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "002_update_months_table.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE.*incompatible default/i,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE.*incompatible default/i,
		);
	} finally {
		await drop();
	}
});

test("T43: Migration 003 correct completed defaults are accepted", async () => {
	const { pool, drop } = await createDisposableDb("t43");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql001 = fs.readFileSync(path.join(MIGRATIONS_DIR, "001_create_user_profiles.sql"), "utf8");
		await pool.query(sql001);
		const sql003 = fs.readFileSync(path.join(MIGRATIONS_DIR, "003_add_localization_preferences.sql"), "utf8");
		await pool.query(sql003);

		const client = await pool.connect();
		try {
			const res = await verifyMigrationEffects(client, "003_add_localization_preferences.sql");
			assert.strictEqual(res, true, "Correct defaults 'bn' and 'en' must be accepted");
		} finally {
			client.release();
		}
	} finally {
		await drop();
	}
});

test("T44: Migration 003 incorrect or misleading defaults are rejected with AMBIGUOUS_LEGACY_MIGRATION_STATE", async () => {
	const { pool, drop } = await createDisposableDb("t44");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql001 = fs.readFileSync(path.join(MIGRATIONS_DIR, "001_create_user_profiles.sql"), "utf8");
		await pool.query(sql001);

		// Add with misleading defaults
		await pool.query(`
			ALTER TABLE user_profiles
				ADD COLUMN language_preference VARCHAR(10) DEFAULT 'bn_IN',
				ADD COLUMN digit_preference VARCHAR(10) DEFAULT 'en_US';
		`);

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "003_add_localization_preferences.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE.*Column 'user_profiles\.language_preference' has incompatible default/i,
			);

			// Fix language_preference, but leave digit_preference wrong ('fr')
			await client.query("ALTER TABLE user_profiles ALTER COLUMN language_preference SET DEFAULT 'bn';");
			await client.query("ALTER TABLE user_profiles ALTER COLUMN digit_preference SET DEFAULT 'fr';");

			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "003_add_localization_preferences.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE.*Column 'user_profiles\.digit_preference' has incompatible default/i,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE.*Column 'user_profiles\.digit_preference' has incompatible default/i,
		);
	} finally {
		await drop();
	}
});

test("T45: Isolated positive-path backfill test for Migration 002 (detects, backfills checksum, skips subsequently)", async () => {
	const { pool, drop } = await createDisposableDb("t45");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		// Apply 002 effects manually (drop obsolete constraint; created_at already exists with default CURRENT_TIMESTAMP)
		await pool.query("ALTER TABLE months DROP CONSTRAINT IF EXISTS months_month_year_key;");

		const client = await pool.connect();
		try {
			const detected = await verifyMigrationEffects(client, "002_update_months_table.sql");
			assert.strictEqual(detected, true, "verifyMigrationEffects must return true for completed 002");
		} finally {
			client.release();
		}

		// Run migrations
		const report1 = await runMigrations(pool, { closeOnComplete: false });
		assert.ok(report1.skipped.includes("002_update_months_table.sql"), "002 must be recognized as pre-existing and skipped");
		assert.ok(!report1.applied.includes("002_update_months_table.sql"), "002 must not be executed as pending SQL");

		// Verify 002 is registered in schema_migrations with correct checksum
		const regRes1 = await pool.query("SELECT * FROM schema_migrations WHERE version = '002_update_months_table.sql'");
		assert.strictEqual(regRes1.rows.length, 1, "002 must be registered in schema_migrations");
		const expectedChecksum002 = computeFileChecksum(fs.readFileSync(path.join(MIGRATIONS_DIR, "002_update_months_table.sql"), "utf8"));
		assert.strictEqual(regRes1.rows[0].checksum, expectedChecksum002, "Recorded checksum must match computeFileChecksum");

		const initialAppliedAt = regRes1.rows[0].applied_at;

		// Subsequent migration run
		const report2 = await runMigrations(pool, { closeOnComplete: false });
		assert.strictEqual(report2.applied.length, 0, "No migrations should be re-applied");
		assert.ok(report2.skipped.includes("002_update_months_table.sql"), "002 must be skipped on subsequent run");

		const regRes2 = await pool.query("SELECT * FROM schema_migrations WHERE version = '002_update_months_table.sql'");
		assert.strictEqual(regRes2.rows[0].checksum, expectedChecksum002, "Checksum must remain unchanged");
		assert.deepStrictEqual(regRes2.rows[0].applied_at, initialAppliedAt, "applied_at must not be overwritten");
	} finally {
		await drop();
	}
});

test("T46: Isolated positive-path backfill test for Migration 003 (detects, backfills checksum, skips subsequently)", async () => {
	const { pool, drop } = await createDisposableDb("t46");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql001 = fs.readFileSync(path.join(MIGRATIONS_DIR, "001_create_user_profiles.sql"), "utf8");
		await pool.query(sql001);

		// Apply 003 effects manually
		await pool.query(`
			ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS language_preference VARCHAR(10) DEFAULT 'bn';
			ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS digit_preference VARCHAR(10) DEFAULT 'en';
		`);

		const client = await pool.connect();
		try {
			const detected = await verifyMigrationEffects(client, "003_add_localization_preferences.sql");
			assert.strictEqual(detected, true, "verifyMigrationEffects must return true for completed 003");
		} finally {
			client.release();
		}

		// Run migrations
		const report1 = await runMigrations(pool, { closeOnComplete: false });
		assert.ok(report1.skipped.includes("003_add_localization_preferences.sql"), "003 must be recognized as pre-existing and skipped");
		assert.ok(!report1.applied.includes("003_add_localization_preferences.sql"), "003 must not be executed as pending SQL");

		// Verify 003 is registered in schema_migrations with correct checksum
		const regRes1 = await pool.query("SELECT * FROM schema_migrations WHERE version = '003_add_localization_preferences.sql'");
		assert.strictEqual(regRes1.rows.length, 1, "003 must be registered in schema_migrations");
		const expectedChecksum003 = computeFileChecksum(fs.readFileSync(path.join(MIGRATIONS_DIR, "003_add_localization_preferences.sql"), "utf8"));
		assert.strictEqual(regRes1.rows[0].checksum, expectedChecksum003, "Recorded checksum must match computeFileChecksum");

		const initialAppliedAt = regRes1.rows[0].applied_at;

		// Subsequent run
		const report2 = await runMigrations(pool, { closeOnComplete: false });
		assert.strictEqual(report2.applied.length, 0, "No migrations should be re-applied");
		assert.ok(report2.skipped.includes("003_add_localization_preferences.sql"), "003 must be skipped on subsequent run");

		const regRes2 = await pool.query("SELECT * FROM schema_migrations WHERE version = '003_add_localization_preferences.sql'");
		assert.strictEqual(regRes2.rows[0].checksum, expectedChecksum003, "Checksum must remain unchanged");
		assert.deepStrictEqual(regRes2.rows[0].applied_at, initialAppliedAt, "applied_at must not be overwritten");
	} finally {
		await drop();
	}
});

test("T47: Isolated positive-path backfill test for Migration 004 (detects, backfills checksum, skips subsequently)", async () => {
	const { pool, drop } = await createDisposableDb("t47");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);

		// Apply 004 effects manually
		await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS verification_otp_sent_at TIMESTAMP WITHOUT TIME ZONE;");

		const client = await pool.connect();
		try {
			const detected = await verifyMigrationEffects(client, "004_add_otp_cooldown.sql");
			assert.strictEqual(detected, true, "verifyMigrationEffects must return true for completed 004");
		} finally {
			client.release();
		}

		// Run migrations
		const report1 = await runMigrations(pool, { closeOnComplete: false });
		assert.ok(report1.skipped.includes("004_add_otp_cooldown.sql"), "004 must be recognized as pre-existing and skipped");
		assert.ok(!report1.applied.includes("004_add_otp_cooldown.sql"), "004 must not be executed as pending SQL");

		// Verify 004 is registered in schema_migrations with correct checksum
		const regRes1 = await pool.query("SELECT * FROM schema_migrations WHERE version = '004_add_otp_cooldown.sql'");
		assert.strictEqual(regRes1.rows.length, 1, "004 must be registered in schema_migrations");
		const expectedChecksum004 = computeFileChecksum(fs.readFileSync(path.join(MIGRATIONS_DIR, "004_add_otp_cooldown.sql"), "utf8"));
		assert.strictEqual(regRes1.rows[0].checksum, expectedChecksum004, "Recorded checksum must match computeFileChecksum");

		const initialAppliedAt = regRes1.rows[0].applied_at;

		// Subsequent run
		const report2 = await runMigrations(pool, { closeOnComplete: false });
		assert.strictEqual(report2.applied.length, 0, "No migrations should be re-applied");
		assert.ok(report2.skipped.includes("004_add_otp_cooldown.sql"), "004 must be skipped on subsequent run");

		const regRes2 = await pool.query("SELECT * FROM schema_migrations WHERE version = '004_add_otp_cooldown.sql'");
		assert.strictEqual(regRes2.rows[0].checksum, expectedChecksum004, "Checksum must remain unchanged");
		assert.deepStrictEqual(regRes2.rows[0].applied_at, initialAppliedAt, "applied_at must not be overwritten");
	} finally {
		await drop();
	}
});

test("T48: Isolated positive-path backfill test for Migration 005 (detects, backfills checksum, skips subsequently)", async () => {
	const { pool, drop } = await createDisposableDb("t48");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);

		// Apply 005 effects manually
		await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));");

		const client = await pool.connect();
		try {
			const detected = await verifyMigrationEffects(client, "005_case_insensitive_email.sql");
			assert.strictEqual(detected, true, "verifyMigrationEffects must return true for completed 005");
		} finally {
			client.release();
		}

		// Run migrations
		const report1 = await runMigrations(pool, { closeOnComplete: false });
		assert.ok(report1.skipped.includes("005_case_insensitive_email.sql"), "005 must be recognized as pre-existing and skipped");
		assert.ok(!report1.applied.includes("005_case_insensitive_email.sql"), "005 must not be executed as pending SQL");

		// Verify 005 is registered in schema_migrations with correct checksum
		const regRes1 = await pool.query("SELECT * FROM schema_migrations WHERE version = '005_case_insensitive_email.sql'");
		assert.strictEqual(regRes1.rows.length, 1, "005 must be registered in schema_migrations");
		const expectedChecksum005 = computeFileChecksum(fs.readFileSync(path.join(MIGRATIONS_DIR, "005_case_insensitive_email.sql"), "utf8"));
		assert.strictEqual(regRes1.rows[0].checksum, expectedChecksum005, "Recorded checksum must match computeFileChecksum");

		const initialAppliedAt = regRes1.rows[0].applied_at;

		// Subsequent run
		const report2 = await runMigrations(pool, { closeOnComplete: false });
		assert.strictEqual(report2.applied.length, 0, "No migrations should be re-applied");
		assert.ok(report2.skipped.includes("005_case_insensitive_email.sql"), "005 must be skipped on subsequent run");

		const regRes2 = await pool.query("SELECT * FROM schema_migrations WHERE version = '005_case_insensitive_email.sql'");
		assert.strictEqual(regRes2.rows[0].checksum, expectedChecksum005, "Checksum must remain unchanged");
		assert.deepStrictEqual(regRes2.rows[0].applied_at, initialAppliedAt, "applied_at must not be overwritten");
	} finally {
		await drop();
	}
});

test("T49: Migration 001 with expected FK plus an unrelated additional FK is rejected", async () => {
	const { pool, drop } = await createDisposableDb("t49");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql001 = fs.readFileSync(path.join(MIGRATIONS_DIR, "001_create_user_profiles.sql"), "utf8");
		await pool.query(sql001);

		// Add unrelated table and foreign key to user_profiles
		await pool.query(`
			CREATE TABLE other_table (id SERIAL PRIMARY KEY);
			ALTER TABLE user_profiles ADD COLUMN other_ref INT REFERENCES other_table(id);
		`);

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "001_create_user_profiles.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' in schema 'public' has 2 foreign keys \(expected exactly 1\)/i,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' in schema 'public' has 2 foreign keys \(expected exactly 1\)/i,
		);
	} finally {
		await drop();
	}
});

test("T50: Migration 001 with expected FK plus a conflicting duplicate FK on user_id is rejected", async () => {
	const { pool, drop } = await createDisposableDb("t50");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql001 = fs.readFileSync(path.join(MIGRATIONS_DIR, "001_create_user_profiles.sql"), "utf8");
		await pool.query(sql001);

		// Add conflicting duplicate foreign key on user_id with RESTRICT instead of CASCADE
		await pool.query(`
			ALTER TABLE user_profiles
				ADD CONSTRAINT user_profiles_user_id_dup_fkey
				FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT;
		`);

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "001_create_user_profiles.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' in schema 'public' has 2 foreign keys \(expected exactly 1\)/i,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' in schema 'public' has 2 foreign keys \(expected exactly 1\)/i,
		);
	} finally {
		await drop();
	}
});

test("T51: Migration 001 with idx_user_profiles_user_id created as UNIQUE is rejected", async () => {
	const { pool, drop } = await createDisposableDb("t51");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql001 = fs.readFileSync(path.join(MIGRATIONS_DIR, "001_create_user_profiles.sql"), "utf8");
		await pool.query(sql001);

		// Recreate idx_user_profiles_user_id as UNIQUE index
		await pool.query(`
			DROP INDEX idx_user_profiles_user_id;
			CREATE UNIQUE INDEX idx_user_profiles_user_id ON user_profiles(user_id);
		`);

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "001_create_user_profiles.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_user_profiles_user_id' on 'user_profiles' is UNIQUE \(expected non-unique index from migration 001\)/i,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_user_profiles_user_id' on 'user_profiles' is UNIQUE \(expected non-unique index from migration 001\)/i,
		);
	} finally {
		await drop();
	}
});

test("T52: Migration 002 with months.created_at altered to NOT NULL is rejected", async () => {
	const { pool, drop } = await createDisposableDb("t52");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		// Apply 002 effects manually (drop obsolete constraint)
		await pool.query("ALTER TABLE months DROP CONSTRAINT IF EXISTS months_month_year_key;");
		// Alter created_at to NOT NULL
		await pool.query("ALTER TABLE months ALTER COLUMN created_at SET NOT NULL;");

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "002_update_months_table.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'months\.created_at' in schema 'public' has incompatible nullability: expected 'YES', got 'NO'/i,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'months\.created_at' in schema 'public' has incompatible nullability: expected 'YES', got 'NO'/i,
		);
	} finally {
		await drop();
	}
});

test("T53: Migration 003 with user_profiles.language_preference or digit_preference as NOT NULL is rejected", async () => {
	const { pool, drop } = await createDisposableDb("t53");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql001 = fs.readFileSync(path.join(MIGRATIONS_DIR, "001_create_user_profiles.sql"), "utf8");
		await pool.query(sql001);

		// Apply 003 effects manually, but with language_preference NOT NULL
		await pool.query(`
			ALTER TABLE user_profiles ADD COLUMN language_preference VARCHAR(10) DEFAULT 'bn' NOT NULL;
			ALTER TABLE user_profiles ADD COLUMN digit_preference VARCHAR(10) DEFAULT 'en';
		`);

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "003_add_localization_preferences.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'user_profiles\.language_preference' in schema 'public' has incompatible nullability: expected 'YES', got 'NO'/i,
			);

			// Fix language_preference to nullable, but alter digit_preference to NOT NULL
			await client.query("ALTER TABLE user_profiles ALTER COLUMN language_preference DROP NOT NULL;");
			await client.query("ALTER TABLE user_profiles ALTER COLUMN digit_preference SET NOT NULL;");

			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "003_add_localization_preferences.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'user_profiles\.digit_preference' in schema 'public' has incompatible nullability: expected 'YES', got 'NO'/i,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'user_profiles\.digit_preference' in schema 'public' has incompatible nullability: expected 'YES', got 'NO'/i,
		);
	} finally {
		await drop();
	}
});

test("T54: Migration 001 with expression index containing '(user_id)' substring is rejected by catalog verification", async () => {
	const { pool, drop } = await createDisposableDb("t54");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const sql001 = fs.readFileSync(path.join(MIGRATIONS_DIR, "001_create_user_profiles.sql"), "utf8");
		await pool.query(sql001);

		// Recreate idx_user_profiles_user_id as an expression index whose definition contains literal '(user_id)'
		await pool.query(`
			DROP INDEX idx_user_profiles_user_id;
			CREATE INDEX idx_user_profiles_user_id ON user_profiles ((lower(centre_name) || '(user_id)'));
		`);

		const client = await pool.connect();
		try {
			// Demonstrate that pg_get_indexdef() contains '(user_id)' substring (which would have bypassed the old substring detector)
			const defRes = await client.query("SELECT pg_get_indexdef('idx_user_profiles_user_id'::regclass) AS index_def");
			assert.ok(
				defRes.rows[0].index_def.toLowerCase().includes("(user_id)"),
				"Adversarial expression index must contain '(user_id)' substring to prove old detector bypass",
			);

			// Verify the catalog-based detector rejects the expression index with AMBIGUOUS_LEGACY_MIGRATION_STATE
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "001_create_user_profiles.sql");
				},
				/AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_user_profiles_user_id' on 'user_profiles' (is an expression index|indexes \[\] \(expected \['user_id'\]\))/i,
			);
		} finally {
			client.release();
		}

		await assert.rejects(
			async () => {
				await runMigrations(pool, { closeOnComplete: false });
			},
			/AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_user_profiles_user_id' on 'user_profiles'/i,
		);

		// Restore legitimate authoritative index and verify it is accepted
		await pool.query(`
			DROP INDEX idx_user_profiles_user_id;
			CREATE INDEX idx_user_profiles_user_id ON user_profiles(user_id);
		`);

		const verifyClient = await pool.connect();
		try {
			const detected = await verifyMigrationEffects(verifyClient, "001_create_user_profiles.sql");
			assert.strictEqual(detected, true, "Authoritative legitimate migration 001 index must be accepted");
		} finally {
			verifyClient.release();
		}
	} finally {
		await drop();
	}
});
