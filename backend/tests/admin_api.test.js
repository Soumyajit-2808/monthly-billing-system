const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const express = require("express");
const { Client, Pool } = require("pg");
const jwt = require("jsonwebtoken");

require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const { runMigrations } = require("../src/migrate");
const { createAdminRouter } = require("../src/routes/admin.routes");

const DB_HOST = process.env.DB_HOST || "localhost";
const DB_PORT = parseInt(process.env.DB_PORT || "5432", 10);
const DB_USER = process.env.DB_USER || "postgres";
const DB_PASSWORD = process.env.DB_PASSWORD;
const JWT_SECRET = process.env.JWT_SECRET || "default_test_jwt_secret_xyz123";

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
 * Creates an isolated disposable database for an administrative API test scenario.
 */
async function createDisposableDb(scenarioTag) {
	testCounter++;
	const dbName = `disposable_m8e3c_${scenarioTag.toLowerCase()}_${Date.now()}_${testCounter}`;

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

	// Setup Express test app wired to this disposable pool
	const app = express();
	app.use(express.json());
	const adminRouter = createAdminRouter(pool);
	app.use("/api/admin", adminRouter);

	let server;
	let baseUrl;
	await new Promise((resolve) => {
		server = app.listen(0, () => {
			baseUrl = `http://127.0.0.1:${server.address().port}`;
			resolve();
		});
	});

	const drop = async () => {
		if (server) {
			await new Promise((resolve) => server.close(resolve));
		}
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

	return { dbName, pool, baseUrl, drop };
}

function makeToken(userId, email = "user@test.local") {
	return jwt.sign({ userId, email }, JWT_SECRET, { expiresIn: "1h" });
}

// ============================================================================
// GROUP 1: AUTHENTICATION AND AUTHORIZATION MIDDLEWARE
// ============================================================================

test("ADMIN-1: Missing Authorization header is rejected with 401", async () => {
	const { baseUrl, drop } = await createDisposableDb("auth_missing");
	try {
		const res = await fetch(`${baseUrl}/api/admin/users/1/role`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ role: "ADMIN", reason: "Promotion test" }),
		});
		assert.equal(res.status, 401);
		const body = await res.json();
		assert.equal(body.status, "error");
		assert.match(body.message, /authentication required/i);
	} finally {
		await drop();
	}
});

test("ADMIN-2: Invalid JWT token is rejected with 401", async () => {
	const { baseUrl, drop } = await createDisposableDb("auth_invalid");
	try {
		const res = await fetch(`${baseUrl}/api/admin/users/1/role`, {
			method: "PATCH",
			headers: {
				"Content-Type": "application/json",
				Authorization: "Bearer invalid.jwt.token",
			},
			body: JSON.stringify({ role: "ADMIN", reason: "Promotion test" }),
		});
		assert.equal(res.status, 401);
		const body = await res.json();
		assert.equal(body.status, "error");
		assert.match(body.message, /invalid or expired token/i);
	} finally {
		await drop();
	}
});

test("ADMIN-3: Non-admin worker user is rejected with 403 Forbidden", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("auth_worker");
	try {
		// Worker user (role = WORKER by default)
		const uRes = await pool.query(
			"INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Worker One', 'w1@test.local', 'h', 'WORKER', true) RETURNING id",
		);
		const workerId = uRes.rows[0].id;
		const token = makeToken(workerId);

		const res = await fetch(`${baseUrl}/api/admin/users/${workerId}/role`, {
			method: "PATCH",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ role: "ADMIN", reason: "Unauthorized self-promotion attempt" }),
		});
		assert.equal(res.status, 403);
		const body = await res.json();
		assert.equal(body.status, "error");
		assert.match(body.message, /administrative privileges required/i);
	} finally {
		await drop();
	}
});

test("ADMIN-4: Inactive administrator is rejected with 403 Forbidden", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("auth_inactive");
	try {
		const uRes = await pool.query(
			"INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Deactivated Admin', 'da@test.local', 'h', 'ADMIN', false) RETURNING id",
		);
		const adminId = uRes.rows[0].id;
		const token = makeToken(adminId);

		const res = await fetch(`${baseUrl}/api/admin/users/${adminId}/status`, {
			method: "PATCH",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ is_active: true, reason: "Self-reactivation attempt" }),
		});
		assert.equal(res.status, 403);
		const body = await res.json();
		assert.equal(body.status, "error");
		assert.match(body.message, /account is inactive/i);
	} finally {
		await drop();
	}
});

test("ADMIN-5: Stale JWT after database demotion is immediately rejected with 403", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("auth_stale_jwt");
	try {
		const uRes = await pool.query(
			"INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Admin To Demote', 'stale@test.local', 'h', 'ADMIN', true) RETURNING id",
		);
		const userId = uRes.rows[0].id;
		const token = makeToken(userId);

		// Demote user in database directly
		await pool.query("UPDATE users SET role = 'WORKER' WHERE id = $1", [userId]);

		// Attempt admin action with the token minted when user was an admin
		const res = await fetch(`${baseUrl}/api/admin/users/${userId}/role`, {
			method: "PATCH",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ role: "ADMIN", reason: "Using stale admin token" }),
		});
		assert.equal(res.status, 403);
		const body = await res.json();
		assert.equal(body.status, "error");
		assert.match(body.message, /administrative privileges required/i);
	} finally {
		await drop();
	}
});

// ============================================================================
// GROUP 2: ROLE GOVERNANCE & SOLE ACTIVE ADMIN INVARIANT
// ============================================================================

test("ADMIN-6: Missing or empty reason in role update is rejected with 400", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("role_reason");
	try {
		const aRes = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'a@test.local', 'h', 'ADMIN') RETURNING id");
		const adminId = aRes.rows[0].id;
		const token = makeToken(adminId);

		const res = await fetch(`${baseUrl}/api/admin/users/${adminId}/role`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
			body: JSON.stringify({ role: "ADMIN", reason: "   " }),
		});
		assert.equal(res.status, 400);
		const body = await res.json();
		assert.equal(body.status, "error");
		assert.match(body.message, /administrative reason is required/i);
	} finally {
		await drop();
	}
});

test("ADMIN-7: Unsupported role values are strictly rejected with 400", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("role_invalid");
	try {
		const aRes = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'a@test.local', 'h', 'ADMIN') RETURNING id");
		const adminId = aRes.rows[0].id;
		const token = makeToken(adminId);

		for (const badRole of ["SUPERVISOR", "MANAGER", "ROOT", ""]) {
			const res = await fetch(`${baseUrl}/api/admin/users/${adminId}/role`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
				body: JSON.stringify({ role: badRole, reason: "Attempting invalid role" }),
			});
			assert.equal(res.status, 400);
			const body = await res.json();
			assert.equal(body.status, "error");
			assert.match(body.message, /invalid role/i);
		}
	} finally {
		await drop();
	}
});

test("ADMIN-8: Role promotion audits ADMIN_ROLE_PROMOTION with old and new values", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("role_promote");
	try {
		const aRes = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Actor Admin', 'a@test.local', 'h', 'ADMIN') RETURNING id");
		const adminId = aRes.rows[0].id;
		const token = makeToken(adminId);

		const wRes = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Target Worker', 'w@test.local', 'h', 'WORKER') RETURNING id");
		const workerId = wRes.rows[0].id;

		const res = await fetch(`${baseUrl}/api/admin/users/${workerId}/role`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
			body: JSON.stringify({ role: "ADMIN", reason: "Promoted to co-administrator for Centre 236" }),
		});
		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.status, "ok");
		assert.equal(body.user.role, "ADMIN");

		// Verify database state
		const dbUser = await pool.query("SELECT role FROM users WHERE id = $1", [workerId]);
		assert.equal(dbUser.rows[0].role, "ADMIN");

		// Verify audit log row
		const auditRes = await pool.query("SELECT * FROM admin_audit_log WHERE target_user_id = $1", [workerId]);
		assert.equal(auditRes.rows.length, 1);
		const log = auditRes.rows[0];
		assert.equal(log.actor_user_id, adminId);
		assert.equal(log.actor_attribution_type, "APPLICATION");
		assert.equal(log.operation, "ADMIN_ROLE_PROMOTION");
		assert.deepEqual(log.old_data, { role: "WORKER", is_active: true });
		assert.deepEqual(log.new_data, { role: "ADMIN", is_active: true });
		assert.equal(log.reason, "Promoted to co-administrator for Centre 236");
	} finally {
		await drop();
	}
});

test("ADMIN-9: Attempt to demote sole active administrator is rejected with 409", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("sole_admin_demote");
	try {
		// Only 1 admin in the entire system
		const aRes = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Sole Admin', 'sole@test.local', 'h', 'ADMIN') RETURNING id");
		const soleAdminId = aRes.rows[0].id;
		const token = makeToken(soleAdminId);

		const res = await fetch(`${baseUrl}/api/admin/users/${soleAdminId}/role`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
			body: JSON.stringify({ role: "WORKER", reason: "Attempting to demote sole active administrator" }),
		});
		assert.equal(res.status, 409);
		const body = await res.json();
		assert.equal(body.status, "error");
		assert.match(body.message, /CANNOT_REMOVE_LAST_ACTIVE_ADMIN/i);

		// Assert user remains ADMIN
		const check = await pool.query("SELECT role FROM users WHERE id = $1", [soleAdminId]);
		assert.equal(check.rows[0].role, "ADMIN");

		// Assert zero audit log records were committed
		const auditCheck = await pool.query("SELECT COUNT(*) FROM admin_audit_log");
		assert.equal(parseInt(auditCheck.rows[0].count, 10), 0);
	} finally {
		await drop();
	}
});

test("ADMIN-10: Self-demotion succeeds when another active admin exists", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("self_demote_ok");
	try {
		const a1 = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin 1', 'a1@test.local', 'h', 'ADMIN') RETURNING id");
		const a2 = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin 2', 'a2@test.local', 'h', 'ADMIN') RETURNING id");
		const admin1Id = a1.rows[0].id;
		const token1 = makeToken(admin1Id);

		const res = await fetch(`${baseUrl}/api/admin/users/${admin1Id}/role`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${token1}` },
			body: JSON.stringify({ role: "WORKER", reason: "Voluntary self-demotion, Admin 2 remains active" }),
		});
		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.status, "ok");
		assert.equal(body.user.role, "WORKER");

		const check = await pool.query("SELECT role FROM users WHERE id = $1", [admin1Id]);
		assert.equal(check.rows[0].role, "WORKER");
	} finally {
		await drop();
	}
});

test("ADMIN-11: Concurrent demotions of two administrators serialize and prevent sole-admin violation", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("concurrent_demotions");
	try {
		const a1 = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin 1', 'a1@test.local', 'h', 'ADMIN') RETURNING id");
		const a2 = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin 2', 'a2@test.local', 'h', 'ADMIN') RETURNING id");
		const id1 = a1.rows[0].id;
		const id2 = a2.rows[0].id;
		const token1 = makeToken(id1);
		const token2 = makeToken(id2);

		// Execute two demotion requests concurrently
		const [res1, res2] = await Promise.all([
			fetch(`${baseUrl}/api/admin/users/${id1}/role`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json", Authorization: `Bearer ${token1}` },
				body: JSON.stringify({ role: "WORKER", reason: "Concurrent demotion 1" }),
			}),
			fetch(`${baseUrl}/api/admin/users/${id2}/role`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json", Authorization: `Bearer ${token2}` },
				body: JSON.stringify({ role: "WORKER", reason: "Concurrent demotion 2" }),
			}),
		]);

		const statuses = [res1.status, res2.status].sort();
		// Exactly one must succeed (200), and the second must be rejected (409)
		assert.deepEqual(statuses, [200, 409], "Exactly one concurrent demotion must succeed and one must be rejected with 409");

		// Verify remaining active admin count in database is strictly 1
		const adminCountRes = await pool.query("SELECT COUNT(*) FROM users WHERE role = 'ADMIN' AND is_active = true");
		assert.equal(parseInt(adminCountRes.rows[0].count, 10), 1, "Sole active admin invariant must hold post-concurrency");
	} finally {
		await drop();
	}
});

// ============================================================================
// GROUP 3: STATUS GOVERNANCE
// ============================================================================

test("ADMIN-12: Deactivating an active worker audits ADMIN_ACCOUNT_DEACTIVATION", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("status_deactivate_worker");
	try {
		const aRes = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'a@test.local', 'h', 'ADMIN') RETURNING id");
		const adminId = aRes.rows[0].id;
		const token = makeToken(adminId);

		const wRes = await pool.query("INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Worker', 'w@test.local', 'h', 'WORKER', true) RETURNING id");
		const workerId = wRes.rows[0].id;

		const res = await fetch(`${baseUrl}/api/admin/users/${workerId}/status`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
			body: JSON.stringify({ is_active: false, reason: "Employee on extended leave" }),
		});
		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.user.is_active, false);

		// Verify audit log
		const auditRes = await pool.query("SELECT * FROM admin_audit_log WHERE target_user_id = $1", [workerId]);
		assert.equal(auditRes.rows.length, 1);
		assert.equal(auditRes.rows[0].operation, "ADMIN_ACCOUNT_DEACTIVATION");
		assert.deepEqual(auditRes.rows[0].old_data, { role: "WORKER", is_active: true });
		assert.deepEqual(auditRes.rows[0].new_data, { role: "WORKER", is_active: false });
	} finally {
		await drop();
	}
});

test("ADMIN-13: Reactivating an inactive user audits ADMIN_ACCOUNT_REACTIVATION", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("status_reactivate");
	try {
		const aRes = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'a@test.local', 'h', 'ADMIN') RETURNING id");
		const adminId = aRes.rows[0].id;
		const token = makeToken(adminId);

		const wRes = await pool.query("INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Inactive Worker', 'iw@test.local', 'h', 'WORKER', false) RETURNING id");
		const workerId = wRes.rows[0].id;

		const res = await fetch(`${baseUrl}/api/admin/users/${workerId}/status`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
			body: JSON.stringify({ is_active: true, reason: "Reactivated upon return to duty" }),
		});
		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.user.is_active, true);

		// Verify audit log
		const auditRes = await pool.query("SELECT * FROM admin_audit_log WHERE target_user_id = $1", [workerId]);
		assert.equal(auditRes.rows.length, 1);
		assert.equal(auditRes.rows[0].operation, "ADMIN_ACCOUNT_REACTIVATION");
		assert.deepEqual(auditRes.rows[0].old_data, { role: "WORKER", is_active: false });
		assert.deepEqual(auditRes.rows[0].new_data, { role: "WORKER", is_active: true });
	} finally {
		await drop();
	}
});

test("ADMIN-14: Attempt to deactivate sole active administrator is rejected with 409", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("sole_admin_deactivate");
	try {
		const aRes = await pool.query("INSERT INTO users (name, email, password_hash, role, is_active) VALUES ('Sole Admin', 'sole@test.local', 'h', 'ADMIN', true) RETURNING id");
		const soleAdminId = aRes.rows[0].id;
		const token = makeToken(soleAdminId);

		const res = await fetch(`${baseUrl}/api/admin/users/${soleAdminId}/status`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
			body: JSON.stringify({ is_active: false, reason: "Attempting to deactivate sole admin" }),
		});
		assert.equal(res.status, 409);
		const body = await res.json();
		assert.equal(body.status, "error");
		assert.match(body.message, /CANNOT_DEACTIVATE_LAST_ACTIVE_ADMIN/i);

		const check = await pool.query("SELECT is_active FROM users WHERE id = $1", [soleAdminId]);
		assert.equal(check.rows[0].is_active, true);
	} finally {
		await drop();
	}
});

// ============================================================================
// GROUP 4: ADMINISTRATIVE DAILY-RECORD CORRECTION
// ============================================================================

test("ADMIN-15: Attempt to modify confirmation or identity fields in daily record is rejected with 400", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("rec_prohibited");
	try {
		const aRes = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'a@test.local', 'h', 'ADMIN') RETURNING id");
		const adminId = aRes.rows[0].id;
		const token = makeToken(adminId);

		const res = await fetch(`${baseUrl}/api/admin/daily-records/1`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
			body: JSON.stringify({
				is_standard_issue_confirmed: false,
				reason: "Attempting unconfirmation bypass",
			}),
		});
		assert.equal(res.status, 400);
		const body = await res.json();
		assert.match(body.message, /cannot alter confirmation or identity field/i);
	} finally {
		await drop();
	}
});

test("ADMIN-16: Correction on confirmed daily record is strictly rejected with 409", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("rec_confirmed_reject");
	try {
		const aRes = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'a@test.local', 'h', 'ADMIN') RETURNING id");
		const adminId = aRes.rows[0].id;
		const token = makeToken(adminId);

		const sRes = await pool.query("SELECT id FROM schedules LIMIT 1");
		const schedId = sRes.rows[0].id;
		const mRes = await pool.query(`
			INSERT INTO months (month, year, opening_rice, opening_dal, opening_oil, opening_salt, user_id, schedule_id, status)
			VALUES (1, 2026, 100, 50, 20, 10, $1, $2, 'DRAFT') RETURNING id
		`, [adminId, schedId]);
		const monthId = mRes.rows[0].id;

		// Seed a confirmed daily record
		const dRes = await pool.query(`
			INSERT INTO daily_records (
				month_id, date, status, pregnant_mothers, is_standard_issue_confirmed, issue_confirmation_hash, confirmed_at, confirmed_by
			) VALUES (
				$1, '2026-01-10', 'WORKING', 5, true, 'valid_hash_123', NOW(), $2
			) RETURNING id
		`, [monthId, adminId]);
		const recordId = dRes.rows[0].id;

		const res = await fetch(`${baseUrl}/api/admin/daily-records/${recordId}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
			body: JSON.stringify({
				pregnant_mothers: 8,
				reason: "Attempting correction on confirmed record",
			}),
		});
		assert.equal(res.status, 409);
		const body = await res.json();
		assert.match(body.message, /CANNOT_MODIFY_CONFIRMED_RECORD/i);
	} finally {
		await drop();
	}
});

test("ADMIN-17: Correction on SUBMITTED or LOCKED month is strictly rejected with 409", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("rec_submitted_month");
	try {
		const aRes = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'a@test.local', 'h', 'ADMIN') RETURNING id");
		const adminId = aRes.rows[0].id;
		const token = makeToken(adminId);

		const sRes = await pool.query("SELECT id FROM schedules LIMIT 1");
		const schedId = sRes.rows[0].id;
		const mRes = await pool.query(`
			INSERT INTO months (month, year, opening_rice, opening_dal, opening_oil, opening_salt, user_id, schedule_id, status)
			VALUES (1, 2026, 100, 50, 20, 10, $1, $2, 'DRAFT') RETURNING id
		`, [adminId, schedId]);
		const monthId = mRes.rows[0].id;

		// Unconfirmed daily record in DRAFT month
		const dRes = await pool.query(`
			INSERT INTO daily_records (month_id, date, status, pregnant_mothers)
			VALUES ($1, '2026-01-12', 'WORKING', 5) RETURNING id
		`, [monthId]);
		const recordId = dRes.rows[0].id;

		// Transition month to SUBMITTED bypassing submission validator for fixture setup
		await pool.query("ALTER TABLE months DISABLE TRIGGER USER");
		await pool.query("UPDATE months SET status = 'SUBMITTED' WHERE id = $1", [monthId]);
		await pool.query("ALTER TABLE months ENABLE TRIGGER USER");

		const res = await fetch(`${baseUrl}/api/admin/daily-records/${recordId}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
			body: JSON.stringify({
				pregnant_mothers: 7,
				reason: "Correction on submitted month attempt",
			}),
		});
		assert.equal(res.status, 409);
		const body = await res.json();
		assert.match(body.message, /MONTH_NOT_IN_DRAFT/i);
	} finally {
		await drop();
	}
});

test("ADMIN-18: Valid unconfirmed record in DRAFT month is corrected and audited", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("rec_correct_ok");
	try {
		const aRes = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'a@test.local', 'h', 'ADMIN') RETURNING id");
		const adminId = aRes.rows[0].id;
		const token = makeToken(adminId);

		const sRes = await pool.query("SELECT id FROM schedules LIMIT 1");
		const schedId = sRes.rows[0].id;
		const mRes = await pool.query(`
			INSERT INTO months (month, year, opening_rice, opening_dal, opening_oil, opening_salt, user_id, schedule_id, status)
			VALUES (1, 2026, 100, 50, 20, 10, $1, $2, 'DRAFT') RETURNING id
		`, [adminId, schedId]);
		const monthId = mRes.rows[0].id;

		const dRes = await pool.query(`
			INSERT INTO daily_records (month_id, date, status, pregnant_mothers, rice_received)
			VALUES ($1, '2026-01-15', 'WORKING', 4, 10.5) RETURNING id
		`, [monthId]);
		const recordId = dRes.rows[0].id;

		const res = await fetch(`${baseUrl}/api/admin/daily-records/${recordId}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
			body: JSON.stringify({
				pregnant_mothers: 6,
				rice_received: 12.0,
				reason: "Corrected physical attendance slip disparity",
			}),
		});
		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.status, "ok");
		assert.equal(body.dailyRecord.pregnant_mothers, 6);
		assert.equal(Number(body.dailyRecord.rice_received), 12.0);

		// Verify audit log
		const auditRes = await pool.query("SELECT * FROM admin_audit_log WHERE daily_record_id = $1", [recordId]);
		assert.equal(auditRes.rows.length, 1);
		const log = auditRes.rows[0];
		assert.equal(log.operation, "DAILY_RECORD_CORRECTION");
		assert.equal(log.actor_user_id, adminId);
		assert.equal(log.month_id, monthId);
		assert.equal(log.old_data.pregnant_mothers, 4);
		assert.equal(log.new_data.pregnant_mothers, 6);
		assert.equal(log.reason, "Corrected physical attendance slip disparity");
	} finally {
		await drop();
	}
});

test("ADMIN-18B: Missing body returns 400 instead of 500", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("rec_missing_body");
	try {
		const aRes = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'a@test.local', 'h', 'ADMIN') RETURNING id");
		const adminId = aRes.rows[0].id;
		const token = makeToken(adminId);

		const res = await fetch(`${baseUrl}/api/admin/daily-records/1`, {
			method: "PATCH",
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.equal(res.status, 400);
		const body = await res.json();
		assert.match(body.message, /reason is required/i);
	} finally {
		await drop();
	}
});

test("ADMIN-18C: Invalid numeric coercions (null, empty string, whitespace, booleans) are rejected with 400", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("rec_coercion_reject");
	try {
		const aRes = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'a@test.local', 'h', 'ADMIN') RETURNING id");
		const adminId = aRes.rows[0].id;
		const token = makeToken(adminId);

		const invalidValues = [null, "", "   ", true, false, "abc", {}, []];
		for (const badVal of invalidValues) {
			const resHeadcount = await fetch(`${baseUrl}/api/admin/daily-records/1`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
				body: JSON.stringify({
					pregnant_mothers: badVal,
					reason: "Validation test for headcount coercion",
				}),
			});
			assert.equal(resHeadcount.status, 400, `Expected 400 for pregnant_mothers=${JSON.stringify(badVal)}`);

			const resCommodity = await fetch(`${baseUrl}/api/admin/daily-records/1`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
				body: JSON.stringify({
					rice_received: badVal,
					reason: "Validation test for commodity coercion",
				}),
			});
			assert.equal(resCommodity.status, 400, `Expected 400 for rice_received=${JSON.stringify(badVal)}`);
		}
	} finally {
		await drop();
	}
});

test("ADMIN-18D: Legitimate zero and negative commodity receipt adjustments are accepted", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("rec_zero_and_neg_ok");
	try {
		const aRes = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'a@test.local', 'h', 'ADMIN') RETURNING id");
		const adminId = aRes.rows[0].id;
		const token = makeToken(adminId);

		const sRes = await pool.query("SELECT id FROM schedules LIMIT 1");
		const schedId = sRes.rows[0].id;
		const mRes = await pool.query(`
			INSERT INTO months (month, year, opening_rice, opening_dal, opening_oil, opening_salt, user_id, schedule_id, status)
			VALUES (1, 2026, 100, 50, 20, 10, $1, $2, 'DRAFT') RETURNING id
		`, [adminId, schedId]);
		const monthId = mRes.rows[0].id;

		const dRes = await pool.query(`
			INSERT INTO daily_records (month_id, date, status, pregnant_mothers, rice_received, dal_received)
			VALUES ($1, '2026-01-16', 'WORKING', 4, 10.5, 2.0) RETURNING id
		`, [monthId]);
		const recordId = dRes.rows[0].id;

		const res = await fetch(`${baseUrl}/api/admin/daily-records/${recordId}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
			body: JSON.stringify({
				pregnant_mothers: 0,
				rice_received: -2.5,
				dal_received: 0,
				reason: "Loan repayment adjustment and zero headcount correction",
			}),
		});
		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.dailyRecord.pregnant_mothers, 0);
		assert.equal(Number(body.dailyRecord.rice_received), -2.5);
		assert.equal(Number(body.dailyRecord.dal_received), 0);
	} finally {
		await drop();
	}
});

// ============================================================================
// GROUP 5: ADMINISTRATIVE DAILY-RECORD DELETION
// ============================================================================

test("ADMIN-19: Administrative deletion of confirmed record is rejected with 409", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("del_confirmed_reject");
	try {
		const aRes = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'a@test.local', 'h', 'ADMIN') RETURNING id");
		const adminId = aRes.rows[0].id;
		const token = makeToken(adminId);

		const sRes = await pool.query("SELECT id FROM schedules LIMIT 1");
		const schedId = sRes.rows[0].id;
		const mRes = await pool.query(`
			INSERT INTO months (month, year, opening_rice, opening_dal, opening_oil, opening_salt, user_id, schedule_id, status)
			VALUES (1, 2026, 100, 50, 20, 10, $1, $2, 'DRAFT') RETURNING id
		`, [adminId, schedId]);
		const monthId = mRes.rows[0].id;

		const dRes = await pool.query(`
			INSERT INTO daily_records (month_id, date, status, is_standard_issue_confirmed)
			VALUES ($1, '2026-01-18', 'WORKING', true) RETURNING id
		`, [monthId]);
		const recordId = dRes.rows[0].id;

		const res = await fetch(`${baseUrl}/api/admin/daily-records/${recordId}`, {
			method: "DELETE",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
			body: JSON.stringify({ reason: "Attempting deletion of confirmed record" }),
		});
		assert.equal(res.status, 409);
		const body = await res.json();
		assert.match(body.message, /CANNOT_MODIFY_CONFIRMED_RECORD/i);
	} finally {
		await drop();
	}
});

test("ADMIN-20: Administrative deletion of unconfirmed record in DRAFT month succeeds and audits", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("del_unconfirmed_ok");
	try {
		const aRes = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'a@test.local', 'h', 'ADMIN') RETURNING id");
		const adminId = aRes.rows[0].id;
		const token = makeToken(adminId);

		const sRes = await pool.query("SELECT id FROM schedules LIMIT 1");
		const schedId = sRes.rows[0].id;
		const mRes = await pool.query(`
			INSERT INTO months (month, year, opening_rice, opening_dal, opening_oil, opening_salt, user_id, schedule_id, status)
			VALUES (1, 2026, 100, 50, 20, 10, $1, $2, 'DRAFT') RETURNING id
		`, [adminId, schedId]);
		const monthId = mRes.rows[0].id;

		const dRes = await pool.query(`
			INSERT INTO daily_records (month_id, date, status, pregnant_mothers)
			VALUES ($1, '2026-01-20', 'HOLIDAY', 0) RETURNING id
		`, [monthId]);
		const recordId = dRes.rows[0].id;

		const res = await fetch(`${baseUrl}/api/admin/daily-records/${recordId}`, {
			method: "DELETE",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
			body: JSON.stringify({ reason: "Removed erroneous duplicate record entered on closed date" }),
		});
		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.status, "ok");
		assert.equal(body.deletedRecordId, recordId);

		// Confirm record is deleted
		const check = await pool.query("SELECT id FROM daily_records WHERE id = $1", [recordId]);
		assert.equal(check.rows.length, 0);

		// Confirm audit log preserves historical snapshot
		const auditRes = await pool.query("SELECT * FROM admin_audit_log WHERE daily_record_id = $1", [recordId]);
		assert.equal(auditRes.rows.length, 1);
		const log = auditRes.rows[0];
		assert.equal(log.operation, "DAILY_RECORD_DELETION");
		assert.equal(log.new_data, null);
		assert.equal(log.old_data.date, "2026-01-20");
		assert.equal(log.reason, "Removed erroneous duplicate record entered on closed date");
	} finally {
		await drop();
	}
});

// ============================================================================
// GROUP 6: AUDIT ATOMICITY AND TRANSACTION ROLLBACK
// ============================================================================

test("ADMIN-21: Audit atomicity ensures rollback if transaction fails", async () => {
	const { pool, baseUrl, drop } = await createDisposableDb("audit_rollback");
	try {
		const aRes = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'a@test.local', 'h', 'ADMIN') RETURNING id");
		const adminId = aRes.rows[0].id;
		const token = makeToken(adminId);

		// Attempt updating a non-existent daily record
		const res = await fetch(`${baseUrl}/api/admin/daily-records/999999`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
			body: JSON.stringify({ pregnant_mothers: 5, reason: "Attempting non-existent record" }),
		});
		assert.equal(res.status, 404);

		// Confirm no phantom audit record was written
		const auditCheck = await pool.query("SELECT COUNT(*) FROM admin_audit_log");
		assert.equal(parseInt(auditCheck.rows[0].count, 10), 0);
	} finally {
		await drop();
	}
});
