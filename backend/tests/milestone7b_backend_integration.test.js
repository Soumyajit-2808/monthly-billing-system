const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const jsonwebtoken = require("jsonwebtoken");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const app = require("../src/app");
const pool = require("../db");
const jwt = require("../src/utils/jwt");

let server;
let baseUrl;
const originalQuery = pool.query;

// Test user fixtures
const testUser = { id: 101, email: "worker101@test.local", name: "Worker 101" };
const otherUser = { id: 202, email: "worker202@test.local", name: "Worker 202" };
const validToken = jwt.generateToken(testUser);
const otherToken = jwt.generateToken(otherUser);

let queryLog = [];
let queryHandler = null;

test.before(async () => {
	await new Promise((resolve) => {
		server = app.listen(0, () => {
			const port = server.address().port;
			baseUrl = `http://127.0.0.1:${port}`;
			resolve();
		});
	});

	// Mock pool.query to intercept all queries without connecting to any live DB
	pool.query = async (sql, params) => {
		queryLog.push({ sql: String(sql).trim(), params });
		if (queryHandler) {
			return queryHandler(sql, params);
		}
		return { rows: [], rowCount: 0 };
	};
});

test.after(async () => {
	pool.query = originalQuery;
	await new Promise((resolve) => server.close(resolve));
});

test.beforeEach(() => {
	queryLog = [];
	queryHandler = null;
});

// ============================================================================
// Group 1: Authentication & Actor Identity Edge Cases
// ============================================================================

test("1.1. Missing Authorization header returns 401 Authentication required", async () => {
	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
	});
	const body = await res.json();
	assert.strictEqual(res.status, 401);
	assert.strictEqual(body.status, "error");
	assert.strictEqual(body.message, "Authentication required");
	assert.strictEqual(queryLog.length, 0, "No database query should execute for unauthenticated request");
});

test("1.2. Invalid Bearer token returns 401 Invalid or expired token", async () => {
	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: "Bearer invalid.fake.token",
			"Content-Type": "application/json",
		},
	});
	const body = await res.json();
	assert.strictEqual(res.status, 401);
	assert.strictEqual(body.status, "error");
	assert.strictEqual(body.message, "Invalid or expired token");
	assert.strictEqual(queryLog.length, 0);
});

test("1.3. Forged actor_id in body cannot override JWT identity (req.user.userId strictly enforced)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "DRAFT" }] };
		}
		if (sql.includes("fn_submit_month")) {
			return { rows: [] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({ actor_id: 9999 }), // Forgery attempt
	});

	assert.strictEqual(res.status, 200);
	const submitQuery = queryLog.find((q) => q.sql.includes("fn_submit_month"));
	assert.ok(submitQuery, "fn_submit_month must be called");
	assert.strictEqual(submitQuery.params[0], 1);
	assert.strictEqual(submitQuery.params[1], 101, "Actor ID must be 101 (from JWT), never 9999 (from client)");
});

test("1.4. Token missing userId payload field returns 401 and never invokes stored procedure", async () => {
	const tokenMissingUserId = jsonwebtoken.sign({ email: "missing@test.local" }, process.env.JWT_SECRET);
	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenMissingUserId}`,
			"Content-Type": "application/json",
		},
	});
	const body = await res.json();
	assert.strictEqual(res.status, 401);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("Invalid or missing user identity"));
	assert.strictEqual(queryLog.length, 0, "Database must not be queried when userId is missing");
});

test("1.5. Token with null userId returns 401 and never invokes stored procedure", async () => {
	const tokenNullUserId = jsonwebtoken.sign({ userId: null, email: "null@test.local" }, process.env.JWT_SECRET);
	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenNullUserId}`,
			"Content-Type": "application/json",
		},
	});
	const body = await res.json();
	assert.strictEqual(res.status, 401);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("Invalid or missing user identity"));
	assert.strictEqual(queryLog.length, 0);
});

test("1.6. Token with non-integer or negative userId returns 401 and never invokes stored procedure", async () => {
	const tokenInvalidUserId = jsonwebtoken.sign({ userId: "abc", email: "invalid@test.local" }, process.env.JWT_SECRET);
	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${tokenInvalidUserId}`,
			"Content-Type": "application/json",
		},
	});
	const body = await res.json();
	assert.strictEqual(res.status, 401);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("Invalid or missing user identity"));
	assert.strictEqual(queryLog.length, 0);
});

// ============================================================================
// Group 2: Resource Ownership & Authorization
// ============================================================================

test("2.1. Authorized owner can operate on their own month", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "DRAFT" }] };
		}
		if (sql.includes("fn_submit_month")) {
			return { rows: [] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
	});
	const body = await res.json();
	assert.strictEqual(res.status, 200);
	assert.strictEqual(body.status, "ok");
	assert.strictEqual(body.message, "Month submitted successfully");
});

test("2.2. Cross-user access returns 404 Month not found without leaking other user data", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status FROM months")) {
			return { rows: [{ id: 1, user_id: 202, status: "DRAFT" }] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
	});
	const body = await res.json();
	assert.strictEqual(res.status, 404);
	assert.strictEqual(body.status, "error");
	assert.strictEqual(body.message, "Month not found");
	assert.strictEqual(queryLog.length, 1);
});

test("2.3. Non-existent month returns 404 Month not found", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status FROM months")) {
			return { rows: [] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/999/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
	});
	const body = await res.json();
	assert.strictEqual(res.status, 404);
	assert.strictEqual(body.message, "Month not found");
});

test("2.4. Multi-resource ownership: Repayment with liability belonging to another user returns 404", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status, month, year FROM months")) {
			return { rows: [{ id: 2, user_id: 101, status: "DRAFT", month: 8, year: 2026 }] };
		}
		if (sql.includes("FROM borrowed_stock_liabilities")) {
			return { rows: [{ id: 50, originating_month_id: 1, commodity: "rice", unit: "kg", user_id: 202 }] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-08-05",
			borrowing_event_id: 10,
			quantity: 5,
			recipient: "Anganwadi 235",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 404);
	assert.strictEqual(body.message, "Borrowing event not found");
	assert.ok(!queryLog.some((q) => q.sql.includes("fn_record_borrowed_repayment")));
});

test("2.5. Multi-resource ownership: Reversal with target repayment event belonging to another user returns 404", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM months")) {
			return { rows: [{ id: 2, user_id: 101, status: "DRAFT" }] };
		}
		if (sql.includes("FROM inventory_events")) {
			return { rows: [{ id: 701, month_id: 2, commodity: "rice", unit: "kg", quantity: 5, user_id: 202 }] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayment-reversals`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-08-06",
			target_repayment_id: 701,
			quantity: 2,
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 404);
	assert.strictEqual(body.message, "Target repayment event not found");
	assert.ok(!queryLog.some((q) => q.sql.includes("fn_record_repayment_reversal")));
});

// ============================================================================
// Group 3: Month Lifecycle Endpoints
// ============================================================================

test("3.1. POST /api/months/:id/submit: Success invokes fn_submit_month and returns 200", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "DRAFT" }] };
		}
		if (sql.includes("fn_submit_month")) {
			return { rows: [] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
	});
	const body = await res.json();
	assert.strictEqual(res.status, 200);
	assert.strictEqual(body.status, "ok");
	assert.strictEqual(body.message, "Month submitted successfully");
});

test("3.2. POST /api/months/:id/submit: Incomplete calendar coverage maps to 422", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "DRAFT" }] };
		}
		if (sql.includes("fn_submit_month")) {
			const err = new Error("CALENDAR_COVERAGE_ERROR: Month 1 is missing daily records for calendar dates: {2026-07-15}");
			err.code = "P0001";
			throw err;
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
	});
	const body = await res.json();
	assert.strictEqual(res.status, 422);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("CALENDAR_COVERAGE_ERROR"));
});

test("3.3. POST /api/months/:id/submit: Invalid status transition maps to 409 Conflict", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "SUBMITTED" }] };
		}
		if (sql.includes("fn_submit_month")) {
			const err = new Error("INVALID_STATUS_TRANSITION: Cannot transition month status from SUBMITTED to SUBMITTED");
			err.code = "P0001";
			throw err;
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
	});
	const body = await res.json();
	assert.strictEqual(res.status, 409);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("INVALID_STATUS_TRANSITION"));
});

test("3.4. POST /api/months/:id/retract: Missing reason returns 400 Bad Request", async () => {
	const res = await fetch(`${baseUrl}/api/months/1/retract`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({ reason: "   " }),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("Retraction reason is required"));
	assert.strictEqual(queryLog.length, 0);
});

test("3.5. POST /api/months/:id/retract: Success invokes fn_retract_month and returns 200", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "SUBMITTED" }] };
		}
		if (sql.includes("fn_retract_month")) {
			return { rows: [] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/retract`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({ reason: "Discrepancy in egg expenditure" }),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 200);
	assert.strictEqual(body.status, "ok");
	assert.strictEqual(body.message, "Month retracted successfully");

	const retractQuery = queryLog.find((q) => q.sql.includes("fn_retract_month"));
	assert.ok(retractQuery);
	assert.strictEqual(retractQuery.params[0], 1);
	assert.strictEqual(retractQuery.params[1], 101);
	assert.strictEqual(retractQuery.params[2], "Discrepancy in egg expenditure");
});

test("3.6. POST /api/months/:id/finalize: Success invokes fn_finalize_month and returns 200", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "SUBMITTED" }] };
		}
		if (sql.includes("fn_finalize_month")) {
			return { rows: [] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/finalize`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
	});
	const body = await res.json();
	assert.strictEqual(res.status, 200);
	assert.strictEqual(body.status, "ok");
	assert.strictEqual(body.message, "Month finalized successfully");

	const finalizeQuery = queryLog.find((q) => q.sql.includes("fn_finalize_month"));
	assert.ok(finalizeQuery);
	assert.strictEqual(finalizeQuery.params[0], 1);
	assert.strictEqual(finalizeQuery.params[1], 101);
});

test("3.7. POST /api/months/:id/finalize: Finalizing locked month maps to 409 Conflict", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "LOCKED" }] };
		}
		if (sql.includes("fn_finalize_month")) {
			const err = new Error("MONTH_PERMANENTLY_LOCKED: Month ID 1 is locked and permanently immutable");
			err.code = "P0001";
			throw err;
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/finalize`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
	});
	const body = await res.json();
	assert.strictEqual(res.status, 409);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("MONTH_PERMANENTLY_LOCKED"));
});

// ============================================================================
// Group 4: Inventory Inflows & Adjustments (F-03, F-04, F-05)
// ============================================================================

test("4.1. Borrowed inflow: Success with valid date inside target month returns 201", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status, month, year FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "DRAFT", month: 7, year: 2026 }] };
		}
		if (sql.includes("fn_record_borrowed_inflow")) {
			return { rows: [{ event_id: 501 }] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-07-10",
			commodity: "rice",
			quantity: 10.5,
			unit: "kg",
			lender: "Anganwadi Centre 235",
			notes: "Borrowing due to delayed district delivery",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 201);
	assert.strictEqual(body.status, "ok");
	assert.strictEqual(body.eventId, 501);

	const inflowQuery = queryLog.find((q) => q.sql.includes("fn_record_borrowed_inflow"));
	assert.ok(inflowQuery);
	assert.strictEqual(inflowQuery.params[0], 1);
	assert.strictEqual(inflowQuery.params[1], "2026-07-10");
	assert.strictEqual(inflowQuery.params[2], "rice");
	assert.strictEqual(inflowQuery.params[3], 10.5);
	assert.strictEqual(inflowQuery.params[4], "kg");
	assert.strictEqual(inflowQuery.params[5], "Anganwadi Centre 235");
	assert.strictEqual(inflowQuery.params[6], "Borrowing due to delayed district delivery");
	assert.strictEqual(inflowQuery.params[7], 101);
});

test("4.2. Borrowed inflow: Date outside target month boundaries rejected with 400 (F-05)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status, month, year FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "DRAFT", month: 7, year: 2026 }] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-06-30", // June date for July month!
			commodity: "rice",
			quantity: 10,
			unit: "kg",
			lender: "Anganwadi Centre 235",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("does not belong to target month 7/2026"));
	assert.ok(!queryLog.some((q) => q.sql.includes("fn_record_borrowed_inflow")));
});

test("4.3. Borrowed inflow: Valid month-end date (2026-07-31) accepted with 201 (F-05)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status, month, year FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "DRAFT", month: 7, year: 2026 }] };
		}
		if (sql.includes("fn_record_borrowed_inflow")) {
			return { rows: [{ event_id: 502 }] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-07-31", // Month end
			commodity: "rice",
			quantity: 5,
			unit: "kg",
			lender: "Anganwadi Centre 235",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 201);
	assert.strictEqual(body.eventId, 502);
});

test("4.4. Borrowed inflow: Valid leap-year date (2024-02-29) accepted with 201 (F-05)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status, month, year FROM months")) {
			return { rows: [{ id: 5, user_id: 101, status: "DRAFT", month: 2, year: 2024 }] };
		}
		if (sql.includes("fn_record_borrowed_inflow")) {
			return { rows: [{ event_id: 503 }] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/5/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2024-02-29", // Valid leap day
			commodity: "rice",
			quantity: 5,
			unit: "kg",
			lender: "Anganwadi Centre 235",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 201);
	assert.strictEqual(body.eventId, 503);
});

test("4.5. Borrowed inflow: Non-leap-year February 29 (2026-02-29) rejected with 400 (F-05)", async () => {
	const res = await fetch(`${baseUrl}/api/months/1/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-02-29", // Non-leap year impossible date
			commodity: "rice",
			quantity: 5,
			unit: "kg",
			lender: "Anganwadi Centre 235",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("Invalid day 29 for month 2"));
});

test("4.6. Borrowed inflow: Scientific notation quantity rejected with 400 (F-03)", async () => {
	const scientificValues = ["1e-4", "1e5", "2.5e3", "1E-2"];
	for (const val of scientificValues) {
		const res = await fetch(`${baseUrl}/api/months/1/inventory/borrowed-inflows`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${validToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				event_date: "2026-07-10",
				commodity: "rice",
				quantity: val,
				unit: "kg",
				lender: "Anganwadi Centre 235",
			}),
		});
		const body = await res.json();
		assert.strictEqual(res.status, 400, `Scientific notation ${val} must be rejected with 400`);
		assert.strictEqual(body.status, "error");
		assert.ok(body.message.includes("Scientific notation is not allowed"));
	}
});

test("4.7. Borrowed inflow: Boolean quantity rejected with 400 (F-04)", async () => {
	for (const boolVal of [true, false]) {
		const res = await fetch(`${baseUrl}/api/months/1/inventory/borrowed-inflows`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${validToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				event_date: "2026-07-10",
				commodity: "rice",
				quantity: boolVal,
				unit: "kg",
				lender: "Anganwadi Centre 235",
			}),
		});
		const body = await res.json();
		assert.strictEqual(res.status, 400, `Boolean ${boolVal} must be rejected with 400`);
		assert.strictEqual(body.status, "error");
		assert.ok(body.message.includes("Quantity cannot be a boolean"));
	}
});

test("4.8. Borrowed inflow: Null, empty string, whitespace, array, and object quantities rejected with 400 (F-03)", async () => {
	const invalidQuantities = [null, "", "   ", [], {}, "abc"];
	for (const val of invalidQuantities) {
		const res = await fetch(`${baseUrl}/api/months/1/inventory/borrowed-inflows`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${validToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				event_date: "2026-07-10",
				commodity: "rice",
				quantity: val,
				unit: "kg",
				lender: "Anganwadi Centre 235",
			}),
		});
		const body = await res.json();
		assert.strictEqual(res.status, 400, `Quantity ${JSON.stringify(val)} must be rejected with 400`);
		assert.strictEqual(body.status, "error");
	}
});

test("4.9. Borrowed inflow: Dry ration with > 3 decimals rejected with 400 Bad Request (F-03)", async () => {
	const res = await fetch(`${baseUrl}/api/months/1/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-07-10",
			commodity: "rice",
			quantity: "10.1234",
			unit: "kg",
			lender: "Anganwadi Centre 235",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("cannot exceed 3 decimal places"));
});

test("4.10. Borrowed inflow: Valid 3-decimal dry ration quantity (10.125) accepted with 201 (F-03)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status, month, year FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "DRAFT", month: 7, year: 2026 }] };
		}
		if (sql.includes("fn_record_borrowed_inflow")) {
			return { rows: [{ event_id: 504 }] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-07-10",
			commodity: "rice",
			quantity: "10.125",
			unit: "kg",
			lender: "Anganwadi Centre 235",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 201);
	assert.strictEqual(body.eventId, 504);
});

test("4.11. Borrowed inflow: Fractional oil quantity rejected with 400 Bad Request (F-03)", async () => {
	const res = await fetch(`${baseUrl}/api/months/1/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-07-10",
			commodity: "oil",
			quantity: 500.5,
			unit: "ml",
			lender: "Anganwadi Centre 235",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("whole integer millilitres"));
});

test("4.12. Borrowed inflow: Valid whole integer oil quantity (5000 ml) accepted with 201 (F-03)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status, month, year FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "DRAFT", month: 7, year: 2026 }] };
		}
		if (sql.includes("fn_record_borrowed_inflow")) {
			return { rows: [{ event_id: 505 }] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-07-10",
			commodity: "oil",
			quantity: 5000,
			unit: "ml",
			lender: "Anganwadi Centre 235",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 201);
	assert.strictEqual(body.eventId, 505);
});

test("4.13. Borrowed inflow: Invalid commodity (egg) rejected with 400 Bad Request", async () => {
	const res = await fetch(`${baseUrl}/api/months/1/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-07-10",
			commodity: "egg",
			quantity: 50,
			unit: "nos",
			lender: "Anganwadi Centre 235",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("Commodity must be one of"));
});

test("4.14. Borrowed inflow: Unit mismatch (rice with ml) rejected with 400 Bad Request", async () => {
	const res = await fetch(`${baseUrl}/api/months/1/inventory/borrowed-inflows`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-07-10",
			commodity: "rice",
			quantity: 10,
			unit: "ml",
			lender: "Anganwadi Centre 235",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("Dry ration commodity rice must use unit 'kg'"));
});

test("4.15. Physical adjustment: Success with surplus (+5.250 kg) invokes procedure and returns 201 (F-03)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "DRAFT" }] };
		}
		if (sql.includes("fn_record_physical_adjustment")) {
			return { rows: [{ event_id: 601 }] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/inventory/physical-adjustments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-07-20",
			commodity: "rice",
			quantity: 5.25,
			unit: "kg",
			incident_type: "PHYSICAL_ADJUSTMENT",
			reason: "Quarterly physical stock verification surplus",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 201);
	assert.strictEqual(body.status, "ok");
	assert.strictEqual(body.eventId, 601);

	const adjQuery = queryLog.find((q) => q.sql.includes("fn_record_physical_adjustment"));
	assert.ok(adjQuery);
	assert.strictEqual(adjQuery.params[0], 1);
	assert.strictEqual(adjQuery.params[1], "2026-07-20");
	assert.strictEqual(adjQuery.params[2], "rice");
	assert.strictEqual(adjQuery.params[3], 5.25);
	assert.strictEqual(adjQuery.params[4], "kg");
	assert.strictEqual(adjQuery.params[5], "PHYSICAL_ADJUSTMENT");
	assert.strictEqual(adjQuery.params[6], "Quarterly physical stock verification surplus");
	assert.strictEqual(adjQuery.params[7], 101);
});

test("4.16. Physical adjustment: Success with deficit (-2000 ml oil) preserves signed quantity and returns 201 (F-03)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "DRAFT" }] };
		}
		if (sql.includes("fn_record_physical_adjustment")) {
			return { rows: [{ event_id: 602 }] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/inventory/physical-adjustments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-07-21",
			commodity: "oil",
			quantity: -2000,
			unit: "ml",
			incident_type: "STOCK_DEFICIT",
			reason: "Damaged seal leakage in storeroom",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 201);
	assert.strictEqual(body.eventId, 602);

	const adjQuery = queryLog.find((q) => q.sql.includes("fn_record_physical_adjustment"));
	assert.strictEqual(adjQuery.params[3], -2000, "Signed negative quantity must be passed to procedure");
});

test("4.17. Physical adjustment: Zero quantity (0 and -0) rejected with 400 Bad Request (F-03)", async () => {
	for (const zeroVal of [0, -0, "0", "-0"]) {
		const res = await fetch(`${baseUrl}/api/months/1/inventory/physical-adjustments`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${validToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				event_date: "2026-07-21",
				commodity: "oil",
				quantity: zeroVal,
				unit: "ml",
				incident_type: "STOCK_DEFICIT",
				reason: "No change",
			}),
		});
		const body = await res.json();
		assert.strictEqual(res.status, 400);
		assert.strictEqual(body.status, "error");
		assert.ok(body.message.includes("Adjustment quantity cannot be zero"));
	}
});

test("4.18. Physical adjustment: Missing reason rejected with 400 Bad Request", async () => {
	const res = await fetch(`${baseUrl}/api/months/1/inventory/physical-adjustments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-07-21",
			commodity: "oil",
			quantity: -500,
			unit: "ml",
			incident_type: "STOCK_DEFICIT",
			reason: "   ",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.ok(body.message.includes("Adjustment reason is required"));
});

test("4.19. Physical adjustment: Invalid incident type rejected with 400 Bad Request", async () => {
	const res = await fetch(`${baseUrl}/api/months/1/inventory/physical-adjustments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-07-21",
			commodity: "rice",
			quantity: 5,
			unit: "kg",
			incident_type: "THEFT_INCIDENT",
			reason: "Broken window",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("Incident type must be one of"));
});

test("4.20. URL parameter validation: Non-integer or negative month ID rejected with 400 Bad Request", async () => {
	const res = await fetch(`${baseUrl}/api/months/-5/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("Month ID must be a positive integer"));
});

// ============================================================================
// Group 5: Inventory Repayments & Reversals (F-03, F-04, F-05)
// ============================================================================

test("5.1. Borrowed repayment: Success with date inside repayment month returns 201 (F-05)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status, month, year FROM months")) {
			return { rows: [{ id: 2, user_id: 101, status: "DRAFT", month: 8, year: 2026 }] };
		}
		if (sql.includes("FROM borrowed_stock_liabilities")) {
			return { rows: [{ id: 10, originating_month_id: 1, commodity: "rice", unit: "kg", user_id: 101 }] };
		}
		if (sql.includes("fn_record_borrowed_repayment")) {
			return { rows: [{ event_id: 701 }] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-08-05", // August date in August month
			borrowing_event_id: 501,
			quantity: 5.0,
			recipient: "Anganwadi Centre 235",
			notes: "First installment repayment",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 201);
	assert.strictEqual(body.status, "ok");
	assert.strictEqual(body.eventId, 701);

	const repayQuery = queryLog.find((q) => q.sql.includes("fn_record_borrowed_repayment"));
	assert.ok(repayQuery);
	assert.strictEqual(repayQuery.params[0], 2);
	assert.strictEqual(repayQuery.params[1], "2026-08-05");
	assert.strictEqual(repayQuery.params[2], 501);
	assert.strictEqual(repayQuery.params[3], 5.0);
	assert.strictEqual(repayQuery.params[4], "Anganwadi Centre 235");
	assert.strictEqual(repayQuery.params[5], "First installment repayment");
	assert.strictEqual(repayQuery.params[6], 101);
});

test("5.2. Borrowed repayment: Date outside repayment month rejected with 400 (F-05)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status, month, year FROM months")) {
			return { rows: [{ id: 2, user_id: 101, status: "DRAFT", month: 8, year: 2026 }] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-07-25", // July date for August repayment month!
			borrowing_event_id: 501,
			quantity: 5.0,
			recipient: "Anganwadi Centre 235",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("does not belong to target month 8/2026"));
});

test("5.3. Borrowed repayment: Scientific notation quantity rejected with 400 (F-03)", async () => {
	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-08-05",
			borrowing_event_id: 501,
			quantity: "1e-2",
			recipient: "Anganwadi Centre 235",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("Scientific notation is not allowed"));
});

test("5.4. Borrowed repayment: Boolean quantity rejected with 400 (F-04)", async () => {
	for (const boolVal of [true, false]) {
		const res = await fetch(`${baseUrl}/api/months/2/inventory/repayments`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${validToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				event_date: "2026-08-05",
				borrowing_event_id: 501,
				quantity: boolVal,
				recipient: "Anganwadi Centre 235",
			}),
		});
		const body = await res.json();
		assert.strictEqual(res.status, 400);
		assert.strictEqual(body.status, "error");
		assert.ok(body.message.includes("Quantity cannot be a boolean"));
	}
});

test("5.5. Borrowed repayment: Fractional oil quantity rejected with 400 Bad Request (F-03)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status, month, year FROM months")) {
			return { rows: [{ id: 2, user_id: 101, status: "DRAFT", month: 8, year: 2026 }] };
		}
		if (sql.includes("FROM borrowed_stock_liabilities")) {
			return { rows: [{ id: 10, originating_month_id: 1, commodity: "oil", unit: "ml", user_id: 101 }] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-08-05",
			borrowing_event_id: 502,
			quantity: 1250.75,
			recipient: "Anganwadi 235",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("whole integer millilitres"));
});

test("5.6. Borrowed repayment: Non-positive quantity rejected with 400 Bad Request", async () => {
	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-08-05",
			borrowing_event_id: 501,
			quantity: -10,
			recipient: "Anganwadi 235",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("Quantity must be a positive number"));
});

test("5.7. Borrowed repayment: Database over-repayment error maps to 422 Unprocessable Entity", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status, month, year FROM months")) {
			return { rows: [{ id: 2, user_id: 101, status: "DRAFT", month: 8, year: 2026 }] };
		}
		if (sql.includes("FROM borrowed_stock_liabilities")) {
			return { rows: [{ id: 10, originating_month_id: 1, commodity: "rice", unit: "kg", user_id: 101 }] };
		}
		if (sql.includes("fn_record_borrowed_repayment")) {
			const err = new Error("OVER_REPAYMENT_ERROR: Repayment of 15.000 exceeds outstanding balance of 10.000");
			err.code = "P0001";
			throw err;
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-08-05",
			borrowing_event_id: 501,
			quantity: 15.0,
			recipient: "Anganwadi Centre 235",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 422);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("OVER_REPAYMENT_ERROR"));
});

test("5.8. Repayment reversal: Success invokes fn_record_repayment_reversal and returns 201", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM months")) {
			return { rows: [{ id: 2, user_id: 101, status: "DRAFT" }] };
		}
		if (sql.includes("FROM inventory_events")) {
			return { rows: [{ id: 701, month_id: 2, commodity: "rice", unit: "kg", quantity: 5.0, user_id: 101 }] };
		}
		if (sql.includes("fn_record_repayment_reversal")) {
			return { rows: [{ event_id: 801 }] };
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayment-reversals`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-08-06",
			target_repayment_id: 701,
			quantity: 2.0,
			notes: "Reversal of erroneous 2 kg overpayment",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 201);
	assert.strictEqual(body.status, "ok");
	assert.strictEqual(body.eventId, 801);

	const revQuery = queryLog.find((q) => q.sql.includes("fn_record_repayment_reversal"));
	assert.ok(revQuery);
	assert.strictEqual(revQuery.params[0], 2);
	assert.strictEqual(revQuery.params[1], "2026-08-06");
	assert.strictEqual(revQuery.params[2], 701);
	assert.strictEqual(revQuery.params[3], 2.0);
	assert.strictEqual(revQuery.params[4], "Reversal of erroneous 2 kg overpayment");
	assert.strictEqual(revQuery.params[5], 101);
});

test("5.9. Repayment reversal: Boolean quantity rejected with 400 (F-04)", async () => {
	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayment-reversals`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-08-06",
			target_repayment_id: 701,
			quantity: true,
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 400);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("Quantity cannot be a boolean"));
});

test("5.10. Repayment reversal: Over-reversal database error maps to 422 Unprocessable Entity", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM months")) {
			return { rows: [{ id: 2, user_id: 101, status: "DRAFT", month: 8, year: 2026 }] };
		}
		if (sql.includes("FROM inventory_events")) {
			return { rows: [{ id: 701, month_id: 2, commodity: "rice", unit: "kg", quantity: 5.0, user_id: 101 }] };
		}
		if (sql.includes("fn_record_repayment_reversal")) {
			const err = new Error("OVER_REVERSAL_ERROR: Reversal quantity 8.000 exceeds unreversed repayment quantity 5.000");
			err.code = "P0001";
			throw err;
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayment-reversals`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-08-06",
			target_repayment_id: 701,
			quantity: 8.0,
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 422);
	assert.strictEqual(body.status, "error");
	assert.ok(body.message.includes("OVER_REVERSAL_ERROR"));
});

// ============================================================================
// Group 6: Error Handling & Foreign-Key Classification (F-02)
// ============================================================================

test("6.1. Explicit missing-resource MONTH_NOT_FOUND maps to 404 (F-02)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "DRAFT" }] };
		}
		if (sql.includes("fn_submit_month")) {
			const err = new Error("MONTH_NOT_FOUND: Month ID 1 does not exist");
			err.code = "P0001";
			throw err;
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
	});
	const body = await res.json();
	assert.strictEqual(res.status, 404);
	assert.strictEqual(body.status, "error");
	assert.strictEqual(body.message, "The requested resource was not found");
});

test("6.2. Explicit missing-resource LIABILITY_NOT_FOUND maps to 404 (F-02)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status, month, year FROM months")) {
			return { rows: [{ id: 2, user_id: 101, status: "DRAFT", month: 8, year: 2026 }] };
		}
		if (sql.includes("FROM borrowed_stock_liabilities")) {
			return { rows: [{ id: 10, originating_month_id: 1, commodity: "rice", unit: "kg", user_id: 101 }] };
		}
		if (sql.includes("fn_record_borrowed_repayment")) {
			const err = new Error("LIABILITY_NOT_FOUND: No liability record for borrowing event ID 501");
			err.code = "P0001";
			throw err;
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/2/inventory/repayments`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			event_date: "2026-08-05",
			borrowing_event_id: 501,
			quantity: 5.0,
			recipient: "Anganwadi 235",
		}),
	});
	const body = await res.json();
	assert.strictEqual(res.status, 404);
	assert.strictEqual(body.status, "error");
	assert.strictEqual(body.message, "The requested resource was not found");
});

test("6.3. Generic PostgreSQL 23503 foreign key violation maps to 409 Conflict, NOT 404 (F-02)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "DRAFT" }] };
		}
		if (sql.includes("fn_submit_month")) {
			const fkErr = new Error('insert or update on table "inventory_events" violates foreign key constraint "inventory_events_month_id_fkey"');
			fkErr.code = "23503";
			throw fkErr;
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
	});
	const body = await res.json();
	assert.strictEqual(res.status, 409, "Generic 23503 FK error must map to 409 Conflict, not 404");
	assert.strictEqual(body.status, "error");
	assert.strictEqual(body.message, "Database relation conflict or referenced resource cannot be modified");
	const responseStr = JSON.stringify(body);
	assert.ok(!responseStr.includes("inventory_events_month_id_fkey"), "Constraint name must be sanitized");
	assert.ok(!responseStr.includes("insert or update"), "SQL details must be sanitized");
});

test("6.4. Procedure FOREIGN_KEY_VIOLATION maps to 409 Conflict, NOT 404 (F-02)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "DRAFT" }] };
		}
		if (sql.includes("fn_submit_month")) {
			const fkErr = new Error("FOREIGN_KEY_VIOLATION: Parent month ID 1 does not exist");
			fkErr.code = "23503";
			throw fkErr;
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
	});
	const body = await res.json();
	assert.strictEqual(res.status, 409);
	assert.strictEqual(body.status, "error");
	assert.strictEqual(body.message, "Database relation conflict or referenced resource cannot be modified");
});

// ============================================================================
// Group 7: Database Delegation & Security Verification
// ============================================================================

test("7.1. Controllers exclusively delegate to trusted procedures and never mutate protected tables directly", async () => {
	const forbiddenDirectMutations = [
		/UPDATE\s+months\s+SET\s+status/i,
		/INSERT\s+INTO\s+inventory_events/i,
		/INSERT\s+INTO\s+audit_logs/i,
		/INSERT\s+INTO\s+borrowed_stock_liabilities/i,
		/UPDATE\s+borrowed_stock_liabilities/i,
	];

	for (const entry of queryLog) {
		for (const pattern of forbiddenDirectMutations) {
			assert.ok(
				!pattern.test(entry.sql),
				`Direct mutation pattern ${pattern} detected in controller query: ${entry.sql}`,
			);
		}
	}
});

test("7.2. Unexpected database connection failure maps to 500 without leaking SQL or connection details", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("SELECT id, user_id, status FROM months")) {
			return { rows: [{ id: 1, user_id: 101, status: "DRAFT" }] };
		}
		if (sql.includes("fn_submit_month")) {
			const fatalErr = new Error("connection to server at '10.0.0.1', port 5432 failed: FATAL: password authentication failed for user 'postgres'");
			fatalErr.code = "08006";
			throw fatalErr;
		}
		throw new Error("Unexpected SQL: " + sql);
	};

	const res = await fetch(`${baseUrl}/api/months/1/submit`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${validToken}`,
			"Content-Type": "application/json",
		},
	});
	const body = await res.json();
	assert.strictEqual(res.status, 500);
	assert.strictEqual(body.status, "error");
	assert.strictEqual(body.message, "Internal server error");
	const responseStr = JSON.stringify(body);
	assert.ok(!responseStr.includes("postgres"), "Password/user must not be leaked");
	assert.ok(!responseStr.includes("10.0.0.1"), "Server IP must not be leaked");
	assert.ok(!responseStr.includes("5432"), "Port must not be leaked");
	assert.ok(!responseStr.includes("SELECT"), "SQL query must not be leaked");
});
