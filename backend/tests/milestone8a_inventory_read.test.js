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
const userA = { id: 101, email: "worker101@test.local", name: "Worker 101" };
const userB = { id: 202, email: "worker202@test.local", name: "Worker 202" };
const tokenA = jwt.generateToken(userA);
const tokenB = jwt.generateToken(userB);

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

	// Mock pool.query to intercept all queries without connecting to live DB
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
// Group 1: Authentication & Authorization
// ============================================================================

test("1.1. GET /api/months/:id/inventory/events: Missing Authorization returns 401", async () => {
	const res = await fetch(`${baseUrl}/api/months/1/inventory/events`);
	assert.strictEqual(res.status, 401);
	const data = await res.json();
	assert.strictEqual(data.status, "error");
	assert.match(data.message, /authentication required/i);
});

test("1.2. GET /api/inventory/liabilities: Missing Authorization returns 401", async () => {
	const res = await fetch(`${baseUrl}/api/inventory/liabilities`);
	assert.strictEqual(res.status, 401);
	const data = await res.json();
	assert.strictEqual(data.status, "error");
	assert.match(data.message, /authentication required/i);
});

test("1.3. GET /api/months/:id/inventory/events: Invalid token returns 401", async () => {
	const res = await fetch(`${baseUrl}/api/months/1/inventory/events`, {
		headers: { Authorization: "Bearer invalid_token_123" },
	});
	assert.strictEqual(res.status, 401);
	const data = await res.json();
	assert.strictEqual(data.status, "error");
	assert.match(data.message, /invalid or expired token/i);
});

test("1.4. GET /api/months/:id/inventory/events: Invalid non-integer month ID returns 400", async () => {
	const res = await fetch(`${baseUrl}/api/months/abc/inventory/events`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 400);
	const data = await res.json();
	assert.strictEqual(data.status, "error");
	assert.match(data.message, /must be a positive integer/i);
});

test("1.5. GET /api/months/:id/inventory/events: Negative month ID returns 400", async () => {
	const res = await fetch(`${baseUrl}/api/months/-5/inventory/events`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 400);
	const data = await res.json();
	assert.strictEqual(data.status, "error");
	assert.match(data.message, /must be a positive integer/i);
});

test("1.6. GET /api/months/:id/inventory/events: Non-existent month returns 404", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM months WHERE id = $1")) {
			return { rows: [], rowCount: 0 };
		}
		return { rows: [], rowCount: 0 };
	};

	const res = await fetch(`${baseUrl}/api/months/999/inventory/events`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 404);
	const data = await res.json();
	assert.strictEqual(data.status, "error");
	assert.strictEqual(data.message, "Month not found");
});

test("1.7. GET /api/months/:id/inventory/events: Cross-user access returns 404 without leaking data", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM months WHERE id = $1")) {
			// Month belongs to userB (id: 202), but request made by userA (id: 101)
			return { rows: [{ id: 1, user_id: userB.id, status: "DRAFT", month: 7, year: 2026 }] };
		}
		return { rows: [], rowCount: 0 };
	};

	const res = await fetch(`${baseUrl}/api/months/1/inventory/events`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 404);
	const data = await res.json();
	assert.strictEqual(data.status, "error");
	assert.strictEqual(data.message, "Month not found");
});

// ============================================================================
// Group 2: Inventory Events (API A)
// ============================================================================

test("2.1. GET /api/months/:id/inventory/events: Empty event history returns empty array with 200", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM months WHERE id = $1")) {
			return { rows: [{ id: 1, user_id: userA.id, status: "DRAFT", month: 7, year: 2026 }] };
		}
		if (sql.includes("FROM inventory_events")) {
			assert.strictEqual(params[0], 1, "Must query for requested monthId parameter");
			return { rows: [] };
		}
		return { rows: [] };
	};

	const res = await fetch(`${baseUrl}/api/months/1/inventory/events`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 200);
	const data = await res.json();
	assert.strictEqual(data.status, "ok");
	assert.strictEqual(data.monthId, 1);
	assert.deepStrictEqual(data.events, []);
});

test("2.2. GET /api/months/:id/inventory/events: Multiple event types with full details and precision", async () => {
	const mockRows = [
		{
			id: 10,
			month_id: 1,
			event_date: "2026-07-05",
			event_type: "BORROWED_INFLOW",
			commodity: "rice",
			quantity: "25.500",
			unit: "kg",
			borrowing_event_id: null,
			reversal_of_event_id: null,
			incident_id: null,
			incident_type: null,
			lender_or_recipient: "AWC 235 Balagarh",
			notes: "Emergency borrowed stock",
			created_at: "2026-07-05T10:00:00.000Z",
		},
		{
			id: 11,
			month_id: 1,
			event_date: "2026-07-12",
			event_type: "PHYSICAL_ADJUSTMENT",
			commodity: "oil",
			quantity: "-1500",
			unit: "ml",
			borrowing_event_id: null,
			reversal_of_event_id: null,
			incident_id: 3,
			incident_type: "STOCK_DEFICIT",
			lender_or_recipient: null,
			notes: "Tin leak detected",
			created_at: "2026-07-12T11:00:00.000Z",
		},
		{
			id: 12,
			month_id: 1,
			event_date: "2026-07-20",
			event_type: "BORROWED_REPAYMENT",
			commodity: "rice",
			quantity: "10.000",
			unit: "kg",
			borrowing_event_id: 10,
			reversal_of_event_id: null,
			incident_id: null,
			incident_type: null,
			lender_or_recipient: "AWC 235 Balagarh",
			notes: "Partial repayment",
			created_at: "2026-07-20T14:30:00.000Z",
		},
		{
			id: 13,
			month_id: 1,
			event_date: "2026-07-22",
			event_type: "REPAYMENT_REVERSAL",
			commodity: "rice",
			quantity: "5.000",
			unit: "kg",
			borrowing_event_id: 10,
			reversal_of_event_id: 12,
			incident_id: null,
			incident_type: null,
			lender_or_recipient: null,
			notes: "Duplicate voucher correction",
			created_at: "2026-07-22T09:15:00.000Z",
		},
	];

	queryHandler = async (sql, params) => {
		if (sql.includes("FROM months WHERE id = $1")) {
			return { rows: [{ id: 1, user_id: userA.id, status: "DRAFT", month: 7, year: 2026 }] };
		}
		if (sql.includes("FROM inventory_events")) {
			return { rows: mockRows };
		}
		return { rows: [] };
	};

	const res = await fetch(`${baseUrl}/api/months/1/inventory/events`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 200);
	const data = await res.json();
	assert.strictEqual(data.status, "ok");
	assert.strictEqual(data.events.length, 4);

	// Verify Inflow
	const inflow = data.events[0];
	assert.strictEqual(inflow.id, 10);
	assert.strictEqual(inflow.event_type, "BORROWED_INFLOW");
	assert.strictEqual(inflow.commodity, "rice");
	assert.strictEqual(inflow.quantity, 25.5);
	assert.strictEqual(inflow.unit, "kg");
	assert.strictEqual(inflow.lender_or_recipient, "AWC 235 Balagarh");

	// Verify Signed Physical Adjustment (Deficit)
	const adj = data.events[1];
	assert.strictEqual(adj.id, 11);
	assert.strictEqual(adj.event_type, "PHYSICAL_ADJUSTMENT");
	assert.strictEqual(adj.quantity, -1500, "Signed negative quantity must be preserved");
	assert.strictEqual(adj.unit, "ml");
	assert.strictEqual(adj.incident_type, "STOCK_DEFICIT", "Incident type from operational_incidents must be included");

	// Verify Repayment
	const repay = data.events[2];
	assert.strictEqual(repay.id, 12);
	assert.strictEqual(repay.borrowing_event_id, 10);
	assert.strictEqual(repay.quantity, 10);

	// Verify Reversal
	const rev = data.events[3];
	assert.strictEqual(rev.id, 13);
	assert.strictEqual(rev.reversal_of_event_id, 12);
	assert.strictEqual(rev.borrowing_event_id, 10);
	assert.strictEqual(rev.quantity, 5);
});

test("2.3. GET /api/months/:id/inventory/events: Query enforces deterministic chronological order with secondary sort", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM months WHERE id = $1")) {
			return { rows: [{ id: 1, user_id: userA.id, status: "DRAFT", month: 7, year: 2026 }] };
		}
		if (sql.includes("FROM inventory_events")) {
			// Assert SQL sorting clause
			assert.ok(
				sql.includes("ORDER BY ie.event_date ASC, ie.id ASC"),
				"Query must order by event_date ASC, id ASC for stable chronological sorting",
			);
			return { rows: [] };
		}
		return { rows: [] };
	};

	const res = await fetch(`${baseUrl}/api/months/1/inventory/events`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 200);
});

test("2.4. GET /api/months/:id/inventory/events: Works seamlessly for SUBMITTED and LOCKED months", async () => {
	for (const status of ["SUBMITTED", "LOCKED"]) {
		queryHandler = async (sql, params) => {
			if (sql.includes("FROM months WHERE id = $1")) {
				return { rows: [{ id: 5, user_id: userA.id, status: status, month: 8, year: 2026 }] };
			}
			if (sql.includes("FROM inventory_events")) {
				return { rows: [] };
			}
			return { rows: [] };
		}

		const res = await fetch(`${baseUrl}/api/months/5/inventory/events`, {
			headers: { Authorization: `Bearer ${tokenA}` },
		});
		assert.strictEqual(res.status, 200, `Must allow reading events when month is ${status}`);
		const data = await res.json();
		assert.strictEqual(data.status, "ok");
		assert.strictEqual(data.monthId, 5);
	}
});

// ============================================================================
// Group 3: Borrowed Liabilities (API B) - Authoritative Ledger & Reconciliation
// ============================================================================

test("3.1. GET /api/inventory/liabilities: Normal Outstanding record returns 200 with ledger-derived balance", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM v_borrowed_liability_reconciliation")) {
			assert.strictEqual(params[0], userA.id, "Query must filter by authenticated actor user ID");
			assert.ok(sql.includes("v.outstanding_balance > 0"), "Default or active query must filter on v.outstanding_balance > 0");
			return {
				rows: [
					{
						id: 1,
						borrowing_event_id: 101,
						originating_month_id: 7,
						originating_month: 7,
						originating_year: 2026,
						commodity: "rice",
						unit: "kg",
						borrowed_quantity: "50.000",
						repaid_quantity: "0.000",
						outstanding_balance: "50.000",
						status: "OUTSTANDING",
						cached_borrowed: "50.000",
						cached_repaid: "0.000",
						stored_status: "OUTSTANDING",
						borrowed_discrepancy: "0.000",
						repaid_discrepancy: "0.000",
						reconciliation_status: "RECONCILED",
						borrowing_date: "2026-07-02",
						lender: "AWC 235",
						notes: "July borrowing",
						created_at: "2026-07-02T10:00:00.000Z",
						updated_at: "2026-07-02T10:00:00.000Z",
					},
				],
			};
		}
		return { rows: [] };
	};

	const res = await fetch(`${baseUrl}/api/inventory/liabilities?status=active`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 200);
	const data = await res.json();
	assert.strictEqual(data.status, "ok");
	assert.strictEqual(data.liabilities.length, 1);
	const item = data.liabilities[0];
	assert.strictEqual(item.id, 1);
	assert.strictEqual(item.borrowed_quantity, 50);
	assert.strictEqual(item.repaid_quantity, 0);
	assert.strictEqual(item.outstanding_balance, 50);
	assert.strictEqual(item.status, "OUTSTANDING");
	assert.strictEqual(item.stored_status, "OUTSTANDING");
	assert.strictEqual(item.reconciliation_status, "RECONCILED");
});

test("3.2. GET /api/inventory/liabilities: Normal Partial record reflects positive repayments and balance", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM v_borrowed_liability_reconciliation")) {
			return {
				rows: [
					{
						id: 1,
						borrowing_event_id: 101,
						originating_month_id: 7,
						originating_month: 7,
						originating_year: 2026,
						commodity: "rice",
						unit: "kg",
						borrowed_quantity: "50.000",
						repaid_quantity: "20.000",
						outstanding_balance: "30.000",
						status: "PARTIAL",
						cached_borrowed: "50.000",
						cached_repaid: "20.000",
						stored_status: "PARTIAL",
						borrowed_discrepancy: "0.000",
						repaid_discrepancy: "0.000",
						reconciliation_status: "RECONCILED",
						borrowing_date: "2026-07-02",
						lender: "AWC 235",
						notes: "July borrowing",
						created_at: "2026-07-02T10:00:00.000Z",
						updated_at: "2026-07-15T14:00:00.000Z",
					},
				],
			};
		}
		return { rows: [] };
	};

	const res = await fetch(`${baseUrl}/api/inventory/liabilities?status=active`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 200);
	const data = await res.json();
	const item = data.liabilities[0];
	assert.strictEqual(item.borrowed_quantity, 50);
	assert.strictEqual(item.repaid_quantity, 20);
	assert.strictEqual(item.outstanding_balance, 30);
	assert.strictEqual(item.status, "PARTIAL");
});

test("3.3. GET /api/inventory/liabilities: Normal Settled record has balance 0 and returns under ?status=settled", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM v_borrowed_liability_reconciliation")) {
			assert.ok(
				sql.includes("v.outstanding_balance = 0 AND v.ledger_borrowed IS NOT NULL"),
				"Query must filter for balance = 0 with existing ledger borrowing",
			);
			return {
				rows: [
					{
						id: 1,
						borrowing_event_id: 101,
						originating_month_id: 7,
						originating_month: 7,
						originating_year: 2026,
						commodity: "rice",
						unit: "kg",
						borrowed_quantity: "50.000",
						repaid_quantity: "50.000",
						outstanding_balance: "0.000",
						status: "SETTLED",
						cached_borrowed: "50.000",
						cached_repaid: "50.000",
						stored_status: "SETTLED",
						borrowed_discrepancy: "0.000",
						repaid_discrepancy: "0.000",
						reconciliation_status: "RECONCILED",
						borrowing_date: "2026-07-02",
						lender: "AWC 235",
						notes: "July borrowing settled",
						created_at: "2026-07-02T10:00:00.000Z",
						updated_at: "2026-07-28T16:00:00.000Z",
					},
				],
			};
		}
		return { rows: [] };
	};

	const res = await fetch(`${baseUrl}/api/inventory/liabilities?status=settled`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 200);
	const data = await res.json();
	assert.strictEqual(data.liabilities.length, 1);
	const item = data.liabilities[0];
	assert.strictEqual(item.outstanding_balance, 0);
	assert.strictEqual(item.status, "SETTLED");
	assert.strictEqual(item.reconciliation_status, "RECONCILED");
});

test("3.4. Cache Drift 1: OUTSTANDING cache vs PARTIAL ledger", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM v_borrowed_liability_reconciliation")) {
			return {
				rows: [
					{
						id: 1,
						borrowing_event_id: 101,
						originating_month_id: 7,
						commodity: "rice",
						unit: "kg",
						borrowed_quantity: "50.000",
						repaid_quantity: "20.000",
						outstanding_balance: "30.000",
						status: "PARTIAL",
						cached_borrowed: "50.000",
						cached_repaid: "0.000",
						stored_status: "OUTSTANDING",
						borrowed_discrepancy: "0.000",
						repaid_discrepancy: "-20.000",
						reconciliation_status: "STATUS_MISMATCH_OUTSTANDING_CACHE_PARTIAL_LEDGER",
					},
				],
			};
		}
		return { rows: [] };
	};

	const res = await fetch(`${baseUrl}/api/inventory/liabilities?status=active`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 200);
	const data = await res.json();
	const item = data.liabilities[0];
	assert.strictEqual(item.status, "PARTIAL", "Authoritative status must reflect ledger partial state");
	assert.strictEqual(item.stored_status, "OUTSTANDING", "Stored status must expose cache drift");
	assert.strictEqual(item.reconciliation_status, "STATUS_MISMATCH_OUTSTANDING_CACHE_PARTIAL_LEDGER");
	assert.strictEqual(item.outstanding_balance, 30);
});

test("3.5. Cache Drift 2: PARTIAL cache vs OUTSTANDING ledger", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM v_borrowed_liability_reconciliation")) {
			return {
				rows: [
					{
						id: 1,
						borrowing_event_id: 101,
						originating_month_id: 7,
						commodity: "rice",
						unit: "kg",
						borrowed_quantity: "50.000",
						repaid_quantity: "0.000",
						outstanding_balance: "50.000",
						status: "OUTSTANDING",
						cached_borrowed: "50.000",
						cached_repaid: "20.000",
						stored_status: "PARTIAL",
						borrowed_discrepancy: "0.000",
						repaid_discrepancy: "20.000",
						reconciliation_status: "STATUS_MISMATCH_PARTIAL_CACHE_OUTSTANDING_LEDGER",
					},
				],
			};
		}
		return { rows: [] };
	};

	const res = await fetch(`${baseUrl}/api/inventory/liabilities?status=active`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 200);
	const data = await res.json();
	const item = data.liabilities[0];
	assert.strictEqual(item.status, "OUTSTANDING", "Authoritative status must reflect ledger outstanding state");
	assert.strictEqual(item.stored_status, "PARTIAL");
	assert.strictEqual(item.reconciliation_status, "STATUS_MISMATCH_PARTIAL_CACHE_OUTSTANDING_LEDGER");
});

test("3.6. Cache Drift 3: SETTLED cache vs OUTSTANDING ledger (Must be INCLUDED in active)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM v_borrowed_liability_reconciliation")) {
			// Because v.outstanding_balance is 50.000 > 0, it matches the active filter
			return {
				rows: [
					{
						id: 1,
						borrowing_event_id: 101,
						originating_month_id: 7,
						commodity: "rice",
						unit: "kg",
						borrowed_quantity: "50.000",
						repaid_quantity: "0.000",
						outstanding_balance: "50.000",
						status: "OUTSTANDING",
						cached_borrowed: "50.000",
						cached_repaid: "50.000",
						stored_status: "SETTLED",
						borrowed_discrepancy: "0.000",
						repaid_discrepancy: "50.000",
						reconciliation_status: "STATUS_MISMATCH_SETTLED_CACHE_OUTSTANDING_LEDGER",
					},
				],
			};
		}
		return { rows: [] };
	};

	const res = await fetch(`${baseUrl}/api/inventory/liabilities?status=active`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 200);
	const data = await res.json();
	assert.strictEqual(data.liabilities.length, 1, "Un-repaid debt must never be concealed from active view");
	const item = data.liabilities[0];
	assert.strictEqual(item.status, "OUTSTANDING");
	assert.strictEqual(item.stored_status, "SETTLED");
	assert.strictEqual(item.outstanding_balance, 50);
	assert.strictEqual(item.reconciliation_status, "STATUS_MISMATCH_SETTLED_CACHE_OUTSTANDING_LEDGER");
});

test("3.7. Cache Drift 4: SETTLED cache vs PARTIAL ledger (Must be INCLUDED in active)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM v_borrowed_liability_reconciliation")) {
			return {
				rows: [
					{
						id: 1,
						borrowing_event_id: 101,
						originating_month_id: 7,
						commodity: "rice",
						unit: "kg",
						borrowed_quantity: "50.000",
						repaid_quantity: "20.000",
						outstanding_balance: "30.000",
						status: "PARTIAL",
						cached_borrowed: "50.000",
						cached_repaid: "50.000",
						stored_status: "SETTLED",
						borrowed_discrepancy: "0.000",
						repaid_discrepancy: "30.000",
						reconciliation_status: "STATUS_MISMATCH_SETTLED_CACHE_PARTIAL_LEDGER",
					},
				],
			};
		}
		return { rows: [] };
	};

	const res = await fetch(`${baseUrl}/api/inventory/liabilities?status=active`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 200);
	const data = await res.json();
	assert.strictEqual(data.liabilities.length, 1, "Partially repaid debt must never be concealed by settled cache flag");
	const item = data.liabilities[0];
	assert.strictEqual(item.status, "PARTIAL");
	assert.strictEqual(item.stored_status, "SETTLED");
	assert.strictEqual(item.outstanding_balance, 30);
});

test("3.8. Cache Drift 5: OUTSTANDING cache vs SETTLED ledger (Must be EXCLUDED from active, returned in settled)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM v_borrowed_liability_reconciliation")) {
			if (sql.includes("v.outstanding_balance > 0")) {
				// In active query, balance = 0 produces 0 rows
				return { rows: [] };
			}
			if (sql.includes("v.outstanding_balance = 0")) {
				// In settled query, balance = 0 produces row
				return {
					rows: [
						{
							id: 1,
							borrowing_event_id: 101,
							originating_month_id: 7,
							commodity: "rice",
							unit: "kg",
							borrowed_quantity: "50.000",
							repaid_quantity: "50.000",
							outstanding_balance: "0.000",
							status: "SETTLED",
							cached_borrowed: "50.000",
							cached_repaid: "0.000",
							stored_status: "OUTSTANDING",
							borrowed_discrepancy: "0.000",
							repaid_discrepancy: "-50.000",
							reconciliation_status: "STATUS_MISMATCH_OUTSTANDING_CACHE_SETTLED_LEDGER",
						},
					],
				};
			}
		}
		return { rows: [] };
	};

	// Active query must return empty
	const activeRes = await fetch(`${baseUrl}/api/inventory/liabilities?status=active`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	const activeData = await activeRes.json();
	assert.strictEqual(activeData.liabilities.length, 0, "Zero-balance liability must not appear in active view");

	// Settled query must return item with mismatch flag
	const settledRes = await fetch(`${baseUrl}/api/inventory/liabilities?status=settled`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	const settledData = await settledRes.json();
	assert.strictEqual(settledData.liabilities.length, 1);
	const item = settledData.liabilities[0];
	assert.strictEqual(item.status, "SETTLED");
	assert.strictEqual(item.stored_status, "OUTSTANDING");
	assert.strictEqual(item.reconciliation_status, "STATUS_MISMATCH_OUTSTANDING_CACHE_SETTLED_LEDGER");
});

test("3.9. Cache Drift 6: PARTIAL cache vs SETTLED ledger (Must be EXCLUDED from active, returned in settled)", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM v_borrowed_liability_reconciliation")) {
			if (sql.includes("v.outstanding_balance > 0")) {
				return { rows: [] };
			}
			if (sql.includes("v.outstanding_balance = 0")) {
				return {
					rows: [
						{
							id: 1,
							borrowing_event_id: 101,
							originating_month_id: 7,
							commodity: "rice",
							unit: "kg",
							borrowed_quantity: "50.000",
							repaid_quantity: "50.000",
							outstanding_balance: "0.000",
							status: "SETTLED",
							cached_borrowed: "50.000",
							cached_repaid: "30.000",
							stored_status: "PARTIAL",
							borrowed_discrepancy: "0.000",
							repaid_discrepancy: "-20.000",
							reconciliation_status: "STATUS_MISMATCH_PARTIAL_CACHE_SETTLED_LEDGER",
						},
					],
				};
			}
		}
		return { rows: [] };
	};

	const activeRes = await fetch(`${baseUrl}/api/inventory/liabilities?status=active`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	const activeData = await activeRes.json();
	assert.strictEqual(activeData.liabilities.length, 0);

	const settledRes = await fetch(`${baseUrl}/api/inventory/liabilities?status=settled`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	const settledData = await settledRes.json();
	assert.strictEqual(settledData.liabilities.length, 1);
	assert.strictEqual(settledData.liabilities[0].status, "SETTLED");
	assert.strictEqual(settledData.liabilities[0].stored_status, "PARTIAL");
});

test("3.10. Orphan Inflow (bl.id IS NULL): Visible in active query with positive balance and NULL discrepancies", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM v_borrowed_liability_reconciliation")) {
			return {
				rows: [
					{
						id: 105, // Falls back to borrowing_event_id
						borrowing_event_id: 105,
						originating_month_id: 7,
						commodity: "rice",
						unit: "kg",
						borrowed_quantity: "25.000",
						repaid_quantity: "0.000",
						outstanding_balance: "25.000",
						status: "OUTSTANDING",
						cached_borrowed: null,
						cached_repaid: null,
						stored_status: null,
						borrowed_discrepancy: null,
						repaid_discrepancy: null,
						reconciliation_status: "ORPHANED_INFLOW_NO_LIABILITY",
						borrowing_date: "2026-07-10",
						lender: "Centre 234",
						notes: "Inflow without liability row",
						created_at: null,
						updated_at: null,
					},
				],
			};
		}
		return { rows: [] };
	};

	const res = await fetch(`${baseUrl}/api/inventory/liabilities?status=active`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 200);
	const data = await res.json();
	assert.strictEqual(data.liabilities.length, 1);
	const item = data.liabilities[0];
	assert.strictEqual(item.id, 105);
	assert.strictEqual(item.borrowed_quantity, 25);
	assert.strictEqual(item.outstanding_balance, 25);
	assert.strictEqual(item.stored_status, null);
	assert.strictEqual(item.cached_borrowed, null);
	assert.strictEqual(item.borrowed_discrepancy, null, "Orphan discrepancy must be null, not fabricated value");
	assert.strictEqual(item.repaid_discrepancy, null, "Orphan discrepancy must be null, not fabricated value");
	assert.strictEqual(item.reconciliation_status, "ORPHANED_INFLOW_NO_LIABILITY");
});

test("3.11. Orphan Liability (be.borrowing_event_id IS NULL): Balance is NULL, excluded from active and settled", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM v_borrowed_liability_reconciliation")) {
			if (sql.includes("v.outstanding_balance > 0") || sql.includes("v.outstanding_balance = 0")) {
				// NULL > 0 is unknown, NULL = 0 is unknown -> excluded from active and settled
				return { rows: [] };
			}
			// When queried with ?status=all, returned with null balance
			return {
				rows: [
					{
						id: 10,
						borrowing_event_id: 999,
						originating_month_id: 7,
						commodity: "oil",
						unit: "ml",
						borrowed_quantity: null,
						repaid_quantity: null,
						outstanding_balance: null,
						status: "ORPHANED_NO_LEDGER",
						cached_borrowed: "3000",
						cached_repaid: "0",
						stored_status: "OUTSTANDING",
						borrowed_discrepancy: null,
						repaid_discrepancy: null,
						reconciliation_status: "ORPHANED_LIABILITY_NO_INFLOW",
						borrowing_date: null,
						lender: null,
						notes: null,
						created_at: "2026-07-01T00:00:00.000Z",
						updated_at: "2026-07-01T00:00:00.000Z",
					},
				],
			};
		}
		return { rows: [] };
	};

	// Active query returns empty
	const activeRes = await fetch(`${baseUrl}/api/inventory/liabilities?status=active`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	const activeData = await activeRes.json();
	assert.strictEqual(activeData.liabilities.length, 0);

	// All query returns orphan row with null ledger balance
	const allRes = await fetch(`${baseUrl}/api/inventory/liabilities?status=all`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	const allData = await allRes.json();
	assert.strictEqual(allData.liabilities.length, 1);
	const item = allData.liabilities[0];
	assert.strictEqual(item.borrowed_quantity, null);
	assert.strictEqual(item.outstanding_balance, null);
	assert.strictEqual(item.status, "ORPHANED_NO_LEDGER");
	assert.strictEqual(item.cached_borrowed, 3000);
	assert.strictEqual(item.borrowed_discrepancy, null);
	assert.strictEqual(item.reconciliation_status, "ORPHANED_LIABILITY_NO_INFLOW");
});

test("3.12. Over-Repayment: Negative balance is NEVER classified as settled", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM v_borrowed_liability_reconciliation")) {
			if (sql.includes("v.outstanding_balance = 0")) {
				// Settled filter strictly requires balance = 0
				return { rows: [] };
			}
			return {
				rows: [
					{
						id: 1,
						borrowing_event_id: 101,
						originating_month_id: 7,
						commodity: "rice",
						unit: "kg",
						borrowed_quantity: "20.000",
						repaid_quantity: "25.000",
						outstanding_balance: "-5.000",
						status: "OVER_REPAID",
						cached_borrowed: "20.000",
						cached_repaid: "25.000",
						stored_status: "SETTLED",
						borrowed_discrepancy: "0.000",
						repaid_discrepancy: "0.000",
						reconciliation_status: "OVER_REPAID",
					},
				],
			};
		}
		return { rows: [] };
	};

	// Settled query must exclude over-repayment
	const settledRes = await fetch(`${baseUrl}/api/inventory/liabilities?status=settled`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	const settledData = await settledRes.json();
	assert.strictEqual(settledData.liabilities.length, 0, "Negative balance must never be classified as settled");

	// All query exposes exact negative balance and OVER_REPAID status
	const allRes = await fetch(`${baseUrl}/api/inventory/liabilities?status=all`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	const allData = await allRes.json();
	assert.strictEqual(allData.liabilities.length, 1);
	const item = allData.liabilities[0];
	assert.strictEqual(item.outstanding_balance, -5, "Negative balance must not be clamped to 0");
	assert.strictEqual(item.status, "OVER_REPAID");
	assert.strictEqual(item.reconciliation_status, "OVER_REPAID");
});

test("3.13. Excessive Reversals: Negative net repayment yields EXCESSIVE_REVERSALS status", async () => {
	queryHandler = async (sql, params) => {
		if (sql.includes("FROM v_borrowed_liability_reconciliation")) {
			return {
				rows: [
					{
						id: 1,
						borrowing_event_id: 101,
						originating_month_id: 7,
						commodity: "rice",
						unit: "kg",
						borrowed_quantity: "20.000",
						repaid_quantity: "-5.000",
						outstanding_balance: "25.000",
						status: "EXCESSIVE_REVERSALS",
						cached_borrowed: "20.000",
						cached_repaid: "0.000",
						stored_status: "OUTSTANDING",
						borrowed_discrepancy: "0.000",
						repaid_discrepancy: "5.000",
						reconciliation_status: "NEGATIVE_NET_REPAID",
					},
				],
			};
		}
		return { rows: [] };
	};

	const res = await fetch(`${baseUrl}/api/inventory/liabilities?status=active`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 200);
	const data = await res.json();
	const item = data.liabilities[0];
	assert.strictEqual(item.outstanding_balance, 25);
	assert.strictEqual(item.status, "EXCESSIVE_REVERSALS");
	assert.strictEqual(item.reconciliation_status, "NEGATIVE_NET_REPAID");
});

test("3.14. Strict Sub-filters: ?status=outstanding and ?status=partial generate precise SQL predicates", async () => {
	let capturedSql = null;
	queryHandler = async (sql, params) => {
		capturedSql = sql;
		return { rows: [] };
	};

	// 1. ?status=outstanding
	await fetch(`${baseUrl}/api/inventory/liabilities?status=outstanding`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.ok(
		capturedSql.includes("v.outstanding_balance > 0 AND v.ledger_net_repaid = 0"),
		"Query must assert balance > 0 and ledger_net_repaid = 0 for outstanding",
	);

	// 2. ?status=partial
	await fetch(`${baseUrl}/api/inventory/liabilities?status=partial`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.ok(
		capturedSql.includes("v.outstanding_balance > 0 AND v.ledger_net_repaid > 0 AND v.outstanding_balance < v.ledger_borrowed"),
		"Query must assert positive partial repayment for partial filter",
	);
});

test("3.15. Invalid Status Filter returns 400 Bad Request with allowed values", async () => {
	const res = await fetch(`${baseUrl}/api/inventory/liabilities?status=unsupported_status`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 400);
	const data = await res.json();
	assert.strictEqual(data.status, "error");
	assert.match(data.message, /invalid status filter/i);
});

test("3.16. Cross-Month Invariant & monthId query parameter validation", async () => {
	let capturedSql = null;
	let capturedParams = null;
	queryHandler = async (sql, params) => {
		capturedSql = sql;
		capturedParams = params;
		return { rows: [] };
	};

	// Valid monthId
	const resValid = await fetch(`${baseUrl}/api/inventory/liabilities?monthId=7`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(resValid.status, 200);
	assert.ok(
		capturedSql.includes("COALESCE(v.event_month_id, v.liability_month_id) = $2"),
		"Query must join and filter on originating month ID, preserving cross-month repayment invariants",
	);
	assert.strictEqual(capturedParams[1], 7);

	// Invalid monthId
	const resInvalid = await fetch(`${baseUrl}/api/inventory/liabilities?monthId=-5`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(resInvalid.status, 400);
});

test("3.17. Tenant Isolation: Query strictly binds authenticated actor ID", async () => {
	let capturedParams = null;
	queryHandler = async (sql, params) => {
		capturedParams = params;
		return { rows: [] };
	};

	const res = await fetch(`${baseUrl}/api/inventory/liabilities?status=active`, {
		headers: { Authorization: `Bearer ${tokenB}` },
	});
	assert.strictEqual(res.status, 200);
	assert.strictEqual(capturedParams[0], userB.id, "Query must use authenticated user ID for user B");
	const data = await res.json();
	assert.deepStrictEqual(data.liabilities, [], "User B must receive empty array without leaking User A data");
});
