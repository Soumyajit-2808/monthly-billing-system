const { test } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

const {
	createRequireActiveUser,
	createRequireAdmin,
} = require("../src/middleware/auth.middleware");
const { generateToken } = require("../src/utils/jwt");

const JWT_SECRET = process.env.JWT_SECRET || "default_test_jwt_secret_xyz123";

function createMockResponse() {
	let statusCode = 200;
	let responseBody = null;
	const res = {
		status(code) {
			statusCode = code;
			return this;
		},
		json(data) {
			responseBody = data;
			return this;
		},
		getStatusCode: () => statusCode,
		getBody: () => responseBody,
	};
	return res;
}

// ============================================================================
// 1. JWT ISSUANCE UNIT TESTS
// ============================================================================

test("JWT-ISSUE-1: generateToken includes tokenVersion from user.token_version", () => {
	const user = { id: 42, email: "worker@example.com", token_version: 5 };
	const token = generateToken(user);
	const decoded = jwt.verify(token, JWT_SECRET);

	assert.strictEqual(decoded.userId, 42);
	assert.strictEqual(decoded.email, "worker@example.com");
	assert.strictEqual(decoded.tokenVersion, 5);
});

test("JWT-ISSUE-2: generateToken defaults tokenVersion to 1 when user.token_version is undefined or null", () => {
	const userWithoutVersion = { id: 99, email: "legacy@example.com" };
	const token1 = generateToken(userWithoutVersion);
	const decoded1 = jwt.verify(token1, JWT_SECRET);
	assert.strictEqual(decoded1.tokenVersion, 1);

	const userWithNullVersion = { id: 100, email: "nullversion@example.com", token_version: null };
	const token2 = generateToken(userWithNullVersion);
	const decoded2 = jwt.verify(token2, JWT_SECRET);
	assert.strictEqual(decoded2.tokenVersion, 1);
});

test("JWT-ISSUE-3: generateToken sets expiration to 24 hours (86400 seconds)", () => {
	const user = { id: 43, email: "ttl@example.com", token_version: 2 };
	const token = generateToken(user);
	const decoded = jwt.verify(token, JWT_SECRET);

	assert.strictEqual(typeof decoded.iat, "number");
	assert.strictEqual(typeof decoded.exp, "number");
	assert.strictEqual(decoded.exp - decoded.iat, 24 * 60 * 60);
});

// ============================================================================
// 2. REQUIRE ACTIVE USER TOKEN-VERSION COMPATIBILITY & ENFORCEMENT
// ============================================================================

test("AUTH-VER-1: Legacy JWT without tokenVersion claim is accepted when DB token_version = 1", async () => {
	const mockPool = {
		async query(sql, params) {
			assert.strictEqual(params[0], 101);
			return { rows: [{ id: 101, is_active: true, token_version: 1 }] };
		},
	};

	const middleware = createRequireActiveUser(mockPool);
	// Legacy JWT payload has no tokenVersion
	const req = { user: { userId: 101, email: "legacy@example.com" } };
	const res = createMockResponse();
	let nextCalled = false;

	await middleware(req, res, () => {
		nextCalled = true;
	});

	assert.strictEqual(nextCalled, true, "next() must be called for valid legacy token");
	assert.strictEqual(req.user.isActive, true);
	assert.strictEqual(req.user.tokenVersion, 1);
});

test("AUTH-VER-2: Versioned JWT matching DB token_version is accepted", async () => {
	const mockPool = {
		async query(sql, params) {
			assert.strictEqual(params[0], 102);
			return { rows: [{ id: 102, is_active: true, token_version: 4 }] };
		},
	};

	const middleware = createRequireActiveUser(mockPool);
	const req = { user: { userId: 102, email: "v4@example.com", tokenVersion: 4 } };
	const res = createMockResponse();
	let nextCalled = false;

	await middleware(req, res, () => {
		nextCalled = true;
	});

	assert.strictEqual(nextCalled, true);
	assert.strictEqual(req.user.tokenVersion, 4);
});

test("AUTH-VER-3: Legacy JWT without tokenVersion claim is rejected with HTTP 401 after credential update (DB token_version > 1)", async () => {
	const mockPool = {
		async query(sql, params) {
			assert.strictEqual(params[0], 103);
			// User changed password, incrementing token_version to 2
			return { rows: [{ id: 103, is_active: true, token_version: 2 }] };
		},
	};

	const middleware = createRequireActiveUser(mockPool);
	// Legacy token carries no tokenVersion (normalized to 1, mismatching 2)
	const req = { user: { userId: 103, email: "stale@example.com" } };
	const res = createMockResponse();
	let nextCalled = false;

	await middleware(req, res, () => {
		nextCalled = true;
	});

	assert.strictEqual(nextCalled, false, "next() must NOT be called on token version mismatch");
	assert.strictEqual(res.getStatusCode(), 401);
	assert.deepStrictEqual(res.getBody(), {
		status: "error",
		message: "Session has been invalidated. Please log in again.",
	});
});

test("AUTH-VER-4: Stale JWT with older tokenVersion is rejected with HTTP 401", async () => {
	const mockPool = {
		async query(sql, params) {
			assert.strictEqual(params[0], 104);
			return { rows: [{ id: 104, is_active: true, token_version: 3 }] };
		},
	};

	const middleware = createRequireActiveUser(mockPool);
	// Token carries version 2, DB is on version 3
	const req = { user: { userId: 104, email: "stale_v2@example.com", tokenVersion: 2 } };
	const res = createMockResponse();
	let nextCalled = false;

	await middleware(req, res, () => {
		nextCalled = true;
	});

	assert.strictEqual(nextCalled, false);
	assert.strictEqual(res.getStatusCode(), 401);
	assert.strictEqual(res.getBody().message, "Session has been invalidated. Please log in again.");
});

test("AUTH-VER-5: Inactive account returns HTTP 403 Account is inactive even if tokenVersion matches", async () => {
	const mockPool = {
		async query(sql, params) {
			assert.strictEqual(params[0], 105);
			return { rows: [{ id: 105, is_active: false, token_version: 5 }] };
		},
	};

	const middleware = createRequireActiveUser(mockPool);
	const req = { user: { userId: 105, email: "inactive@example.com", tokenVersion: 5 } };
	const res = createMockResponse();
	let nextCalled = false;

	await middleware(req, res, () => {
		nextCalled = true;
	});

	assert.strictEqual(nextCalled, false);
	assert.strictEqual(res.getStatusCode(), 403, "Inactive check must take precedence over token version");
	assert.deepStrictEqual(res.getBody(), {
		status: "error",
		message: "Account is inactive",
	});
});

test("AUTH-VER-6: Missing account returns HTTP 403 Account is inactive", async () => {
	const mockPool = {
		async query() {
			return { rows: [] };
		},
	};

	const middleware = createRequireActiveUser(mockPool);
	const req = { user: { userId: 999, email: "deleted@example.com", tokenVersion: 1 } };
	const res = createMockResponse();
	let nextCalled = false;

	await middleware(req, res, () => {
		nextCalled = true;
	});

	assert.strictEqual(nextCalled, false);
	assert.strictEqual(res.getStatusCode(), 403);
	assert.deepStrictEqual(res.getBody(), {
		status: "error",
		message: "Account is inactive",
	});
});

test("AUTH-VER-7: Database failure fails closed with HTTP 500", async () => {
	const mockPool = {
		async query() {
			throw new Error("Connection timed out");
		},
	};

	const middleware = createRequireActiveUser(mockPool);
	const req = { user: { userId: 106, email: "error@example.com", tokenVersion: 1 } };
	const res = createMockResponse();
	let nextCalled = false;

	await middleware(req, res, () => {
		nextCalled = true;
	});

	assert.strictEqual(nextCalled, false);
	assert.strictEqual(res.getStatusCode(), 500);
	assert.strictEqual(res.getBody().message, "Internal server error during authorization");
});

// ============================================================================
// 3. REQUIRE ADMIN TOKEN-VERSION ENFORCEMENT
// ============================================================================

test("AUTH-VER-8: Admin with matching tokenVersion and active ADMIN role is accepted", async () => {
	const mockPool = {
		async query(sql, params) {
			assert.strictEqual(params[0], 201);
			return { rows: [{ id: 201, role: "ADMIN", is_active: true, token_version: 2 }] };
		},
	};

	const middleware = createRequireAdmin(mockPool);
	const req = { user: { userId: 201, email: "admin@example.com", tokenVersion: 2 } };
	const res = createMockResponse();
	let nextCalled = false;

	await middleware(req, res, () => {
		nextCalled = true;
	});

	assert.strictEqual(nextCalled, true);
	assert.strictEqual(req.user.role, "ADMIN");
	assert.strictEqual(req.user.tokenVersion, 2);
});

test("AUTH-VER-9: Admin with stale tokenVersion is rejected with HTTP 401 Session invalidated", async () => {
	const mockPool = {
		async query(sql, params) {
			assert.strictEqual(params[0], 202);
			return { rows: [{ id: 202, role: "ADMIN", is_active: true, token_version: 3 }] };
		},
	};

	const middleware = createRequireAdmin(mockPool);
	// Admin token has version 1, DB has version 3
	const req = { user: { userId: 202, email: "admin_stale@example.com", tokenVersion: 1 } };
	const res = createMockResponse();
	let nextCalled = false;

	await middleware(req, res, () => {
		nextCalled = true;
	});

	assert.strictEqual(nextCalled, false);
	assert.strictEqual(res.getStatusCode(), 401);
	assert.strictEqual(res.getBody().message, "Session has been invalidated. Please log in again.");
});

test("AUTH-VER-10: Admin legacy JWT without tokenVersion claim is rejected with HTTP 401 after credential update", async () => {
	const mockPool = {
		async query(sql, params) {
			assert.strictEqual(params[0], 203);
			return { rows: [{ id: 203, role: "ADMIN", is_active: true, token_version: 2 }] };
		},
	};

	const middleware = createRequireAdmin(mockPool);
	const req = { user: { userId: 203, email: "admin_legacy@example.com" } };
	const res = createMockResponse();
	let nextCalled = false;

	await middleware(req, res, () => {
		nextCalled = true;
	});

	assert.strictEqual(nextCalled, false);
	assert.strictEqual(res.getStatusCode(), 401);
	assert.strictEqual(res.getBody().message, "Session has been invalidated. Please log in again.");
});

test("AUTH-VER-11: Admin role check takes precedence before tokenVersion check", async () => {
	const mockPool = {
		async query(sql, params) {
			assert.strictEqual(params[0], 204);
			return { rows: [{ id: 204, role: "WORKER", is_active: true, token_version: 1 }] };
		},
	};

	const middleware = createRequireAdmin(mockPool);
	const req = { user: { userId: 204, email: "worker_trying_admin@example.com", tokenVersion: 1 } };
	const res = createMockResponse();
	let nextCalled = false;

	await middleware(req, res, () => {
		nextCalled = true;
	});

	assert.strictEqual(nextCalled, false);
	assert.strictEqual(res.getStatusCode(), 403);
	assert.strictEqual(res.getBody().message, "Administrative privileges required");
});

test("AUTH-VER-12: Inactive admin takes precedence and returns HTTP 403 Account is inactive", async () => {
	const mockPool = {
		async query(sql, params) {
			assert.strictEqual(params[0], 205);
			return { rows: [{ id: 205, role: "ADMIN", is_active: false, token_version: 1 }] };
		},
	};

	const middleware = createRequireAdmin(mockPool);
	const req = { user: { userId: 205, email: "inactive_admin@example.com", tokenVersion: 1 } };
	const res = createMockResponse();
	let nextCalled = false;

	await middleware(req, res, () => {
		nextCalled = true;
	});

	assert.strictEqual(nextCalled, false);
	assert.strictEqual(res.getStatusCode(), 403);
	assert.strictEqual(res.getBody().message, "Account is inactive");
});

test("AUTH-VER-13: Database failure in requireAdmin fails closed with HTTP 500", async () => {
	const mockPool = {
		async query() {
			throw new Error("DB connection terminated unexpectedly");
		},
	};

	const middleware = createRequireAdmin(mockPool);
	const req = { user: { userId: 206, email: "admin_err@example.com", tokenVersion: 1 } };
	const res = createMockResponse();
	let nextCalled = false;

	await middleware(req, res, () => {
		nextCalled = true;
	});

	assert.strictEqual(nextCalled, false);
	assert.strictEqual(res.getStatusCode(), 500);
	assert.strictEqual(res.getBody().message, "Internal server error during authorization");
});

test("AUTH-VER-14: Missing account in createRequireAdmin returns HTTP 403 Account is inactive", async () => {
	const mockPool = {
		async query() {
			return { rows: [] };
		},
	};

	const middleware = createRequireAdmin(mockPool);
	const req = { user: { userId: 999, email: "deleted_admin@example.com", tokenVersion: 1 } };
	const res = createMockResponse();
	let nextCalled = false;

	await middleware(req, res, () => {
		nextCalled = true;
	});

	assert.strictEqual(nextCalled, false, "next() must not be called when admin account does not exist");
	assert.strictEqual(res.getStatusCode(), 403);
	assert.deepStrictEqual(res.getBody(), {
		status: "error",
		message: "Account is inactive",
	});
});

test("AUTH-VER-15: Missing and inactive account responses are identical across createRequireAdmin and createRequireActiveUser", async () => {
	// Scenario 1: Missing account (rows.length === 0)
	const missingPool = {
		async query() {
			return { rows: [] };
		},
	};

	const activeUserMwMissing = createRequireActiveUser(missingPool);
	const adminMwMissing = createRequireAdmin(missingPool);

	const reqActiveMissing = { user: { userId: 888, email: "missing@example.com", tokenVersion: 1 } };
	const resActiveMissing = createMockResponse();
	await activeUserMwMissing(reqActiveMissing, resActiveMissing, () => {});

	const reqAdminMissing = { user: { userId: 888, email: "missing@example.com", tokenVersion: 1 } };
	const resAdminMissing = createMockResponse();
	await adminMwMissing(reqAdminMissing, resAdminMissing, () => {});

	assert.strictEqual(resActiveMissing.getStatusCode(), 403);
	assert.strictEqual(resAdminMissing.getStatusCode(), 403);
	assert.deepStrictEqual(resAdminMissing.getBody(), resActiveMissing.getBody());
	assert.strictEqual(resAdminMissing.getBody().message, "Account is inactive");

	// Scenario 2: Inactive account (is_active === false)
	const inactivePool = {
		async query() {
			return { rows: [{ id: 777, role: "ADMIN", is_active: false, token_version: 1 }] };
		},
	};

	const activeUserMwInactive = createRequireActiveUser(inactivePool);
	const adminMwInactive = createRequireAdmin(inactivePool);

	const reqActiveInactive = { user: { userId: 777, email: "inactive@example.com", tokenVersion: 1 } };
	const resActiveInactive = createMockResponse();
	await activeUserMwInactive(reqActiveInactive, resActiveInactive, () => {});

	const reqAdminInactive = { user: { userId: 777, email: "inactive@example.com", tokenVersion: 1 } };
	const resAdminInactive = createMockResponse();
	await adminMwInactive(reqAdminInactive, resAdminInactive, () => {});

	assert.strictEqual(resActiveInactive.getStatusCode(), 403);
	assert.strictEqual(resAdminInactive.getStatusCode(), 403);
	assert.deepStrictEqual(resAdminInactive.getBody(), {
		status: "error",
		message: "Account is inactive",
	});
	assert.deepStrictEqual(resAdminInactive.getBody(), resActiveInactive.getBody());

	// Scenario 3: Cross-check missing vs inactive contract equality
	assert.deepStrictEqual(resAdminMissing.getBody(), resAdminInactive.getBody());
	assert.deepStrictEqual(resActiveMissing.getBody(), resActiveInactive.getBody());
});
