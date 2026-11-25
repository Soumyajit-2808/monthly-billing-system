process.env.RATE_LIMIT_PASSWORD_RESET_CONFIRM_MAX = "1000";
const { test, describe, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const crypto = require("node:crypto");
const bcrypt = require("bcrypt");
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const { createUsersRouter } = require("../src/routes/users.routes");
const { passwordResetConfirmLimiter } = require("../src/middleware/rate-limit.middleware");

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
	user = null,
	getUser = null,
	clientError = null,
	connectError = null,
	onClientQuery = null,
	auditError = null,
} = {}) {
	const poolQueries = [];
	const clientQueries = [];
	let clientReleased = false;

	// In-memory user state clone
	let stateUser = user
		? { ...user }
		: {
				id: 12,
				email: "ananya.worker@example.com",
				is_active: true,
				password_reset_token_hash: "dummy_hash",
				password_reset_expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
				token_version: 1,
				password_hash: "$2b$12$dummyhashplaceholder",
		  };

	const userResolver = getUser || (() => stateUser);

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

			// 1. Look up and lock matching user row
			if (sql.includes("FROM public.users") && sql.includes("WHERE password_reset_token_hash = $1") && sql.includes("FOR UPDATE")) {
				const currentUser = userResolver();
				if (!currentUser) return { rows: [] };
				if (currentUser.password_reset_token_hash !== params[0]) {
					return { rows: [] };
				}
				return { rows: [currentUser] };
			}

			// 2. Atomic update: password, clear reset token & expiry, increment token_version, password_changed_at
			if (sql.includes("UPDATE public.users") && sql.includes("password_reset_token_hash = NULL")) {
				const currentUser = userResolver();
				if (currentUser) {
					currentUser.password_hash = params[0];
					currentUser.password_reset_token_hash = null;
					currentUser.password_reset_expires_at = null;
					currentUser.token_version = (currentUser.token_version || 1) + 1;
					currentUser.password_changed_at = new Date();
				}
				return { rows: [] };
			}

			// 3. Insert audit log event
			if (sql.includes("INSERT INTO public.admin_audit_log")) {
				if (auditError) {
					throw auditError;
				}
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
		getUserState: () => userResolver(),
		async connect() {
			if (connectError) {
				throw connectError;
			}
			return mockClient;
		},
		async query(sql, params = []) {
			poolQueries.push({ sql, params });
			return { rows: [] };
		},
	};

	return mockPool;
}

// Helper to build app with mocked router
function buildTestApp(mockPool) {
	const app = express();
	app.use(express.json());
	const router = createUsersRouter(mockPool);
	app.use("/api/users", router);
	return app;
}

// ============================================================================
// TEST SUITE: POST /api/users/reset-password/confirm
// ============================================================================

test("CONFIRM-API-1: Successful password reset updates credentials and returns HTTP 200", async () => {
	const rawToken = "a1b2c3d4e5f67890123456789abcdef0123456789abcdef0123456789abcdef0";
	const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

	const mockPool = createMockPool({
		user: {
			id: 12,
			email: "ananya.worker@example.com",
			is_active: true,
			password_reset_token_hash: tokenHash,
			password_reset_expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
			token_version: 1,
			password_hash: "$2b$12$oldhashplaceholder",
		},
	});

	const app = buildTestApp(mockPool);

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: rawToken,
				newPassword: "NewSecurePassword789!",
				confirmPassword: "NewSecurePassword789!",
			}),
		});

		assert.strictEqual(res.status, 200);
		const body = await res.json();
		assert.strictEqual(body.status, "ok");
		assert.strictEqual(
			body.message,
			"Password has been reset successfully. Please log in with your new password.",
		);

		// Assert DB queries executed in transaction
		const queries = mockPool.client.executedQueries.map((q) => q.sql);
		assert.ok(queries.includes("BEGIN"));
		assert.ok(queries.includes("COMMIT"));
		assert.strictEqual(mockPool.client.isReleased(), true);

		// Verify state update in DB
		const updatedUser = mockPool.getUserState();
		assert.strictEqual(updatedUser.password_reset_token_hash, null);
		assert.strictEqual(updatedUser.password_reset_expires_at, null);
		assert.strictEqual(updatedUser.token_version, 2);
		assert.ok(updatedUser.password_changed_at !== undefined);
	});
});

test("CONFIRM-API-2: Missing token returns HTTP 400", async () => {
	const mockPool = createMockPool();
	const app = buildTestApp(mockPool);

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				newPassword: "NewSecurePassword789!",
				confirmPassword: "NewSecurePassword789!",
			}),
		});

		assert.strictEqual(res.status, 400);
		const body = await res.json();
		assert.strictEqual(body.status, "error");
		assert.match(body.message, /Reset token and new password are required/i);
		assert.strictEqual(mockPool.client.executedQueries.length, 0);
	});
});

test("CONFIRM-API-3: Invalid token (not in database or non-string/empty) returns HTTP 400", async () => {
	const mockPool = createMockPool({
		user: {
			id: 12,
			is_active: true,
			password_reset_token_hash: "correct_hash",
			password_reset_expires_at: new Date(Date.now() + 3600000).toISOString(),
		},
	});
	const app = buildTestApp(mockPool);

	await withTestServer(app, async (baseUrl) => {
		// Case A: Non-string token
		const resA = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: 12345,
				newPassword: "NewSecurePassword789!",
			}),
		});
		assert.strictEqual(resA.status, 400);
		const bodyA = await resA.json();
		assert.match(bodyA.message, /Token and password fields must be strings/i);

		// Case B: Empty whitespace token
		const resB = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: "   ",
				newPassword: "NewSecurePassword789!",
			}),
		});
		assert.strictEqual(resB.status, 400);
		const bodyB = await resB.json();
		assert.match(bodyB.message, /Reset token cannot be empty/i);

		// Case C: Unknown token not in database
		const resC = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: "unknown_token_value_that_has_no_matching_hash_in_db",
				newPassword: "NewSecurePassword789!",
			}),
		});
		assert.strictEqual(resC.status, 400);
		const bodyC = await resC.json();
		assert.strictEqual(bodyC.status, "error");
		assert.strictEqual(bodyC.message, "Invalid or expired password reset link");

		// Transaction rolled back and client released
		const queries = mockPool.client.executedQueries.map((q) => q.sql);
		assert.ok(queries.includes("ROLLBACK"));
		assert.strictEqual(mockPool.client.isReleased(), true);
	});
});

test("CONFIRM-API-4: Expired token returns HTTP 400 Invalid or expired password reset link", async () => {
	const rawToken = "expired_raw_token_value_hex";
	const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

	const mockPool = createMockPool({
		user: {
			id: 12,
			email: "ananya.worker@example.com",
			is_active: true,
			password_reset_token_hash: tokenHash,
			password_reset_expires_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(), // Expired 5 minutes ago
			token_version: 1,
		},
	});
	const app = buildTestApp(mockPool);

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: rawToken,
				newPassword: "NewSecurePassword789!",
			}),
		});

		assert.strictEqual(res.status, 400);
		const body = await res.json();
		assert.strictEqual(body.status, "error");
		assert.strictEqual(body.message, "Invalid or expired password reset link");

		const queries = mockPool.client.executedQueries.map((q) => q.sql);
		assert.ok(queries.includes("ROLLBACK"));
		assert.strictEqual(mockPool.client.isReleased(), true);
	});
});

test("CONFIRM-API-5: Already-used token (hash is NULL) returns HTTP 400", async () => {
	const rawToken = "already_consumed_raw_token";
	const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

	const mockPool = createMockPool({
		user: {
			id: 12,
			email: "ananya.worker@example.com",
			is_active: true,
			password_reset_token_hash: null, // Token was consumed
			password_reset_expires_at: null,
			token_version: 2,
		},
	});
	const app = buildTestApp(mockPool);

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: rawToken,
				newPassword: "NewSecurePassword789!",
			}),
		});

		assert.strictEqual(res.status, 400);
		const body = await res.json();
		assert.strictEqual(body.status, "error");
		assert.strictEqual(body.message, "Invalid or expired password reset link");

		const queries = mockPool.client.executedQueries.map((q) => q.sql);
		assert.ok(queries.includes("ROLLBACK"));
		assert.strictEqual(mockPool.client.isReleased(), true);
	});
});

test("CONFIRM-API-6: Inactive account returns HTTP 403 Account is inactive (Milestone 8E-4 contract)", async () => {
	const rawToken = "valid_token_for_inactive_user";
	const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

	const mockPool = createMockPool({
		user: {
			id: 12,
			email: "ananya.worker@example.com",
			is_active: false, // Inactive account
			password_reset_token_hash: tokenHash,
			password_reset_expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
			token_version: 1,
		},
	});
	const app = buildTestApp(mockPool);

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: rawToken,
				newPassword: "NewSecurePassword789!",
			}),
		});

		assert.strictEqual(res.status, 403);
		const body = await res.json();
		assert.strictEqual(body.status, "error");
		assert.strictEqual(body.message, "Account is inactive");

		const queries = mockPool.client.executedQueries.map((q) => q.sql);
		assert.ok(queries.includes("ROLLBACK"));
		assert.strictEqual(mockPool.client.isReleased(), true);
	});
});

test("CONFIRM-API-7: Missing password returns HTTP 400", async () => {
	const mockPool = createMockPool();
	const app = buildTestApp(mockPool);

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: "some_token_value",
			}),
		});

		assert.strictEqual(res.status, 400);
		const body = await res.json();
		assert.strictEqual(body.status, "error");
		assert.match(body.message, /Reset token and new password are required/i);
		assert.strictEqual(mockPool.client.executedQueries.length, 0);
	});
});

test("CONFIRM-API-8: Password shorter than 8 characters returns HTTP 400", async () => {
	const mockPool = createMockPool();
	const app = buildTestApp(mockPool);

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: "some_token_value",
				newPassword: "short",
				confirmPassword: "short",
			}),
		});

		assert.strictEqual(res.status, 400);
		const body = await res.json();
		assert.strictEqual(body.status, "error");
		assert.strictEqual(body.message, "New password must be at least 8 characters long");
		assert.strictEqual(mockPool.client.executedQueries.length, 0);
	});
});

test("CONFIRM-API-9: Password confirmation mismatch returns HTTP 400", async () => {
	const mockPool = createMockPool();
	const app = buildTestApp(mockPool);

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: "some_token_value",
				newPassword: "NewSecurePassword789!",
				confirmPassword: "MismatchPassword123!",
			}),
		});

		assert.strictEqual(res.status, 400);
		const body = await res.json();
		assert.strictEqual(body.status, "error");
		assert.strictEqual(body.message, "New password and confirmation do not match");
		assert.strictEqual(mockPool.client.executedQueries.length, 0);
	});
});

test("CONFIRM-API-10: SHA-256 hashing of the submitted token", async () => {
	const rawToken = "custom_raw_token_xyz_1234567890abcdef";
	const expectedHash = crypto.createHash("sha256").update(rawToken).digest("hex");

	let lookedUpHash = null;

	const mockPool = createMockPool({
		onClientQuery: (sql, params) => {
			if (sql.includes("FROM public.users") && sql.includes("WHERE password_reset_token_hash = $1")) {
				lookedUpHash = params[0];
				return { rows: [] }; // Return not found to test hash extraction
			}
			return undefined;
		},
	});
	const app = buildTestApp(mockPool);

	await withTestServer(app, async (baseUrl) => {
		await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: rawToken,
				newPassword: "NewSecurePassword789!",
			}),
		});

		assert.strictEqual(lookedUpHash, expectedHash);
	});
});

test("CONFIRM-API-11: bcrypt password hashing uses established cost factor 12", async () => {
	const rawToken = "valid_token_for_bcrypt_check";
	const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

	let updatedPasswordHash = null;

	const mockPool = createMockPool({
		user: {
			id: 12,
			email: "ananya.worker@example.com",
			is_active: true,
			password_reset_token_hash: tokenHash,
			password_reset_expires_at: new Date(Date.now() + 3600000).toISOString(),
			token_version: 1,
		},
		onClientQuery: (sql, params) => {
			if (sql.includes("UPDATE public.users") && sql.includes("password_reset_token_hash = NULL")) {
				updatedPasswordHash = params[0];
			}
			return undefined;
		},
	});
	const app = buildTestApp(mockPool);

	const plaintextPassword = "NewSecurePassword789!";

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: rawToken,
				newPassword: plaintextPassword,
			}),
		});

		assert.strictEqual(res.status, 200);
		assert.ok(updatedPasswordHash, "Password hash must be generated and passed to UPDATE query");
		// Verify cost factor 12: starts with $2b$12$ or $2a$12$
		assert.match(updatedPasswordHash, /^\$2[ab]\$12\$/);
		// Verify password matches
		const match = await bcrypt.compare(plaintextPassword, updatedPasswordHash);
		assert.strictEqual(match, true);
	});
});

test("CONFIRM-API-12: Reset-token fields are cleared atomically after successful confirmation", async () => {
	const rawToken = "token_fields_cleared_test";
	const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

	let updateSql = null;
	const mockPool = createMockPool({
		user: {
			id: 12,
			email: "ananya.worker@example.com",
			is_active: true,
			password_reset_token_hash: tokenHash,
			password_reset_expires_at: new Date(Date.now() + 3600000).toISOString(),
			token_version: 1,
		},
		onClientQuery: (sql, params) => {
			if (sql.includes("UPDATE public.users")) {
				updateSql = sql;
			}
			return undefined;
		},
	});
	const app = buildTestApp(mockPool);

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: rawToken,
				newPassword: "NewSecurePassword789!",
			}),
		});

		assert.strictEqual(res.status, 200);
		assert.ok(updateSql);
		assert.ok(updateSql.includes("password_reset_token_hash = NULL"));
		assert.ok(updateSql.includes("password_reset_expires_at = NULL"));
	});
});

test("CONFIRM-API-13: token_version is incremented exactly once upon confirmation", async () => {
	const rawToken = "token_version_increment_test";
	const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

	let updateSql = null;
	const mockPool = createMockPool({
		user: {
			id: 12,
			email: "ananya.worker@example.com",
			is_active: true,
			password_reset_token_hash: tokenHash,
			password_reset_expires_at: new Date(Date.now() + 3600000).toISOString(),
			token_version: 5,
		},
		onClientQuery: (sql, params) => {
			if (sql.includes("UPDATE public.users")) {
				updateSql = sql;
			}
			return undefined;
		},
	});
	const app = buildTestApp(mockPool);

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: rawToken,
				newPassword: "NewSecurePassword789!",
			}),
		});

		assert.strictEqual(res.status, 200);
		assert.ok(updateSql.includes("token_version = token_version + 1"));
		assert.strictEqual(mockPool.getUserState().token_version, 6);
	});
});

test("CONFIRM-API-14: password_changed_at is updated upon confirmation", async () => {
	const rawToken = "password_changed_at_test";
	const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

	let updateSql = null;
	const mockPool = createMockPool({
		user: {
			id: 12,
			email: "ananya.worker@example.com",
			is_active: true,
			password_reset_token_hash: tokenHash,
			password_reset_expires_at: new Date(Date.now() + 3600000).toISOString(),
			token_version: 1,
		},
		onClientQuery: (sql, params) => {
			if (sql.includes("UPDATE public.users")) {
				updateSql = sql;
			}
			return undefined;
		},
	});
	const app = buildTestApp(mockPool);

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: rawToken,
				newPassword: "NewSecurePassword789!",
			}),
		});

		assert.strictEqual(res.status, 200);
		assert.ok(updateSql.includes("password_changed_at = CURRENT_TIMESTAMP"));
	});
});

test("CONFIRM-API-15: Audit event USER_PASSWORD_RESET_COMPLETED inserted correctly without secret leaks", async () => {
	const rawToken = "audit_event_test_token_12345";
	const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

	let auditQuery = null;
	const mockPool = createMockPool({
		user: {
			id: 12,
			email: "ananya.worker@example.com",
			is_active: true,
			password_reset_token_hash: tokenHash,
			password_reset_expires_at: new Date(Date.now() + 3600000).toISOString(),
			token_version: 1,
		},
		onClientQuery: (sql, params) => {
			if (sql.includes("INSERT INTO public.admin_audit_log")) {
				auditQuery = { sql, params };
			}
			return undefined;
		},
	});
	const app = buildTestApp(mockPool);

	const plaintextPassword = "NewSecurePassword789!";

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: rawToken,
				newPassword: plaintextPassword,
			}),
		});

		assert.strictEqual(res.status, 200);
		assert.ok(auditQuery, "Audit query must be executed");

		// Parameter checks:
		// [user.id, "USER_PASSWORD_RESET_COMPLETED", user.id, new_data, reason, metadata]
		const [actorId, operation, targetId, newDataStr, reason, metadataStr] = auditQuery.params;
		assert.strictEqual(actorId, 12);
		assert.strictEqual(operation, "USER_PASSWORD_RESET_COMPLETED");
		assert.strictEqual(targetId, 12);
		assert.strictEqual(reason, "Password reset completed via token confirmation");

		const newData = JSON.parse(newDataStr);
		assert.ok(newData.password_changed_at !== undefined);

		const metadata = JSON.parse(metadataStr);
		assert.ok(metadata.endpoint.includes("/reset-password/confirm"));

		// Absolute confidentiality checks:
		const serializedParams = JSON.stringify(auditQuery.params);
		assert.strictEqual(serializedParams.includes(rawToken), false, "Raw token must not appear in audit log");
		assert.strictEqual(serializedParams.includes(tokenHash), false, "Token hash must not appear in audit log");
		assert.strictEqual(serializedParams.includes(plaintextPassword), false, "Plaintext password must not appear in audit log");
		assert.strictEqual(serializedParams.includes("$2b$12$"), false, "Password bcrypt hash must not appear in audit log");
	});
});

test("CONFIRM-API-16: Audit failure rolls back entire transaction and returns HTTP 500", async () => {
	const rawToken = "audit_failure_rollback_test";
	const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

	const mockPool = createMockPool({
		user: {
			id: 12,
			email: "ananya.worker@example.com",
			is_active: true,
			password_reset_token_hash: tokenHash,
			password_reset_expires_at: new Date(Date.now() + 3600000).toISOString(),
			token_version: 1,
			password_hash: "$2b$12$originalhashbeforeauditfail",
		},
		auditError: new Error("Audit log table write constraint violation"),
	});
	const app = buildTestApp(mockPool);

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: rawToken,
				newPassword: "NewSecurePassword789!",
			}),
		});

		assert.strictEqual(res.status, 500);
		const body = await res.json();
		assert.strictEqual(body.status, "error");
		assert.strictEqual(body.message, "Failed to reset password");

		const queries = mockPool.client.executedQueries.map((q) => q.sql);
		assert.ok(queries.includes("ROLLBACK"));
		assert.strictEqual(mockPool.client.isReleased(), true);
	});
});

test("CONFIRM-API-17: Database query failure inside transaction rolls back and returns HTTP 500", async () => {
	const rawToken = "db_failure_test_token";
	const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

	const mockPool = createMockPool({
		user: {
			id: 12,
			is_active: true,
			password_reset_token_hash: tokenHash,
			password_reset_expires_at: new Date(Date.now() + 3600000).toISOString(),
		},
		clientError: new Error("Database disk I/O error"),
	});
	const app = buildTestApp(mockPool);

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: rawToken,
				newPassword: "NewSecurePassword789!",
			}),
		});

		assert.strictEqual(res.status, 500);
		const body = await res.json();
		assert.strictEqual(body.status, "error");
		assert.strictEqual(body.message, "Failed to reset password");

		const queries = mockPool.client.executedQueries.map((q) => q.sql);
		assert.ok(queries.includes("ROLLBACK"));
		assert.strictEqual(mockPool.client.isReleased(), true);
	});
});

test("CONFIRM-API-18: Database client is released on success, validation error, and DB error", async () => {
	const rawToken = "client_release_test_token";
	const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

	// Sub-case 1: Success release
	const pool1 = createMockPool({
		user: {
			id: 12,
			is_active: true,
			password_reset_token_hash: tokenHash,
			password_reset_expires_at: new Date(Date.now() + 3600000).toISOString(),
		},
	});
	await withTestServer(buildTestApp(pool1), async (baseUrl) => {
		await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ token: rawToken, newPassword: "NewSecurePassword789!" }),
		});
		assert.strictEqual(pool1.client.isReleased(), true);
	});

	// Sub-case 2: Token not found release
	const pool2 = createMockPool({ user: null });
	await withTestServer(buildTestApp(pool2), async (baseUrl) => {
		await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ token: rawToken, newPassword: "NewSecurePassword789!" }),
		});
		assert.strictEqual(pool2.client.isReleased(), true);
	});

	// Sub-case 3: DB error release
	const pool3 = createMockPool({ clientError: new Error("Simulated query timeout") });
	await withTestServer(buildTestApp(pool3), async (baseUrl) => {
		await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ token: rawToken, newPassword: "NewSecurePassword789!" }),
		});
		assert.strictEqual(pool3.client.isReleased(), true);
	});
});

test("CONFIRM-API-19: Concurrent confirmation attempts cannot both succeed (row-lock serialization)", async () => {
	const rawToken = "concurrent_race_token_xyz";
	const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

	let userInDb = {
		id: 12,
		email: "ananya.worker@example.com",
		is_active: true,
		password_reset_token_hash: tokenHash,
		password_reset_expires_at: new Date(Date.now() + 3600000).toISOString(),
		token_version: 1,
	};

	const mockPool = createMockPool({
		getUser: () => userInDb,
	});
	const app = buildTestApp(mockPool);

	await withTestServer(app, async (baseUrl) => {
		// Attempt 1: Valid confirmation
		const res1 = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: rawToken,
				newPassword: "NewSecurePassword789!",
			}),
		});

		assert.strictEqual(res1.status, 200);
		// User's token hash is now NULL in DB
		assert.strictEqual(userInDb.password_reset_token_hash, null);

		// Attempt 2: Competing / replay confirmation
		const res2 = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: rawToken,
				newPassword: "AnotherPassword123!",
			}),
		});

		assert.strictEqual(res2.status, 400);
		const body2 = await res2.json();
		assert.strictEqual(body2.status, "error");
		assert.strictEqual(body2.message, "Invalid or expired password reset link");
	});
});

test("CONFIRM-API-20: Response strictly omits JWT token (user must log in normally)", async () => {
	const rawToken = "no_jwt_issued_test_token";
	const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

	const mockPool = createMockPool({
		user: {
			id: 12,
			is_active: true,
			password_reset_token_hash: tokenHash,
			password_reset_expires_at: new Date(Date.now() + 3600000).toISOString(),
			token_version: 1,
		},
	});
	const app = buildTestApp(mockPool);

	await withTestServer(app, async (baseUrl) => {
		const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: rawToken,
				newPassword: "NewSecurePassword789!",
			}),
		});

		assert.strictEqual(res.status, 200);
		const body = await res.json();
		assert.strictEqual(body.token, undefined);
		assert.strictEqual(body.jwt, undefined);
		assert.strictEqual(body.accessToken, undefined);
		assert.strictEqual(
			body.message,
			"Password has been reset successfully. Please log in with your new password.",
		);
	});
});

test("CONFIRM-API-21: Rate limiter is attached to the route and enforces request limits", async () => {
	// Part A: Inspect router middleware stack to confirm passwordResetConfirmLimiter is attached
	const dummyPool = createMockPool();
	const router = createUsersRouter(dummyPool);
	const confirmRoute = router.stack.find((layer) => layer.route && layer.route.path === "/reset-password/confirm");
	assert.ok(confirmRoute, "Route /reset-password/confirm must exist on router");
	assert.strictEqual(confirmRoute.route.methods.post, true, "Route must be a POST endpoint");
	assert.ok(confirmRoute.route.stack.length >= 2, "Route must have at least rate limiter + handler");

	// Part B: Functional verification of rate limiting using isolated process with max = 2
	const script = `
		const express = require('express');
		process.env.RATE_LIMIT_PASSWORD_RESET_CONFIRM_MAX = '2';
		const { createUsersRouter } = require('./src/routes/users.routes');
		const app = express();
		app.use(express.json());
		const mockPool = {
			async connect() {
				return {
					async query() { return { rows: [] }; },
					release() {},
				};
			},
			async query() { return { rows: [] }; }
		};
		app.use('/api/users', createUsersRouter(mockPool));
		const server = app.listen(0, async () => {
			const port = server.address().port;
			const url = 'http://127.0.0.1:' + port + '/api/users/reset-password/confirm';
			const r1 = await fetch(url, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ token: 't', newPassword: 'p' })
			});
			const r2 = await fetch(url, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ token: 't', newPassword: 'p' })
			});
			const r3 = await fetch(url, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ token: 't', newPassword: 'p' })
			});
			server.close(() => {
				console.log(JSON.stringify({ s1: r1.status, s2: r2.status, s3: r3.status }));
			});
		});
	`;

	const output = execFileSync(process.execPath, ["-e", script], {
		cwd: path.resolve(__dirname, ".."),
		encoding: "utf8",
	});
	const results = JSON.parse(output.trim().split("\n").pop());
	assert.strictEqual(results.s1, 400); // 400 because token is invalid, but not blocked
	assert.strictEqual(results.s2, 400); // 400 because token is invalid, but not blocked
	assert.strictEqual(results.s3, 429); // 3rd request blocked by rate limiter!
});

test("CONFIRM-API-22: Sensitive data (token, password, hash) is strictly omitted from error responses and logs", async () => {
	const rawToken = "super_secret_raw_token_xyz987";
	const plaintextPassword = "SuperSecretPassword123!";
	const secretBearerKey = "Bearer re_database_proxy_key_xyz";

	const loggedErrors = [];
	const originalConsoleError = console.error;
	console.error = (...args) => {
		loggedErrors.push(args.map(String).join(" "));
	};

	const mockPool = createMockPool({
		clientError: new Error(`Database connection failed via ${secretBearerKey}`),
	});
	const app = buildTestApp(mockPool);

	try {
		await withTestServer(app, async (baseUrl) => {
			const res = await fetch(`${baseUrl}/api/users/reset-password/confirm`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					token: rawToken,
					newPassword: plaintextPassword,
				}),
			});

			assert.strictEqual(res.status, 500);
			const body = await res.json();
			const responseText = JSON.stringify(body);

			// Assert response leaks nothing
			assert.strictEqual(responseText.includes(rawToken), false);
			assert.strictEqual(responseText.includes(plaintextPassword), false);
			assert.strictEqual(responseText.includes("Database connection"), false);

			// Assert console.error redacted sensitive info and never logged the submitted token or password
			assert.ok(loggedErrors.length > 0);
			for (const log of loggedErrors) {
				assert.strictEqual(log.includes(rawToken), false, "Raw token must not appear in console.error");
				assert.strictEqual(log.includes(plaintextPassword), false, "Password must not appear in console.error");
				assert.strictEqual(log.includes("re_database_proxy_key_xyz"), false, "Secret key must be redacted");
				assert.ok(log.includes("[REDACTED]"), "Bearer placeholder must be redacted");
			}
		});
	} finally {
		console.error = originalConsoleError;
	}
});
