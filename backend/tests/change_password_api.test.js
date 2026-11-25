process.env.RATE_LIMIT_PASSWORD_CHANGE_MAX = "1000";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");

const { createUsersRouter } = require("../src/routes/users.routes");

const JWT_SECRET = process.env.JWT_SECRET || "default_test_jwt_secret_xyz123";

function createToken(payload) {
	return jwt.sign(payload, JWT_SECRET, { expiresIn: "1h" });
}

async function createHashedPassword(plaintext) {
	return bcrypt.hash(plaintext, 10);
}

function createMockPool({
	dbUser = null,
	getUser = null,
	clientError = null,
	connectError = null,
	onQuery = null,
} = {}) {
	const userResolver = getUser || (typeof dbUser === "function" ? dbUser : () => dbUser);
	const poolQueries = [];
	const clientQueries = [];
	let clientReleased = false;

	const mockClient = {
		executedQueries: clientQueries,
		async query(sql, params = []) {
			clientQueries.push({ sql, params });

			if (clientError) {
				throw clientError;
			}

			if (onQuery) {
				const custom = onQuery(sql, params);
				if (custom !== undefined) return custom;
			}

			if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
				return { rows: [] };
			}

			const currentUser = userResolver();

			if (sql.includes("FROM public.users") && sql.includes("FOR UPDATE")) {
				if (!currentUser) return { rows: [] };
				return { rows: [currentUser] };
			}

			if (sql.includes("UPDATE public.users")) {
				const nextVersion = (currentUser ? currentUser.token_version : 1) + 1;
				return {
					rows: [
						{
							id: currentUser ? currentUser.id : 10,
							email: currentUser ? currentUser.email : "user@example.com",
							token_version: nextVersion,
						},
					],
				};
			}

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
		poolQueries,
		clientQueries,
		mockClient,
		async connect() {
			if (connectError) {
				throw connectError;
			}
			return mockClient;
		},
		async query(sql, params = []) {
			poolQueries.push({ sql, params });

			const currentUser = userResolver();

			// requireActiveUser middleware query:
			// SELECT id, is_active, token_version FROM users WHERE id = $1
			if (sql.includes("SELECT id, is_active, token_version FROM users WHERE id = $1")) {
				if (!currentUser) return { rows: [] };
				return {
					rows: [
						{
							id: currentUser.id,
							is_active: currentUser.is_active,
							token_version: currentUser.token_version,
						},
					],
				};
			}

			return { rows: [] };
		},
	};

	return mockPool;
}

async function withTestServer(mockPool, fn) {
	const app = express();
	app.use(express.json());
	const router = createUsersRouter(mockPool);
	app.use("/api/users", router);

	let server;
	await new Promise((resolve) => {
		server = app.listen(0, resolve);
	});
	const port = server.address().port;
	const baseUrl = `http://127.0.0.1:${port}/api/users/change-password`;

	try {
		await fn(baseUrl);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
}

// ============================================================================
// 1. AUTHENTICATION & AUTHORIZATION ENFORCEMENT
// ============================================================================

test("AUTH-PWD-1: Unauthenticated request without token returns HTTP 401", async () => {
	const mockPool = createMockPool();
	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				currentPassword: "OldPassword123!",
				newPassword: "NewStrongPassword456!",
				confirmPassword: "NewStrongPassword456!",
			}),
		});

		assert.strictEqual(res.status, 401);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(data.message, "Authentication required");
	});
});

test("AUTH-PWD-2: Invalid or expired token returns HTTP 401", async () => {
	const mockPool = createMockPool();
	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: "Bearer invalid.fake.token",
			},
			body: JSON.stringify({
				currentPassword: "OldPassword123!",
				newPassword: "NewStrongPassword456!",
				confirmPassword: "NewStrongPassword456!",
			}),
		});

		assert.strictEqual(res.status, 401);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(data.message, "Invalid or expired token");
	});
});

test("AUTH-PWD-3: Inactive account returns HTTP 403 Account is inactive (8E-4 contract)", async () => {
	const hash = await createHashedPassword("OldPassword123!");
	const mockPool = createMockPool({
		dbUser: {
			id: 10,
			email: "worker@example.com",
			password_hash: hash,
			is_active: false,
			token_version: 1,
		},
	});
	const token = createToken({ userId: 10, email: "worker@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				currentPassword: "OldPassword123!",
				newPassword: "NewStrongPassword456!",
				confirmPassword: "NewStrongPassword456!",
			}),
		});

		assert.strictEqual(res.status, 403);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(data.message, "Account is inactive");
	});
});

test("AUTH-PWD-4: Missing account in DB returns HTTP 403 Account is inactive", async () => {
	const mockPool = createMockPool({ dbUser: null });
	const token = createToken({ userId: 999, email: "deleted@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				currentPassword: "OldPassword123!",
				newPassword: "NewStrongPassword456!",
				confirmPassword: "NewStrongPassword456!",
			}),
		});

		assert.strictEqual(res.status, 403);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(data.message, "Account is inactive");
	});
});

test("AUTH-PWD-5: Stale JWT tokenVersion returns HTTP 401 Session invalidated", async () => {
	const hash = await createHashedPassword("OldPassword123!");
	const mockPool = createMockPool({
		dbUser: {
			id: 10,
			email: "worker@example.com",
			password_hash: hash,
			is_active: true,
			token_version: 2, // Database is version 2
		},
	});
	// JWT holds stale version 1
	const staleToken = createToken({ userId: 10, email: "worker@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${staleToken}`,
			},
			body: JSON.stringify({
				currentPassword: "OldPassword123!",
				newPassword: "NewStrongPassword456!",
				confirmPassword: "NewStrongPassword456!",
			}),
		});

		assert.strictEqual(res.status, 401);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(data.message, "Session has been invalidated. Please log in again.");
	});
});

// ============================================================================
// 2. INPUT VALIDATION & NO-OP PREVENTION
// ============================================================================

test("AUTH-PWD-6: Missing required password fields return HTTP 400", async () => {
	const hash = await createHashedPassword("OldPassword123!");
	const mockPool = createMockPool({
		dbUser: { id: 10, email: "worker@example.com", password_hash: hash, is_active: true, token_version: 1 },
	});
	const token = createToken({ userId: 10, email: "worker@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const cases = [
			{},
			{ newPassword: "Pass", confirmPassword: "Pass" },
			{ currentPassword: "Old", confirmPassword: "Old" },
			{ currentPassword: "Old", newPassword: "Pass" },
		];

		for (const body of cases) {
			const res = await fetch(baseUrl, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${token}`,
				},
				body: JSON.stringify(body),
			});

			assert.strictEqual(res.status, 400);
			const data = await res.json();
			assert.match(data.message, /required/i);
		}
	});
});

test("AUTH-PWD-7: Non-string password fields return HTTP 400", async () => {
	const hash = await createHashedPassword("OldPassword123!");
	const mockPool = createMockPool({
		dbUser: { id: 10, email: "worker@example.com", password_hash: hash, is_active: true, token_version: 1 },
	});
	const token = createToken({ userId: 10, email: "worker@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				currentPassword: 12345678,
				newPassword: "NewStrongPassword456!",
				confirmPassword: "NewStrongPassword456!",
			}),
		});

		assert.strictEqual(res.status, 400);
		const data = await res.json();
		assert.match(data.message, /must be strings/i);
	});
});

test("AUTH-PWD-8: New password shorter than 8 characters returns HTTP 400", async () => {
	const hash = await createHashedPassword("OldPassword123!");
	const mockPool = createMockPool({
		dbUser: { id: 10, email: "worker@example.com", password_hash: hash, is_active: true, token_version: 1 },
	});
	const token = createToken({ userId: 10, email: "worker@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				currentPassword: "OldPassword123!",
				newPassword: "short",
				confirmPassword: "short",
			}),
		});

		assert.strictEqual(res.status, 400);
		const data = await res.json();
		assert.strictEqual(data.message, "Password must be at least 8 characters long");
	});
});

test("AUTH-PWD-9: Password confirmation mismatch returns HTTP 400", async () => {
	const hash = await createHashedPassword("OldPassword123!");
	const mockPool = createMockPool({
		dbUser: { id: 10, email: "worker@example.com", password_hash: hash, is_active: true, token_version: 1 },
	});
	const token = createToken({ userId: 10, email: "worker@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				currentPassword: "OldPassword123!",
				newPassword: "NewStrongPassword456!",
				confirmPassword: "DifferentPassword789!",
			}),
		});

		assert.strictEqual(res.status, 400);
		const data = await res.json();
		assert.strictEqual(data.message, "New password and confirm password do not match");
	});
});

test("AUTH-PWD-10: Same password rejection returns HTTP 400", async () => {
	const hash = await createHashedPassword("SamePassword123!");
	const mockPool = createMockPool({
		dbUser: { id: 10, email: "worker@example.com", password_hash: hash, is_active: true, token_version: 1 },
	});
	const token = createToken({ userId: 10, email: "worker@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				currentPassword: "SamePassword123!",
				newPassword: "SamePassword123!",
				confirmPassword: "SamePassword123!",
			}),
		});

		assert.strictEqual(res.status, 400);
		const data = await res.json();
		assert.strictEqual(data.message, "New password must be different from current password");
	});
});

// ============================================================================
// 3. PASSWORD VERIFICATION & ATOMIC UPDATE
// ============================================================================

test("AUTH-PWD-11: Incorrect current password returns HTTP 401 and executes ROLLBACK", async () => {
	const hash = await createHashedPassword("CorrectPassword123!");
	const mockPool = createMockPool({
		dbUser: { id: 10, email: "worker@example.com", password_hash: hash, is_active: true, token_version: 1 },
	});
	const token = createToken({ userId: 10, email: "worker@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				currentPassword: "WrongPassword999!",
				newPassword: "NewStrongPassword456!",
				confirmPassword: "NewStrongPassword456!",
			}),
		});

		assert.strictEqual(res.status, 401);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(data.message, "Current password is incorrect");

		// Verify transaction was rolled back and client released
		const queries = mockPool.clientQueries.map((q) => q.sql);
		assert.ok(queries.includes("BEGIN"));
		assert.ok(queries.includes("ROLLBACK"));
		assert.ok(!queries.includes("COMMIT"));
		assert.strictEqual(mockPool.mockClient.isReleased(), true);
	});
});

test("AUTH-PWD-12: Successful password change returns HTTP 200, updates token_version, and returns fresh JWT", async () => {
	const currentPlain = "ValidOldPassword123!";
	const hash = await createHashedPassword(currentPlain);
	const mockPool = createMockPool({
		dbUser: {
			id: 10,
			email: "ananya.worker@example.com",
			password_hash: hash,
			is_active: true,
			token_version: 1,
		},
	});
	const token = createToken({ userId: 10, email: "ananya.worker@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				currentPassword: currentPlain,
				newPassword: "NewStrongPassword456!",
				confirmPassword: "NewStrongPassword456!",
			}),
		});

		assert.strictEqual(res.status, 200);
		const data = await res.json();

		assert.strictEqual(data.status, "ok");
		assert.strictEqual(data.message, "Password changed successfully");
		assert.ok(data.token, "Must return fresh token");

		// Verify fresh token payload
		const decoded = jwt.verify(data.token, JWT_SECRET);
		assert.strictEqual(decoded.userId, 10);
		assert.strictEqual(decoded.email, "ananya.worker@example.com");
		assert.strictEqual(decoded.tokenVersion, 2, "Fresh token must have incremented tokenVersion (1 -> 2)");

		// Verify SQL transaction statements
		const queries = mockPool.clientQueries.map((q) => q.sql);
		assert.ok(queries.includes("BEGIN"));
		assert.ok(queries.some((q) => q.includes("SELECT") && q.includes("FOR UPDATE")));
		assert.ok(queries.some((q) => q.includes("UPDATE public.users") && q.includes("token_version = token_version + 1")));
		assert.ok(queries.some((q) => q.includes("INSERT INTO public.admin_audit_log") && q.includes("USER_PASSWORD_CHANGE")));
		assert.ok(queries.includes("COMMIT"));
		assert.strictEqual(mockPool.mockClient.isReleased(), true);
	});
});

test("AUTH-PWD-13: Verification of new password hash in database update query", async () => {
	const currentPlain = "InitialPassword123!";
	const hash = await createHashedPassword(currentPlain);
	const mockPool = createMockPool({
		dbUser: { id: 10, email: "worker@example.com", password_hash: hash, is_active: true, token_version: 1 },
	});
	const token = createToken({ userId: 10, email: "worker@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const newPlain = "BrandNewSecret789!";
		const res = await fetch(baseUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				currentPassword: currentPlain,
				newPassword: newPlain,
				confirmPassword: newPlain,
			}),
		});

		assert.strictEqual(res.status, 200);

		// Find the UPDATE query
		const updateQuery = mockPool.clientQueries.find((q) => q.sql.includes("UPDATE public.users"));
		assert.ok(updateQuery, "Update query must be executed");

		// updateQuery.params[0] is the new password hash
		const newSavedHash = updateQuery.params[0];
		assert.notStrictEqual(newSavedHash, newPlain, "Password must not be stored in plaintext");
		assert.ok(newSavedHash.startsWith("$2b$") || newSavedHash.startsWith("$2a$"), "Must be a valid bcrypt hash");

		// Validate that the saved hash verifies with the new password
		const matches = await bcrypt.compare(newPlain, newSavedHash);
		assert.strictEqual(matches, true, "Saved hash must verify with the new password");
	});
});

// ============================================================================
// 4. TRANSACTION ROLLBACK & ERROR HANDLING
// ============================================================================

test("AUTH-PWD-14: Database query failure inside transaction executes ROLLBACK and returns HTTP 500", async () => {
	const currentPlain = "ValidPassword123!";
	const hash = await createHashedPassword(currentPlain);
	const mockPool = createMockPool({
		dbUser: { id: 10, email: "worker@example.com", password_hash: hash, is_active: true, token_version: 1 },
		onQuery(sql) {
			if (sql.includes("UPDATE public.users")) {
				throw new Error("Simulated database write error");
			}
		},
	});
	const token = createToken({ userId: 10, email: "worker@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				currentPassword: currentPlain,
				newPassword: "NewStrongPassword456!",
				confirmPassword: "NewStrongPassword456!",
			}),
		});

		assert.strictEqual(res.status, 500);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(data.message, "Failed to change password");

		// Verify rollback occurred and client released
		const queries = mockPool.clientQueries.map((q) => q.sql);
		assert.ok(queries.includes("ROLLBACK"));
		assert.ok(!queries.includes("COMMIT"));
		assert.strictEqual(mockPool.mockClient.isReleased(), true);
	});
});

test("AUTH-PWD-15: Database connection failure fails closed with HTTP 500", async () => {
	const currentPlain = "ValidPassword123!";
	const hash = await createHashedPassword(currentPlain);
	const mockPool = createMockPool({
		dbUser: { id: 10, email: "worker@example.com", password_hash: hash, is_active: true, token_version: 1 },
		connectError: new Error("Connection pool exhausted"),
	});
	const token = createToken({ userId: 10, email: "worker@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				currentPassword: currentPlain,
				newPassword: "NewStrongPassword456!",
				confirmPassword: "NewStrongPassword456!",
			}),
		});

		assert.strictEqual(res.status, 500);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(data.message, "Failed to change password");
	});
});

test("AUTH-PWD-16: Concurrent deactivation inside transaction triggers ROLLBACK and returns HTTP 403", async () => {
	const currentPlain = "ValidPassword123!";
	const hash = await createHashedPassword(currentPlain);
	const mockPool = createMockPool({
		dbUser: { id: 10, email: "worker@example.com", password_hash: hash, is_active: true, token_version: 1 },
		onQuery(sql) {
			// When row lock is acquired, the user row has is_active = false
			if (sql.includes("FROM public.users") && sql.includes("FOR UPDATE")) {
				return {
					rows: [
						{
							id: 10,
							email: "worker@example.com",
							password_hash: hash,
							is_active: false, // Concurrently deactivated
							token_version: 1,
						},
					],
				};
			}
		},
	});
	const token = createToken({ userId: 10, email: "worker@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		const res = await fetch(baseUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				currentPassword: currentPlain,
				newPassword: "NewStrongPassword456!",
				confirmPassword: "NewStrongPassword456!",
			}),
		});

		assert.strictEqual(res.status, 403);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.strictEqual(data.message, "Account is inactive");

		const queries = mockPool.clientQueries.map((q) => q.sql);
		assert.ok(queries.includes("ROLLBACK"));
		assert.ok(!queries.includes("COMMIT"));
		assert.strictEqual(mockPool.mockClient.isReleased(), true);
	});
});

test("AUTH-PWD-17: Prior session token fails with HTTP 401 Session invalidated after password change", async () => {
	const currentPlain = "ValidPassword123!";
	const hash = await createHashedPassword(currentPlain);
	let dbTokenVersion = 1;

	const mockPool = createMockPool({
		getUser: () => ({
			id: 10,
			email: "worker@example.com",
			password_hash: hash,
			is_active: true,
			token_version: dbTokenVersion,
		}),
		onQuery(sql) {
			if (sql.includes("UPDATE public.users")) {
				dbTokenVersion = 2; // Token version incremented in DB
				return {
					rows: [
						{
							id: 10,
							email: "worker@example.com",
							token_version: 2,
						},
					],
				};
			}
		},
	});

	// Token 1: Issued before password change (version 1)
	const initialToken = createToken({ userId: 10, email: "worker@example.com", tokenVersion: 1 });

	await withTestServer(mockPool, async (baseUrl) => {
		// 1. Successfully change password using initial token
		const res1 = await fetch(baseUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${initialToken}`,
			},
			body: JSON.stringify({
				currentPassword: currentPlain,
				newPassword: "NewStrongPassword456!",
				confirmPassword: "NewStrongPassword456!",
			}),
		});

		assert.strictEqual(res1.status, 200);
		const data1 = await res1.json();
		const freshToken = data1.token;

		// 2. Attempt subsequent request with the initial (old) token -> must fail with HTTP 401
		const res2 = await fetch(baseUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${initialToken}`,
			},
			body: JSON.stringify({
				currentPassword: "NewStrongPassword456!",
				newPassword: "AnotherNewPassword789!",
				confirmPassword: "AnotherNewPassword789!",
			}),
		});

		assert.strictEqual(res2.status, 401);
		const data2 = await res2.json();
		assert.strictEqual(data2.status, "error");
		assert.strictEqual(data2.message, "Session has been invalidated. Please log in again.");

		// 3. Attempt request with the newly issued fresh token -> passes activeUser verification
		// (Fails with 401 Current password is incorrect because we provided old password, showing middleware passed!)
		const res3 = await fetch(baseUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${freshToken}`,
			},
			body: JSON.stringify({
				currentPassword: "WrongGuessPassword!",
				newPassword: "AnotherNewPassword789!",
				confirmPassword: "AnotherNewPassword789!",
			}),
		});

		assert.strictEqual(res3.status, 401);
		const data3 = await res3.json();
		assert.strictEqual(data3.message, "Current password is incorrect", "Fresh token passed requireActiveUser and reached password check");
	});
});
