const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");

const { createAdminRouter } = require("../src/routes/admin.routes");

const JWT_SECRET = process.env.JWT_SECRET || "default_test_jwt_secret_xyz123";

function createToken(payload) {
	return jwt.sign(payload, JWT_SECRET, { expiresIn: "1h" });
}

function createMockPool({
	adminUser = { id: 1, role: "ADMIN", is_active: true, token_version: 1 },
	count = 1,
	rows = [
		{
			id: 84,
			actor_user_id: 1,
			actor_attribution_type: "APPLICATION",
			db_session_user: "postgres",
			operation: "ADMIN_PASSWORD_RESET_REQUEST",
			target_user_id: 12,
			month_id: null,
			daily_record_id: null,
			old_data: null,
			new_data: { reset_initiated: true, expires_at: "2026-11-23T18:45:00.000Z" },
			reason: "Worker reported forgotten password",
			created_at: new Date("2026-11-23T17:45:00.000Z"),
			metadata: { ip: "127.0.0.1" },
			actor_name: "Super Admin",
			actor_email: "admin@example.com",
			target_name: "Ananya Sharma",
			target_email: "ananya.worker@example.com",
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

			// Total count query for audit logs
			if (sql.includes("COUNT(a.id)::int AS total") && sql.includes("FROM public.admin_audit_log a")) {
				return { rows: [{ total: count }] };
			}

			// Data query for audit logs
			if (sql.includes("FROM public.admin_audit_log a") && sql.includes("ORDER BY a.created_at DESC")) {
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
	const baseUrl = `http://127.0.0.1:${port}/api/admin/audit-logs`;

	try {
		await fn(baseUrl);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
}

// ============================================================================
// 1. AUTHORIZATION CONTRACT TESTS
// ============================================================================

test("AUTH-AUD-1: Unauthenticated request without token returns HTTP 401", async () => {
	const mockPool = createMockPool();
	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl);
		assert.strictEqual(res.status, 401);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(data.message, "Authentication required");
	});
});

test("AUTH-AUD-2: Worker role receives HTTP 403 Administrative privileges required", async () => {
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

test("AUTH-AUD-3: Inactive admin account receives HTTP 403 Account is inactive", async () => {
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

test("AUTH-AUD-4: Missing admin account receives HTTP 403 Account is inactive (8E-4 contract)", async () => {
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

test("AUTH-AUD-5: Stale JWT tokenVersion receives HTTP 401 Session invalidated", async () => {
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
// 2. AUDIT LOG QUERY SUCCESS & SERIALIZATION
// ============================================================================

test("AUTH-AUD-6: Active admin successfully queries audit logs with default pagination", async () => {
	const mockPool = createMockPool();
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

		assert.strictEqual(json.data.logs.length, 1);
		const log = json.data.logs[0];
		assert.strictEqual(log.id, 84);
		assert.deepStrictEqual(log.actor, {
			id: 1,
			name: "Super Admin",
			email: "admin@example.com",
			attribution_type: "APPLICATION",
		});
		assert.strictEqual(log.db_session_user, "postgres");
		assert.strictEqual(log.operation, "ADMIN_PASSWORD_RESET_REQUEST");
		assert.deepStrictEqual(log.target_user, {
			id: 12,
			name: "Ananya Sharma",
			email: "ananya.worker@example.com",
		});
		assert.strictEqual(log.month_id, null);
		assert.strictEqual(log.daily_record_id, null);
		assert.strictEqual(log.old_data, null);
		assert.deepStrictEqual(log.new_data, {
			reset_initiated: true,
			expires_at: "2026-11-23T18:45:00.000Z",
		});
		assert.strictEqual(log.reason, "Worker reported forgotten password");
		assert.strictEqual(log.created_at, "2026-11-23T17:45:00.000Z");
		assert.deepStrictEqual(log.metadata, { ip: "127.0.0.1" });
	});
});

test("AUTH-AUD-7: Honest actor attribution: CLI_BOOTSTRAP serializes as System CLI", async () => {
	const mockPool = createMockPool({
		rows: [
			{
				id: 1,
				actor_user_id: null,
				actor_attribution_type: "CLI_BOOTSTRAP",
				db_session_user: "postgres",
				operation: "INITIAL_ADMIN_BOOTSTRAP",
				target_user_id: 1,
				month_id: null,
				daily_record_id: null,
				old_data: null,
				new_data: { role: "ADMIN", is_active: true },
				reason: "Initial system bootstrap via CLI",
				created_at: new Date("2026-01-01T00:00:00.000Z"),
				metadata: { cli: "bootstrap-admin.js" },
				actor_name: null,
				actor_email: null,
				target_name: "Super Admin",
				target_email: "admin@example.com",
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
		const log = json.data.logs[0];

		assert.deepStrictEqual(log.actor, {
			id: null,
			name: "System CLI",
			email: null,
			attribution_type: "CLI_BOOTSTRAP",
		});
	});
});

test("AUTH-AUD-8: Target user is null when target_user_id is not set", async () => {
	const mockPool = createMockPool({
		rows: [
			{
				id: 2,
				actor_user_id: 1,
				actor_attribution_type: "APPLICATION",
				db_session_user: "postgres",
				operation: "MONTH_SUBMIT",
				target_user_id: null,
				month_id: 5,
				daily_record_id: null,
				old_data: { status: "DRAFT" },
				new_data: { status: "SUBMITTED" },
				reason: "Monthly finalization completed",
				created_at: new Date("2026-03-31T23:59:59.000Z"),
				metadata: {},
				actor_name: "Super Admin",
				actor_email: "admin@example.com",
				target_name: null,
				target_email: null,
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
		assert.strictEqual(json.data.logs[0].target_user, null);
		assert.strictEqual(json.data.logs[0].month_id, 5);
	});
});

// ============================================================================
// 3. SENSITIVE DATA REDACTION IN JSONB PAYLOADS
// ============================================================================

test("AUTH-AUD-9: Sensitive credentials in old_data, new_data, and metadata are automatically redacted", async () => {
	const mockPool = createMockPool({
		rows: [
			{
				id: 99,
				actor_user_id: 1,
				actor_attribution_type: "APPLICATION",
				db_session_user: "postgres",
				operation: "USER_CREDENTIAL_CHANGE",
				target_user_id: 12,
				month_id: null,
				daily_record_id: null,
				old_data: {
					password_hash: "$2b$12$oldHashEncryptedSecretPassword",
					token_version: 1,
					auth_token: "secretToken123",
				},
				new_data: {
					password_hash: "$2b$12$newHashEncryptedSecretPassword",
					token_version: 2,
					reset_token_hash: "hash64chars",
				},
				reason: "Emergency credential rotation",
				created_at: new Date("2026-11-23T18:00:00.000Z"),
				metadata: {
					headers: { authorization: "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.xyz" },
					apiKey: "superSecretKey999",
				},
				actor_name: "Super Admin",
				actor_email: "admin@example.com",
				target_name: "Ananya Sharma",
				target_email: "ananya.worker@example.com",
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
		const log = json.data.logs[0];

		// Check old_data redaction
		assert.strictEqual(log.old_data.password_hash, "[REDACTED]");
		assert.strictEqual(log.old_data.token_version, "[REDACTED]");
		assert.strictEqual(log.old_data.auth_token, "[REDACTED]");

		// Check new_data redaction
		assert.strictEqual(log.new_data.password_hash, "[REDACTED]");
		assert.strictEqual(log.new_data.token_version, "[REDACTED]");
		assert.strictEqual(log.new_data.reset_token_hash, "[REDACTED]");

		// Check metadata redaction
		assert.strictEqual(log.metadata.headers.authorization, "[REDACTED]");
		assert.strictEqual(log.metadata.apiKey, "[REDACTED]");
	});
});

// ============================================================================
// 4. INPUT VALIDATION & FILTER BOUNDARIES
// ============================================================================

test("AUTH-AUD-10: Pagination parameters (page, limit) validation", async () => {
	const mockPool = createMockPool();
	const token = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		for (const invalidPage of ["0", "-1", "abc", "1.5"]) {
			const res = await fetch(`${baseUrl}?page=${invalidPage}`, {
				headers: { Authorization: `Bearer ${token}` },
			});
			assert.strictEqual(res.status, 400);
			const data = await res.json();
			assert.match(data.message, /Invalid page parameter/i);
		}

		for (const invalidLimit of ["0", "-5", "101", "xyz", "20.5"]) {
			const res = await fetch(`${baseUrl}?limit=${invalidLimit}`, {
				headers: { Authorization: `Bearer ${token}` },
			});
			assert.strictEqual(res.status, 400);
			const data = await res.json();
			assert.match(data.message, /Invalid limit parameter/i);
		}

		// Maximum limit 100 accepted
		const resMax = await fetch(`${baseUrl}?limit=100`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.strictEqual(resMax.status, 200);
		const jsonMax = await resMax.json();
		assert.strictEqual(jsonMax.data.pagination.limit, 100);
	});
});

test("AUTH-AUD-11: Date range parameters validation", async () => {
	const mockPool = createMockPool();
	const token = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		// Invalid startDate
		const resStart = await fetch(`${baseUrl}?startDate=not-a-date`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.strictEqual(resStart.status, 400);
		const dataStart = await resStart.json();
		assert.match(dataStart.message, /Invalid startDate parameter/i);

		// Invalid endDate
		const resEnd = await fetch(`${baseUrl}?endDate=invalid`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.strictEqual(resEnd.status, 400);
		const dataEnd = await resEnd.json();
		assert.match(dataEnd.message, /Invalid endDate parameter/i);

		// startDate after endDate
		const resInverted = await fetch(
			`${baseUrl}?startDate=2026-11-25T00:00:00.000Z&endDate=2026-11-20T00:00:00.000Z`,
			{ headers: { Authorization: `Bearer ${token}` } }
		);
		assert.strictEqual(resInverted.status, 400);
		const dataInverted = await resInverted.json();
		assert.strictEqual(dataInverted.message, "startDate cannot be after endDate");
	});
});

test("AUTH-AUD-12: Actor ID, Target User ID, and Month ID parameter validation", async () => {
	const mockPool = createMockPool();
	const token = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		for (const invalid of ["0", "-1", "abc", "1.5"]) {
			const resActor = await fetch(`${baseUrl}?actorId=${invalid}`, {
				headers: { Authorization: `Bearer ${token}` },
			});
			assert.strictEqual(resActor.status, 400);
			const dataActor = await resActor.json();
			assert.match(dataActor.message, /Invalid actorId parameter/i);

			const resTarget = await fetch(`${baseUrl}?targetUserId=${invalid}`, {
				headers: { Authorization: `Bearer ${token}` },
			});
			assert.strictEqual(resTarget.status, 400);
			const dataTarget = await resTarget.json();
			assert.match(dataTarget.message, /Invalid targetUserId parameter/i);

			const resMonth = await fetch(`${baseUrl}?monthId=${invalid}`, {
				headers: { Authorization: `Bearer ${token}` },
			});
			assert.strictEqual(resMonth.status, 400);
			const dataMonth = await resMonth.json();
			assert.match(dataMonth.message, /Invalid monthId parameter/i);
		}
	});
});

test("AUTH-AUD-13: Operation parameter validation (rejects empty or excessively long string)", async () => {
	const mockPool = createMockPool();
	const token = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const resEmpty = await fetch(`${baseUrl}?operation=   `, {
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.strictEqual(resEmpty.status, 400);
		const dataEmpty = await resEmpty.json();
		assert.match(dataEmpty.message, /Invalid operation parameter/i);

		const longOp = "a".repeat(61);
		const resLong = await fetch(`${baseUrl}?operation=${longOp}`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		assert.strictEqual(resLong.status, 400);
		const dataLong = await resLong.json();
		assert.match(dataLong.message, /maximum length of 60 characters/i);
	});
});

// ============================================================================
// 5. SQL PARAMETERIZATION & FILTER APPLICATION
// ============================================================================

test("AUTH-AUD-14: All approved filters are strictly parameterized in SQL queries", async () => {
	const mockPool = createMockPool();
	const token = createToken({ userId: 1, email: "admin@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(
			`${baseUrl}?startDate=2026-11-01T00:00:00.000Z&endDate=2026-11-30T23:59:59.000Z&actorId=1&targetUserId=12&operation=ADMIN_PASSWORD_RESET_REQUEST&monthId=3&page=2&limit=25`,
			{ headers: { Authorization: `Bearer ${token}` } }
		);
		assert.strictEqual(res.status, 200);

		// Find the data query among executed queries
		const dataQuery = mockPool.executedQueries.find((q) =>
			q.sql.includes("FROM public.admin_audit_log a") && q.sql.includes("LIMIT")
		);
		assert.ok(dataQuery, "Data query must be executed");

		// Check parameters:
		// $1 = startDate (ISO string)
		// $2 = endDate (ISO string)
		// $3 = actorId (1)
		// $4 = targetUserId (12)
		// $5 = operation ('ADMIN_PASSWORD_RESET_REQUEST')
		// $6 = monthId (3)
		// $7 = limit (25)
		// $8 = offset (25)
		assert.strictEqual(dataQuery.params[0], "2026-11-01T00:00:00.000Z");
		assert.strictEqual(dataQuery.params[1], "2026-11-30T23:59:59.000Z");
		assert.strictEqual(dataQuery.params[2], 1);
		assert.strictEqual(dataQuery.params[3], 12);
		assert.strictEqual(dataQuery.params[4], "ADMIN_PASSWORD_RESET_REQUEST");
		assert.strictEqual(dataQuery.params[5], 3);
		assert.strictEqual(dataQuery.params[6], 25);
		assert.strictEqual(dataQuery.params[7], 25);

		// Verify parameterization in WHERE clause
		assert.ok(dataQuery.sql.includes("a.created_at >= $1"));
		assert.ok(dataQuery.sql.includes("a.created_at <= $2"));
		assert.ok(dataQuery.sql.includes("a.actor_user_id = $3"));
		assert.ok(dataQuery.sql.includes("a.target_user_id = $4"));
		assert.ok(dataQuery.sql.includes("a.operation = $5"));
		assert.ok(dataQuery.sql.includes("a.month_id = $6"));

		// Verify deterministic ordering
		assert.ok(dataQuery.sql.includes("ORDER BY a.created_at DESC, a.id DESC"));

		// Verify count query used the same filters
		const countQuery = mockPool.executedQueries.find((q) =>
			q.sql.includes("COUNT(a.id)::int AS total")
		);
		assert.ok(countQuery, "Count query must be executed");
		assert.strictEqual(countQuery.params.length, 6);
		assert.deepStrictEqual(countQuery.params, dataQuery.params.slice(0, 6));
	});
});

// ============================================================================
// 6. DATABASE ERROR HANDLING
// ============================================================================

test("AUTH-AUD-15: Database query failure fails closed with HTTP 500", async () => {
	const mockPool = createMockPool({
		onQuery(sql) {
			if (sql.includes("COUNT(a.id)::int AS total")) {
				throw new Error("Audit log table query timeout");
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
