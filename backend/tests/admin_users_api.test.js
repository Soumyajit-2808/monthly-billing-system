const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");

const { createAdminRouter } = require("../src/routes/admin.routes");
const { escapeSqlWildcards } = require("../src/utils/sanitizer");

const JWT_SECRET = process.env.JWT_SECRET || "default_test_jwt_secret_xyz123";

function createToken(payload) {
	return jwt.sign(payload, JWT_SECRET, { expiresIn: "1h" });
}

function createMockPool({
	adminUser = { id: 1, role: "ADMIN", is_active: true, token_version: 1 },
	count = 1,
	rows = [
		{
			id: 12,
			name: "Ananya Sharma",
			email: "ananya.worker@example.com",
			role: "WORKER",
			is_active: true,
			email_verified: true,
			created_at: "2026-03-15T09:30:00.000Z",
			password_changed_at: "2026-11-20T14:15:00.000Z",
			centre_name: "Rampur Anganwadi",
			centre_no: "236",
			awc_code: "WB-ICDS-236",
			project_name: "Kashipur ICDS",
			district: "Purulia",
		},
	],
	onQuery = null,
	dbError = null,
} = {}) {
	const executedQueries = [];

	return {
		executedQueries,
		async query(sql, params) {
			executedQueries.push({ sql, params });

			if (dbError) {
				throw dbError;
			}

			if (onQuery) {
				const customRes = onQuery(sql, params);
				if (customRes !== undefined) return customRes;
			}

			// Admin middleware auth query
			if (sql.includes("SELECT id, role, is_active, token_version FROM users WHERE id = $1")) {
				if (!adminUser) return { rows: [] };
				return { rows: [adminUser] };
			}

			// Total count query
			if (sql.includes("COUNT(u.id)::int AS total")) {
				return { rows: [{ total: count }] };
			}

			// Data query
			if (sql.includes("FROM public.users u") && sql.includes("LEFT JOIN public.user_profiles p")) {
				return { rows };
			}

			return { rows: [] };
		},
	};
}

async function withTestServer(mockPool, fn) {
	const app = express();
	app.use(express.json());
	const router = createAdminRouter(mockPool);
	app.use("/api/admin", router);

	let server;
	await new Promise((resolve) => {
		server = app.listen(0, resolve);
	});
	const port = server.address().port;
	const baseUrl = `http://127.0.0.1:${port}/api/admin/users`;

	try {
		await fn(baseUrl);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
}

// ============================================================================
// 1. WILDCARD ESCAPING UNIT TESTS
// ============================================================================

test("WILDCARD-1: escapeSqlWildcards escapes %, _ and \\ safely", () => {
	assert.strictEqual(escapeSqlWildcards("100%_pure\\test"), "100\\%\\_pure\\\\test");
	assert.strictEqual(escapeSqlWildcards("normal text"), "normal text");
	assert.strictEqual(escapeSqlWildcards("   padded   "), "padded");
	assert.strictEqual(escapeSqlWildcards(""), "");
	assert.strictEqual(escapeSqlWildcards(null), "");
	assert.strictEqual(escapeSqlWildcards(123), "");
});

// ============================================================================
// 2. AUTHORIZATION CONTRACT TESTS
// ============================================================================

test("AUTH-USR-1: Unauthenticated request without token returns HTTP 401", async () => {
	const mockPool = createMockPool();
	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl);
		assert.strictEqual(res.status, 401);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(data.message, "Authentication required");
	});
});

test("AUTH-USR-2: Worker role receives HTTP 403 Administrative privileges required", async () => {
	const mockPool = createMockPool({
		adminUser: { id: 2, role: "WORKER", is_active: true, token_version: 1 },
	});
	const token = createToken({ userId: 2, email: "worker@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.strictEqual(res.status, 403);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(data.message, "Administrative privileges required");
	});
});

test("AUTH-USR-3: Inactive admin account receives HTTP 403 Account is inactive", async () => {
	const mockPool = createMockPool({
		adminUser: { id: 3, role: "ADMIN", is_active: false, token_version: 1 },
	});
	const token = createToken({ userId: 3, email: "inactive_admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.strictEqual(res.status, 403);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(data.message, "Account is inactive");
	});
});

test("AUTH-USR-4: Missing admin account receives HTTP 403 Account is inactive (8E-4 contract)", async () => {
	const mockPool = createMockPool({ adminUser: null });
	const token = createToken({ userId: 999, email: "deleted@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.strictEqual(res.status, 403);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(data.message, "Account is inactive");
	});
});

test("AUTH-USR-5: Stale JWT tokenVersion receives HTTP 401 Session invalidated", async () => {
	const mockPool = createMockPool({
		adminUser: { id: 1, role: "ADMIN", is_active: true, token_version: 2 },
	});
	const staleToken = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			headers: { Authorization: `Bearer ${staleToken}` },
		});
		assert.strictEqual(res.status, 401);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(data.message, "Session has been invalidated. Please log in again.");
	});
});

// ============================================================================
// 3. ADMIN USER QUERY SUCCESS & RESPONSE CONTRACT
// ============================================================================

test("AUTH-USR-6: Active admin successfully queries users with default pagination and profile", async () => {
	const mockPool = createMockPool({
		count: 1,
		rows: [
			{
				id: 12,
				name: "Ananya Sharma",
				email: "ananya.worker@example.com",
				role: "WORKER",
				is_active: true,
				email_verified: true,
				created_at: "2026-03-15T09:30:00.000Z",
				password_changed_at: "2026-11-20T14:15:00.000Z",
				centre_name: "Rampur Anganwadi",
				centre_no: "236",
				awc_code: "WB-ICDS-236",
				project_name: "Kashipur ICDS",
				district: "Purulia",
			},
		],
	});
	const token = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.strictEqual(res.status, 200);
		const json = await res.json();

		assert.strictEqual(json.status, "ok");
		assert.strictEqual(json.data.pagination.total, 1);
		assert.strictEqual(json.data.pagination.page, 1);
		assert.strictEqual(json.data.pagination.limit, 20);
		assert.strictEqual(json.data.pagination.totalPages, 1);

		assert.strictEqual(json.data.users.length, 1);
		const user = json.data.users[0];
		assert.strictEqual(user.id, 12);
		assert.strictEqual(user.name, "Ananya Sharma");
		assert.strictEqual(user.email, "ananya.worker@example.com");
		assert.strictEqual(user.role, "WORKER");
		assert.strictEqual(user.is_active, true);
		assert.strictEqual(user.email_verified, true);
		assert.strictEqual(user.created_at, "2026-03-15T09:30:00.000Z");
		assert.strictEqual(user.password_changed_at, "2026-11-20T14:15:00.000Z");
		assert.deepStrictEqual(user.profile, {
			centre_name: "Rampur Anganwadi",
			centre_no: "236",
			awc_code: "WB-ICDS-236",
			project_name: "Kashipur ICDS",
			district: "Purulia",
		});
	});
});

test("AUTH-USR-7: User without profile returns profile: null", async () => {
	const mockPool = createMockPool({
		count: 1,
		rows: [
			{
				id: 1,
				name: "Super Admin",
				email: "admin@example.com",
				role: "ADMIN",
				is_active: true,
				email_verified: true,
				created_at: "2026-01-01T00:00:00.000Z",
				password_changed_at: null,
				centre_name: null,
				centre_no: null,
				awc_code: null,
				project_name: null,
				district: null,
			},
		],
	});
	const token = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.strictEqual(res.status, 200);
		const json = await res.json();
		assert.strictEqual(json.data.users[0].profile, null);
	});
});

// ============================================================================
// 4. SENSITIVE CREDENTIAL EXCLUSION
// ============================================================================

test("AUTH-USR-8: Response strictly omits password_hash, token_version, and reset tokens", async () => {
	const mockPool = createMockPool({
		count: 1,
		rows: [
			{
				id: 12,
				name: "Ananya Sharma",
				email: "ananya.worker@example.com",
				role: "WORKER",
				is_active: true,
				email_verified: true,
				created_at: "2026-03-15T09:30:00.000Z",
				password_changed_at: null,
				centre_name: null,
				centre_no: null,
				awc_code: null,
				project_name: null,
				district: null,
			},
		],
	});
	const token = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			headers: { Authorization: `Bearer ${token}` },
		});
		const json = await res.json();
		const user = json.data.users[0];

		assert.strictEqual(user.password_hash, undefined, "password_hash must never be exposed");
		assert.strictEqual(user.token_version, undefined, "token_version must never be exposed");
		assert.strictEqual(user.password_reset_token_hash, undefined, "password_reset_token_hash must never be exposed");
		assert.strictEqual(user.password_reset_expires_at, undefined, "password_reset_expires_at must never be exposed");
		assert.strictEqual(user.verification_token, undefined, "verification_token must never be exposed");
		assert.strictEqual(user.otp, undefined, "otp must never be exposed");
	});
});

// ============================================================================
// 5. QUERY PARAMETER VALIDATION & CONSTRAINTS
// ============================================================================

test("AUTH-USR-9: Invalid page parameter returns HTTP 400", async () => {
	const mockPool = createMockPool();
	const token = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		for (const invalidPage of ["0", "-5", "abc", "1.5"]) {
			const res = await fetch(`${baseUrl}?page=${invalidPage}`, {
				headers: { Authorization: `Bearer ${token}` },
			});
			assert.strictEqual(res.status, 400, `Page '${invalidPage}' must be rejected with 400`);
			const data = await res.json();
			assert.strictEqual(data.status, "error");
			assert.match(data.message, /Invalid page parameter/i);
		}
	});
});

test("AUTH-USR-10: Invalid limit parameter returns HTTP 400", async () => {
	const mockPool = createMockPool();
	const token = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		for (const invalidLimit of ["0", "-1", "101", "abc", "20.5"]) {
			const res = await fetch(`${baseUrl}?limit=${invalidLimit}`, {
				headers: { Authorization: `Bearer ${token}` },
			});
			assert.strictEqual(res.status, 400, `Limit '${invalidLimit}' must be rejected with 400`);
			const data = await res.json();
			assert.strictEqual(data.status, "error");
			assert.match(data.message, /Invalid limit parameter/i);
		}
	});
});

test("AUTH-USR-11: Maximum page size of 100 is accepted", async () => {
	const mockPool = createMockPool();
	const token = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(`${baseUrl}?limit=100`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.strictEqual(res.status, 200);
		const json = await res.json();
		assert.strictEqual(json.data.pagination.limit, 100);
	});
});

test("AUTH-USR-12: Invalid role parameter returns HTTP 400", async () => {
	const mockPool = createMockPool();
	const token = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		for (const invalidRole of ["SUPERADMIN", "GUEST", "worker1", "123"]) {
			const res = await fetch(`${baseUrl}?role=${invalidRole}`, {
				headers: { Authorization: `Bearer ${token}` },
			});
			assert.strictEqual(res.status, 400);
			const data = await res.json();
			assert.strictEqual(data.status, "error");
			assert.match(data.message, /Invalid role parameter/i);
		}
	});
});

test("AUTH-USR-13: Invalid is_active parameter returns HTTP 400", async () => {
	const mockPool = createMockPool();
	const token = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		for (const invalidActive of ["1", "0", "yes", "no", "ACTIVE"]) {
			const res = await fetch(`${baseUrl}?is_active=${invalidActive}`, {
				headers: { Authorization: `Bearer ${token}` },
			});
			assert.strictEqual(res.status, 400);
			const data = await res.json();
			assert.strictEqual(data.status, "error");
			assert.match(data.message, /Invalid is_active parameter/i);
		}
	});
});

test("AUTH-USR-14: Search query exceeding 100 characters returns HTTP 400", async () => {
	const mockPool = createMockPool();
	const token = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });
	const longSearch = "a".repeat(101);

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(`${baseUrl}?q=${longSearch}`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.strictEqual(res.status, 400);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.match(data.message, /maximum length of 100 characters/i);
	});
});

test("AUTH-USR-15: Invalid sortBy or sortOrder returns HTTP 400", async () => {
	const mockPool = createMockPool();
	const token = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const resSort = await fetch(`${baseUrl}?sortBy=password_hash`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.strictEqual(resSort.status, 400);
		const dataSort = await resSort.json();
		assert.match(dataSort.message, /Invalid sortBy parameter/i);

		const resOrder = await fetch(`${baseUrl}?sortOrder=SIDEWAYS`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.strictEqual(resOrder.status, 400);
		const dataOrder = await resOrder.json();
		assert.match(dataOrder.message, /Invalid sortOrder parameter/i);
	});
});

// ============================================================================
// 6. SQL PARAMETERIZATION & WILDCARD ESCAPING IN QUERIES
// ============================================================================

test("AUTH-USR-16: Search wildcard escaping and parameterization in SQL queries", async () => {
	const mockPool = createMockPool();
	const token = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(`${baseUrl}?q=100%_pure\\test&role=WORKER&is_active=true&page=2&limit=25`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.strictEqual(res.status, 200);

		// Find the data query among executed queries
		const dataQuery = mockPool.executedQueries.find((q) =>
			q.sql.includes("FROM public.users u") && q.sql.includes("LIMIT")
		);
		assert.ok(dataQuery, "Data query must be executed");

		// Expected parameters:
		// $1 = 'WORKER'
		// $2 = true
		// $3 = '%100\\%\\_pure\\\\test%'
		// $4 = 25 (limit)
		// $5 = 25 (offset)
		assert.strictEqual(dataQuery.params[0], "WORKER");
		assert.strictEqual(dataQuery.params[1], true);
		assert.strictEqual(dataQuery.params[2], "%100\\%\\_pure\\\\test%");
		assert.strictEqual(dataQuery.params[3], 25);
		assert.strictEqual(dataQuery.params[4], 25);

		// Verify SQL statement does not have raw interpolated search string
		assert.ok(!dataQuery.sql.includes("100%_pure"), "Raw input must not be interpolated into SQL");
		assert.ok(dataQuery.sql.includes("u.role = $1"));
		assert.ok(dataQuery.sql.includes("u.is_active = $2"));
		assert.ok(dataQuery.sql.includes("ILIKE $3"));
	});
});

// ============================================================================
// 7. DATABASE ERROR HANDLING
// ============================================================================

test("AUTH-USR-17: Database query failure fails closed with HTTP 500", async () => {
	const mockPool = createMockPool({
		onQuery(sql) {
			if (sql.includes("COUNT(u.id)::int AS total")) {
				throw new Error("Database connection pool exhausted");
			}
		},
	});
	const token = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.strictEqual(res.status, 500);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(data.message, "Internal server error");
	});
});
