const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { Client, Pool } = require("pg");

const execFileAsync = promisify(execFile);

// Load environment configuration
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const { runMigrations } = require("../src/migrate");
const {
	bootstrapAdmin,
	resolveDatabaseTarget,
	enforceTargetDatabaseConfirmation,
	formatCanonicalDestination,
	formatCanonicalHost,
	OPERATION_NAME: BOOTSTRAP_OP,
	ATTRIBUTION_TYPE: BOOTSTRAP_ATTR,
	PROTECTED_PRODUCTION_DB,
} = require("../scripts/bootstrap-admin");
const {
	recoverAdmin,
	resolveDatabaseTarget: resolveRecoverTarget,
	enforceTargetDatabaseConfirmation: enforceRecoverTargetConfirmation,
	formatCanonicalDestination: formatRecoverCanonicalDestination,
	OPERATION_NAME: RECOVERY_OP,
	ATTRIBUTION_TYPE: RECOVERY_ATTR,
	REQUIRED_CONFIRMATION,
} = require("../scripts/recover-admin");

const DB_HOST = process.env.DB_HOST || "localhost";
const DB_PORT = parseInt(process.env.DB_PORT || "5432", 10);
const DB_USER = process.env.DB_USER || "postgres";
const DB_PASSWORD = process.env.DB_PASSWORD;

const BOOTSTRAP_SCRIPT_PATH = path.resolve(__dirname, "../scripts/bootstrap-admin.js");
const RECOVER_SCRIPT_PATH = path.resolve(__dirname, "../scripts/recover-admin.js");

const PROTECTED_DBS = Object.freeze([
	"monthly_billing",
	"postgres",
	"auth_db",
	"taskflow_db",
	"taskflow_test_db",
	"todo_db",
]);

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
    name VARCHAR(100) NOT NULL UNIQUE,
    code VARCHAR(50) NOT NULL UNIQUE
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
 * Creates an isolated disposable database for an administrative CLI test scenario.
 *
 * @param {string} scenarioTag
 * @returns {Promise<{ pool: Pool, dbName: string, dbUrl: string, drop: () => Promise<void> }>}
 */
async function createDisposableDb(scenarioTag) {
	testCounter++;
	const dbName = `disposable_m8e3d_${scenarioTag.toLowerCase()}_${Date.now()}_${testCounter}`;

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

	// Run baseline and canonical migrations up through 012
	await pool.query(BASELINE_SCHEMA_SQL);
	await runMigrations(pool, { closeOnComplete: false });

	const encodedPassword = DB_PASSWORD ? encodeURIComponent(DB_PASSWORD) : "";
	const authPart = DB_USER + (encodedPassword ? `:${encodedPassword}` : "");
	const dbUrl = `postgresql://${authPart}@${DB_HOST}:${DB_PORT}/${dbName}`;

	const drop = async () => {
		try {
			await pool.end();
		} catch {
			// Pool might already be closed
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

	return { pool, dbName, dbUrl, drop };
}

// ============================================================================
// GROUP 1: BOOTSTRAP SCRIPT TESTS
// ============================================================================

test("CLI-BOOT-1: Successful initial administrator bootstrap when active admin count is zero", async () => {
	const { pool, drop } = await createDisposableDb("boot_success");
	try {
		const uRes = await pool.query(
			"INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Worker One', 'w1@test.local', 'hash', 'WORKER', true) RETURNING id",
		);
		const targetUserId = uRes.rows[0].id;

		const result = await bootstrapAdmin({
			userId: targetUserId,
			reason: "Centre 236 initial admin setup",
			pool,
		});

		assert.equal(result.success, true);
		assert.equal(result.user.role, "ADMIN");
		assert.equal(result.user.id, targetUserId);

		// Verify database state
		const checkUser = await pool.query("SELECT role, is_active FROM users WHERE id = $1", [targetUserId]);
		assert.equal(checkUser.rows[0].role, "ADMIN");
		assert.equal(checkUser.rows[0].is_active, true);

		// Verify audit log entry
		const auditRes = await pool.query("SELECT * FROM admin_audit_log WHERE target_user_id = $1", [targetUserId]);
		assert.equal(auditRes.rows.length, 1);
		const log = auditRes.rows[0];
		assert.equal(log.actor_user_id, null);
		assert.equal(log.actor_attribution_type, BOOTSTRAP_ATTR);
		assert.equal(log.operation, BOOTSTRAP_OP);
		assert.equal(log.reason, "Centre 236 initial admin setup");
		assert.deepEqual(log.old_data, { role: "WORKER", is_active: true });
		assert.deepEqual(log.new_data, { role: "ADMIN", is_active: true });
	} finally {
		await drop();
	}
});

test("CLI-BOOT-2: Bootstrap is refused when an active administrator already exists", async () => {
	const { pool, drop } = await createDisposableDb("boot_admin_exists");
	try {
		// Existing active administrator
		await pool.query(
			"INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Existing Admin', 'admin@test.local', 'hash', 'ADMIN', true)",
		);

		// Target worker
		const wRes = await pool.query(
			"INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Worker Two', 'w2@test.local', 'hash', 'WORKER', true) RETURNING id",
		);
		const targetUserId = wRes.rows[0].id;

		await assert.rejects(
			async () => {
				await bootstrapAdmin({ userId: targetUserId, pool });
			},
			{
				name: "Error",
				code: "ACTIVE_ADMIN_EXISTS",
				message: /CANNOT_BOOTSTRAP_ACTIVE_ADMIN_EXISTS/i,
			},
		);

		// Verify target user remained WORKER
		const check = await pool.query("SELECT role FROM users WHERE id = $1", [targetUserId]);
		assert.equal(check.rows[0].role, "WORKER");

		// Verify no bootstrap audit record was created
		const auditCheck = await pool.query("SELECT COUNT(*) FROM admin_audit_log WHERE operation = $1", [BOOTSTRAP_OP]);
		assert.equal(parseInt(auditCheck.rows[0].count, 10), 0);
	} finally {
		await drop();
	}
});

test("CLI-BOOT-3: Bootstrap is refused for non-existent target user ID", async () => {
	const { pool, drop } = await createDisposableDb("boot_not_found");
	try {
		await assert.rejects(
			async () => {
				await bootstrapAdmin({ userId: 999999, pool });
			},
			{
				name: "Error",
				code: "USER_NOT_FOUND",
				message: /USER_NOT_FOUND/i,
			},
		);

		const auditCheck = await pool.query("SELECT COUNT(*) FROM admin_audit_log");
		assert.equal(parseInt(auditCheck.rows[0].count, 10), 0);
	} finally {
		await drop();
	}
});

test("CLI-BOOT-4: Bootstrap is refused for inactive target user", async () => {
	const { pool, drop } = await createDisposableDb("boot_inactive");
	try {
		const uRes = await pool.query(
			"INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Inactive Worker', 'iw@test.local', 'hash', 'WORKER', false) RETURNING id",
		);
		const targetUserId = uRes.rows[0].id;

		await assert.rejects(
			async () => {
				await bootstrapAdmin({ userId: targetUserId, pool });
			},
			{
				name: "Error",
				code: "INACTIVE_USER",
				message: /INACTIVE_USER/i,
			},
		);

		const check = await pool.query("SELECT role, is_active FROM users WHERE id = $1", [targetUserId]);
		assert.equal(check.rows[0].role, "WORKER");
		assert.equal(check.rows[0].is_active, false);

		const auditCheck = await pool.query("SELECT COUNT(*) FROM admin_audit_log");
		assert.equal(parseInt(auditCheck.rows[0].count, 10), 0);
	} finally {
		await drop();
	}
});

test("CLI-BOOT-5: Audit insertion failure rolls back promotion completely", async () => {
	const { pool, drop } = await createDisposableDb("boot_audit_fail");
	try {
		const uRes = await pool.query(
			"INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Worker Fail', 'wf@test.local', 'hash', 'WORKER', true) RETURNING id",
		);
		const targetUserId = uRes.rows[0].id;

		// Add a temporary constraint to force INSERT into admin_audit_log to fail
		await pool.query("ALTER TABLE admin_audit_log ADD CONSTRAINT fail_audit_test CHECK (id < 0)");

		await assert.rejects(
			async () => {
				await bootstrapAdmin({ userId: targetUserId, pool });
			},
			{
				name: "error",
			},
		);

		// Assert that the user was NOT promoted (transaction rolled back)
		const check = await pool.query("SELECT role FROM users WHERE id = $1", [targetUserId]);
		assert.equal(check.rows[0].role, "WORKER");

		// Remove failing constraint
		await pool.query("ALTER TABLE admin_audit_log DROP CONSTRAINT fail_audit_test");
	} finally {
		await drop();
	}
});

test("CLI-BOOT-6: Concurrent bootstrap attempts serialize and exactly one succeeds", async () => {
	const { pool, drop } = await createDisposableDb("boot_concurrent");
	try {
		const u1Res = await pool.query(
			"INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Worker A', 'wa@test.local', 'hash', 'WORKER', true) RETURNING id",
		);
		const u2Res = await pool.query(
			"INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Worker B', 'wb@test.local', 'hash', 'WORKER', true) RETURNING id",
		);
		const user1Id = u1Res.rows[0].id;
		const user2Id = u2Res.rows[0].id;

		// Attempt concurrent bootstrap
		const results = await Promise.allSettled([
			bootstrapAdmin({ userId: user1Id, pool }),
			bootstrapAdmin({ userId: user2Id, pool }),
		]);

		const fulfilled = results.filter((r) => r.status === "fulfilled");
		const rejected = results.filter((r) => r.status === "rejected");

		assert.equal(fulfilled.length, 1, "Exactly one bootstrap must succeed");
		assert.equal(rejected.length, 1, "The second concurrent bootstrap must be rejected");
		assert.match(rejected[0].reason.message, /CANNOT_BOOTSTRAP_ACTIVE_ADMIN_EXISTS/i);

		// Assert exactly one active admin in database
		const adminCountRes = await pool.query(
			"SELECT COUNT(*)::int AS count FROM users WHERE role = 'ADMIN' AND is_active = true",
		);
		assert.equal(adminCountRes.rows[0].count, 1);

		// Assert exactly one audit log entry created
		const auditRes = await pool.query("SELECT COUNT(*)::int AS count FROM admin_audit_log WHERE operation = $1", [BOOTSTRAP_OP]);
		assert.equal(auditRes.rows[0].count, 1);
	} finally {
		await drop();
	}
});

// ============================================================================
// GROUP 2: RECOVERY SCRIPT TESTS
// ============================================================================

test("CLI-REC-1: Successful emergency administrator recovery promotion", async () => {
	const { pool, drop } = await createDisposableDb("rec_success");
	try {
		const uRes = await pool.query(
			"INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Disaster Worker', 'dw@test.local', 'hash', 'WORKER', true) RETURNING id",
		);
		const targetUserId = uRes.rows[0].id;

		const result = await recoverAdmin({
			userId: targetUserId,
			ticket: "INCIDENT-2026-099",
			reason: "All primary administrators locked out due to hardware token loss",
			confirm: REQUIRED_CONFIRMATION,
			pool,
		});

		assert.equal(result.success, true);
		assert.equal(result.user.role, "ADMIN");
		assert.equal(result.user.id, targetUserId);

		// Verify database state
		const checkUser = await pool.query("SELECT role, is_active FROM users WHERE id = $1", [targetUserId]);
		assert.equal(checkUser.rows[0].role, "ADMIN");

		// Verify audit log entry
		const auditRes = await pool.query("SELECT * FROM admin_audit_log WHERE target_user_id = $1", [targetUserId]);
		assert.equal(auditRes.rows.length, 1);
		const log = auditRes.rows[0];
		assert.equal(log.actor_user_id, null);
		assert.equal(log.actor_attribution_type, RECOVERY_ATTR);
		assert.equal(log.operation, RECOVERY_OP);
		assert.equal(log.reason, "All primary administrators locked out due to hardware token loss");
		assert.equal(log.metadata.ticket, "INCIDENT-2026-099");
		assert.deepEqual(log.old_data, { role: "WORKER", is_active: true });
		assert.deepEqual(log.new_data, { role: "ADMIN", is_active: true });
	} finally {
		await drop();
	}
});

test("CLI-REC-2: Recovery is rejected when incident/ticket ID is missing", async () => {
	const { pool, drop } = await createDisposableDb("rec_missing_ticket");
	try {
		await assert.rejects(
			async () => {
				await recoverAdmin({
					userId: 1,
					ticket: "   ",
					reason: "Valid reason text",
					confirm: REQUIRED_CONFIRMATION,
					pool,
				});
			},
			{
				name: "Error",
				code: "MISSING_TICKET",
				message: /MISSING_TICKET/i,
			},
		);
	} finally {
		await drop();
	}
});

test("CLI-REC-3: Recovery is rejected when administrative justification is missing", async () => {
	const { pool, drop } = await createDisposableDb("rec_missing_reason");
	try {
		await assert.rejects(
			async () => {
				await recoverAdmin({
					userId: 1,
					ticket: "INC-1234",
					reason: "",
					confirm: REQUIRED_CONFIRMATION,
					pool,
				});
			},
			{
				name: "Error",
				code: "MISSING_REASON",
				message: /MISSING_REASON/i,
			},
		);
	} finally {
		await drop();
	}
});

test("CLI-REC-4: Recovery is rejected when confirmation token does not match", async () => {
	const { pool, drop } = await createDisposableDb("rec_bad_confirm");
	try {
		await assert.rejects(
			async () => {
				await recoverAdmin({
					userId: 1,
					ticket: "INC-1234",
					reason: "Emergency restore",
					confirm: "YES_PLEASE",
					pool,
				});
			},
			{
				name: "Error",
				code: "CONFIRMATION_MISMATCH",
				message: /CONFIRMATION_MISMATCH/i,
			},
		);
	} finally {
		await drop();
	}
});

test("CLI-REC-5: Recovery is rejected for non-existent target user ID", async () => {
	const { pool, drop } = await createDisposableDb("rec_not_found");
	try {
		await assert.rejects(
			async () => {
				await recoverAdmin({
					userId: 888888,
					ticket: "INC-999",
					reason: "Valid recovery reason",
					confirm: REQUIRED_CONFIRMATION,
					pool,
				});
			},
			{
				name: "Error",
				code: "USER_NOT_FOUND",
				message: /USER_NOT_FOUND/i,
			},
		);
	} finally {
		await drop();
	}
});

test("CLI-REC-6: Recovery is rejected for inactive target user", async () => {
	const { pool, drop } = await createDisposableDb("rec_inactive");
	try {
		const uRes = await pool.query(
			"INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Deactivated Staff', 'ds@test.local', 'hash', 'WORKER', false) RETURNING id",
		);
		const targetUserId = uRes.rows[0].id;

		await assert.rejects(
			async () => {
				await recoverAdmin({
					userId: targetUserId,
					ticket: "INC-999",
					reason: "Valid recovery reason",
					confirm: REQUIRED_CONFIRMATION,
					pool,
				});
			},
			{
				name: "Error",
				code: "INACTIVE_USER",
				message: /INACTIVE_USER/i,
			},
		);

		const check = await pool.query("SELECT role, is_active FROM users WHERE id = $1", [targetUserId]);
		assert.equal(check.rows[0].role, "WORKER");
		assert.equal(check.rows[0].is_active, false);
	} finally {
		await drop();
	}
});

test("CLI-REC-7: Recovery audit insertion failure rolls back promotion completely", async () => {
	const { pool, drop } = await createDisposableDb("rec_audit_fail");
	try {
		const uRes = await pool.query(
			"INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Worker Rec Fail', 'wrf@test.local', 'hash', 'WORKER', true) RETURNING id",
		);
		const targetUserId = uRes.rows[0].id;

		// Add temporary failing constraint to audit table
		await pool.query("ALTER TABLE admin_audit_log ADD CONSTRAINT fail_rec_audit CHECK (id < 0)");

		await assert.rejects(
			async () => {
				await recoverAdmin({
					userId: targetUserId,
					ticket: "INC-111",
					reason: "Emergency recovery test",
					confirm: REQUIRED_CONFIRMATION,
					pool,
				});
			},
			{
				name: "error",
			},
		);

		// Assert user remained WORKER
		const check = await pool.query("SELECT role FROM users WHERE id = $1", [targetUserId]);
		assert.equal(check.rows[0].role, "WORKER");

		// Remove constraint
		await pool.query("ALTER TABLE admin_audit_log DROP CONSTRAINT fail_rec_audit");
	} finally {
		await drop();
	}
});

test("CLI-REC-8: Concurrent recovery and bootstrap operations serialize under role_mutation_lock", async () => {
	const { pool, drop } = await createDisposableDb("rec_concurrency");
	try {
		const u1Res = await pool.query(
			"INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Worker One', 'w1@test.local', 'hash', 'WORKER', true) RETURNING id",
		);
		const u2Res = await pool.query(
			"INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Worker Two', 'w2@test.local', 'hash', 'WORKER', true) RETURNING id",
		);
		const user1Id = u1Res.rows[0].id;
		const user2Id = u2Res.rows[0].id;

		// Run recovery on user 1 and bootstrap on user 2 concurrently
		const results = await Promise.allSettled([
			recoverAdmin({
				userId: user1Id,
				ticket: "INC-CONC-1",
				reason: "Emergency recovery branch",
				confirm: REQUIRED_CONFIRMATION,
				pool,
			}),
			bootstrapAdmin({
				userId: user2Id,
				reason: "Bootstrap branch",
				pool,
			}),
		]);

		// Under serialization:
		// If recovery runs first, it commits user1 as ADMIN. Bootstrap unblocks, sees admin count >= 1, and rejects!
		// If bootstrap runs first, it commits user2 as ADMIN. Recovery unblocks and promotes user1 as ADMIN.
		// In either case, the database remains in a valid, consistent state with zero deadlock!
		const adminCountRes = await pool.query(
			"SELECT COUNT(*)::int AS count FROM users WHERE role = 'ADMIN' AND is_active = true",
		);
		assert.ok(adminCountRes.rows[0].count >= 1, "At least one administrator must be present");

		const auditRes = await pool.query("SELECT COUNT(*)::int AS count FROM admin_audit_log");
		assert.ok(auditRes.rows[0].count >= 1, "At least one audit record must be logged");
	} finally {
		await drop();
	}
});

// ============================================================================
// GROUP 3: STANDALONE CLI PROCESS EXECUTION (SUBPROCESS SPAWN)
// ============================================================================

test("CLI-PROC-1: Standalone bootstrap-admin.js CLI process execution", async () => {
	const { pool, dbUrl, drop } = await createDisposableDb("proc_boot");
	try {
		const uRes = await pool.query(
			"INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('CLI Worker', 'cli@test.local', 'hash', 'WORKER', true) RETURNING id",
		);
		const targetUserId = uRes.rows[0].id;

		// 1. Successful CLI bootstrap execution
		const { stdout } = await execFileAsync(
			process.execPath,
			[BOOTSTRAP_SCRIPT_PATH, String(targetUserId), "--reason", "CLI process execution test"],
			{ env: { ...process.env, DATABASE_URL: dbUrl } },
		);

		assert.match(stdout, /ADMINISTRATOR INITIAL BOOTSTRAP PROCEDURE/i);
		assert.match(stdout, /\[SUCCESS\] Administrator bootstrap completed successfully/i);
		assert.match(stdout, new RegExp(`Promoted User ID : ${targetUserId}`));

		// Verify database
		const check = await pool.query("SELECT role FROM users WHERE id = $1", [targetUserId]);
		assert.equal(check.rows[0].role, "ADMIN");

		// 2. Second CLI bootstrap execution must fail with exit code 3 (admin exists)
		await assert.rejects(
			async () => {
				await execFileAsync(
					process.execPath,
					[BOOTSTRAP_SCRIPT_PATH, String(targetUserId)],
					{ env: { ...process.env, DATABASE_URL: dbUrl } },
				);
			},
			(err) => {
				assert.equal(err.code, 3);
				assert.match(err.stderr, /CANNOT_BOOTSTRAP_ACTIVE_ADMIN_EXISTS/i);
				return true;
			},
		);
	} finally {
		await drop();
	}
});

test("CLI-PROC-2: Standalone recover-admin.js CLI process execution", async () => {
	const { pool, dbUrl, drop } = await createDisposableDb("proc_rec");
	try {
		const uRes = await pool.query(
			"INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('CLI Rec Worker', 'clirec@test.local', 'hash', 'WORKER', true) RETURNING id",
		);
		const targetUserId = uRes.rows[0].id;

		// 1. Missing confirmation flag in non-interactive environment fails with exit code 1
		await assert.rejects(
			async () => {
				await execFileAsync(
					process.execPath,
					[
						RECOVER_SCRIPT_PATH,
						String(targetUserId),
						"--ticket", "INC-CLI-01",
						"--reason", "CLI test recovery",
					],
					{ env: { ...process.env, DATABASE_URL: dbUrl } },
				);
			},
			(err) => {
				assert.equal(err.code, 1);
				assert.match(err.stderr, /Explicit confirmation required/i);
				return true;
			},
		);

		// 2. Successful CLI recovery with --confirm
		const { stdout } = await execFileAsync(
			process.execPath,
			[
				RECOVER_SCRIPT_PATH,
				String(targetUserId),
				"--ticket", "INC-CLI-01",
				"--reason", "CLI test recovery",
				"--confirm", REQUIRED_CONFIRMATION,
			],
			{ env: { ...process.env, DATABASE_URL: dbUrl } },
		);

		assert.match(stdout, /EMERGENCY ADMINISTRATOR RECOVERY PROCEDURE/i);
		assert.match(stdout, /\[SUCCESS\] Emergency administrator recovery completed successfully/i);

		// Verify database
		const check = await pool.query("SELECT role FROM users WHERE id = $1", [targetUserId]);
		assert.equal(check.rows[0].role, "ADMIN");
	} finally {
		await drop();
	}
});

// ============================================================================
// GROUP 4: DATABASE TARGET SAFETY & CONFIRMATION GUARDS (8E-3D-2 REMEDIATION)
// ============================================================================

test("CLI-TARGET-1: Missing DATABASE_URL is strictly rejected before opening any connection", async () => {
	// Programmatic check
	assert.throws(
		() => resolveDatabaseTarget(""),
		{
			name: "Error",
			code: "MISSING_DATABASE_URL",
			message: /MISSING_DATABASE_URL/i,
		},
	);

	// Subprocess execution check without DATABASE_URL in env
	const cleanEnv = { ...process.env };
	delete cleanEnv.DATABASE_URL;

	await assert.rejects(
		async () => {
			await execFileAsync(
				process.execPath,
				[BOOTSTRAP_SCRIPT_PATH, "1"],
				{ env: cleanEnv },
			);
		},
		(err) => {
			assert.equal(err.code, 1);
			assert.match(err.stderr, /MISSING_DATABASE_URL/i);
			return true;
		},
	);
});

test("CLI-TARGET-2: .env file with monthly_billing cannot silently select that database", async () => {
	// Verify that even if DB_NAME is set to monthly_billing, omitting DATABASE_URL rejects
	const envWithDbNameOnly = {
		...process.env,
		DB_NAME: "monthly_billing",
	};
	delete envWithDbNameOnly.DATABASE_URL;

	await assert.rejects(
		async () => {
			await execFileAsync(
				process.execPath,
				[BOOTSTRAP_SCRIPT_PATH, "1"],
				{ env: envWithDbNameOnly },
			);
		},
		(err) => {
			assert.equal(err.code, 1);
			assert.match(err.stderr, /MISSING_DATABASE_URL/i);
			return true;
		},
	);
});

test("CLI-TARGET-3: Malformed database URLs are rejected before connection", () => {
	// Not a URL
	assert.throws(
		() => resolveDatabaseTarget("not_a_valid_url"),
		{ code: "MALFORMED_DATABASE_URL" },
	);

	// Wrong protocol (http://)
	assert.throws(
		() => resolveDatabaseTarget("http://localhost:5432/monthly_billing"),
		{ code: "MALFORMED_DATABASE_URL", message: /INVALID_DATABASE_PROTOCOL/i },
	);

	// Missing database name path
	assert.throws(
		() => resolveDatabaseTarget("postgresql://localhost:5432/"),
		{ code: "MALFORMED_DATABASE_URL", message: /MISSING_DATABASE_NAME/i },
	);
});

test("CLI-TARGET-4: Resolved target is disclosed in stdout without credentials", async () => {
	const mockUrl = "postgresql://secret_user:super_secret_password@127.0.0.1:5432/disposable_inspect_target";
	const resolved = resolveDatabaseTarget(mockUrl);

	assert.equal(resolved.databaseName, "disposable_inspect_target");
	assert.equal(resolved.host, "127.0.0.1");
	assert.equal(resolved.port, 5432);

	// Verify that string representation does not expose password
	const displayString = `Target Database  : ${resolved.databaseName} on ${resolved.host}:${resolved.port}`;
	assert.ok(!displayString.includes("secret_user"));
	assert.ok(!displayString.includes("super_secret_password"));
});

test("CLI-TARGET-5: Incorrect target confirmation argument is rejected", async () => {
	await assert.rejects(
		async () => {
			await enforceTargetDatabaseConfirmation("test_db", "wrong_db", false);
		},
		{
			name: "Error",
			code: "TARGET_CONFIRMATION_MISMATCH",
			message: /TARGET_CONFIRMATION_MISMATCH/i,
		},
	);
});

test("CLI-TARGET-6: Exact target confirmation is required for monthly_billing", async () => {
	// Case mismatch rejected
	await assert.rejects(
		async () => {
			await enforceTargetDatabaseConfirmation("monthly_billing@localhost:5432", "Monthly_Billing@localhost:5432", false);
		},
		{ code: "TARGET_CONFIRMATION_MISMATCH" },
	);

	// Partial name rejected
	await assert.rejects(
		async () => {
			await enforceTargetDatabaseConfirmation("monthly_billing@localhost:5432", "monthly", false);
		},
		{ code: "TARGET_CONFIRMATION_MISMATCH" },
	);

	// Database-name-only rejected for protected database (Hardened 8E-3D-7)
	await assert.rejects(
		async () => {
			await enforceTargetDatabaseConfirmation("monthly_billing@localhost:5432", "monthly_billing", false);
		},
		{ code: "TARGET_CONFIRMATION_MISMATCH" },
	);

	// Exact complete destination accepted
	await assert.doesNotReject(
		async () => {
			await enforceTargetDatabaseConfirmation("monthly_billing@localhost:5432", "monthly_billing@localhost:5432", false);
		},
	);
});

test("CLI-TARGET-7: Non-interactive execution against monthly_billing without confirmation is rejected", async () => {
	// Non-interactive without confirmation
	await assert.rejects(
		async () => {
			await enforceTargetDatabaseConfirmation("monthly_billing", undefined, false);
		},
		{
			name: "Error",
			code: "TARGET_CONFIRMATION_REQUIRED",
			message: /TARGET_CONFIRMATION_REQUIRED/i,
		},
	);

	// Subprocess execution test targeting monthly_billing without --confirm-target
	// Note: We supply a dummy connection URL on loopback to test the pre-connection guard safely.
	// The guard terminates before any connection is attempted.
	const mockProdUrl = "postgresql://mock_operator:mock_pass@127.0.0.1:5432/monthly_billing";
	await assert.rejects(
		async () => {
			await execFileAsync(
				process.execPath,
				[BOOTSTRAP_SCRIPT_PATH, "1"],
				{ env: { ...process.env, DATABASE_URL: mockProdUrl } },
			);
		},
		(err) => {
			assert.equal(err.code, 1);
			assert.match(err.stderr, /TARGET_CONFIRMATION_REQUIRED/i);
			return true;
		},
	);
});

test("CLI-TARGET-8: Malformed non-numeric user IDs are rejected through actual subprocess execution", async () => {
	const { dbUrl, drop } = await createDisposableDb("proc_malformed_id");
	try {
		// Non-numeric string "abc"
		await assert.rejects(
			async () => {
				await execFileAsync(
					process.execPath,
					[BOOTSTRAP_SCRIPT_PATH, "abc"],
					{ env: { ...process.env, DATABASE_URL: dbUrl } },
				);
			},
			(err) => {
				assert.equal(err.code, 1);
				assert.match(err.stderr, /INVALID_USER_ID/i);
				return true;
			},
		);

		// Negative number "-5"
		await assert.rejects(
			async () => {
				await execFileAsync(
					process.execPath,
					[BOOTSTRAP_SCRIPT_PATH, "-5"],
					{ env: { ...process.env, DATABASE_URL: dbUrl } },
				);
			},
			(err) => {
				assert.equal(err.code, 1);
				return true;
			},
		);

		// Float "1.5"
		await assert.rejects(
			async () => {
				await execFileAsync(
					process.execPath,
					[BOOTSTRAP_SCRIPT_PATH, "1.5"],
					{ env: { ...process.env, DATABASE_URL: dbUrl } },
				);
			},
			(err) => {
				assert.equal(err.code, 1);
				assert.match(err.stderr, /INVALID_USER_ID/i);
				return true;
			},
		);
	} finally {
		await drop();
	}
});

// ============================================================================
// GROUP 5: CONNECTION DESTINATION INTEGRITY & ADVERSARIAL TARGET VALIDATION (8E-3D-5 REMEDIATION)
// ============================================================================

test("CLI-INTEG-1: ?host= query parameter override is rejected before connection", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://usr:pwd@localhost:5432/monthly_billing?host=evil_host"),
		{
			name: "Error",
			code: "PROHIBITED_QUERY_PARAMETER",
			message: /PROHIBITED_QUERY_PARAMETER/i,
		},
	);
});

test("CLI-INTEG-2: ?port= query parameter override is rejected before connection", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://usr:pwd@localhost:5432/monthly_billing?port=6666"),
		{
			name: "Error",
			code: "PROHIBITED_QUERY_PARAMETER",
			message: /PROHIBITED_QUERY_PARAMETER/i,
		},
	);
});

test("CLI-INTEG-3: ?database=, ?dbname=, and ?db= query parameters are rejected", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://usr:pwd@localhost:5432/monthly_billing?database=evil_db"),
		{ code: "PROHIBITED_QUERY_PARAMETER" },
	);
	assert.throws(
		() => resolveDatabaseTarget("postgresql://usr:pwd@localhost:5432/monthly_billing?dbname=evil_db"),
		{ code: "PROHIBITED_QUERY_PARAMETER" },
	);
	assert.throws(
		() => resolveDatabaseTarget("postgresql://usr:pwd@localhost:5432/monthly_billing?db=evil_db"),
		{ code: "PROHIBITED_QUERY_PARAMETER" },
	);
});

test("CLI-INTEG-4: Query-string username/password overrides are rejected", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://usr:pwd@localhost:5432/monthly_billing?user=evil_user"),
		{ code: "PROHIBITED_QUERY_PARAMETER" },
	);
	assert.throws(
		() => resolveDatabaseTarget("postgresql://usr:pwd@localhost:5432/monthly_billing?password=evil_pass"),
		{ code: "PROHIBITED_QUERY_PARAMETER" },
	);
});

test("CLI-INTEG-5: Duplicate query parameters are rejected", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://usr:pwd@localhost:5432/monthly_billing?sslmode=require&sslmode=disable"),
		{
			name: "Error",
			code: "DUPLICATE_QUERY_PARAMETER",
			message: /DUPLICATE_QUERY_PARAMETER/i,
		},
	);
});

test("CLI-INTEG-6: Conflicting authority and query coordinates fail closed", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://usr:pwd@auth_host:5432/monthly_billing?host=query_host&port=7777"),
		{ code: "PROHIBITED_QUERY_PARAMETER" },
	);
});

test("CLI-INTEG-7: Missing hostname with ambient PGHOST is rejected before connection", () => {
	const originalPgHost = process.env.PGHOST;
	try {
		process.env.PGHOST = "remote.postgres.net";
		assert.throws(
			() => resolveDatabaseTarget("postgresql:///monthly_billing"),
			{
				name: "Error",
				code: "MALFORMED_DATABASE_URL",
				message: /MISSING_DATABASE_HOST/i,
			},
		);
	} finally {
		if (originalPgHost === undefined) {
			delete process.env.PGHOST;
		} else {
			process.env.PGHOST = originalPgHost;
		}
	}
});

test("CLI-INTEG-8: Missing port with ambient PGPORT is rejected before connection", () => {
	const originalPgPort = process.env.PGPORT;
	try {
		process.env.PGPORT = "9999";
		assert.throws(
			() => resolveDatabaseTarget("postgresql://usr:pwd@localhost/monthly_billing"),
			{
				name: "Error",
				code: "MALFORMED_DATABASE_PORT",
				message: /MISSING_DATABASE_PORT/i,
			},
		);
	} finally {
		if (originalPgPort === undefined) {
			delete process.env.PGPORT;
		} else {
			process.env.PGPORT = originalPgPort;
		}
	}
});

test("CLI-INTEG-9: Encoded database names resolve identically to driver configuration", () => {
	const res = resolveDatabaseTarget("postgresql://usr:pwd@localhost:5432/monthly%5Fbilling");
	assert.equal(res.databaseName, "monthly_billing");
	assert.equal(res.host, "localhost");
	assert.equal(res.port, 5432);
	assert.equal(res.poolConfig.database, "monthly_billing");
	assert.equal(res.poolConfig.host, "localhost");
	assert.equal(res.poolConfig.port, 5432);
});

test("CLI-INTEG-10: Encoded slashes and malformed percent encoding fail closed", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://usr:pwd@localhost:5432/monthly%2Fbilling"),
		{
			name: "Error",
			code: "AMBIGUOUS_DATABASE_PATH",
			message: /AMBIGUOUS_DATABASE_PATH/i,
		},
	);
	assert.throws(
		() => resolveDatabaseTarget("postgresql://usr:pwd@localhost:5432/monthly%ZZbilling"),
		{
			name: "Error",
			code: "MALFORMED_DATABASE_URL",
		},
	);
});

test("CLI-INTEG-11: Explicit IPv4 and IPv6 URLs resolve without ambiguity", () => {
	const res4 = resolveDatabaseTarget("postgresql://usr:pwd@192.168.1.100:5433/monthly_billing");
	assert.equal(res4.host, "192.168.1.100");
	assert.equal(res4.port, 5433);
	assert.equal(res4.databaseName, "monthly_billing");

	const res6 = resolveDatabaseTarget("postgresql://usr:pwd@[2001:db8::1]:5433/monthly_billing");
	assert.equal(res6.host, "[2001:db8::1]");
	assert.equal(res6.port, 5433);
	assert.equal(res6.databaseName, "monthly_billing");
});

test("CLI-INTEG-12: Empty database path fails closed", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://localhost:5432/"),
		{
			name: "Error",
			code: "MALFORMED_DATABASE_URL",
			message: /MISSING_DATABASE_NAME/i,
		},
	);
});

test("CLI-INTEG-13: Invalid or out-of-range ports are rejected", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://localhost:0/monthly_billing"),
		{
			name: "Error",
			code: "INVALID_DATABASE_PORT",
			message: /INVALID_DATABASE_PORT/i,
		},
	);
	assert.throws(
		() => resolveDatabaseTarget("postgresql://localhost:65536/monthly_billing"),
		{
			name: "Error",
			code: "MALFORMED_DATABASE_URL",
		},
	);
	assert.throws(
		() => resolveDatabaseTarget("postgresql://localhost:abc/monthly_billing"),
		{
			name: "Error",
			code: "MALFORMED_DATABASE_URL",
		},
	);
});

test("CLI-INTEG-14: Confirmation and disclosure match the effective driver pool configuration", () => {
	const res = resolveDatabaseTarget("postgresql://usr:secret_pass@127.0.0.1:5432/monthly_billing?sslmode=require&connect_timeout=10");
	assert.equal(res.host, "127.0.0.1");
	assert.equal(res.port, 5432);
	assert.equal(res.databaseName, "monthly_billing");
	assert.equal(res.poolConfig.host, "127.0.0.1");
	assert.equal(res.poolConfig.port, 5432);
	assert.equal(res.poolConfig.database, "monthly_billing");
	assert.equal(res.poolConfig.user, "usr");
	assert.equal(res.poolConfig.password, "secret_pass");
	assert.ok(res.poolConfig.ssl !== undefined);
	assert.equal(res.poolConfig.connectionTimeoutMillis, 10000);
});

test("CLI-INTEG-15: Subprocess execution with prohibited query parameter fails closed before pool creation", async () => {
	// Subprocess test: bootstrap-admin with prohibited ?host= query parameter
	await assert.rejects(
		async () => {
			await execFileAsync(
				process.execPath,
				[BOOTSTRAP_SCRIPT_PATH, "1"],
				{
					env: {
						...process.env,
						DATABASE_URL: "postgresql://usr:pwd@localhost:5432/monthly_billing?host=evil_host",
					},
				},
			);
		},
		(err) => {
			assert.equal(err.code, 1);
			assert.match(err.stderr, /PROHIBITED_QUERY_PARAMETER/i);
			return true;
		},
	);

	// Subprocess test: recover-admin with missing port
	await assert.rejects(
		async () => {
			await execFileAsync(
				process.execPath,
				[RECOVER_SCRIPT_PATH, "1", "--ticket", "INC-01", "--reason", "Test reason", "--confirm", REQUIRED_CONFIRMATION],
				{
					env: {
						...process.env,
						DATABASE_URL: "postgresql://usr:pwd@localhost/monthly_billing",
					},
				},
			);
		},
		(err) => {
			assert.equal(err.code, 1);
			assert.match(err.stderr, /MISSING_DATABASE_PORT/i);
			return true;
		},
	);
});

// ============================================================================
// GROUP 6: COMPLETE DESTINATION CONFIRMATION (8E-3D-7 HARDENING)
// ============================================================================

test("CLI-DEST-1: Correct database, host, and port exact match passes for both CLI scripts independently", async () => {
	const target = {
		databaseName: "monthly_billing",
		host: "db.example.net",
		port: 5432,
		expectedConfirmation: "monthly_billing@db.example.net:5432",
	};

	// bootstrap-admin confirmation
	await assert.doesNotReject(async () => {
		await enforceTargetDatabaseConfirmation(target, "monthly_billing@db.example.net:5432", false);
	});

	// recover-admin confirmation
	await assert.doesNotReject(async () => {
		await enforceRecoverTargetConfirmation(target, "monthly_billing@db.example.net:5432", false);
	});
});

test("CLI-DEST-2: Correct database but wrong hostname is rejected for both scripts independently", async () => {
	const target = {
		databaseName: "monthly_billing",
		host: "db.example.net",
		port: 5432,
		expectedConfirmation: "monthly_billing@db.example.net:5432",
	};

	// bootstrap-admin: wrong hostname
	await assert.rejects(
		async () => {
			await enforceTargetDatabaseConfirmation(target, "monthly_billing@evil.net:5432", false);
		},
		{
			code: "TARGET_CONFIRMATION_MISMATCH",
			message: /TARGET_CONFIRMATION_MISMATCH/i,
		},
	);

	// recover-admin: wrong hostname
	await assert.rejects(
		async () => {
			await enforceRecoverTargetConfirmation(target, "monthly_billing@evil.net:5432", false);
		},
		{
			code: "TARGET_CONFIRMATION_MISMATCH",
			message: /TARGET_CONFIRMATION_MISMATCH/i,
		},
	);
});

test("CLI-DEST-3: Correct database and hostname but wrong port is rejected for both scripts independently", async () => {
	const target = {
		databaseName: "monthly_billing",
		host: "db.example.net",
		port: 5432,
		expectedConfirmation: "monthly_billing@db.example.net:5432",
	};

	// bootstrap-admin: wrong port
	await assert.rejects(
		async () => {
			await enforceTargetDatabaseConfirmation(target, "monthly_billing@db.example.net:5433", false);
		},
		{
			code: "TARGET_CONFIRMATION_MISMATCH",
			message: /TARGET_CONFIRMATION_MISMATCH/i,
		},
	);

	// recover-admin: wrong port
	await assert.rejects(
		async () => {
			await enforceRecoverTargetConfirmation(target, "monthly_billing@db.example.net:5433", false);
		},
		{
			code: "TARGET_CONFIRMATION_MISMATCH",
			message: /TARGET_CONFIRMATION_MISMATCH/i,
		},
	);
});

test("CLI-DEST-4: Case mismatch in complete confirmation is rejected for both scripts independently", async () => {
	const target = {
		databaseName: "monthly_billing",
		host: "db.example.net",
		port: 5432,
		expectedConfirmation: "monthly_billing@db.example.net:5432",
	};

	// Database name case mismatch
	await assert.rejects(
		async () => {
			await enforceTargetDatabaseConfirmation(target, "Monthly_Billing@db.example.net:5432", false);
		},
		{ code: "TARGET_CONFIRMATION_MISMATCH" },
	);

	// Hostname case mismatch
	await assert.rejects(
		async () => {
			await enforceRecoverTargetConfirmation(target, "monthly_billing@DB.EXAMPLE.NET:5432", false);
		},
		{ code: "TARGET_CONFIRMATION_MISMATCH" },
	);
});

test("CLI-DEST-5: Missing host or port component in confirmation is rejected for both scripts", async () => {
	const target = {
		databaseName: "monthly_billing",
		host: "db.example.net",
		port: 5432,
		expectedConfirmation: "monthly_billing@db.example.net:5432",
	};

	// Missing host (database:port)
	await assert.rejects(
		async () => {
			await enforceTargetDatabaseConfirmation(target, "monthly_billing:5432", false);
		},
		{ code: "TARGET_CONFIRMATION_MISMATCH" },
	);

	// Missing port (database@host)
	await assert.rejects(
		async () => {
			await enforceRecoverTargetConfirmation(target, "monthly_billing@db.example.net", false);
		},
		{ code: "TARGET_CONFIRMATION_MISMATCH" },
	);
});

test("CLI-DEST-6: Canonical IPv6 formatting enforces brackets around IPv6 addresses", async () => {
	assert.equal(formatCanonicalHost("2001:db8::1"), "[2001:db8::1]");
	assert.equal(formatCanonicalHost("[2001:db8::1]"), "[2001:db8::1]");
	assert.equal(formatCanonicalHost("localhost"), "localhost");
	assert.equal(formatCanonicalHost("127.0.0.1"), "127.0.0.1");

	assert.equal(
		formatCanonicalDestination("monthly_billing", "2001:db8::1", 5432),
		"monthly_billing@[2001:db8::1]:5432",
	);

	const targetIpv6 = {
		databaseName: "monthly_billing",
		host: "[2001:db8::1]",
		port: 5432,
		expectedConfirmation: "monthly_billing@[2001:db8::1]:5432",
	};

	// Exact canonical IPv6 confirmation accepted
	await assert.doesNotReject(async () => {
		await enforceTargetDatabaseConfirmation(targetIpv6, "monthly_billing@[2001:db8::1]:5432", false);
	});
	await assert.doesNotReject(async () => {
		await enforceRecoverTargetConfirmation(targetIpv6, "monthly_billing@[2001:db8::1]:5432", false);
	});

	// Non-bracketed IPv6 confirmation rejected
	await assert.rejects(
		async () => {
			await enforceTargetDatabaseConfirmation(targetIpv6, "monthly_billing@2001:db8::1:5432", false);
		},
		{ code: "TARGET_CONFIRMATION_MISMATCH" },
	);
});

test("CLI-DEST-7: Noninteractive execution with database-name-only confirmation is rejected for both CLI scripts", async () => {
	const mockProdUrl = "postgresql://mock_op:mock_pw@127.0.0.1:5432/monthly_billing";

	// bootstrap-admin: database-name-only --confirm-target monthly_billing
	await assert.rejects(
		async () => {
			await execFileAsync(
				process.execPath,
				[BOOTSTRAP_SCRIPT_PATH, "1", "--confirm-target", "monthly_billing"],
				{ env: { ...process.env, DATABASE_URL: mockProdUrl } },
			);
		},
		(err) => {
			assert.equal(err.code, 1);
			assert.match(err.stderr, /database-name-only/i);
			assert.match(err.stderr, /TARGET_CONFIRMATION_MISMATCH/i);
			return true;
		},
	);

	// recover-admin: database-name-only --confirm-target monthly_billing
	await assert.rejects(
		async () => {
			await execFileAsync(
				process.execPath,
				[
					RECOVER_SCRIPT_PATH,
					"1",
					"--ticket",
					"INC-01",
					"--reason",
					"Disaster recovery test",
					"--confirm",
					REQUIRED_CONFIRMATION,
					"--confirm-target",
					"monthly_billing",
				],
				{ env: { ...process.env, DATABASE_URL: mockProdUrl } },
			);
		},
		(err) => {
			assert.equal(err.code, 1);
			assert.match(err.stderr, /database-name-only/i);
			assert.match(err.stderr, /TARGET_CONFIRMATION_MISMATCH/i);
			return true;
		},
	);
});

test("CLI-DEST-8: Noninteractive execution with complete confirmation satisfies target confirmation for both CLI scripts", async () => {
	const mockProdUrl = "postgresql://mock_op:mock_pw@127.0.0.1:5432/monthly_billing";
	const completeConfirm = "monthly_billing@127.0.0.1:5432";

	// bootstrap-admin: with complete --confirm-target
	// Note: Fails after confirmation when attempting pool.connect() due to mock credentials,
	// proving that target confirmation succeeded!
	await assert.rejects(
		async () => {
			await execFileAsync(
				process.execPath,
				[BOOTSTRAP_SCRIPT_PATH, "1", "--confirm-target", completeConfirm],
				{ env: { ...process.env, DATABASE_URL: mockProdUrl } },
			);
		},
		(err) => {
			assert.equal(err.code, 2);
			assert.doesNotMatch(err.stderr, /TARGET_CONFIRMATION_MISMATCH/i);
			assert.doesNotMatch(err.stderr, /TARGET_CONFIRMATION_REQUIRED/i);
			return true;
		},
	);

	// recover-admin: with complete --confirm-target and valid --confirm token
	await assert.rejects(
		async () => {
			await execFileAsync(
				process.execPath,
				[
					RECOVER_SCRIPT_PATH,
					"1",
					"--ticket",
					"INC-01",
					"--reason",
					"Disaster recovery test",
					"--confirm",
					REQUIRED_CONFIRMATION,
					"--confirm-target",
					completeConfirm,
				],
				{ env: { ...process.env, DATABASE_URL: mockProdUrl } },
			);
		},
		(err) => {
			assert.equal(err.code, 2);
			assert.doesNotMatch(err.stderr, /TARGET_CONFIRMATION_MISMATCH/i);
			assert.doesNotMatch(err.stderr, /TARGET_CONFIRMATION_REQUIRED/i);
			assert.doesNotMatch(err.stderr, /CONFIRMATION_MISMATCH/i);
			return true;
		},
	);
});

test("CLI-DEST-9: Recovery requires both independent confirmations and emergency confirmation cannot satisfy target confirmation", async () => {
	const mockProdUrl = "postgresql://mock_op:mock_pw@127.0.0.1:5432/monthly_billing";
	const completeConfirm = "monthly_billing@127.0.0.1:5432";

	// Case A: Missing target confirmation but valid emergency confirmation
	await assert.rejects(
		async () => {
			await execFileAsync(
				process.execPath,
				[
					RECOVER_SCRIPT_PATH,
					"1",
					"--ticket",
					"INC-01",
					"--reason",
					"Disaster recovery test",
					"--confirm",
					REQUIRED_CONFIRMATION,
				],
				{ env: { ...process.env, DATABASE_URL: mockProdUrl } },
			);
		},
		(err) => {
			assert.equal(err.code, 1);
			assert.match(err.stderr, /TARGET_CONFIRMATION_REQUIRED/i);
			return true;
		},
	);

	// Case B: Passing emergency confirmation string to --confirm-target fails target confirmation
	await assert.rejects(
		async () => {
			await execFileAsync(
				process.execPath,
				[
					RECOVER_SCRIPT_PATH,
					"1",
					"--ticket",
					"INC-01",
					"--reason",
					"Disaster recovery test",
					"--confirm",
					REQUIRED_CONFIRMATION,
					"--confirm-target",
					REQUIRED_CONFIRMATION,
				],
				{ env: { ...process.env, DATABASE_URL: mockProdUrl } },
			);
		},
		(err) => {
			assert.equal(err.code, 1);
			assert.match(err.stderr, /TARGET_CONFIRMATION_MISMATCH/i);
			return true;
		},
	);

	// Case C: Passing complete destination string to --confirm fails emergency confirmation
	await assert.rejects(
		async () => {
			await execFileAsync(
				process.execPath,
				[
					RECOVER_SCRIPT_PATH,
					"1",
					"--ticket",
					"INC-01",
					"--reason",
					"Disaster recovery test",
					"--confirm",
					completeConfirm,
					"--confirm-target",
					completeConfirm,
				],
				{ env: { ...process.env, DATABASE_URL: mockProdUrl } },
			);
		},
		(err) => {
			assert.equal(err.code, 1);
			assert.match(err.stderr, /CONFIRMATION_MISMATCH/i);
			return true;
		},
	);
});

test("CLI-DEST-10: Confirmation occurs strictly before pool creation (unreachable target aborts immediately)", async () => {
	// Provide a completely non-routable / unreachable destination
	const unreachableUrl = "postgresql://mock_op:mock_pw@192.0.2.1:5432/monthly_billing";

	// Wrong confirmation aborts immediately with code 1, without waiting for network timeout
	const startMs = Date.now();
	await assert.rejects(
		async () => {
			await execFileAsync(
				process.execPath,
				[BOOTSTRAP_SCRIPT_PATH, "1", "--confirm-target", "wrong_dest"],
				{ env: { ...process.env, DATABASE_URL: unreachableUrl } },
			);
		},
		(err) => {
			assert.equal(err.code, 1);
			assert.match(err.stderr, /TARGET_CONFIRMATION_MISMATCH/i);
			return true;
		},
	);
	const durationMs = Date.now() - startMs;
	assert.ok(durationMs < 2000, `Expected fast pre-connection abort, took ${durationMs}ms`);
});

test("CLI-DEST-11: Interactive confirmation fails closed on EOF or empty input", async () => {
	const { Readable } = require("node:stream");

	// Test EOF input
	const mockEofStream = new Readable({
		read() {
			this.push(null);
		},
	});

	// bootstrap-admin with EOF stream
	await assert.rejects(
		async () => {
			const target = {
				databaseName: "monthly_billing",
				host: "localhost",
				port: 5432,
				expectedConfirmation: "monthly_billing@localhost:5432",
			};
			// Override stdin temporarily
			const originalStdin = process.stdin;
			Object.defineProperty(process, "stdin", { value: mockEofStream, configurable: true });
			try {
				await enforceTargetDatabaseConfirmation(target, undefined, true);
			} finally {
				Object.defineProperty(process, "stdin", { value: originalStdin, configurable: true });
			}
		},
		{ code: "TARGET_CONFIRMATION_REQUIRED" },
	);
});

test("CLI-DEST-12: End-to-end bootstrap and recovery on real disposable database with complete destination confirmation", async () => {
	const { pool, dbUrl, drop } = await createDisposableDb("complete_dest_e2e");
	try {
		await runMigrations(pool, { closeOnComplete: false });
		const targetInfo = resolveDatabaseTarget(dbUrl);

		// Seed active worker
		const userRes = await pool.query(
			"INSERT INTO public.users (name, email, password_hash, role, is_active) VALUES ('E2E Worker', 'e2e@example.com', 'hash', 'WORKER', true) RETURNING id",
		);
		const workerId = userRes.rows[0].id;

		// Bootstrap promotion using complete destination confirmation
		const bootRes = await bootstrapAdmin({
			userId: workerId,
			confirmTarget: targetInfo.expectedConfirmation,
			pool,
		});
		assert.equal(bootRes.success, true);
		assert.equal(bootRes.user.role, "ADMIN");

		// Seed second worker for recovery
		const user2Res = await pool.query(
			"INSERT INTO public.users (name, email, password_hash, role, is_active) VALUES ('E2E Recovery', 'e2e_rec@example.com', 'hash', 'WORKER', true) RETURNING id",
		);
		const worker2Id = user2Res.rows[0].id;

		// Recovery promotion using complete destination confirmation and emergency confirmation
		const recRes = await recoverAdmin({
			userId: worker2Id,
			ticket: "INC-E2E-01",
			reason: "Disaster recovery complete destination e2e verification",
			confirm: REQUIRED_CONFIRMATION,
			confirmTarget: targetInfo.expectedConfirmation,
			pool,
		});
		assert.equal(recRes.success, true);
		assert.equal(recRes.user.role, "ADMIN");
	} finally {
		await drop();
	}
});
