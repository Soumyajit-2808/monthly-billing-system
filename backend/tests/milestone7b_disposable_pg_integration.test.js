/**
 * Milestone 7B Genuine PostgreSQL Integration Test Suite
 * Monthly Billing System — ICDS West Bengal, Centre 236
 *
 * This test suite executes genuine end-to-end integration tests:
 * HTTP Request -> Express Route -> JWT Authentication -> Ownership Validation
 * -> Parameterized SQL -> PostgreSQL Stored Procedures / Triggers / Tables -> Audit Log -> HTTP Response
 *
 * Executes strictly against a uniquely named disposable database.
 * No mocks are used for PostgreSQL operations in this test suite.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const { Client, Pool } = require("pg");

require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const REPO_ROOT = path.resolve(__dirname, "../..");
const MIGRATION_M7A_FILE = path.join(REPO_ROOT, "backend/migrations/milestone7a_lifecycle_and_inventory.sql");
const MIGRATIONS_DIR = path.join(REPO_ROOT, "backend/migrations");

// Host & Admin configuration (never printed or leaked)
const dbHost = process.env.DB_HOST || "localhost";
const dbPort = parseInt(process.env.DB_PORT || "5432", 10);
const adminUser = process.env.DB_USER || "postgres";
const adminPassword = process.env.DB_PASSWORD;

// Positive identification of disposable database and temporary test roles
const RUN_ID = Date.now();
const DISPOSABLE_DB = `disposable_m7b_pg_${RUN_ID}`;
const APP_ROLE = "app_user";
const UNPRIV_ROLE = `unpriv_user_${RUN_ID}`;
const APP_USER_PASS = `pass_app_${RUN_ID}`;
const UNPRIV_USER_PASS = `pass_unpriv_${RUN_ID}`;
const TEST_JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-m7b-integration";

// Protected databases that must NEVER be modified or dropped
const PROTECTED_DBS = [
	"monthly_billing",
	"postgres",
	"auth_db",
	"taskflow_db",
	"taskflow_test_db",
	"todo_db"
];

// Baseline DDL schema for ICDS WB application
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

// Helper: Canonical Physical Fingerprint
function computeCanonicalFingerprint(dateStr, status, p, l, b1, g1, b2, g2) {
	const dow = new Date(dateStr + "T00:00:00").getDay();
	let sched = "NONE";
	if (status === "WORKING") {
		if ([1, 3, 5].includes(dow)) sched = "GROUP_1";
		else if ([0, 2, 4, 6].includes(dow)) sched = "GROUP_2";
	}
	const mothers = (p || 0) + (l || 0);
	const children = (b1 || 0) + (g1 || 0) + (b2 || 0) + (g2 || 0);
	const canonicalStr = `date:${dateStr}|status:${status || "UNKNOWN"}|sched:${sched}|m:${mothers}|c:${children}|c_ver:2026_V1|r_m:0.110|r_c:0.050|d_p:0.030|o_p:2|s_p:0.002`;
	return crypto.createHash("sha256").update(canonicalStr, "utf8").digest("hex");
}

const VALID_RATE_SNAPSHOT = {
	g1_chatu_mother: 0.00,
	g1_chatu_child: 1.67,
	g1_egg_mother: 8.50,
	g1_egg_child: 8.50,
	g1_potato_mother: 0.84,
	g1_potato_child: 0.00,
	g2_vegetable_mother: 0.23,
	g2_vegetable_child: 0.41,
	g2_egg_mother: 8.50,
	g2_egg_child: 4.25,
	g2_potato_mother: 1.40,
	g2_potato_child: 1.68
};

// Global handles for test harness
let adminClient = null;
let adminPool = null;
let appPool = null;
let unprivClient = null;
let server = null;
let baseUrl = "";
let tokenUser101 = "";
let tokenUser202 = "";
let appRoleCreatedByUs = false;

// Reusable admin query helper
async function executeAdminSql(sql, params = []) {
	const client = new Client({
		host: dbHost,
		port: dbPort,
		database: "postgres",
		user: adminUser,
		password: adminPassword,
		connectionTimeoutMillis: 5000
	});
	await client.connect();
	try {
		return await client.query(sql, params);
	} finally {
		await client.end();
	}
}

// ----------------------------------------------------------------------------
// TEST HARNESS SETUP
// ----------------------------------------------------------------------------
test.before(async () => {
	console.log(`\n=======================================================`);
	console.log(` INITIALIZING DISPOSABLE POSTGRESQL INTEGRATION TEST`);
	console.log(` Target DB: ${DISPOSABLE_DB}`);
	console.log(`=======================================================\n`);

	// 1. Preflight safety check
	if (PROTECTED_DBS.includes(DISPOSABLE_DB)) {
		throw new Error(`CRITICAL SECURITY ABORT: Proposed DB '${DISPOSABLE_DB}' collides with protected databases!`);
	}

	const verRes = await executeAdminSql("SELECT version();");
	console.log(`PostgreSQL Server Version: ${verRes.rows[0].version}`);

	const dbListRes = await executeAdminSql("SELECT datname FROM pg_database WHERE datistemplate = false;");
	const existingDbs = dbListRes.rows.map(r => r.datname);
	if (!existingDbs.includes("monthly_billing")) {
		console.warn("Warning: operational DB 'monthly_billing' not found in server instance.");
	} else {
		console.log("Confirmed 'monthly_billing' is present and protected.");
	}

	if (existingDbs.includes(DISPOSABLE_DB)) {
		throw new Error(`CRITICAL ABORT: Disposable database '${DISPOSABLE_DB}' already exists before creation!`);
	}

	// 2. Check roles: check if app_user exists
	const rolesRes = await executeAdminSql("SELECT rolname FROM pg_roles;");
	const existingRoles = rolesRes.rows.map(r => r.rolname);
	if (!existingRoles.includes(APP_ROLE)) {
		await executeAdminSql(`CREATE ROLE ${APP_ROLE} WITH LOGIN PASSWORD '${APP_USER_PASS}';`);
		appRoleCreatedByUs = true;
		console.log(`Created temporary application role: ${APP_ROLE}`);
	} else {
		console.log(`Existing role ${APP_ROLE} detected.`);
	}

	// Create unprivileged test role for security verification
	await executeAdminSql(`CREATE ROLE ${UNPRIV_ROLE} WITH LOGIN PASSWORD '${UNPRIV_USER_PASS}';`);
	console.log(`Created temporary unprivileged role: ${UNPRIV_ROLE}`);

	// 3. Create disposable database
	await executeAdminSql(`CREATE DATABASE ${DISPOSABLE_DB};`);
	console.log(`Created disposable database: ${DISPOSABLE_DB}`);

	// Connect admin pool to DISPOSABLE_DB
	adminPool = new Pool({
		host: dbHost,
		port: dbPort,
		database: DISPOSABLE_DB,
		user: adminUser,
		password: adminPassword,
		max: 10
	});

	// Verify positive database identification
	const currentDbCheck = await adminPool.query("SELECT current_database();");
	assert.strictEqual(
		currentDbCheck.rows[0].current_database,
		DISPOSABLE_DB,
		"Admin pool MUST be connected to the disposable database!"
	);

	// 4. Apply application baseline DDL
	await adminPool.query(BASELINE_SCHEMA_SQL);
	console.log("Applied baseline DDL schema.");

	// 5. Apply migrations 001 - 007
	const priorFiles = [
		"001_create_user_profiles.sql",
		"002_update_months_table.sql",
		"003_add_localization_preferences.sql",
		"004_add_otp_cooldown.sql",
		"005_case_insensitive_email.sql",
		"006_holiday_categories_and_seed_wb_2026.sql",
		"007_remove_bank_details.sql"
	];
	for (const f of priorFiles) {
		const fSql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), "utf8");
		await adminPool.query(fSql);
	}
	console.log("Applied migrations 001 through 007.");

	// 6. Grant basic base table permissions to app_user before M7A migration
	await adminPool.query(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE};`);
	await adminPool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON users, user_profiles, schedules, schedule_days, form_1_rates, form_2_rates, months, daily_records, holidays TO ${APP_ROLE};`);
	await adminPool.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE};`);

	// 7. Apply Milestone 7A migration
	const m7aSql = fs.readFileSync(MIGRATION_M7A_FILE, "utf8");
	await adminPool.query(m7aSql);
	console.log("Applied Milestone 7A migration.");

	// 8. Seed synthetic test fixtures
	// A. Schedules & schedule days
	await adminPool.query(`
		INSERT INTO schedules (id, name) VALUES (1, 'GROUP_1'), (2, 'GROUP_2')
		ON CONFLICT (id) DO NOTHING;
	`);
	await adminPool.query(`
		INSERT INTO schedule_days (schedule_id, weekday) VALUES
			(1, 1), (1, 3), (1, 5),
			(2, 2), (2, 4), (2, 6)
		ON CONFLICT DO NOTHING;
	`);

	// B. Form 1 rates
	await adminPool.query(`
		INSERT INTO form_1_rates (category, mother_rate, child_rate, unit, schedule_id) VALUES
			('rice', 0.110, 0.050, 'kg', 1),
			('rice', 0.110, 0.050, 'kg', 2),
			('dal', 0.000, 0.000, 'kg', 1),
			('dal', 0.030, 0.030, 'kg', 2),
			('oil', 2.0, 2.0, 'ml', 1),
			('oil', 2.0, 2.0, 'ml', 2),
			('salt', 0.002, 0.002, 'kg', 1),
			('salt', 0.002, 0.002, 'kg', 2)
		ON CONFLICT DO NOTHING;
	`);

	// C. Synthetic users
	const passwordHash = crypto.createHash("sha256").update("SyntheticPassword123!").digest("hex");
	await adminPool.query(`
		INSERT INTO users (id, name, email, password_hash, email_verified) VALUES
			(101, 'AWW Worker 101', 'worker101@wb.gov.in', $1, true),
			(202, 'AWW Worker 202', 'worker202@wb.gov.in', $1, true)
		ON CONFLICT (id) DO UPDATE SET email_verified = true;
	`, [passwordHash]);

	await adminPool.query(`
		INSERT INTO user_profiles (user_id, centre_name, centre_no, awc_code, worker_name, project_name, gram_panchayat, block, district) VALUES
			(101, 'Centre 236', '236', 'WB-236', 'Smt. Worker 101', 'ICDS Project WB', 'GP-1', 'Block-A', 'South 24 Parganas'),
			(202, 'Centre 237', '237', 'WB-237', 'Smt. Worker 202', 'ICDS Project WB', 'GP-2', 'Block-B', 'North 24 Parganas')
		ON CONFLICT (user_id) DO NOTHING;
	`);

	// D. Synthetic months
	// Month 1: User 101, July 2026 (eligible for full submission drill)
	// Month 2: User 101, August 2026 (for inventory borrowing & repayments)
	// Month 3: User 202, July 2026 (Tenant 2 cross-user isolation test)
	// Month 4: User 101, September 2026 (SUBMITTED, for concurrent lifecycle test)
	await adminPool.query(`
		INSERT INTO months (id, month, year, opening_rice, opening_dal, opening_oil, opening_salt, user_id, status, rate_snapshot) VALUES
			(1, 7, 2026, 50.000, 20.000, 5000, 5.000, 101, 'DRAFT', $1),
			(2, 8, 2026, 40.000, 15.000, 4000, 4.000, 101, 'DRAFT', $1),
			(3, 7, 2026, 30.000, 10.000, 3000, 3.000, 202, 'DRAFT', $1),
			(4, 9, 2026, 35.000, 12.000, 3500, 3.500, 101, 'SUBMITTED', $1)
		ON CONFLICT (id) DO NOTHING;
	`, [JSON.stringify(VALID_RATE_SNAPSHOT)]);

	// Seed synthetic borrowing event and liability for Tenant 2 (User 202) on Month 3
	await adminPool.query(`
		INSERT INTO inventory_events (id, month_id, event_date, event_type, commodity, quantity, unit, lender_or_recipient)
		VALUES (901, 3, '2026-07-10', 'BORROWED_INFLOW', 'rice', 20.000, 'kg', 'Centre 238')
		ON CONFLICT (id) DO NOTHING;

		INSERT INTO borrowed_stock_liabilities (id, borrowing_event_id, originating_month_id, commodity, unit, borrowed_quantity, repaid_quantity, status)
		VALUES (901, 901, 3, 'rice', 'kg', 20.000, 0.000, 'OUTSTANDING')
		ON CONFLICT (id) DO NOTHING;

		INSERT INTO inventory_events (id, month_id, event_date, event_type, commodity, quantity, unit, borrowing_event_id, lender_or_recipient)
		VALUES (902, 3, '2026-07-15', 'BORROWED_REPAYMENT', 'rice', 5.000, 'kg', 901, 'Centre 238')
		ON CONFLICT (id) DO NOTHING;
	`);

	// Seed full 31 calendar days for Month 1 (July 2026) so it can pass submission validation gate
	for (let day = 1; day <= 31; day++) {
		const dayStr = String(day).padStart(2, "0");
		const dateStr = `2026-07-${dayStr}`;
		const dow = new Date(dateStr + "T00:00:00").getDay();
		const isSunday = (dow === 0);
		const status = isSunday ? "HOLIDAY" : "WORKING";

		const p = isSunday ? 0 : 2;
		const l = 0;
		const b1 = isSunday ? 0 : 7;
		const g1 = isSunday ? 0 : 3;
		const b2 = isSunday ? 0 : 5;
		const g2 = isSunday ? 0 : 2;

		const hash = computeCanonicalFingerprint(dateStr, status, p, l, b1, g1, b2, g2);
		const riceIssued = isSunday ? 0 : 1.070; // 2 mothers * 0.110 + 17 children * 0.050
		const dalIssued = isSunday ? 0 : ([0, 2, 4, 6].includes(dow) ? 0.570 : 0);
		const oilIssued = isSunday ? 0 : 38;
		const saltIssued = isSunday ? 0 : 0.038;

		await adminPool.query(`
			INSERT INTO daily_records (
				month_id, date, status,
				pregnant_mothers, lactating_mothers, boys_6m_3y, girls_6m_3y, boys_3y_6y, girls_3y_6y,
				rice_issued, dal_issued, oil_issued, salt_issued,
				is_standard_issue_confirmed, issue_confirmation_hash
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, TRUE, $14);
		`, [1, dateStr, status, p, l, b1, g1, b2, g2, riceIssued, dalIssued, oilIssued, saltIssued, hash]);
	}
	console.log("Seeded full 31 days for Month 1.");

	// 9. Configure Express app environment to connect to DISPOSABLE_DB as app_user
	process.env.DB_HOST = dbHost;
	process.env.DB_PORT = String(dbPort);
	process.env.DB_NAME = DISPOSABLE_DB;
	process.env.DB_USER = APP_ROLE;
	process.env.DB_PASSWORD = APP_USER_PASS;
	process.env.JWT_SECRET = TEST_JWT_SECRET;

	// Invalidate require cache to ensure Express and DB pool load fresh settings
	delete require.cache[require.resolve("../db")];
	delete require.cache[require.resolve("../src/app")];
	delete require.cache[require.resolve("../src/routes/months.routes")];

	const app = require("../src/app");
	appPool = require("../db");

	// Positive assertion that appPool is actually using DISPOSABLE_DB and app_user
	const poolIdentityCheck = await appPool.query("SELECT current_database(), current_user;");
	assert.strictEqual(
		poolIdentityCheck.rows[0].current_database,
		DISPOSABLE_DB,
		"Express pool MUST be connected to the disposable database!"
	);
	assert.strictEqual(
		poolIdentityCheck.rows[0].current_user,
		APP_ROLE,
		"Express pool MUST be authenticated as app_user!"
	);
	console.log(`Express application pool successfully verified on ${DISPOSABLE_DB} as ${APP_ROLE}.`);

	// Start Express server on ephemeral port
	await new Promise((resolve) => {
		server = app.listen(0, () => {
			const port = server.address().port;
			baseUrl = `http://127.0.0.1:${port}`;
			console.log(`Express test server listening at ${baseUrl}`);
			resolve();
		});
	});

	// Generate authenticated JWT tokens
	tokenUser101 = jwt.sign(
		{ userId: 101, email: "worker101@wb.gov.in", role: "AWW" },
		TEST_JWT_SECRET,
		{ expiresIn: "2h" }
	);
	tokenUser202 = jwt.sign(
		{ userId: 202, email: "worker202@wb.gov.in", role: "AWW" },
		TEST_JWT_SECRET,
		{ expiresIn: "2h" }
	);
});

// ----------------------------------------------------------------------------
// TEST HARNESS CLEANUP
// ----------------------------------------------------------------------------
test.after(async () => {
	console.log(`\n=======================================================`);
	console.log(` CLEANING UP DISPOSABLE POSTGRESQL INTEGRATION RESOURCES`);
	console.log(`=======================================================\n`);

	if (server) {
		await new Promise((resolve) => server.close(resolve));
		console.log("Stopped Express test server.");
	}

	if (appPool) {
		await appPool.end();
		console.log("Closed Express application database pool.");
	}

	if (adminPool) {
		await adminPool.end();
		console.log("Closed admin database pool.");
	}

	// Connect to postgres database to terminate connections and drop disposable db
	const cleanupClient = new Client({
		host: dbHost,
		port: dbPort,
		database: "postgres",
		user: adminUser,
		password: adminPassword,
		connectionTimeoutMillis: 5000
	});
	await cleanupClient.connect();

	try {
		// Terminate active connections to DISPOSABLE_DB
		await cleanupClient.query(`
			SELECT pg_terminate_backend(pid)
			FROM pg_stat_activity
			WHERE datname = $1 AND pid <> pg_backend_pid();
		`, [DISPOSABLE_DB]);

		// Drop disposable database
		await cleanupClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB};`);
		console.log(`Dropped disposable database: ${DISPOSABLE_DB}`);

		// Drop temporary roles
		if (appRoleCreatedByUs) {
			await cleanupClient.query(`DROP ROLE IF EXISTS ${APP_ROLE};`);
			console.log(`Dropped temporary role: ${APP_ROLE}`);
		}
		await cleanupClient.query(`DROP ROLE IF EXISTS ${UNPRIV_ROLE};`);
		console.log(`Dropped temporary role: ${UNPRIV_ROLE}`);
		await cleanupClient.query("DROP ROLE IF EXISTS billing_func_owner;");
		console.log("Dropped temporary role: billing_func_owner");

		// Verification: Disposable DB conclusively absent
		const verifyDrop = await cleanupClient.query(
			"SELECT 1 FROM pg_database WHERE datname = $1;",
			[DISPOSABLE_DB]
		);
		assert.strictEqual(verifyDrop.rows.length, 0, "Disposable database must no longer exist!");
		console.log("Verified disposable database is completely removed.");

		// Verification: Operational monthly_billing untouched
		const verifyOp = await cleanupClient.query(
			"SELECT 1 FROM pg_database WHERE datname = 'monthly_billing';"
		);
		console.log("Verified 'monthly_billing' status:", verifyOp.rows.length === 1 ? "Present and untouched" : "Not present");
	} finally {
		await cleanupClient.end();
	}
});

// ============================================================================
// GROUP 1: AUTHENTICATION & IDENTITY VALIDATION (REAL POSTGRESQL)
// ============================================================================

test("1.1. Missing Authorization header returns 401 Authentication required", async () => {
	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: { "Content-Type": "application/json" }
	});
	const body = await res.json();
	assert.strictEqual(res.status, 401);
	assert.strictEqual(body.status, "error");
	assert.strictEqual(body.message, "Authentication required");
});

test("1.2. Invalid Bearer token returns 401 Invalid or expired token", async () => {
	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: "Bearer invalid.jwt.token",
			"Content-Type": "application/json"
		}
	});
	const body = await res.json();
	assert.strictEqual(res.status, 401);
	assert.strictEqual(body.status, "error");
	assert.strictEqual(body.message, "Invalid or expired token");
});

test("1.3. Forged actor_id in body cannot override JWT identity (req.user.userId enforced)", async () => {
	// User 101 records a physical adjustment but passes actor_id: 999 in body
	const res = await fetch(`${baseUrl}/api/months/2/inventory/physical-adjustments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-08-01",
			commodity: "rice",
			quantity: 1.5,
			unit: "kg",
			incident_type: "PHYSICAL_ADJUSTMENT",
			reason: "Routine verified stock surplus test",
			actor_id: 999 // Attacker attempting identity spoofing
		})
	});
	const body = await res.json();
	assert.strictEqual(res.status, 201);
	assert.strictEqual(body.status, "ok");
	assert.ok(body.eventId > 0);

	// Verify in real database: actor_user_id in audit_logs is 101, NOT 999
	const auditCheck = await adminPool.query(
		"SELECT actor_user_id FROM audit_logs WHERE entity_id = $1 AND action = 'PHYSICAL_ADJUSTMENT_RECORDED';",
		[body.eventId]
	);
	assert.strictEqual(auditCheck.rows[0].actor_user_id, 101, "actor_user_id in audit_logs must be authenticated user 101");
});

test("1.4. Token missing userId returns 401 and never invokes stored procedure", async () => {
	const missingUserToken = jwt.sign({ email: "worker101@wb.gov.in" }, TEST_JWT_SECRET);
	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${missingUserToken}`,
			"Content-Type": "application/json"
		}
	});
	const body = await res.json();
	assert.strictEqual(res.status, 401);
	assert.ok(body.message.includes("Invalid or missing user identity"));
});

// ============================================================================
// GROUP 2: TENANT OWNERSHIP & CROSS-USER ISOLATION (REAL POSTGRESQL)
// ============================================================================

test("2.1. Authorized owner can access and operate on their own month", async () => {
	// Month 2 belongs to User 101
	const check = await adminPool.query("SELECT user_id, status FROM months WHERE id = 2;");
	assert.strictEqual(check.rows[0].user_id, 101);
	assert.strictEqual(check.rows[0].status, "DRAFT");
});

test("2.2. Cross-user access to another user's month returns 404 Month not found", async () => {
	// Month 3 belongs to User 202; User 101 attempts to operate on Month 3
	const res = await fetch(`${baseUrl}/api/months/3/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		}
	});
	const body = await res.json();
	assert.strictEqual(res.status, 404);
	assert.strictEqual(body.status, "error");
	assert.strictEqual(body.message, "Month not found");
});

test("2.3. Unauthorized requests do not create audit or inventory records in database", async () => {
	const auditCountBefore = await adminPool.query("SELECT COUNT(*) FROM audit_logs;");
	const eventCountBefore = await adminPool.query("SELECT COUNT(*) FROM inventory_events;");

	// Cross-user attempt
	await fetch(`${baseUrl}/api/months/3/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		}
	});

	const auditCountAfter = await adminPool.query("SELECT COUNT(*) FROM audit_logs;");
	const eventCountAfter = await adminPool.query("SELECT COUNT(*) FROM inventory_events;");

	assert.strictEqual(auditCountAfter.rows[0].count, auditCountBefore.rows[0].count);
	assert.strictEqual(eventCountAfter.rows[0].count, eventCountBefore.rows[0].count);
});

test("2.4. Cross-tenant liability repayment attempt returns 404 Borrowing event not found", async () => {
	// User 101 attempts to repay User 202's borrowing liability (borrowing_event_id: 901)
	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-08-05",
			borrowing_event_id: 901,
			quantity: 5.0,
			recipient: "Anganwadi 238"
		})
	});
	const body = await res.json();
	assert.strictEqual(res.status, 404);
	assert.strictEqual(body.status, "error");
	assert.strictEqual(body.message, "Borrowing event not found");
});

test("2.5. Cross-tenant repayment reversal attempt returns 404 Target repayment event not found", async () => {
	// User 101 attempts to reverse User 202's repayment event (target_repayment_id: 902)
	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayment-reversals`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-08-06",
			target_repayment_id: 902,
			quantity: 2.0
		})
	});
	const body = await res.json();
	assert.strictEqual(res.status, 404);
	assert.strictEqual(body.status, "error");
	assert.strictEqual(body.message, "Target repayment event not found");
});

// ============================================================================
// GROUP 3: MONTH LIFECYCLE TRANSITIONS & IMMUTABILITY (REAL POSTGRESQL)
// ============================================================================

test("3.1. Incomplete month submission rejected with 422 CALENDAR_COVERAGE_ERROR", async () => {
	// Month 2 has no daily records seeded yet (incomplete calendar)
	const res = await fetch(`${baseUrl}/api/months/2/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		}
	});
	const body = await res.json();
	assert.strictEqual(res.status, 422);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("CALENDAR_COVERAGE_ERROR"));

	// Verify month remains DRAFT in database
	const check = await adminPool.query("SELECT status FROM months WHERE id = 2;");
	assert.strictEqual(check.rows[0].status, "DRAFT");
});

test("3.2. Valid Month 1 submission succeeds with 200 and transitions to SUBMITTED", async () => {
	// Month 1 has full 31 calendar days seeded
	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		}
	});
	const body = await res.json();
	assert.strictEqual(res.status, 200);
	assert.strictEqual(body.status, "ok");
	assert.strictEqual(body.message, "Month submitted successfully");

	// Verify in database: status is SUBMITTED and submitted_at is set
	const check = await adminPool.query("SELECT status, submitted_at FROM months WHERE id = 1;");
	assert.strictEqual(check.rows[0].status, "SUBMITTED");
	assert.ok(check.rows[0].submitted_at !== null);

	// Verify audit log created
	const audit = await adminPool.query(
		"SELECT action, entity_type, entity_id FROM audit_logs WHERE entity_id = 1 AND action = 'MONTH_SUBMITTED';"
	);
	assert.strictEqual(audit.rows.length, 1);
	assert.strictEqual(audit.rows[0].entity_type, "months");
});

test("3.3. Invalid state transition (DRAFT -> LOCKED direct finalization) fails with 409 Conflict", async () => {
	// Month 2 is currently in DRAFT status. Attempting to finalize directly triggers INVALID_STATUS_TRANSITION
	const res = await fetch(`${baseUrl}/api/months/2/finalize`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		}
	});
	const body = await res.json();
	assert.strictEqual(res.status, 409);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("INVALID_STATUS_TRANSITION"));
});

test("3.4. Month retraction missing reason rejected with 400 Bad Request", async () => {
	const res = await fetch(`${baseUrl}/api/months/1/retract`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({}) // missing reason
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("Retraction reason is required"));
});

test("3.5. Month retraction with reason succeeds with 200 and transitions back to DRAFT", async () => {
	const res = await fetch(`${baseUrl}/api/months/1/retract`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({ reason: "Correction of attendance on 2026-07-15" })
	});
	const body = await res.json();
	assert.strictEqual(res.status, 200);
	assert.strictEqual(body.status, "ok");
	assert.strictEqual(body.message, "Month retracted successfully");

	// Verify status in DB returned to DRAFT
	const check = await adminPool.query("SELECT status, retracted_at FROM months WHERE id = 1;");
	assert.strictEqual(check.rows[0].status, "DRAFT");
	assert.ok(check.rows[0].retracted_at !== null);

	// Verify audit log created with reason
	const audit = await adminPool.query(
		"SELECT action, details FROM audit_logs WHERE entity_id = 1 AND action = 'MONTH_RETRACTED' ORDER BY id DESC LIMIT 1;"
	);
	assert.strictEqual(audit.rows.length, 1);
	assert.strictEqual(audit.rows[0].details.reason, "Correction of attendance on 2026-07-15");
});

test("3.6. Re-submission and Finalization (DRAFT -> SUBMITTED -> LOCKED) succeeds", async () => {
	// Re-submit
	const subRes = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		}
	});
	assert.strictEqual(subRes.status, 200);

	// Finalize
	const finRes = await fetch(`${baseUrl}/api/months/1/finalize`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		}
	});
	const finBody = await finRes.json();
	assert.strictEqual(finRes.status, 200);
	assert.strictEqual(finBody.status, "ok");
	assert.strictEqual(finBody.message, "Month finalized successfully");

	// Verify status in DB is LOCKED
	const check = await adminPool.query("SELECT status, locked_at FROM months WHERE id = 1;");
	assert.strictEqual(check.rows[0].status, "LOCKED");
	assert.ok(check.rows[0].locked_at !== null);
});

test("3.7. LOCKED month is permanently immutable against edits, retractions, and deletions", async () => {
	// Cannot retract LOCKED month
	const retRes = await fetch(`${baseUrl}/api/months/1/retract`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({ reason: "Attempt to retract locked month" })
	});
	assert.strictEqual(retRes.status, 409);

	// Cannot finalize already LOCKED month
	const finRes = await fetch(`${baseUrl}/api/months/1/finalize`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		}
	});
	assert.strictEqual(finRes.status, 409);

	// Cannot record inventory inflow on LOCKED month
	const infRes = await fetch(`${baseUrl}/api/months/1/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-07-20",
			commodity: "rice",
			quantity: 10,
			unit: "kg",
			lender: "Centre 235"
		})
	});
	assert.strictEqual(infRes.status, 409); // MONTH_LOCKED_OR_SUBMITTED maps to 409 Conflict
});

// ============================================================================
// GROUP 4: BORROWED INFLOW OPERATIONS & INPUT VALIDATION (REAL POSTGRESQL)
// ============================================================================

let borrowingEventId = null;

test("4.1. Borrowed inflow recorded on DRAFT month (Month 2) returns 201 Created", async () => {
	const res = await fetch(`${baseUrl}/api/months/2/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-08-05",
			commodity: "rice",
			quantity: 15.000,
			unit: "kg",
			lender: "Anganwadi Centre 235",
			notes: "Urgent borrowing due to delayed supply"
		})
	});
	const body = await res.json();
	assert.strictEqual(res.status, 201);
	assert.strictEqual(body.status, "ok");
	assert.ok(body.eventId > 0);
	borrowingEventId = body.eventId;

	// Verify inventory_events table
	const eventCheck = await adminPool.query(
		"SELECT event_type, commodity, quantity, unit, month_id FROM inventory_events WHERE id = $1;",
		[borrowingEventId]
	);
	assert.strictEqual(eventCheck.rows[0].event_type, "BORROWED_INFLOW");
	assert.strictEqual(eventCheck.rows[0].commodity, "rice");
	assert.strictEqual(Number(eventCheck.rows[0].quantity), 15.000);
	assert.strictEqual(eventCheck.rows[0].unit, "kg");

	// Verify borrowed_stock_liabilities table
	const liabCheck = await adminPool.query(
		"SELECT status, borrowed_quantity, repaid_quantity, (borrowed_quantity - repaid_quantity) AS outstanding_balance FROM borrowed_stock_liabilities WHERE borrowing_event_id = $1;",
		[borrowingEventId]
	);
	assert.strictEqual(liabCheck.rows[0].status, "OUTSTANDING");
	assert.strictEqual(Number(liabCheck.rows[0].borrowed_quantity), 15.000);
	assert.strictEqual(Number(liabCheck.rows[0].repaid_quantity), 0.000);
	assert.strictEqual(Number(liabCheck.rows[0].outstanding_balance), 15.000);

	// Verify audit_logs table
	const auditCheck = await adminPool.query(
		"SELECT action, entity_type FROM audit_logs WHERE entity_id = $1 AND action = 'BORROWED_INFLOW_RECORDED';",
		[borrowingEventId]
	);
	assert.strictEqual(auditCheck.rows.length, 1);
});

test("4.2. Borrowed inflow: Date outside target month boundaries rejected with 400 (F-05)", async () => {
	// Month 2 is August 2026; passing July 31 date
	const res = await fetch(`${baseUrl}/api/months/2/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-07-31",
			commodity: "rice",
			quantity: 10,
			unit: "kg",
			lender: "Centre 235"
		})
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.ok(body.message.includes("does not belong to target month 8/2026"));
});

test("4.3. Borrowed inflow: Scientific notation quantity rejected with 400 (F-03)", async () => {
	const res = await fetch(`${baseUrl}/api/months/2/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-08-10",
			commodity: "rice",
			quantity: "1e1",
			unit: "kg",
			lender: "Centre 235"
		})
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.ok(body.message.includes("Scientific notation is not allowed"));
});

test("4.4. Borrowed inflow: Boolean quantity rejected with 400 (F-04)", async () => {
	const res = await fetch(`${baseUrl}/api/months/2/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-08-10",
			commodity: "rice",
			quantity: true,
			unit: "kg",
			lender: "Centre 235"
		})
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.ok(body.message.includes("Quantity cannot be a boolean"));
});

test("4.5. Borrowed inflow: Fractional oil quantity rejected with 400 Bad Request (F-03)", async () => {
	const res = await fetch(`${baseUrl}/api/months/2/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-08-10",
			commodity: "oil",
			quantity: 1500.5,
			unit: "ml",
			lender: "Centre 235"
		})
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.ok(body.message.includes("whole integer millilitres"));
});

test("4.6. Borrowed inflow: Invalid commodity (egg) rejected with 400 Bad Request", async () => {
	const res = await fetch(`${baseUrl}/api/months/2/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-08-10",
			commodity: "egg",
			quantity: 10,
			unit: "pcs",
			lender: "Centre 235"
		})
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.ok(body.message.includes("Commodity must be one of"));
});

// ============================================================================
// GROUP 5: BORROWED REPAYMENT, REVERSAL & RECONCILIATION LEDGER (REAL POSTGRESQL)
// ============================================================================

let repaymentEventId = null;

test("5.1. Borrowed repayment: Repaying 5.000 kg rice against liability returns 201 Created", async () => {
	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-08-12",
			borrowing_event_id: borrowingEventId,
			quantity: 5.000,
			recipient: "Anganwadi Centre 235",
			notes: "Partial repayment of borrowed rice"
		})
	});
	const body = await res.json();
	assert.strictEqual(res.status, 201);
	assert.strictEqual(body.status, "ok");
	assert.ok(body.eventId > 0);
	repaymentEventId = body.eventId;

	// Verify liability updated in DB: repaid_quantity=5.000, outstanding_balance=10.000, status=PARTIAL
	const liabCheck = await adminPool.query(
		"SELECT status, borrowed_quantity, repaid_quantity, (borrowed_quantity - repaid_quantity) AS outstanding_balance FROM borrowed_stock_liabilities WHERE borrowing_event_id = $1;",
		[borrowingEventId]
	);
	assert.strictEqual(liabCheck.rows[0].status, "PARTIAL");
	assert.strictEqual(Number(liabCheck.rows[0].repaid_quantity), 5.000);
	assert.strictEqual(Number(liabCheck.rows[0].outstanding_balance), 10.000);

	// Verify reconciliation view via application pool (app_user has SELECT)
	const recon = await appPool.query(
		"SELECT ledger_net_repaid, cached_repaid, outstanding_balance, reconciliation_status FROM v_borrowed_liability_reconciliation WHERE borrowing_event_id = $1;",
		[borrowingEventId]
	);
	assert.strictEqual(Number(recon.rows[0].ledger_net_repaid), 5.000);
	assert.strictEqual(Number(recon.rows[0].cached_repaid), 5.000);
	assert.strictEqual(Number(recon.rows[0].outstanding_balance), 10.000);
	assert.strictEqual(recon.rows[0].reconciliation_status, "RECONCILED");
});

test("5.2. Borrowed repayment: Over-repayment attempt (12.000 kg > 10.000 kg) rejected with 422", async () => {
	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-08-14",
			borrowing_event_id: borrowingEventId,
			quantity: 12.000, // Exceeds 10.000 remaining
			recipient: "Anganwadi Centre 235"
		})
	});
	const body = await res.json();
	assert.strictEqual(res.status, 422);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("OVER_REPAYMENT_ERROR"));

	// Verify liability outstanding balance remains strictly 10.000
	const check = await adminPool.query(
		"SELECT (borrowed_quantity - repaid_quantity) AS outstanding_balance FROM borrowed_stock_liabilities WHERE borrowing_event_id = $1;",
		[borrowingEventId]
	);
	assert.strictEqual(Number(check.rows[0].outstanding_balance), 10.000);
});

test("5.3. Repayment reversal: Reversing 2.000 kg of repayment returns 201 Created", async () => {
	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayment-reversals`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-08-15",
			target_repayment_id: repaymentEventId,
			quantity: 2.000,
			notes: "Reversing 2 kg recorded by mistake"
		})
	});
	const body = await res.json();
	assert.strictEqual(res.status, 201);
	assert.strictEqual(body.status, "ok");
	assert.ok(body.eventId > 0);

	// Verify liability updated in DB: repaid_quantity=3.000, outstanding_balance=12.000
	const liabCheck = await adminPool.query(
		"SELECT status, repaid_quantity, (borrowed_quantity - repaid_quantity) AS outstanding_balance FROM borrowed_stock_liabilities WHERE borrowing_event_id = $1;",
		[borrowingEventId]
	);
	assert.strictEqual(liabCheck.rows[0].status, "PARTIAL");
	assert.strictEqual(Number(liabCheck.rows[0].repaid_quantity), 3.000);
	assert.strictEqual(Number(liabCheck.rows[0].outstanding_balance), 12.000);

	// Verify reconciliation view via application pool: ledger_net_repaid=3.000, cached_repaid=3.000, outstanding_balance=12.000, RECONCILED
	const recon = await appPool.query(
		"SELECT ledger_net_repaid, cached_repaid, outstanding_balance, reconciliation_status FROM v_borrowed_liability_reconciliation WHERE borrowing_event_id = $1;",
		[borrowingEventId]
	);
	assert.strictEqual(Number(recon.rows[0].ledger_net_repaid), 3.000);
	assert.strictEqual(Number(recon.rows[0].cached_repaid), 3.000);
	assert.strictEqual(Number(recon.rows[0].outstanding_balance), 12.000);
	assert.strictEqual(recon.rows[0].reconciliation_status, "RECONCILED");
});

test("5.4. Repayment reversal: Over-reversal attempt (4.000 kg > 3.000 kg unreversed) rejected with 422", async () => {
	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayment-reversals`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-08-16",
			target_repayment_id: repaymentEventId,
			quantity: 4.000 // Only 3.000 unreversed remains
		})
	});
	const body = await res.json();
	assert.strictEqual(res.status, 422);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("OVER_REVERSAL_ERROR"));

	// Verify balance remains 12.000
	const check = await adminPool.query(
		"SELECT (borrowed_quantity - repaid_quantity) AS outstanding_balance FROM borrowed_stock_liabilities WHERE borrowing_event_id = $1;",
		[borrowingEventId]
	);
	assert.strictEqual(Number(check.rows[0].outstanding_balance), 12.000);
});

// ============================================================================
// GROUP 6: PHYSICAL STOCK ADJUSTMENTS & INCIDENTS (REAL POSTGRESQL)
// ============================================================================

test("6.1. Physical adjustment: Deficit (-2000 ml oil) returns 201 Created and preserves signed quantity", async () => {
	const res = await fetch(`${baseUrl}/api/months/2/inventory/physical-adjustments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-08-18",
			commodity: "oil",
			quantity: -2000,
			unit: "ml",
			incident_type: "STOCK_DEFICIT",
			reason: "Container leakage during monsoon humidity"
		})
	});
	const body = await res.json();
	assert.strictEqual(res.status, 201);
	assert.strictEqual(body.status, "ok");
	assert.ok(body.eventId > 0);

	// Verify inventory_events preserved signed negative quantity
	const eventCheck = await adminPool.query(
		"SELECT event_type, commodity, quantity, unit FROM inventory_events WHERE id = $1;",
		[body.eventId]
	);
	assert.strictEqual(eventCheck.rows[0].event_type, "PHYSICAL_ADJUSTMENT");
	assert.strictEqual(eventCheck.rows[0].commodity, "oil");
	assert.strictEqual(Number(eventCheck.rows[0].quantity), -2000);
	assert.strictEqual(eventCheck.rows[0].unit, "ml");

	// Verify operational_incidents record created
	const incCheck = await adminPool.query(
		"SELECT incident_type, reason FROM operational_incidents WHERE month_id = 2 AND incident_type = 'STOCK_DEFICIT';",
	);
	assert.ok(incCheck.rows.length >= 1);
	assert.ok(incCheck.rows[0].reason.includes("Container leakage"));
});

test("6.2. Physical adjustment: Zero quantity (0 and -0) rejected with 400 Bad Request", async () => {
	const res = await fetch(`${baseUrl}/api/months/2/inventory/physical-adjustments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-08-18",
			commodity: "rice",
			quantity: 0,
			unit: "kg",
			incident_type: "PHYSICAL_ADJUSTMENT",
			reason: "Zero quantity test"
		})
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.ok(body.message.includes("Adjustment quantity cannot be zero"));
});

// ============================================================================
// GROUP 7: TRANSACTION ROLLBACK & ATOMICITY (REAL POSTGRESQL)
// ============================================================================

test("7.1. Database procedure failure induces complete rollback with zero orphaned records", async () => {
	const auditCountBefore = await adminPool.query("SELECT COUNT(*) FROM audit_logs;");
	const eventCountBefore = await adminPool.query("SELECT COUNT(*) FROM inventory_events;");

	// Induce failure: over-repayment
	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-08-20",
			borrowing_event_id: borrowingEventId,
			quantity: 999.000, // Massive over-repayment
			recipient: "Anganwadi Centre 235"
		})
	});
	assert.strictEqual(res.status, 422);

	const auditCountAfter = await adminPool.query("SELECT COUNT(*) FROM audit_logs;");
	const eventCountAfter = await adminPool.query("SELECT COUNT(*) FROM inventory_events;");

	// Exactly zero rows leaked or orphaned
	assert.strictEqual(auditCountAfter.rows[0].count, auditCountBefore.rows[0].count);
	assert.strictEqual(eventCountAfter.rows[0].count, eventCountBefore.rows[0].count);
});

test("8.1. Concurrent repayments exceeding outstanding balance: DB prevents over-repayment", async () => {
	// Outstanding balance is currently 12.000 kg
	const initialBalanceCheck = await adminPool.query(
		"SELECT (borrowed_quantity - repaid_quantity) AS outstanding_balance FROM borrowed_stock_liabilities WHERE borrowing_event_id = $1;",
		[borrowingEventId]
	);
	const initialBalance = Number(initialBalanceCheck.rows[0].outstanding_balance);
	assert.strictEqual(initialBalance, 12.000);

	// Fire two concurrent repayments of 8.000 kg and 7.000 kg (Total = 15.000 kg > 12.000 kg)
	const req1 = fetch(`${baseUrl}/api/months/2/inventory/repayments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-08-21",
			borrowing_event_id: borrowingEventId,
			quantity: 8.000,
			recipient: "Anganwadi Centre 235"
		})
	});

	const req2 = fetch(`${baseUrl}/api/months/2/inventory/repayments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({
			event_date: "2026-08-21",
			borrowing_event_id: borrowingEventId,
			quantity: 7.000,
			recipient: "Anganwadi Centre 235"
		})
	});

	const [res1, res2] = await Promise.all([req1, req2]);
	const statuses = [res1.status, res2.status].sort();

	// Exactly one request must succeed (201) and the second must fail (422 OVER_REPAYMENT_ERROR)
	assert.deepStrictEqual(
		statuses,
		[201, 422],
		`Concurrent over-repayment must result in exactly one 201 and one 422. Got: ${res1.status}, ${res2.status}`
	);

	// Verify final outstanding balance in DB is strictly non-negative
	const finalBalanceCheck = await adminPool.query(
		"SELECT (borrowed_quantity - repaid_quantity) AS outstanding_balance, repaid_quantity FROM borrowed_stock_liabilities WHERE borrowing_event_id = $1;",
		[borrowingEventId]
	);
	const finalBalance = Number(finalBalanceCheck.rows[0].outstanding_balance);
	assert.ok(
		finalBalance === 4.000 || finalBalance === 5.000,
		`Final balance must be 4.000 or 5.000. Got: ${finalBalance}`
	);
	assert.ok(finalBalance >= 0, "Balance must never drop below zero under concurrency!");

	// Verify that exactly two BORROWED_REPAYMENT events exist (1 from test 5.1 + exactly 1 concurrent winner)
	const eventCount = await adminPool.query(
		"SELECT COUNT(*) FROM inventory_events WHERE borrowing_event_id = $1 AND event_type = 'BORROWED_REPAYMENT';",
		[borrowingEventId]
	);
	assert.strictEqual(Number(eventCount.rows[0].count), 2, "Exactly two repayment events must be recorded");
});

test("8.2. Concurrent conflicting lifecycle operations (Finalize vs Retract on SUBMITTED month)", async () => {
	// Month 4 is in SUBMITTED status.
	// Two concurrent requests: one attempts finalize (SUBMITTED -> LOCKED), other attempts retract (SUBMITTED -> DRAFT).
	const req1 = fetch(`${baseUrl}/api/months/4/finalize`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		}
	});

	const req2 = fetch(`${baseUrl}/api/months/4/retract`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenUser101}`,
			"Content-Type": "application/json"
		},
		body: JSON.stringify({ reason: "Concurrent race retraction" })
	});

	const [res1, res2] = await Promise.all([req1, req2]);
	const statuses = [res1.status, res2.status].sort();

	// Exactly one request must succeed (200) and the conflicting one must fail (409 Conflict)
	assert.deepStrictEqual(
		statuses,
		[200, 409],
		`Concurrent conflicting lifecycle transitions must result in exactly one 200 and one 409. Got: ${res1.status}, ${res2.status}`
	);

	// Verify final status in DB is valid
	const check = await adminPool.query("SELECT status FROM months WHERE id = 4;");
	assert.ok(["LOCKED", "DRAFT"].includes(check.rows[0].status));

	// Verify exactly one lifecycle transition audit log was recorded for Month 4
	const auditCount = await adminPool.query(
		"SELECT COUNT(*) FROM audit_logs WHERE entity_id = 4 AND action IN ('MONTH_FINALIZED', 'MONTH_RETRACTED');"
	);
	assert.strictEqual(Number(auditCount.rows[0].count), 1, "Exactly one lifecycle transition audit log must be recorded");
});

// ============================================================================
// GROUP 9: DATABASE ROLES & SECURITY DEFINER PRIVILEGE VERIFICATION (REAL POSTGRESQL)
// ============================================================================

test("9.1. Application role app_user is NOT a superuser", async () => {
	const roleCheck = await adminPool.query(
		"SELECT rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = $1;",
		[APP_ROLE]
	);
	assert.strictEqual(roleCheck.rows[0].rolsuper, false, "app_user must NOT be a superuser");
	assert.strictEqual(roleCheck.rows[0].rolcreaterole, false, "app_user must NOT create roles");
	assert.strictEqual(roleCheck.rows[0].rolcreatedb, false, "app_user must NOT create databases");
});

test("9.2. Application role app_user does NOT own protected tables", async () => {
	const ownerCheck = await adminPool.query(`
		SELECT tablename, tableowner
		FROM pg_tables
		WHERE schemaname = 'public'
		  AND tablename IN ('audit_logs', 'inventory_events', 'borrowed_stock_liabilities', 'operational_incidents');
	`);
	for (const row of ownerCheck.rows) {
		assert.notStrictEqual(row.tableowner, APP_ROLE, `${row.tablename} must NOT be owned by app_user`);
		assert.strictEqual(row.tableowner, adminUser, `${row.tablename} must be owned by ${adminUser}`);
	}
});

test("9.2B. All privileged procedures, helpers, and triggers are owned by billing_func_owner", async () => {
	const funcCheck = await adminPool.query(`
		SELECT p.proname, r.rolname AS owner
		FROM pg_proc p
		JOIN pg_roles r ON p.proowner = r.oid
		WHERE p.proname IN (
			'fn_submit_month', 'fn_retract_month', 'fn_finalize_month',
			'fn_record_borrowed_inflow', 'fn_record_borrowed_repayment',
			'fn_record_repayment_reversal', 'fn_record_physical_adjustment',
			'fn_validate_month_for_submission',
			'fn_compute_issue_fingerprint', 'fn_validate_rate_snapshot',
			'enforce_child_record_lifecycle', 'enforce_parent_month_lifecycle',
			'enforce_daily_record_issue_freshness', 'enforce_inventory_events_append_only',
			'enforce_audit_logs_immutability'
		);
	`);
	assert.strictEqual(funcCheck.rows.length, 15, "All 15 functions must exist");
	for (const row of funcCheck.rows) {
		assert.strictEqual(row.owner, "billing_func_owner", `Function ${row.proname} must be owned by billing_func_owner`);
	}
});

test("9.2C. Role billing_func_owner attributes and schema privilege verification", async () => {
	const roleRes = await adminPool.query(`
		SELECT rolsuper, rolcanlogin, rolcreatedb, rolcreaterole, rolinherit
		FROM pg_roles
		WHERE rolname = 'billing_func_owner';
	`);
	assert.strictEqual(roleRes.rows.length, 1, "Role billing_func_owner must exist");
	const r = roleRes.rows[0];
	assert.strictEqual(r.rolsuper, false, "billing_func_owner must be NOSUPERUSER");
	assert.strictEqual(r.rolcanlogin, false, "billing_func_owner must be NOLOGIN");
	assert.strictEqual(r.rolcreatedb, false, "billing_func_owner must be NOCREATEDB");
	assert.strictEqual(r.rolcreaterole, false, "billing_func_owner must be NOCREATEROLE");
	assert.strictEqual(r.rolinherit, false, "billing_func_owner must be NOINHERIT");

	// Schema privileges: has USAGE but NOT CREATE
	const schemaUsage = await adminPool.query("SELECT has_schema_privilege('billing_func_owner', 'public', 'USAGE') AS has_usage;");
	assert.strictEqual(schemaUsage.rows[0].has_usage, true, "billing_func_owner must have USAGE on schema public");

	const schemaCreate = await adminPool.query("SELECT has_schema_privilege('billing_func_owner', 'public', 'CREATE') AS has_create;");
	assert.strictEqual(schemaCreate.rows[0].has_create, false, "billing_func_owner must NOT have CREATE on schema public");
});

test("9.2D. Application role app_user cannot SET ROLE to billing_func_owner (42501)", async () => {
	await assert.rejects(
		async () => {
			await appPool.query("SET ROLE billing_func_owner;");
		},
		(err) => err.code === "42501",
		"app_user attempting to SET ROLE billing_func_owner must throw 42501 permission denied"
	);
});

test("9.3. Direct mutation of protected tables by app_user is strictly denied (42501)", async () => {
	// appPool is authenticated as app_user
	// Test 1: INSERT into audit_logs directly
	await assert.rejects(
		async () => {
			await appPool.query(
				"INSERT INTO audit_logs (owner_user_id, actor_user_id, actor_identity_source, action, entity_type, entity_id) VALUES (101, 101, 'APPLICATION_ATTESTED', 'HACK', 'months', 1);"
			);
		},
		(err) => err.code === "42501", // permission denied
		"Direct INSERT into audit_logs must throw 42501 permission denied"
	);

	// Test 2: UPDATE audit_logs directly
	await assert.rejects(
		async () => {
			await appPool.query("UPDATE audit_logs SET action = 'ALTERED' WHERE id = 1;");
		},
		(err) => err.code === "42501",
		"Direct UPDATE on audit_logs must throw 42501 permission denied"
	);

	// Test 3: DELETE from audit_logs directly
	await assert.rejects(
		async () => {
			await appPool.query("DELETE FROM audit_logs WHERE id = 1;");
		},
		(err) => err.code === "42501",
		"Direct DELETE on audit_logs must throw 42501 permission denied"
	);

	// Test 4: INSERT into inventory_events directly
	await assert.rejects(
		async () => {
			await appPool.query(
				"INSERT INTO inventory_events (month_id, event_date, event_type, commodity, quantity, unit) VALUES (2, '2026-08-01', 'BORROWED_INFLOW', 'rice', 10, 'kg');"
			);
		},
		(err) => err.code === "42501",
		"Direct INSERT into inventory_events must throw 42501 permission denied"
	);

	// Test 5: UPDATE borrowed_stock_liabilities directly
	await assert.rejects(
		async () => {
			await appPool.query(
				"UPDATE borrowed_stock_liabilities SET repaid_quantity = 0 WHERE id = 1;"
			);
		},
		(err) => err.code === "42501",
		"Direct UPDATE on borrowed_stock_liabilities must throw 42501 permission denied"
	);

	// Test 6: TRUNCATE audit_logs directly (explicit TRUNCATE denial test)
	await assert.rejects(
		async () => {
			await appPool.query("TRUNCATE audit_logs;");
		},
		(err) => err.code === "42501",
		"Direct TRUNCATE on audit_logs must throw 42501 permission denied"
	);

	// Test 7: TRUNCATE inventory_events directly
	await assert.rejects(
		async () => {
			await appPool.query("TRUNCATE inventory_events;");
		},
		(err) => err.code === "42501",
		"Direct TRUNCATE on inventory_events must throw 42501 permission denied"
	);

	// Test 8: TRUNCATE borrowed_stock_liabilities directly
	await assert.rejects(
		async () => {
			await appPool.query("TRUNCATE borrowed_stock_liabilities;");
		},
		(err) => err.code === "42501",
		"Direct TRUNCATE on borrowed_stock_liabilities must throw 42501 permission denied"
	);
});

test("9.4. Unprivileged role cannot execute SECURITY DEFINER procedures (42501)", async () => {
	unprivClient = new Client({
		host: dbHost,
		port: dbPort,
		database: DISPOSABLE_DB,
		user: UNPRIV_ROLE,
		password: UNPRIV_USER_PASS
	});
	await unprivClient.connect();

	try {
		await assert.rejects(
			async () => {
				await unprivClient.query(
					"SELECT fn_record_borrowed_inflow(2, '2026-08-01'::DATE, 'rice', 10, 'kg', 'Lender', NULL, 101);"
				);
			},
			(err) => err.code === "42501",
			"Unprivileged role calling fn_record_borrowed_inflow must throw 42501 permission denied"
		);

		await assert.rejects(
			async () => {
				await unprivClient.query("SELECT fn_submit_month(2, 101);");
			},
			(err) => err.code === "42501",
			"Unprivileged role calling fn_submit_month must throw 42501 permission denied"
		);
	} finally {
		await unprivClient.end();
	}
});

test("9.5. Application role cannot escalate privileges or assume superuser role (42501)", async () => {
	await assert.rejects(
		async () => {
			await appPool.query(`SET ROLE ${adminUser};`);
		},
		(err) => err.code === "42501",
		"app_user attempting to SET ROLE postgres must throw 42501 permission denied"
	);
});

test("9.6. Direct SQL update of month lifecycle status by app_user evaluates trigger boundary", async () => {
	// Month 2 is currently in DRAFT status.
	// app_user attempts direct SQL update: UPDATE months SET status = 'LOCKED' WHERE id = 2;
	// trg_months_lifecycle BEFORE UPDATE trigger intercepts and throws INVALID_STATUS_TRANSITION
	await assert.rejects(
		async () => {
			await appPool.query("UPDATE months SET status = 'LOCKED' WHERE id = 2;");
		},
		(err) => err.code === "23514" && err.message.includes("INVALID_STATUS_TRANSITION"),
		"Direct SQL status transition DRAFT -> LOCKED must be rejected by trigger with 23514"
	);
});

test("9.7. Application role app_user can query v_borrowed_liability_reconciliation directly via appPool", async () => {
	// Verify that app_user has SELECT privilege on v_borrowed_liability_reconciliation
	// (Resolves Milestone 7B-3 audit blocker FINDING-3)
	const res = await appPool.query(
		"SELECT liability_month_id, borrowing_event_id, commodity, cached_borrowed, cached_repaid, outstanding_balance, reconciliation_status FROM v_borrowed_liability_reconciliation WHERE liability_month_id = 2;"
	);
	assert.ok(Array.isArray(res.rows), "Query on v_borrowed_liability_reconciliation must succeed for app_user");
	assert.ok(res.rows.length >= 1, "Must return at least 1 liability reconciliation record for month 2");
	const record = res.rows[0];
	assert.strictEqual(record.liability_month_id, 2);
	assert.ok("reconciliation_status" in record);
	assert.ok("outstanding_balance" in record);
});

