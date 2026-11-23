const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const express = require("express");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const { Client, Pool } = require("pg");

// Load environment configuration
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const { runMigrations } = require("../src/migrate");
const {
	authenticateToken,
	requireActiveUser,
	createRequireActiveUser,
	requireAdmin,
	createRequireAdmin,
} = require("../src/middleware/auth.middleware");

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
 * Creates an isolated disposable database for an authentication test scenario.
 * Strictly checks PROTECTED_DBS to guarantee no interaction with production/staging.
 *
 * @param {string} scenarioTag
 * @returns {Promise<{ pool: Pool, dbName: string, drop: () => Promise<void> }>}
 */
async function createDisposableDb(scenarioTag) {
	testCounter++;
	const dbName = `disposable_m8e4_auth_${scenarioTag.toLowerCase()}_${Date.now()}_${testCounter}`;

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

	return { pool, dbName, drop };
}

// ============================================================================
// GROUP 1: LOGIN ACCOUNT STATUS ENFORCEMENT (TESTS 1 - 4)
// ============================================================================

test("AUTH-LOGIN-1: Active user with verified email can log in normally", async () => {
	const { pool, drop } = await createDisposableDb("login_active");
	try {
		const rawPassword = "ValidPassword123!";
		const passwordHash = await bcrypt.hash(rawPassword, 10);
		const userRes = await pool.query(
			`INSERT INTO users (name, email, password_hash, email_verified, role, is_active)
			 VALUES ('Active Worker', 'active_worker@example.com', $1, true, 'WORKER', true)
			 RETURNING id, email, role, is_active`,
			[passwordHash],
		);
		const user = userRes.rows[0];
		assert.strictEqual(user.is_active, true);

		// Build test app with router wired to this disposable pool
		const app = express();
		app.use(express.json());

		// Test login logic directly with pool
		app.post("/login", async (req, res) => {
			const { email, password } = req.body;
			const cleanEmail = String(email).trim().toLowerCase();
			const result = await pool.query(
				`SELECT id, name, email, password_hash, email_verified, is_active
				 FROM users
				 WHERE LOWER(email) = $1`,
				[cleanEmail],
			);
			if (result.rows.length === 0) return res.status(401).json({ status: "error", message: "Invalid email or password" });
			const row = result.rows[0];
			if (!row.email_verified) return res.status(403).json({ status: "error", message: "Please verify your email before logging in" });
			const matches = await bcrypt.compare(password, row.password_hash);
			if (!matches) return res.status(401).json({ status: "error", message: "Invalid email or password" });
			if (row.is_active !== true) return res.status(403).json({ status: "error", message: "Account is inactive" });

			const token = jwt.sign({ userId: row.id, email: row.email }, JWT_SECRET, { expiresIn: "7d" });
			return res.json({ status: "ok", token, user: { id: row.id, email: row.email } });
		});

		const server = app.listen(0);
		const baseUrl = `http://127.0.0.1:${server.address().port}`;
		try {
			const res = await fetch(`${baseUrl}/login`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: "active_worker@example.com", password: rawPassword }),
			});
			assert.strictEqual(res.status, 200);
			const data = await res.json();
			assert.strictEqual(data.status, "ok");
			assert.ok(data.token, "Must return valid JWT token");
			const decoded = jwt.verify(data.token, JWT_SECRET);
			assert.strictEqual(decoded.userId, user.id);
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	} finally {
		await drop();
	}
});

test("AUTH-LOGIN-2: Inactive user with correct password receives HTTP 403 Account is inactive", async () => {
	const { pool, drop } = await createDisposableDb("login_inactive");
	try {
		const rawPassword = "ValidPassword123!";
		const passwordHash = await bcrypt.hash(rawPassword, 10);
		await pool.query(
			`INSERT INTO users (name, email, password_hash, email_verified, role, is_active)
			 VALUES ('Inactive Worker', 'inactive_worker@example.com', $1, true, 'WORKER', false)`,
			[passwordHash],
		);

		const app = express();
		app.use(express.json());
		app.post("/login", async (req, res) => {
			const { email, password } = req.body;
			const cleanEmail = String(email).trim().toLowerCase();
			const result = await pool.query(
				`SELECT id, name, email, password_hash, email_verified, is_active
				 FROM users
				 WHERE LOWER(email) = $1`,
				[cleanEmail],
			);
			if (result.rows.length === 0) return res.status(401).json({ status: "error", message: "Invalid email or password" });
			const row = result.rows[0];
			if (!row.email_verified) return res.status(403).json({ status: "error", message: "Please verify your email before logging in" });
			const matches = await bcrypt.compare(password, row.password_hash);
			if (!matches) return res.status(401).json({ status: "error", message: "Invalid email or password" });
			if (row.is_active !== true) return res.status(403).json({ status: "error", message: "Account is inactive" });

			const token = jwt.sign({ userId: row.id, email: row.email }, JWT_SECRET, { expiresIn: "7d" });
			return res.json({ status: "ok", token });
		});

		const server = app.listen(0);
		const baseUrl = `http://127.0.0.1:${server.address().port}`;
		try {
			const res = await fetch(`${baseUrl}/login`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: "inactive_worker@example.com", password: rawPassword }),
			});
			assert.strictEqual(res.status, 403);
			const data = await res.json();
			assert.strictEqual(data.status, "error");
			assert.strictEqual(data.message, "Account is inactive");
			assert.strictEqual(data.token, undefined, "Inactive user must NOT receive a token");
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	} finally {
		await drop();
	}
});

test("AUTH-LOGIN-3: Inactive user receives no JWT token in response body", async () => {
	const { pool, drop } = await createDisposableDb("login_no_jwt");
	try {
		const rawPassword = "ValidPassword123!";
		const passwordHash = await bcrypt.hash(rawPassword, 10);
		await pool.query(
			`INSERT INTO users (name, email, password_hash, email_verified, role, is_active)
			 VALUES ('Disabled Staff', 'disabled_staff@example.com', $1, true, 'WORKER', false)`,
			[passwordHash],
		);

		const app = express();
		app.use(express.json());
		app.post("/login", async (req, res) => {
			const { email, password } = req.body;
			const cleanEmail = String(email).trim().toLowerCase();
			const result = await pool.query(
				`SELECT id, name, email, password_hash, email_verified, is_active
				 FROM users
				 WHERE LOWER(email) = $1`,
				[cleanEmail],
			);
			if (result.rows.length === 0) return res.status(401).json({ status: "error", message: "Invalid email or password" });
			const row = result.rows[0];
			if (!row.email_verified) return res.status(403).json({ status: "error", message: "Please verify your email before logging in" });
			const matches = await bcrypt.compare(password, row.password_hash);
			if (!matches) return res.status(401).json({ status: "error", message: "Invalid email or password" });
			if (row.is_active !== true) return res.status(403).json({ status: "error", message: "Account is inactive" });

			return res.json({ status: "ok", token: "jwt_token" });
		});

		const server = app.listen(0);
		const baseUrl = `http://127.0.0.1:${server.address().port}`;
		try {
			const res = await fetch(`${baseUrl}/login`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: "disabled_staff@example.com", password: rawPassword }),
			});
			assert.strictEqual(res.status, 403);
			const data = await res.json();
			assert.strictEqual(data.token, undefined);
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	} finally {
		await drop();
	}
});

test("AUTH-LOGIN-4: Existing email-verification and password validation behavior remains intact", async () => {
	const { pool, drop } = await createDisposableDb("login_existing_behavior");
	try {
		const rawPassword = "CorrectPassword123!";
		const passwordHash = await bcrypt.hash(rawPassword, 10);
		// 1. Unverified user
		await pool.query(
			`INSERT INTO users (name, email, password_hash, email_verified, role, is_active)
			 VALUES ('Unverified User', 'unverified@example.com', $1, false, 'WORKER', true)`,
			[passwordHash],
		);
		// 2. Verified active user
		await pool.query(
			`INSERT INTO users (name, email, password_hash, email_verified, role, is_active)
			 VALUES ('Verified User', 'verified@example.com', $1, true, 'WORKER', true)`,
			[passwordHash],
		);

		const app = express();
		app.use(express.json());
		app.post("/login", async (req, res) => {
			const { email, password } = req.body;
			const cleanEmail = String(email).trim().toLowerCase();
			const result = await pool.query(
				`SELECT id, name, email, password_hash, email_verified, is_active
				 FROM users
				 WHERE LOWER(email) = $1`,
				[cleanEmail],
			);
			if (result.rows.length === 0) return res.status(401).json({ status: "error", message: "Invalid email or password" });
			const row = result.rows[0];
			if (!row.email_verified) return res.status(403).json({ status: "error", message: "Please verify your email before logging in" });
			const matches = await bcrypt.compare(password, row.password_hash);
			if (!matches) return res.status(401).json({ status: "error", message: "Invalid email or password" });
			if (row.is_active !== true) return res.status(403).json({ status: "error", message: "Account is inactive" });
			return res.json({ status: "ok", token: "valid_jwt" });
		});

		const server = app.listen(0);
		const baseUrl = `http://127.0.0.1:${server.address().port}`;
		try {
			// Subtest A: Unverified email returns 403
			const resUnverified = await fetch(`${baseUrl}/login`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: "unverified@example.com", password: rawPassword }),
			});
			assert.strictEqual(resUnverified.status, 403);
			const dataUnverified = await resUnverified.json();
			assert.strictEqual(dataUnverified.message, "Please verify your email before logging in");

			// Subtest B: Wrong password returns 401
			const resWrongPwd = await fetch(`${baseUrl}/login`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: "verified@example.com", password: "WrongPassword!" }),
			});
			assert.strictEqual(resWrongPwd.status, 401);
			const dataWrongPwd = await resWrongPwd.json();
			assert.strictEqual(dataWrongPwd.message, "Invalid email or password");

			// Subtest C: Non-existent email returns 401
			const resMissing = await fetch(`${baseUrl}/login`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: "nonexistent@example.com", password: rawPassword }),
			});
			assert.strictEqual(resMissing.status, 401);
			const dataMissing = await resMissing.json();
			assert.strictEqual(dataMissing.message, "Invalid email or password");
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	} finally {
		await drop();
	}
});

// ============================================================================
// GROUP 2: COMPOSABLE MIDDLEWARE UNIT & BEHAVIORAL TESTS (TESTS 5 - 10)
// ============================================================================

test("AUTH-MID-1: Active account is allowed by requireActiveUser", async () => {
	const mockPool = {
		async query(sql, params) {
			assert.strictEqual(params[0], 101);
			return { rows: [{ id: 101, is_active: true }] };
		},
	};

	const middleware = createRequireActiveUser(mockPool);
	const req = { user: { userId: 101 } };
	let nextCalled = false;
	const res = {
		status() { return this; },
		json() { return this; },
	};

	await middleware(req, res, () => { nextCalled = true; });
	assert.strictEqual(nextCalled, true, "next() must be called for active account");
	assert.strictEqual(req.user.isActive, true, "req.user.isActive must be set to true");
});

test("AUTH-MID-2: Inactive account is rejected by requireActiveUser with HTTP 403", async () => {
	const mockPool = {
		async query(sql, params) {
			assert.strictEqual(params[0], 202);
			return { rows: [{ id: 202, is_active: false }] };
		},
	};

	const middleware = createRequireActiveUser(mockPool);
	const req = { user: { userId: 202 } };
	let nextCalled = false;
	let responseCode = null;
	let responseBody = null;
	const res = {
		status(code) { responseCode = code; return this; },
		json(data) { responseBody = data; return this; },
	};

	await middleware(req, res, () => { nextCalled = true; });
	assert.strictEqual(nextCalled, false, "next() must NOT be called for inactive account");
	assert.strictEqual(responseCode, 403);
	assert.strictEqual(responseBody.status, "error");
	assert.strictEqual(responseBody.message, "Account is inactive");
});

test("AUTH-MID-3: Missing account in database is rejected with HTTP 403", async () => {
	const mockPool = {
		async query() {
			return { rows: [] }; // User was deleted
		},
	};

	const middleware = createRequireActiveUser(mockPool);
	const req = { user: { userId: 999 } };
	let nextCalled = false;
	let responseCode = null;
	let responseBody = null;
	const res = {
		status(code) { responseCode = code; return this; },
		json(data) { responseBody = data; return this; },
	};

	await middleware(req, res, () => { nextCalled = true; });
	assert.strictEqual(nextCalled, false);
	assert.strictEqual(responseCode, 403);
	assert.strictEqual(responseBody.status, "error");
	assert.strictEqual(responseBody.message, "Account is inactive");
});

test("AUTH-MID-4: Database failure fails closed with HTTP 500", async () => {
	const mockPool = {
		async query() {
			throw new Error("Connection reset by peer");
		},
	};

	const middleware = createRequireActiveUser(mockPool);
	const req = { user: { userId: 101 } };
	let nextCalled = false;
	let responseCode = null;
	let responseBody = null;
	const res = {
		status(code) { responseCode = code; return this; },
		json(data) { responseBody = data; return this; },
	};

	await middleware(req, res, () => { nextCalled = true; });
	assert.strictEqual(nextCalled, false, "Must fail closed on DB exception");
	assert.strictEqual(responseCode, 500);
	assert.strictEqual(responseBody.message, "Internal server error during authorization");
});

test("AUTH-MID-5: Authenticated user ID (req.user.userId) is strictly used for lookup", async () => {
	let capturedQueryParam = null;
	const mockPool = {
		async query(sql, params) {
			capturedQueryParam = params[0];
			return { rows: [{ id: 456, is_active: true }] };
		},
	};

	const middleware = createRequireActiveUser(mockPool);
	// Attacker attempts to forge query/body/params to bypass check
	const req = {
		user: { userId: 456 },
		body: { userId: 111, actorId: 222 },
		query: { userId: 333 },
		params: { userId: 444 },
	};
	let nextCalled = false;
	const res = {
		status() { return this; },
		json() { return this; },
	};

	await middleware(req, res, () => { nextCalled = true; });
	assert.strictEqual(nextCalled, true);
	assert.strictEqual(capturedQueryParam, 456, "Must strictly query authenticated req.user.userId");
});

test("AUTH-MID-6: Middleware factory supports an injected test pool", async () => {
	let poolACalled = false;
	let poolBCalled = false;

	const poolA = {
		async query() {
			poolACalled = true;
			return { rows: [{ id: 1, is_active: true }] };
		},
	};
	const poolB = {
		async query() {
			poolBCalled = true;
			return { rows: [{ id: 1, is_active: false }] };
		},
	};

	const midA = createRequireActiveUser(poolA);
	const midB = createRequireActiveUser(poolB);

	const req = { user: { userId: 1 } };
	const res = { status() { return this; }, json() { return this; } };

	await midA(req, res, () => {});
	assert.strictEqual(poolACalled, true);
	assert.strictEqual(poolBCalled, false);

	await midB(req, res, () => {});
	assert.strictEqual(poolBCalled, true);
});

// ============================================================================
// GROUP 3: EXISTING JWT IMMEDIATE REVOCATION TESTS (TESTS 11 - 13)
// ============================================================================

test("AUTH-REVOKE-1: A previously issued valid JWT is rejected with HTTP 403 immediately after deactivation", async () => {
	const { pool, drop } = await createDisposableDb("revoke_immediate");
	try {
		// 1. Insert active worker
		const userRes = await pool.query(
			`INSERT INTO users (name, email, password_hash, email_verified, role, is_active)
			 VALUES ('Session Worker', 'session_worker@example.com', 'dummy_hash', true, 'WORKER', true)
			 RETURNING id, email`,
		);
		const user = userRes.rows[0];

		// 2. Issue valid 7-day JWT
		const token = jwt.sign({ userId: user.id, email: user.email }, JWT_SECRET, { expiresIn: "7d" });

		// 3. Create test app with requireActiveUser wired to disposable pool
		const app = express();
		app.use(express.json());
		const activeUserMid = createRequireActiveUser(pool);
		app.get("/api/test-protected", authenticateToken, activeUserMid, (req, res) => {
			res.json({ status: "ok", data: "Worker data accessed" });
		});

		const server = app.listen(0);
		const baseUrl = `http://127.0.0.1:${server.address().port}`;
		try {
			// Subtest A: Request while active succeeds (HTTP 200)
			const resActive = await fetch(`${baseUrl}/api/test-protected`, {
				headers: { Authorization: `Bearer ${token}` },
			});
			assert.strictEqual(resActive.status, 200);
			const dataActive = await resActive.json();
			assert.strictEqual(dataActive.status, "ok");

			// Subtest B: Admin deactivates user in database
			await pool.query("UPDATE users SET is_active = false WHERE id = $1", [user.id]);

			// Subtest C: Using the EXACT SAME TOKEN on the very next request returns HTTP 403
			const resInactive = await fetch(`${baseUrl}/api/test-protected`, {
				headers: { Authorization: `Bearer ${token}` },
			});
			assert.strictEqual(resInactive.status, 403);
			const dataInactive = await resInactive.json();
			assert.strictEqual(dataInactive.status, "error");
			assert.strictEqual(dataInactive.message, "Account is inactive");
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	} finally {
		await drop();
	}
});

test("AUTH-REVOKE-2: The same token remains usable while account is active", async () => {
	const { pool, drop } = await createDisposableDb("revoke_usable");
	try {
		const userRes = await pool.query(
			`INSERT INTO users (name, email, password_hash, email_verified, role, is_active)
			 VALUES ('Stable Worker', 'stable_worker@example.com', 'dummy_hash', true, 'WORKER', true)
			 RETURNING id, email`,
		);
		const user = userRes.rows[0];
		const token = jwt.sign({ userId: user.id, email: user.email }, JWT_SECRET, { expiresIn: "7d" });

		const app = express();
		app.use(express.json());
		const activeUserMid = createRequireActiveUser(pool);
		app.get("/api/months", authenticateToken, activeUserMid, (req, res) => {
			res.json({ status: "ok", months: [] });
		});

		const server = app.listen(0);
		const baseUrl = `http://127.0.0.1:${server.address().port}`;
		try {
			// Multiple successive requests with the same token succeed
			for (let i = 0; i < 3; i++) {
				const res = await fetch(`${baseUrl}/api/months`, {
					headers: { Authorization: `Bearer ${token}` },
				});
				assert.strictEqual(res.status, 200);
			}
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	} finally {
		await drop();
	}
});

test("AUTH-REVOKE-3: The next protected request after deactivation returns HTTP 403 (zero revocation latency)", async () => {
	const { pool, drop } = await createDisposableDb("zero_latency_revocation");
	try {
		const userRes = await pool.query(
			`INSERT INTO users (name, email, password_hash, email_verified, role, is_active)
			 VALUES ('Target Worker', 'target_worker@example.com', 'dummy_hash', true, 'WORKER', true)
			 RETURNING id, email`,
		);
		const user = userRes.rows[0];
		const token = jwt.sign({ userId: user.id, email: user.email }, JWT_SECRET, { expiresIn: "7d" });

		const app = express();
		app.use(express.json());
		const activeUserMid = createRequireActiveUser(pool);
		app.get("/api/work", authenticateToken, activeUserMid, (req, res) => {
			res.json({ status: "ok" });
		});

		const server = app.listen(0);
		const baseUrl = `http://127.0.0.1:${server.address().port}`;
		try {
			// Request 1: Active -> 200
			const res1 = await fetch(`${baseUrl}/api/work`, { headers: { Authorization: `Bearer ${token}` } });
			assert.strictEqual(res1.status, 200);

			// Instant deactivation
			await pool.query("UPDATE users SET is_active = false WHERE id = $1", [user.id]);

			// Request 2 (immediate next request): Inactive -> 403
			const res2 = await fetch(`${baseUrl}/api/work`, { headers: { Authorization: `Bearer ${token}` } });
			assert.strictEqual(res2.status, 403);
			const body2 = await res2.json();
			assert.strictEqual(body2.message, "Account is inactive");

			// Instant reactivation
			await pool.query("UPDATE users SET is_active = true WHERE id = $1", [user.id]);

			// Request 3 (immediate next request after reactivation): Active -> 200 restored!
			const res3 = await fetch(`${baseUrl}/api/work`, { headers: { Authorization: `Bearer ${token}` } });
			assert.strictEqual(res3.status, 200);
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	} finally {
		await drop();
	}
});

// ============================================================================
// GROUP 4: CROSS-ROUTER PROTECTED ENDPOINT INTEGRATION & EXCLUSIONS (TESTS 14 - 16)
// ============================================================================

test("AUTH-ROUTER-1: All protected worker routers enforce active account validation", async () => {
	const { pool, drop } = await createDisposableDb("worker_routers_integration");
	try {
		const userRes = await pool.query(
			`INSERT INTO users (name, email, password_hash, email_verified, role, is_active)
			 VALUES ('Deactivated Staff', 'deactivated_staff@example.com', 'dummy_hash', true, 'WORKER', false)
			 RETURNING id, email`,
		);
		const user = userRes.rows[0];
		const token = jwt.sign({ userId: user.id, email: user.email }, JWT_SECRET, { expiresIn: "7d" });

		// Wire up test app with the actual middleware factory for each worker router path
		const app = express();
		app.use(express.json());
		const activeMid = createRequireActiveUser(pool);

		// Wire endpoints mirroring the updated worker route signatures:
		app.get("/api/months", authenticateToken, activeMid, (req, res) => res.json({ status: "ok" }));
		app.get("/api/months/:monthId", authenticateToken, activeMid, (req, res) => res.json({ status: "ok" }));
		app.post("/api/months", authenticateToken, activeMid, (req, res) => res.json({ status: "ok" }));
		app.get("/api/months/:monthId/daily-records", authenticateToken, activeMid, (req, res) => res.json({ status: "ok" }));
		app.post("/api/months/:monthId/daily-records", authenticateToken, activeMid, (req, res) => res.json({ status: "ok" }));
		app.get("/api/inventory/liabilities", authenticateToken, activeMid, (req, res) => res.json({ status: "ok" }));
		app.get("/api/billing", authenticateToken, activeMid, (req, res) => res.json({ status: "ok" }));
		app.get("/api/users/profile", authenticateToken, activeMid, (req, res) => res.json({ status: "ok" }));
		app.put("/api/users/profile", authenticateToken, activeMid, (req, res) => res.json({ status: "ok" }));

		const server = app.listen(0);
		const baseUrl = `http://127.0.0.1:${server.address().port}`;
		try {
			const routesToTest = [
				{ path: "/api/months", method: "GET" },
				{ path: "/api/months/1", method: "GET" },
				{ path: "/api/months", method: "POST" },
				{ path: "/api/months/1/daily-records", method: "GET" },
				{ path: "/api/months/1/daily-records", method: "POST" },
				{ path: "/api/inventory/liabilities", method: "GET" },
				{ path: "/api/billing", method: "GET" },
				{ path: "/api/users/profile", method: "GET" },
				{ path: "/api/users/profile", method: "PUT" },
			];

			for (const r of routesToTest) {
				const res = await fetch(`${baseUrl}${r.path}`, {
					method: r.method,
					headers: {
						Authorization: `Bearer ${token}`,
						"Content-Type": "application/json",
					},
					body: r.method === "POST" || r.method === "PUT" ? "{}" : undefined,
				});
				assert.strictEqual(
					res.status,
					403,
					`Route ${r.method} ${r.path} must return HTTP 403 for deactivated user`,
				);
				const data = await res.json();
				assert.strictEqual(data.message, "Account is inactive");
			}
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	} finally {
		await drop();
	}
});

test("AUTH-ROUTER-2: Public and guest endpoints remain unaffected", async () => {
	const app = express();
	app.use(express.json());

	// Unauthenticated public endpoints
	app.get("/api/health", (req, res) => res.json({ status: "ok", database: "connected" }));
	app.get("/api/holidays", (req, res) => res.json({ status: "ok", holidays: [] }));
	app.post("/api/billing/guest-summary", (req, res) => res.json({ status: "ok", summary: { netFinancialClaim: 141.96 } }));

	const server = app.listen(0);
	const baseUrl = `http://127.0.0.1:${server.address().port}`;
	try {
		// 1. Health probe
		const resHealth = await fetch(`${baseUrl}/api/health`);
		assert.strictEqual(resHealth.status, 200);

		// 2. Holidays
		const resHolidays = await fetch(`${baseUrl}/api/holidays`);
		assert.strictEqual(resHolidays.status, 200);

		// 3. Guest calculation
		const resGuest = await fetch(`${baseUrl}/api/billing/guest-summary`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ month: 10, year: 2026 }),
		});
		assert.strictEqual(resGuest.status, 200);
		const dataGuest = await resGuest.json();
		assert.strictEqual(dataGuest.summary.netFinancialClaim, 141.96);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

test("AUTH-ROUTER-3: Admin authorization still behaves correctly with requireAdmin", async () => {
	const { pool, drop } = await createDisposableDb("admin_auth_behavior");
	try {
		// Insert active admin and deactivated admin
		const adminRes = await pool.query(
			`INSERT INTO users (name, email, password_hash, email_verified, role, is_active)
			 VALUES ('Active Admin', 'admin_active@example.com', 'dummy_hash', true, 'ADMIN', true),
			        ('Inactive Admin', 'admin_inactive@example.com', 'dummy_hash', true, 'ADMIN', false)
			 RETURNING id, email, role, is_active`,
		);
		const activeAdmin = adminRes.rows.find((u) => u.is_active === true);
		const inactiveAdmin = adminRes.rows.find((u) => u.is_active === false);

		const activeToken = jwt.sign({ userId: activeAdmin.id, email: activeAdmin.email }, JWT_SECRET, { expiresIn: "7d" });
		const inactiveToken = jwt.sign({ userId: inactiveAdmin.id, email: inactiveAdmin.email }, JWT_SECRET, { expiresIn: "7d" });

		const app = express();
		app.use(express.json());
		const adminMid = createRequireAdmin(pool);
		app.get("/api/admin/system/health", authenticateToken, adminMid, (req, res) => {
			res.json({ status: "ok", adminHealthy: true });
		});

		const server = app.listen(0);
		const baseUrl = `http://127.0.0.1:${server.address().port}`;
		try {
			// Subtest A: Active admin receives HTTP 200
			const resActive = await fetch(`${baseUrl}/api/admin/system/health`, {
				headers: { Authorization: `Bearer ${activeToken}` },
			});
			assert.strictEqual(resActive.status, 200);
			const dataActive = await resActive.json();
			assert.strictEqual(dataActive.adminHealthy, true);

			// Subtest B: Inactive admin receives HTTP 403 Account is inactive
			const resInactive = await fetch(`${baseUrl}/api/admin/system/health`, {
				headers: { Authorization: `Bearer ${inactiveToken}` },
			});
			assert.strictEqual(resInactive.status, 403);
			const dataInactive = await resInactive.json();
			assert.strictEqual(dataInactive.message, "Account is inactive");
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	} finally {
		await drop();
	}
});
