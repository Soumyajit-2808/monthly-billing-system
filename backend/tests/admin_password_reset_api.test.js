const { test, describe, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");
const crypto = require("node:crypto");

const { createAdminRouter } = require("../src/routes/admin.routes");

const JWT_SECRET = process.env.JWT_SECRET || "default_test_jwt_secret_xyz123";

function createToken(payload) {
	return jwt.sign(payload, JWT_SECRET, { expiresIn: "1h" });
}

// Ephemeral Express test server helper
async function withTestServer(app, fn) {
	const server = app.listen(0);
	await new Promise((resolve) => server.once("listening", resolve));
	const port = server.address().port;
	const baseUrl = `http://127.0.0.1:${port}`;
	try {
		await fn(baseUrl);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
}

/**
 * Creates a mock database pool and client for non-database isolated API tests.
 */
function createMockPool({
	adminUser = { id: 1, role: "ADMIN", is_active: true, token_version: 1 },
	targetUser = { id: 12, name: "Ananya Sharma", email: "ananya.worker@example.com", is_active: true, token_version: 1 },
	getTargetUser = null,
	clientError = null,
	connectError = null,
	poolError = null,
	onClientQuery = null,
	onPoolQuery = null,
} = {}) {
	const poolQueries = [];
	const clientQueries = [];
	let clientReleased = false;

	const targetResolver = getTargetUser || (typeof targetUser === "function" ? targetUser : () => targetUser);

	const mockClient = {
		executedQueries: clientQueries,
		async query(sql, params = []) {
			clientQueries.push({ sql, params });

			if (clientError) {
				throw clientError;
			}

			if (onClientQuery) {
				const custom = onClientQuery(sql, params);
				if (custom !== undefined) return custom;
			}

			if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
				return { rows: [] };
			}

			// Step 1: Actor revalidation inside transaction with FOR SHARE
			if (sql.includes("SELECT id, role, is_active FROM public.users WHERE id = $1 FOR SHARE")) {
				if (!adminUser) return { rows: [] };
				return { rows: [adminUser] };
			}

			// Step 2: Target user row FOR UPDATE
			if (sql.includes("SELECT id, name, email, is_active FROM public.users WHERE id = $1 FOR UPDATE")) {
				const currentTarget = targetResolver();
				if (!currentTarget) return { rows: [] };
				return { rows: [currentTarget] };
			}

			// Step 5: Update token hash and expiry
			if (sql.includes("UPDATE public.users") && sql.includes("password_reset_token_hash")) {
				return { rows: [] };
			}

			// Step 6: Insert audit log event
			if (sql.includes("INSERT INTO public.admin_audit_log")) {
				return { rows: [{ id: 101 }] };
			}

			return { rows: [] };
		},
		release() {
			clientReleased = true;
		},
		isReleased: () => clientReleased,
	};

	const mockPool = {
		executedQueries: poolQueries,
		client: mockClient,
		async connect() {
			if (connectError) {
				throw connectError;
			}
			return mockClient;
		},
		async query(sql, params = []) {
			poolQueries.push({ sql, params });

			if (poolError) {
				throw poolError;
			}

			if (onPoolQuery) {
				const custom = onPoolQuery(sql, params);
				if (custom !== undefined) return custom;
			}

			// Admin middleware authorization check
			if (sql.includes("SELECT id, role, is_active, token_version FROM users WHERE id = $1")) {
				if (!adminUser) return { rows: [] };
				return { rows: [adminUser] };
			}

			// Phase 2 / Phase 3 pool queries (audit logging, compensation)
			if (sql.includes("UPDATE public.users") || sql.includes("INSERT INTO public.admin_audit_log")) {
				return { rows: [{ id: 202 }] };
			}

			return { rows: [] };
		},
	};

	return mockPool;
}

// ============================================================================
// 1. AUTHENTICATION & AUTHORIZATION TESTS
// ============================================================================

test("RESET-API-1: Unauthenticated request without token returns HTTP 401", async () => {
	const mockPool = createMockPool();
	const app = express();
	app.use(express.json());
	app.use("/api/admin", createAdminRouter(mockPool));

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/admin/users/12/reset-password`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ reason: "Worker requested reset via support ticket" }),
		});

		assert.strictEqual(res.status, 401);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.match(data.message, /authentication required/i);
	});
});

test("RESET-API-2: Non-admin role (WORKER) receives HTTP 403 Administrative privileges required", async () => {
	const mockPool = createMockPool({
		adminUser: { id: 2, role: "WORKER", is_active: true, token_version: 1 },
	});
	const app = express();
	app.use(express.json());
	app.use("/api/admin", createAdminRouter(mockPool));

	const token = createToken({ userId: 2, role: "WORKER", tokenVersion: 1 });

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/admin/users/12/reset-password`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ reason: "Worker requested reset via support ticket" }),
		});

		assert.strictEqual(res.status, 403);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.match(data.message, /administrative privileges required/i);
	});
});

test("RESET-API-3: Inactive administrator receives HTTP 403 Account is inactive", async () => {
	const mockPool = createMockPool({
		adminUser: { id: 1, role: "ADMIN", is_active: false, token_version: 1 },
	});
	const app = express();
	app.use(express.json());
	app.use("/api/admin", createAdminRouter(mockPool));

	const token = createToken({ userId: 1, role: "ADMIN", tokenVersion: 1 });

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/admin/users/12/reset-password`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ reason: "Worker requested reset via support ticket" }),
		});

		assert.strictEqual(res.status, 403);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.match(data.message, /account is inactive/i);
	});
});

test("RESET-API-4: Stale JWT tokenVersion receives HTTP 401 Session invalidated", async () => {
	const mockPool = createMockPool({
		adminUser: { id: 1, role: "ADMIN", is_active: true, token_version: 2 },
	});
	const app = express();
	app.use(express.json());
	app.use("/api/admin", createAdminRouter(mockPool));

	// Client sends tokenVersion 1, but DB has 2
	const staleToken = createToken({ userId: 1, role: "ADMIN", tokenVersion: 1 });

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/admin/users/12/reset-password`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${staleToken}`,
			},
			body: JSON.stringify({ reason: "Worker requested reset via support ticket" }),
		});

		assert.strictEqual(res.status, 401);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.match(data.message, /session has been invalidated/i);
	});
});

test("RESET-API-5: Self-target prohibition: Admin cannot reset their own password via admin reset", async () => {
	const mockPool = createMockPool({
		adminUser: { id: 1, role: "ADMIN", is_active: true, token_version: 1 },
	});
	const app = express();
	app.use(express.json());
	app.use("/api/admin", createAdminRouter(mockPool));

	const token = createToken({ userId: 1, role: "ADMIN", tokenVersion: 1 });

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/admin/users/1/reset-password`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ reason: "Admin attempting to reset own password" }),
		});

		assert.strictEqual(res.status, 400);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.match(data.message, /administrators cannot reset their own password/i);
	});
});

// ============================================================================
// 2. INPUT & TARGET ACCOUNT VALIDATION
// ============================================================================

test("RESET-API-6: Invalid target user ID parameter returns HTTP 400", async () => {
	const mockPool = createMockPool();
	const app = express();
	app.use(express.json());
	app.use("/api/admin", createAdminRouter(mockPool));

	const token = createToken({ userId: 1, role: "ADMIN", tokenVersion: 1 });

	await withTestServer(app, async (baseUrl) => {
		for (const invalidId of ["abc", "-5", "0", "1.5"]) {
			const res = await fetch(`${baseUrl}/api/admin/users/${invalidId}/reset-password`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${token}`,
				},
				body: JSON.stringify({ reason: "Valid administrative reason provided" }),
			});

			assert.strictEqual(res.status, 400, `ID '${invalidId}' should return 400`);
			const data = await res.json();
			assert.strictEqual(data.status, "error");
			assert.match(data.message, /invalid user id/i);
		}
	});
});

test("RESET-API-7: Missing or short reason (< 10 chars) returns HTTP 400", async () => {
	const mockPool = createMockPool();
	const app = express();
	app.use(express.json());
	app.use("/api/admin", createAdminRouter(mockPool));

	const token = createToken({ userId: 1, role: "ADMIN", tokenVersion: 1 });

	await withTestServer(app, async (baseUrl) => {
		const invalidPayloads = [
			{},
			{ reason: "" },
			{ reason: "   " },
			{ reason: "too short" }, // 9 chars
			{ reason: 1234567890 },  // non-string
		];

		for (const payload of invalidPayloads) {
			const res = await fetch(`${baseUrl}/api/admin/users/12/reset-password`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${token}`,
				},
				body: JSON.stringify(payload),
			});

			assert.strictEqual(res.status, 400);
			const data = await res.json();
			assert.strictEqual(data.status, "error");
			assert.match(data.message, /minimum 10 characters/i);
		}
	});
});

test("RESET-API-8: Missing target account in database returns HTTP 404", async () => {
	const mockPool = createMockPool({
		targetUser: null, // target user does not exist
	});
	const app = express();
	app.use(express.json());
	app.use("/api/admin", createAdminRouter(mockPool));

	const token = createToken({ userId: 1, role: "ADMIN", tokenVersion: 1 });

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/admin/users/99/reset-password`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ reason: "Valid administrative reason provided" }),
		});

		assert.strictEqual(res.status, 404);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.match(data.message, /target user not found/i);
	});
});

test("RESET-API-9: Inactive target account returns HTTP 400 Cannot initiate password reset for an inactive account", async () => {
	const mockPool = createMockPool({
		targetUser: { id: 12, name: "Worker", email: "w@test.local", is_active: false, token_version: 1 },
	});
	const app = express();
	app.use(express.json());
	app.use("/api/admin", createAdminRouter(mockPool));

	const token = createToken({ userId: 1, role: "ADMIN", tokenVersion: 1 });

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/admin/users/12/reset-password`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ reason: "Valid administrative reason provided" }),
		});

		assert.strictEqual(res.status, 400);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.match(data.message, /cannot initiate password reset for an inactive account/i);
	});
});

// ============================================================================
// 3. TOKEN GENERATION, LIFECYCLE & AUDIT EVENTS
// ============================================================================

test("RESET-API-10: Token generation, SHA-256 hashing, 1-hour expiry, and zero token_version increment", async () => {
	let deliveredToken = null;
	const mockSendEmail = async (email, rawToken, userName) => {
		deliveredToken = rawToken;
		return { status: "mock_delivered" };
	};

	const mockPool = createMockPool();
	const app = express();
	app.use(express.json());
	app.use("/api/admin", createAdminRouter(mockPool, { sendPasswordResetEmail: mockSendEmail }));

	const token = createToken({ userId: 1, role: "ADMIN", tokenVersion: 1 });
	const startTime = Date.now();

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/admin/users/12/reset-password`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ reason: "Worker forgot password via ticket INC-4091" }),
		});

		assert.strictEqual(res.status, 200);
		const data = await res.json();
		assert.strictEqual(data.status, "ok");
		assert.strictEqual(data.message, "Password reset link sent to user email");

		// 1. Verify rawToken characteristics
		assert.ok(deliveredToken, "Email must receive rawToken");
		assert.strictEqual(deliveredToken.length, 64); // 32 bytes in hex = 64 characters
		assert.match(deliveredToken, /^[0-9a-f]{64}$/); // hexadecimal

		// 2. Locate UPDATE query in Phase 1
		const updateQuery = mockPool.client.executedQueries.find(
			(q) => q.sql.includes("UPDATE public.users") && q.sql.includes("password_reset_token_hash"),
		);
		assert.ok(updateQuery, "Must execute UPDATE query on public.users");
		const [storedHash, expiresAt, targetId] = updateQuery.params;

		// 3. Verify SHA-256 hash match
		const expectedHash = crypto.createHash("sha256").update(deliveredToken).digest("hex");
		assert.strictEqual(storedHash, expectedHash);
		assert.strictEqual(targetId, 12);

		// 4. Verify 1-hour expiry (between 59 and 61 minutes from startTime)
		const expiryMs = new Date(expiresAt).getTime();
		const diffMs = expiryMs - startTime;
		assert.ok(diffMs >= 59 * 60 * 1000 && diffMs <= 61 * 60 * 1000, "Expiry must be approximately 1 hour");

		// 5. CRITICAL 8F-1D INVARIANT: token_version must NOT be incremented!
		assert.strictEqual(
			updateQuery.sql.includes("token_version"),
			false,
			"UPDATE query must NOT touch token_version",
		);

		// 6. Verify connection released before email delivery
		assert.strictEqual(mockPool.client.isReleased(), true, "Client must be released");
	});
});

test("RESET-API-11: Phase 1 & Phase 2 audit events recorded correctly without secret leaks", async () => {
	let deliveredToken = null;
	const mockSendEmail = async (email, rawToken, userName) => {
		deliveredToken = rawToken;
		return { status: "mock_delivered" };
	};

	const mockPool = createMockPool();
	const app = express();
	app.use(express.json());
	app.use("/api/admin", createAdminRouter(mockPool, { sendPasswordResetEmail: mockSendEmail }));

	const token = createToken({ userId: 1, role: "ADMIN", tokenVersion: 1 });

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/admin/users/12/reset-password`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ reason: "Worker forgot password via ticket INC-4091" }),
		});

		assert.strictEqual(res.status, 200);

		// 1. Verify Phase 1 audit log event: ADMIN_PASSWORD_RESET_REQUEST
		const phase1Audit = mockPool.client.executedQueries.find(
			(q) => q.sql.includes("INSERT INTO public.admin_audit_log") && q.params.includes("ADMIN_PASSWORD_RESET_REQUEST"),
		);
		assert.ok(phase1Audit, "Must record ADMIN_PASSWORD_RESET_REQUEST audit event");
		const [actorId, operation, targetId, newDataJson, reason] = phase1Audit.params;
		assert.strictEqual(actorId, 1);
		assert.strictEqual(operation, "ADMIN_PASSWORD_RESET_REQUEST");
		assert.strictEqual(targetId, 12);
		assert.strictEqual(reason, "Worker forgot password via ticket INC-4091");
		const newData = JSON.parse(newDataJson);
		assert.strictEqual(newData.reset_initiated, true);
		assert.ok(newData.expires_at);

		// 2. Verify Phase 2 audit log event: ADMIN_PASSWORD_RESET_EMAIL_DELIVERED
		const phase2Audit = mockPool.executedQueries.find(
			(q) => q.sql.includes("INSERT INTO public.admin_audit_log") && q.params.includes("ADMIN_PASSWORD_RESET_EMAIL_DELIVERED"),
		);
		assert.ok(phase2Audit, "Must record ADMIN_PASSWORD_RESET_EMAIL_DELIVERED audit event");
		assert.strictEqual(phase2Audit.params[0], 1);  // actorId
		assert.strictEqual(phase2Audit.params[1], "ADMIN_PASSWORD_RESET_EMAIL_DELIVERED"); // operation
		assert.strictEqual(phase2Audit.params[2], 12); // targetUserId
		assert.strictEqual(phase2Audit.params[4], "Reset notification delivered to user email"); // reason

		// 3. SECURITY VERIFICATION: Neither rawToken nor tokenHash appears in any audit log SQL or params
		const allLoggedSqlAndParams = [
			...mockPool.client.executedQueries,
			...mockPool.executedQueries,
		].map((q) => JSON.stringify(q));

		for (const logEntry of allLoggedSqlAndParams) {
			if (logEntry.includes("admin_audit_log")) {
				assert.strictEqual(logEntry.includes(deliveredToken), false, "Raw token must not appear in audit records");
				const storedHash = crypto.createHash("sha256").update(deliveredToken).digest("hex");
				assert.strictEqual(logEntry.includes(storedHash), false, "Token hash must not appear in audit records");
			}
		}
	});
});

// ============================================================================
// 4. DELIVERY FAILURE COMPENSATION & CONCURRENCY
// ============================================================================

test("RESET-API-12: Email delivery failure triggers Phase 3 exact-token compensation and HTTP 502", async () => {
	const failingSendEmail = async () => {
		throw new Error("SMTP connection timeout after 10000ms");
	};

	const mockPool = createMockPool();
	const app = express();
	app.use(express.json());
	app.use("/api/admin", createAdminRouter(mockPool, { sendPasswordResetEmail: failingSendEmail }));

	const token = createToken({ userId: 1, role: "ADMIN", tokenVersion: 1 });

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/admin/users/12/reset-password`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ reason: "Worker requested reset via support ticket" }),
		});

		assert.strictEqual(res.status, 502);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.match(data.message, /failed to deliver password reset email/i);
		assert.match(data.message, /safely invalidated/i);

		// 1. Verify Phase 3 compensating invalidation query
		const compQuery = mockPool.executedQueries.find(
			(q) => q.sql.includes("UPDATE public.users") && q.sql.includes("password_reset_token_hash = NULL"),
		);
		assert.ok(compQuery, "Must execute compensating invalidation query");

		// 2. Verify exact-token match: WHERE id = $1 AND password_reset_token_hash = $2
		assert.ok(compQuery.sql.includes("WHERE id = $1 AND password_reset_token_hash = $2"));
		assert.strictEqual(compQuery.params[0], 12);
		assert.strictEqual(compQuery.params[1].length, 64); // tokenHash parameter

		// 3. Verify Phase 3 failure audit log event: ADMIN_PASSWORD_RESET_EMAIL_FAILED
		const failureAudit = mockPool.executedQueries.find(
			(q) => q.sql.includes("INSERT INTO public.admin_audit_log") && q.params.includes("ADMIN_PASSWORD_RESET_EMAIL_FAILED"),
		);
		assert.ok(failureAudit, "Must record ADMIN_PASSWORD_RESET_EMAIL_FAILED audit event");
		assert.strictEqual(failureAudit.params[0], 1);  // actorId
		assert.strictEqual(failureAudit.params[1], "ADMIN_PASSWORD_RESET_EMAIL_FAILED"); // operation
		assert.strictEqual(failureAudit.params[2], 12); // targetUserId
	});
});

test("RESET-API-13: Older failed delivery cannot invalidate a newer reset token", async () => {
	// Simulate scenario: Reset 1 writes tokenHash1. Reset 2 writes tokenHash2.
	// Reset 1 email failure fires compensation for tokenHash1.
	const mockPool = createMockPool({
		onPoolQuery: (sql, params) => {
			if (sql.includes("password_reset_token_hash = NULL")) {
				// Assert that the compensation specifically specifies tokenHash1 in params[1]
				assert.strictEqual(params.length, 2);
				assert.strictEqual(params[0], 12);
				// It does NOT run an unconditional 'SET password_reset_token_hash = NULL WHERE id = $1'
				assert.ok(sql.includes("AND password_reset_token_hash = $2"));
				return { rowCount: 0 }; // in real DB, 0 rows affected because current row has tokenHash2
			}
		},
	});

	const failingSendEmail = async () => {
		throw new Error("Provider timeout");
	};

	const app = express();
	app.use(express.json());
	app.use("/api/admin", createAdminRouter(mockPool, { sendPasswordResetEmail: failingSendEmail }));

	const token = createToken({ userId: 1, role: "ADMIN", tokenVersion: 1 });

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/admin/users/12/reset-password`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ reason: "Worker requested reset via support ticket" }),
		});

		assert.strictEqual(res.status, 502);
	});
});

// ============================================================================
// 5. DATABASE ERROR & TRANSACTION ROLLBACK
// ============================================================================

test("RESET-API-14: Database failure inside Phase 1 transaction rolls back and returns HTTP 500", async () => {
	let emailDispatched = false;
	const mockSendEmail = async () => {
		emailDispatched = true;
	};

	const mockPool = createMockPool({
		clientError: new Error("Simulated database write error inside transaction"),
	});

	const app = express();
	app.use(express.json());
	app.use("/api/admin", createAdminRouter(mockPool, { sendPasswordResetEmail: mockSendEmail }));

	const token = createToken({ userId: 1, role: "ADMIN", tokenVersion: 1 });

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/admin/users/12/reset-password`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ reason: "Worker requested reset via support ticket" }),
		});

		assert.strictEqual(res.status, 500);
		const data = await res.json();
		assert.strictEqual(data.status, "error");

		// Confirm ROLLBACK was executed
		const rollbackQuery = mockPool.client.executedQueries.find((q) => q.sql === "ROLLBACK");
		assert.ok(rollbackQuery, "Must execute ROLLBACK on error");

		// Confirm email was NOT dispatched
		assert.strictEqual(emailDispatched, false, "Email must not be dispatched when DB transaction fails");

		// Confirm client was released
		assert.strictEqual(mockPool.client.isReleased(), true, "Client must be released");
	});
});

test("RESET-API-15: Database connection pool acquisition failure fails closed with HTTP 500", async () => {
	const mockPool = createMockPool({
		connectError: new Error("Database connection pool exhausted"),
	});

	const app = express();
	app.use(express.json());
	app.use("/api/admin", createAdminRouter(mockPool));

	const token = createToken({ userId: 1, role: "ADMIN", tokenVersion: 1 });

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/admin/users/12/reset-password`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ reason: "Worker requested reset via support ticket" }),
		});

		assert.strictEqual(res.status, 500);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
	});
});

test("RESET-API-16: Actor deactivation inside transaction returns HTTP 403 UNAUTHORIZED_ACTOR", async () => {
	// Middleware query passes (actor active), but transaction FOR SHARE query finds actor inactive
	let queryCount = 0;
	const mockPool = createMockPool({
		onClientQuery: (sql) => {
			if (sql.includes("SELECT id, role, is_active FROM public.users WHERE id = $1 FOR SHARE")) {
				return { rows: [{ id: 1, role: "ADMIN", is_active: false }] }; // deactivated concurrently
			}
		},
	});

	const app = express();
	app.use(express.json());
	app.use("/api/admin", createAdminRouter(mockPool));

	const token = createToken({ userId: 1, role: "ADMIN", tokenVersion: 1 });

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/admin/users/12/reset-password`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({ reason: "Worker requested reset via support ticket" }),
		});

		assert.strictEqual(res.status, 403);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.match(data.message, /UNAUTHORIZED_ACTOR/i);
	});
});

test("RESET-API-17: Sensitive provider errors are redacted from console.error on email delivery failure", async () => {
	const loggedErrors = [];
	const originalConsoleError = console.error;
	console.error = (...args) => {
		loggedErrors.push(args.map(String).join(" "));
	};

	const secretBearerKey = "Bearer re_super_secret_api_key_xyz";
	const failingSendEmail = async () => {
		throw new Error(`Connection failed with auth header ${secretBearerKey}`);
	};

	const mockPool = createMockPool();
	const app = express();
	app.use(express.json());
	app.use("/api/admin", createAdminRouter(mockPool, { sendPasswordResetEmail: failingSendEmail }));

	const token = createToken({ userId: 1, role: "ADMIN", tokenVersion: 1 });

	try {
		await withTestServer(app, async (baseUrl) => {
			const res = await fetch(`${baseUrl}/api/admin/users/12/reset-password`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${token}`,
				},
				body: JSON.stringify({ reason: "Worker requested reset via support ticket" }),
			});

			assert.strictEqual(res.status, 502);

			assert.ok(loggedErrors.length > 0);
			for (const errLog of loggedErrors) {
				assert.strictEqual(errLog.includes("re_super_secret_api_key_xyz"), false);
				assert.ok(errLog.includes("[REDACTED]"));
			}
		});
	} finally {
		console.error = originalConsoleError;
	}
});
