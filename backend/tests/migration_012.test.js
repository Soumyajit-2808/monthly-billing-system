const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { Client, Pool } = require("pg");

require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const {
	runMigrations,
	verifyMigrationEffects,
	computeFileChecksum,
	CANONICAL_MIGRATION_SEQUENCE,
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
	const dbName = `disposable_m8e3a_${scenarioTag.toLowerCase()}_${Date.now()}_${testCounter}`;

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

// ============================================================================
// FOCUSED TEST SUITE: MIGRATION 012 ADMINISTRATIVE DATABASE FOUNDATION
// ============================================================================

test("M012-1: Migration 012 registration, ordering, and checksum validation", () => {
	// 1. Verify 012 is registered at the authoritative sequence position (last item, index 12)
	assert.ok(
		CANONICAL_MIGRATION_SEQUENCE.includes("012_admin_maintenance.sql"),
		"012_admin_maintenance.sql must be registered in CANONICAL_MIGRATION_SEQUENCE",
	);
	const idx = CANONICAL_MIGRATION_SEQUENCE.indexOf("012_admin_maintenance.sql");
	assert.equal(idx, 12, "012_admin_maintenance.sql must follow 011 at index 12");
	assert.equal(
		CANONICAL_MIGRATION_SEQUENCE[idx - 1],
		"011_harden_daily_issue_confirmation_defensive_lookup.sql",
		"012 must immediately succeed 011",
	);

	// 2. Verify file exists on disk and compute checksum
	const m12Path = path.join(MIGRATIONS_DIR, "012_admin_maintenance.sql");
	assert.ok(fs.existsSync(m12Path), "012_admin_maintenance.sql must physically exist on disk");
	const rawSql = fs.readFileSync(m12Path, "utf8");
	const checksum = computeFileChecksum(rawSql);
	assert.equal(typeof checksum, "string");
	assert.equal(checksum.length, 64, "Checksum must be 64-character SHA-256 hex string");
});

test("M012-2: Successful application on a disposable PostgreSQL 18.4 database", async () => {
	const { pool, drop } = await createDisposableDb("apply");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		const result = await runMigrations(pool, { closeOnComplete: false });

		assert.equal(result.success, true);
		assert.ok(
			result.applied.includes("012_admin_maintenance.sql"),
			"012_admin_maintenance.sql must be in applied migrations list",
		);

		// Verify schema_migrations record
		const recRes = await pool.query("SELECT version, checksum FROM schema_migrations WHERE version = '012_admin_maintenance.sql'");
		assert.equal(recRes.rows.length, 1);
		const expectedChecksum = computeFileChecksum(fs.readFileSync(path.join(MIGRATIONS_DIR, "012_admin_maintenance.sql"), "utf8"));
		assert.equal(recRes.rows[0].checksum, expectedChecksum);
	} finally {
		await drop();
	}
});

test("M012-3: Existing users receive WORKER and is_active = true", async () => {
	const { pool, drop } = await createDisposableDb("users_defaults");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);

		// Insert existing users before running migrations
		await pool.query(`
			INSERT INTO users (name, email, password_hash, created_at, email_verified)
			VALUES 
				('Pre-existing Worker 1', 'worker1@example.com', 'hash_secret_1', '2026-01-01 10:00:00', true),
				('Pre-existing Worker 2', 'worker2@example.com', 'hash_secret_2', '2026-01-02 11:30:00', false)
		`);

		// Run all migrations including 012
		const result = await runMigrations(pool, { closeOnComplete: false });
		assert.equal(result.success, true);

		// Verify role and is_active defaults
		const usersRes = await pool.query("SELECT id, role, is_active FROM users ORDER BY id ASC");
		assert.equal(usersRes.rows.length, 2);
		assert.equal(usersRes.rows[0].role, "WORKER", "User 1 must receive default role WORKER");
		assert.equal(usersRes.rows[0].is_active, true, "User 1 must receive default is_active = true");
		assert.equal(usersRes.rows[1].role, "WORKER", "User 2 must receive default role WORKER");
		assert.equal(usersRes.rows[1].is_active, true, "User 2 must receive default is_active = true");
	} finally {
		await drop();
	}
});

test("M012-4: Existing user data remains unchanged post-migration", async () => {
	const { pool, drop } = await createDisposableDb("users_preserve");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);

		const originalUsers = [
			{ name: "Pre-existing Worker 1", email: "worker1@example.com", hash: "hash_secret_1", verified: true },
			{ name: "Pre-existing Worker 2", email: "worker2@example.com", hash: "hash_secret_2", verified: false },
		];

		for (const u of originalUsers) {
			await pool.query(`
				INSERT INTO users (name, email, password_hash, created_at, email_verified)
				VALUES ($1, $2, $3, '2026-01-01 10:00:00', $4)
			`, [u.name, u.email, u.hash, u.verified]);
		}

		// Run all migrations including 012
		const result = await runMigrations(pool, { closeOnComplete: false });
		assert.equal(result.success, true);

		// Verify existing user data is completely preserved
		const postRes = await pool.query("SELECT id, name, email, password_hash, email_verified FROM users ORDER BY id ASC");
		assert.equal(postRes.rows.length, 2);
		for (let i = 0; i < originalUsers.length; i++) {
			assert.equal(postRes.rows[i].name, originalUsers[i].name);
			assert.equal(postRes.rows[i].email, originalUsers[i].email);
			assert.equal(postRes.rows[i].password_hash, originalUsers[i].hash);
			assert.equal(postRes.rows[i].email_verified, originalUsers[i].verified);
		}
	} finally {
		await drop();
	}
});

test("M012-5: Invalid role values are strictly rejected by chk_users_role_valid constraint", async () => {
	const { pool, drop } = await createDisposableDb("role_constraints");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		await runMigrations(pool, { closeOnComplete: false });

		// Insert valid WORKER (default)
		const insRes = await pool.query(`
			INSERT INTO users (name, email, password_hash)
			VALUES ('Valid User', 'valid@example.com', 'hash123')
			RETURNING id, role, is_active
		`);
		const userId = insRes.rows[0].id;
		assert.equal(insRes.rows[0].role, "WORKER");

		// Update to ADMIN: succeeds
		await pool.query("UPDATE users SET role = 'ADMIN' WHERE id = $1", [userId]);
		const adminCheck = await pool.query("SELECT role FROM users WHERE id = $1", [userId]);
		assert.equal(adminCheck.rows[0].role, "ADMIN");

		// Update back to WORKER: succeeds
		await pool.query("UPDATE users SET role = 'WORKER' WHERE id = $1", [userId]);
		const workerCheck = await pool.query("SELECT role FROM users WHERE id = $1", [userId]);
		assert.equal(workerCheck.rows[0].role, "WORKER");

		// Attempt to set role to SUPERVISOR: must fail with check constraint violation
		await assert.rejects(
			async () => {
				await pool.query("UPDATE users SET role = 'SUPERVISOR' WHERE id = $1", [userId]);
			},
			(err) => {
				assert.equal(err.code, "23514", "Expected check_violation (23514) for SUPERVISOR");
				assert.ok(err.message.includes("chk_users_role_valid"), "Must mention chk_users_role_valid");
				return true;
			},
		);

		// Attempt to insert invalid role MANAGER: must fail with check constraint violation
		await assert.rejects(
			async () => {
				await pool.query(`
					INSERT INTO users (name, email, password_hash, role)
					VALUES ('Manager User', 'manager@example.com', 'hash123', 'MANAGER')
				`);
			},
			(err) => {
				assert.equal(err.code, "23514", "Expected check_violation (23514) for MANAGER");
				return true;
			},
		);
	} finally {
		await drop();
	}
});

test("M012-6: Admin audit table structure, indexes, and validation constraints", async () => {
	const { pool, drop } = await createDisposableDb("audit_table");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		await runMigrations(pool, { closeOnComplete: false });

		// 1. Verify admin_audit_log columns and nullabilities
		const colsRes = await pool.query(`
			SELECT column_name, data_type, is_nullable, column_default
			FROM information_schema.columns
			WHERE table_schema = 'public' AND table_name = 'admin_audit_log'
		`);
		const cols = new Map(colsRes.rows.map((r) => [r.column_name, r]));

		const expectedCols = [
			{ name: "id", type: "bigint", nullable: "NO" },
			{ name: "actor_user_id", type: "integer", nullable: "YES" },
			{ name: "actor_attribution_type", type: "character varying", nullable: "NO" },
			{ name: "db_session_user", type: "character varying", nullable: "NO" },
			{ name: "operation", type: "character varying", nullable: "NO" },
			{ name: "target_user_id", type: "integer", nullable: "YES" },
			{ name: "month_id", type: "integer", nullable: "YES" },
			{ name: "daily_record_id", type: "integer", nullable: "YES" },
			{ name: "old_data", type: "jsonb", nullable: "YES" },
			{ name: "new_data", type: "jsonb", nullable: "YES" },
			{ name: "reason", type: "text", nullable: "NO" },
			{ name: "created_at", type: "timestamp with time zone", nullable: "NO" },
			{ name: "metadata", type: "jsonb", nullable: "NO" },
		];

		for (const exp of expectedCols) {
			const act = cols.get(exp.name);
			assert.ok(act, `Column '${exp.name}' must exist in admin_audit_log`);
			assert.equal(act.data_type, exp.type, `Column '${exp.name}' type mismatch`);
			assert.equal(act.is_nullable, exp.nullable, `Column '${exp.name}' nullability mismatch`);
		}

		// 2. Verify audit table indexes
		const idxRes = await pool.query(`
			SELECT indexname, indexdef
			FROM pg_indexes
			WHERE schemaname = 'public' AND tablename = 'admin_audit_log'
		`);
		const idxNames = idxRes.rows.map((r) => r.indexname);
		const expectedIndexes = [
			"admin_audit_log_pkey",
			"idx_admin_audit_log_created_at",
			"idx_admin_audit_log_actor_user_id",
			"idx_admin_audit_log_target_user_id",
			"idx_admin_audit_log_month_id",
			"idx_admin_audit_log_daily_record_id",
			"idx_admin_audit_log_operation",
		];
		for (const expIdx of expectedIndexes) {
			assert.ok(idxNames.includes(expIdx), `Expected index '${expIdx}' on admin_audit_log`);
		}

		// 3. Verify users partial index
		const userIdxRes = await pool.query(`
			SELECT indexname
			FROM pg_indexes
			WHERE schemaname = 'public' AND tablename = 'users' AND indexname = 'idx_users_role_active'
		`);
		assert.equal(userIdxRes.rows.length, 1, "Partial index idx_users_role_active must exist on users");

		// 4. Verify mandatory reason constraint (empty string rejected)
		const userRes = await pool.query("INSERT INTO users (name, email, password_hash) VALUES ('A', 'a@a.com', 'h') RETURNING id");
		const aId = userRes.rows[0].id;

		await assert.rejects(
			async () => {
				await pool.query(`
					INSERT INTO admin_audit_log (actor_user_id, actor_attribution_type, operation, reason)
					VALUES ($1, 'APPLICATION', 'USER_ROLE_UPDATE', '')
				`, [aId]);
			},
			(err) => {
				assert.equal(err.code, "23514");
				assert.ok(err.message.includes("chk_admin_audit_reason_not_empty"));
				return true;
			},
		);

		// 5. Verify operation length constraint
		await assert.rejects(
			async () => {
				await pool.query(`
					INSERT INTO admin_audit_log (actor_user_id, actor_attribution_type, operation, reason)
					VALUES ($1, 'APPLICATION', 'NO', 'Valid reason string')
				`, [aId]);
			},
			(err) => {
				assert.equal(err.code, "23514");
				assert.ok(err.message.includes("chk_admin_audit_operation_valid"));
				return true;
			},
		);
	} finally {
		await drop();
	}
});

test("M012-7: Nullable actor attribution is strictly restricted to bootstrap and recovery cases", async () => {
	const { pool, drop } = await createDisposableDb("attribution");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		await runMigrations(pool, { closeOnComplete: false });

		const userRes = await pool.query("INSERT INTO users (name, email, password_hash) VALUES ('Admin Actor', 'admin@example.com', 'hash') RETURNING id");
		const actorId = userRes.rows[0].id;

		// 1. APPLICATION with valid actor_user_id: SUCCEEDS
		await pool.query(`
			INSERT INTO admin_audit_log (actor_user_id, actor_attribution_type, operation, reason, metadata)
			VALUES ($1, 'APPLICATION', 'USER_ROLE_UPDATE', 'Routine administrative role change', '{"ticket": "OPS-101"}')
		`, [actorId]);

		// 2. APPLICATION with NULL actor_user_id: REJECTED by chk_admin_audit_actor_attribution
		await assert.rejects(
			async () => {
				await pool.query(`
					INSERT INTO admin_audit_log (actor_user_id, actor_attribution_type, operation, reason)
					VALUES (NULL, 'APPLICATION', 'USER_ROLE_UPDATE', 'Unattributed application action attempt')
				`);
			},
			(err) => {
				assert.equal(err.code, "23514");
				assert.ok(err.message.includes("chk_admin_audit_actor_attribution"));
				return true;
			},
		);

		// 3. CLI_BOOTSTRAP with NULL actor_user_id: SUCCEEDS
		await pool.query(`
			INSERT INTO admin_audit_log (actor_user_id, actor_attribution_type, operation, target_user_id, reason, metadata)
			VALUES (NULL, 'CLI_BOOTSTRAP', 'BOOTSTRAP_ADMIN', $1, 'Initial admin provisioning for Centre 236', '{"script": "bootstrap-admin.js"}')
		`, [actorId]);

		// 4. CLI_BOOTSTRAP with non-null actor_user_id: REJECTED (cannot fabricate actor during bootstrap)
		await assert.rejects(
			async () => {
				await pool.query(`
					INSERT INTO admin_audit_log (actor_user_id, actor_attribution_type, operation, target_user_id, reason)
					VALUES ($1, 'CLI_BOOTSTRAP', 'BOOTSTRAP_ADMIN', $1, 'Fabricated bootstrap actor')
				`, [actorId]);
			},
			(err) => {
				assert.equal(err.code, "23514");
				assert.ok(err.message.includes("chk_admin_audit_actor_attribution"));
				return true;
			},
		);

		// 5. CLI_RECOVERY with NULL actor_user_id: SUCCEEDS
		await pool.query(`
			INSERT INTO admin_audit_log (actor_user_id, actor_attribution_type, operation, target_user_id, reason, metadata)
			VALUES (NULL, 'CLI_RECOVERY', 'RECOVER_ADMIN', $1, 'Emergency admin recovery after credential lockout', '{"ticket": "INC-999"}')
		`, [actorId]);

		// 6. CLI_RECOVERY with non-null actor_user_id: REJECTED
		await assert.rejects(
			async () => {
				await pool.query(`
					INSERT INTO admin_audit_log (actor_user_id, actor_attribution_type, operation, target_user_id, reason)
					VALUES ($1, 'CLI_RECOVERY', 'RECOVER_ADMIN', $1, 'Fabricated recovery actor')
				`, [actorId]);
			},
			(err) => {
				assert.equal(err.code, "23514");
				assert.ok(err.message.includes("chk_admin_audit_actor_attribution"));
				return true;
			},
		);

		// 7. Invalid attribution type: REJECTED by chk_admin_audit_attribution_type
		await assert.rejects(
			async () => {
				await pool.query(`
					INSERT INTO admin_audit_log (actor_user_id, actor_attribution_type, operation, reason)
					VALUES ($1, 'AUTOMATED_CRON', 'USER_ROLE_UPDATE', 'Invalid attribution type')
				`, [actorId]);
			},
			(err) => {
				assert.equal(err.code, "23514");
				assert.ok(
					err.constraint === "chk_admin_audit_attribution_type" ||
					err.constraint === "chk_admin_audit_actor_attribution" ||
					err.message.includes("chk_admin_audit_attribution_type") ||
					err.message.includes("chk_admin_audit_actor_attribution"),
					`Expected attribution check constraint violation, got: ${err.message}`,
				);
				return true;
			},
		);
	} finally {
		await drop();
	}
});

test("M012-8: Migration rerun behavior and catalog verification", async () => {
	const { pool, drop } = await createDisposableDb("rerun_catalog");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);

		// First migration run
		const firstRun = await runMigrations(pool, { closeOnComplete: false });
		assert.equal(firstRun.success, true);
		assert.equal(firstRun.applied.length, 12);
		assert.equal(firstRun.skipped.length, 1);

		// Verify catalog effects directly via verifyMigrationEffects
		const client = await pool.connect();
		try {
			const isEffective = await verifyMigrationEffects(client, "012_admin_maintenance.sql");
			assert.equal(isEffective, true, "verifyMigrationEffects must return true for fully applied 012");
		} finally {
			client.release();
		}

		// Second migration run: all 13 migrations must be skipped cleanly with 0 applied
		const secondRun = await runMigrations(pool, { closeOnComplete: false });
		assert.equal(secondRun.success, true);
		assert.equal(secondRun.applied.length, 0, "Zero migrations should be applied on rerun");
		assert.equal(secondRun.skipped.length, 13, "All 13 migrations must be skipped on rerun");

		// Catalog verification: unapplied state detection
		const { pool: freshPool, drop: dropFresh } = await createDisposableDb("unapplied");
		try {
			await freshPool.query(BASELINE_SCHEMA_SQL);
			const freshClient = await freshPool.connect();
			try {
				const unappliedCheck = await verifyMigrationEffects(freshClient, "012_admin_maintenance.sql");
				assert.equal(unappliedCheck, false, "verifyMigrationEffects must return false on unapplied database");
			} finally {
				freshClient.release();
			}
		} finally {
			await dropFresh();
		}

		// Catalog verification: partially applied state detection
		const { pool: partialPool, drop: dropPartial } = await createDisposableDb("partial");
		try {
			await partialPool.query(BASELINE_SCHEMA_SQL);
			// Add only users.role without admin_audit_log
			await partialPool.query("ALTER TABLE users ADD COLUMN role VARCHAR(20) NOT NULL DEFAULT 'WORKER'");
			const partialClient = await partialPool.connect();
			try {
				await assert.rejects(
					async () => {
						await verifyMigrationEffects(partialClient, "012_admin_maintenance.sql");
					},
					(err) => {
						assert.ok(
							err.message.includes("AMBIGUOUS_LEGACY_MIGRATION_STATE"),
							`Expected AMBIGUOUS_LEGACY_MIGRATION_STATE, got: ${err.message}`,
						);
						return true;
					},
				);
			} finally {
				partialClient.release();
			}
		} finally {
			await dropPartial();
		}
	} finally {
		await drop();
	}
});

test("M012-9: Existing canonical migrations (001–011) remain unaffected", () => {
	const expectedMigrations = [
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
	];

	for (const filename of expectedMigrations) {
		const filePath = path.join(MIGRATIONS_DIR, filename);
		assert.ok(fs.existsSync(filePath), `Migration file '${filename}' must exist on disk`);
		const content = fs.readFileSync(filePath, "utf8");
		assert.ok(content.length > 0, `Migration file '${filename}' must not be empty`);
	}
});

test("M012-10: Existing migration runner closed-world and checksum invariants continue to hold", () => {
	// Assert CANONICAL_MIGRATION_SEQUENCE has 23 migrations
	assert.equal(CANONICAL_MIGRATION_SEQUENCE.length, 23);
	assert.equal(CANONICAL_MIGRATION_SEQUENCE[0], "001_create_user_profiles.sql");
	assert.equal(CANONICAL_MIGRATION_SEQUENCE[7], "milestone7a_lifecycle_and_inventory.sql");
	assert.equal(CANONICAL_MIGRATION_SEQUENCE[11], "011_harden_daily_issue_confirmation_defensive_lookup.sql");
	assert.equal(CANONICAL_MIGRATION_SEQUENCE[12], "012_admin_maintenance.sql");
	assert.equal(CANONICAL_MIGRATION_SEQUENCE[13], "013_account_lifecycle.sql");
	assert.equal(CANONICAL_MIGRATION_SEQUENCE[14], "014_form2_rates_menu_group.sql");
	assert.equal(CANONICAL_MIGRATION_SEQUENCE[15], "015_immutable_billing_rate_snapshot.sql");
	assert.equal(CANONICAL_MIGRATION_SEQUENCE[16], "016_form2_rate_provenance.sql");
	assert.equal(CANONICAL_MIGRATION_SEQUENCE[17], "017_documentary_provenance_governance.sql");
	assert.equal(CANONICAL_MIGRATION_SEQUENCE[18], "018_evidence_sod_hardening.sql");
	assert.equal(CANONICAL_MIGRATION_SEQUENCE[19], "019_transactional_evidence_activation.sql");
	assert.equal(CANONICAL_MIGRATION_SEQUENCE[20], "020_persistent_rates_weights_config.sql");
	assert.equal(CANONICAL_MIGRATION_SEQUENCE[21], "021_billing_func_owner_governance_select.sql");
	assert.equal(CANONICAL_MIGRATION_SEQUENCE[22], "022_billing_func_owner_form2_rates_seq.sql");
	assert.ok(Object.isFrozen(CANONICAL_MIGRATION_SEQUENCE), "CANONICAL_MIGRATION_SEQUENCE must remain immutable/frozen");
});

test("M012-11: Foreign key enforcement on admin_audit_log (actor_user_id, target_user_id, month_id)", async () => {
	const { pool, drop } = await createDisposableDb("fk_enforce");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		await runMigrations(pool, { closeOnComplete: false });

		// Seed a valid user and month
		const uRes = await pool.query("INSERT INTO users (name, email, password_hash) VALUES ('Valid User', 'valid@example.com', 'h') RETURNING id");
		const validUserId = uRes.rows[0].id;
		const schedRes = await pool.query("SELECT id FROM schedules LIMIT 1");
		const schedId = schedRes.rows[0].id;
		const mRes = await pool.query(`
			INSERT INTO months (month, year, opening_rice, opening_dal, opening_oil, opening_salt, user_id, schedule_id)
			VALUES (1, 2026, 100, 50, 20, 10, $1, $2) RETURNING id
		`, [validUserId, schedId]);
		const validMonthId = mRes.rows[0].id;

		// 1. Invalid actor_user_id: rejected by foreign key (23503)
		await assert.rejects(
			async () => {
				await pool.query(`
					INSERT INTO admin_audit_log (actor_user_id, actor_attribution_type, operation, reason)
					VALUES (999999, 'APPLICATION', 'USER_ROLE_UPDATE', 'Test non-existent actor')
				`);
			},
			(err) => {
				assert.equal(err.code, "23503", "Expected foreign_key_violation (23503) for non-existent actor");
				return true;
			},
		);

		// 2. Invalid target_user_id: rejected by foreign key (23503)
		await assert.rejects(
			async () => {
				await pool.query(`
					INSERT INTO admin_audit_log (actor_user_id, actor_attribution_type, operation, target_user_id, reason)
					VALUES ($1, 'APPLICATION', 'USER_ROLE_UPDATE', 999999, 'Test non-existent target')
				`, [validUserId]);
			},
			(err) => {
				assert.equal(err.code, "23503", "Expected foreign_key_violation (23503) for non-existent target");
				return true;
			},
		);

		// 3. Invalid month_id: rejected by foreign key (23503)
		await assert.rejects(
			async () => {
				await pool.query(`
					INSERT INTO admin_audit_log (actor_user_id, actor_attribution_type, operation, month_id, reason)
					VALUES ($1, 'APPLICATION', 'MONTH_STATUS_UPDATE', 999999, 'Test non-existent month')
				`, [validUserId]);
			},
			(err) => {
				assert.equal(err.code, "23503", "Expected foreign_key_violation (23503) for non-existent month");
				return true;
			},
		);

		// 4. Valid foreign keys: succeeds
		const insRes = await pool.query(`
			INSERT INTO admin_audit_log (actor_user_id, actor_attribution_type, operation, target_user_id, month_id, reason)
			VALUES ($1, 'APPLICATION', 'MONTH_STATUS_UPDATE', $1, $2, 'Valid FK audit insert')
			RETURNING id
		`, [validUserId, validMonthId]);
		assert.ok(insRes.rows[0].id > 0);
	} finally {
		await drop();
	}
});

test("M012-12: User deletion blocked when referenced by admin_audit_log", async () => {
	const { pool, drop } = await createDisposableDb("user_del_fk");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		await runMigrations(pool, { closeOnComplete: false });

		const u1 = await pool.query("INSERT INTO users (name, email, password_hash) VALUES ('Actor User', 'actor@example.com', 'h') RETURNING id");
		const actorId = u1.rows[0].id;
		const u2 = await pool.query("INSERT INTO users (name, email, password_hash) VALUES ('Target User', 'target@example.com', 'h') RETURNING id");
		const targetId = u2.rows[0].id;

		await pool.query(`
			INSERT INTO admin_audit_log (actor_user_id, actor_attribution_type, operation, target_user_id, reason)
			VALUES ($1, 'APPLICATION', 'USER_ROLE_UPDATE', $2, 'Audited user role change')
		`, [actorId, targetId]);

		// Attempt to delete actor: blocked by FK
		await assert.rejects(
			async () => {
				await pool.query("DELETE FROM users WHERE id = $1", [actorId]);
			},
			(err) => {
				assert.equal(err.code, "23503", "Expected foreign_key_violation (23503) when deleting actor user");
				return true;
			},
		);

		// Attempt to delete target: blocked by FK
		await assert.rejects(
			async () => {
				await pool.query("DELETE FROM users WHERE id = $1", [targetId]);
			},
			(err) => {
				assert.equal(err.code, "23503", "Expected foreign_key_violation (23503) when deleting target user");
				return true;
			},
		);
	} finally {
		await drop();
	}
});

test("M012-13: Daily record deletion does not cascade delete or invalidate audit log", async () => {
	const { pool, drop } = await createDisposableDb("daily_record_audit");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		await runMigrations(pool, { closeOnComplete: false });

		const uRes = await pool.query("INSERT INTO users (name, email, password_hash) VALUES ('Actor', 'act@example.com', 'h') RETURNING id");
		const actorId = uRes.rows[0].id;
		const schedRes = await pool.query("SELECT id FROM schedules LIMIT 1");
		const schedId = schedRes.rows[0].id;
		const mRes = await pool.query(`
			INSERT INTO months (month, year, opening_rice, opening_dal, opening_oil, opening_salt, user_id, schedule_id)
			VALUES (2, 2026, 100, 50, 20, 10, $1, $2) RETURNING id
		`, [actorId, schedId]);
		const monthId = mRes.rows[0].id;

		const dRes = await pool.query(`
			INSERT INTO daily_records (month_id, date, status, pregnant_mothers, lactating_mothers, boys_6m_3y, girls_6m_3y, boys_3y_6y, girls_3y_6y)
			VALUES ($1, '2026-02-05', 'OPEN', 5, 5, 10, 10, 12, 12) RETURNING id
		`, [monthId]);
		const dailyRecordId = dRes.rows[0].id;

		// Insert audit record pointing to daily_record_id
		const auditRes = await pool.query(`
			INSERT INTO admin_audit_log (
				actor_user_id, actor_attribution_type, operation, month_id, daily_record_id,
				old_data, new_data, reason
			) VALUES (
				$1, 'APPLICATION', 'DAILY_RECORD_CORRECTION', $2, $3,
				'{"pregnant_mothers": 5}', '{"pregnant_mothers": 6}', 'Corrected headcount error'
			) RETURNING id
		`, [actorId, monthId, dailyRecordId]);
		const auditLogId = auditRes.rows[0].id;

		// Delete the daily record: succeeds because daily_record_id is an unconstrained reference
		await pool.query("DELETE FROM daily_records WHERE id = $1", [dailyRecordId]);

		// Verify audit log record still exists intact
		const checkAudit = await pool.query("SELECT id, daily_record_id, old_data, new_data, reason FROM admin_audit_log WHERE id = $1", [auditLogId]);
		assert.equal(checkAudit.rows.length, 1);
		assert.equal(checkAudit.rows[0].daily_record_id, dailyRecordId);
		assert.deepEqual(checkAudit.rows[0].old_data, { pregnant_mothers: 5 });
		assert.deepEqual(checkAudit.rows[0].new_data, { pregnant_mothers: 6 });
		assert.equal(checkAudit.rows[0].reason, "Corrected headcount error");
	} finally {
		await drop();
	}
});

test("M012-14: Missing or dropped audit check constraint rejected by verifyMigrationEffects", async () => {
	const { pool, drop } = await createDisposableDb("drop_chk");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		await runMigrations(pool, { closeOnComplete: false });

		const client = await pool.connect();
		try {
			assert.equal(await verifyMigrationEffects(client, "012_admin_maintenance.sql"), true);

			// Drop chk_admin_audit_reason_not_empty
			await client.query("ALTER TABLE admin_audit_log DROP CONSTRAINT chk_admin_audit_reason_not_empty");

			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "012_admin_maintenance.sql");
				},
				(err) => {
					assert.ok(
						err.message.includes("AMBIGUOUS_LEGACY_MIGRATION_STATE: Missing required check constraint 'chk_admin_audit_reason_not_empty'"),
						`Expected missing check constraint error, got: ${err.message}`,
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

test("M012-15: Altered audit check constraint definition rejected by verifyMigrationEffects", async () => {
	const { pool, drop } = await createDisposableDb("alter_chk");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		await runMigrations(pool, { closeOnComplete: false });

		const client = await pool.connect();
		try {
			assert.equal(await verifyMigrationEffects(client, "012_admin_maintenance.sql"), true);

			// Drop and recreate chk_admin_audit_operation_valid with weak condition (missing >= 3)
			await client.query("ALTER TABLE admin_audit_log DROP CONSTRAINT chk_admin_audit_operation_valid");
			await client.query("ALTER TABLE admin_audit_log ADD CONSTRAINT chk_admin_audit_operation_valid CHECK (char_length(operation) >= 1)");

			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "012_admin_maintenance.sql");
				},
				(err) => {
					assert.ok(
						err.message.includes("AMBIGUOUS_LEGACY_MIGRATION_STATE: Constraint 'chk_admin_audit_operation_valid' missing expected clause '>= 3'"),
						`Expected missing clause error, got: ${err.message}`,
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

test("M012-16: Missing or dropped audit index rejected by verifyMigrationEffects", async () => {
	const { pool, drop } = await createDisposableDb("drop_idx");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		await runMigrations(pool, { closeOnComplete: false });

		const client = await pool.connect();
		try {
			assert.equal(await verifyMigrationEffects(client, "012_admin_maintenance.sql"), true);

			// Drop idx_admin_audit_log_created_at
			await client.query("DROP INDEX idx_admin_audit_log_created_at");

			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "012_admin_maintenance.sql");
				},
				(err) => {
					assert.ok(
						err.message.includes("AMBIGUOUS_LEGACY_MIGRATION_STATE: Missing required index 'idx_admin_audit_log_created_at'"),
						`Expected missing index error, got: ${err.message}`,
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

test("M012-17: Altered index predicate or access method rejected by verifyMigrationEffects", async () => {
	const { pool, drop } = await createDisposableDb("alter_idx");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		await runMigrations(pool, { closeOnComplete: false });

		const client = await pool.connect();
		try {
			assert.equal(await verifyMigrationEffects(client, "012_admin_maintenance.sql"), true);

			// Drop and recreate idx_admin_audit_log_target_user_id without partial predicate
			await client.query("DROP INDEX idx_admin_audit_log_target_user_id");
			await client.query("CREATE INDEX idx_admin_audit_log_target_user_id ON admin_audit_log (target_user_id)");

			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "012_admin_maintenance.sql");
				},
				(err) => {
					assert.ok(
						err.message.includes("AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_admin_audit_log_target_user_id' has unexpected predicate: 'null'"),
						`Expected predicate error, got: ${err.message}`,
					);
					return true;
				},
			);

			// Test idx_users_role_active altered predicate
			await client.query("DROP INDEX idx_users_role_active");
			await client.query("CREATE INDEX idx_users_role_active ON users (role, is_active) WHERE is_active = false");

			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "012_admin_maintenance.sql");
				},
				(err) => {
					assert.ok(
						err.message.includes("AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_users_role_active' has unexpected predicate"),
						`Expected users index predicate error, got: ${err.message}`,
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

test("M012-18: Cross-schema table collision rejected by verifyMigrationEffects", async () => {
	const { pool, drop } = await createDisposableDb("schema_collision");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);

		// Create schema and table outside public without applying 012 in public
		await pool.query("CREATE SCHEMA test_other_schema");
		await pool.query("CREATE TABLE test_other_schema.admin_audit_log (id int)");

		const client = await pool.connect();
		try {
			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "012_admin_maintenance.sql");
				},
				(err) => {
					assert.ok(
						err.message.includes("AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'admin_audit_log' exists in schema 'test_other_schema', but not in 'public'!"),
						`Expected schema collision error, got: ${err.message}`,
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

test("M012-19: Incompatible column defaults or nullability rejected by verifyMigrationEffects", async () => {
	const { pool, drop } = await createDisposableDb("col_defaults");
	try {
		await pool.query(BASELINE_SCHEMA_SQL);
		await runMigrations(pool, { closeOnComplete: false });

		const client = await pool.connect();
		try {
			assert.equal(await verifyMigrationEffects(client, "012_admin_maintenance.sql"), true);

			// Alter users.role default
			await client.query("ALTER TABLE users ALTER COLUMN role SET DEFAULT 'ADMIN'");

			await assert.rejects(
				async () => {
					await verifyMigrationEffects(client, "012_admin_maintenance.sql");
				},
				(err) => {
					assert.ok(
						err.message.includes("AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'users.role' has unexpected default"),
						`Expected role default error, got: ${err.message}`,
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
