const express = require("express");
const router = express.Router();
const pool = require("../../db");
const { authenticateToken, requireActiveUser } = require("../middleware/auth.middleware");
const {
	validateActorId,
	validatePositiveInteger,
} = require("../utils/inventory-validation");
const { handleDatabaseError } = require("../utils/db-error-handler");

// ----------------------------------------------------------------------------
// Milestone 8A: Inventory Read Routes
// ----------------------------------------------------------------------------

/**
 * GET /api/inventory/liabilities
 * List borrowed stock liabilities for authenticated user.
 * Queries authoritative view v_borrowed_liability_reconciliation joined with months for tenant isolation.
 * Supports optional filters:
 *  - status: 'active' (default for repayments: OUTSTANDING and PARTIAL), 'outstanding', 'partial', 'settled', 'all'
 *  - monthId: integer ID of originating month
 */
router.get("/liabilities", authenticateToken, requireActiveUser, async (req, res) => {
	const actorError = validateActorId(req.user && req.user.userId);
	if (actorError) {
		return res.status(401).json({ status: "error", message: actorError });
	}
	const actorId = Number(req.user.userId);

	// Optional query filters
	const queryParams = [actorId];
	let filterSql = "";

	if (req.query.monthId) {
		const monthIdError = validatePositiveInteger(req.query.monthId, "Month ID filter");
		if (monthIdError) {
			return res.status(400).json({ status: "error", message: monthIdError });
		}
		queryParams.push(Number(req.query.monthId));
		filterSql += ` AND COALESCE(v.event_month_id, v.liability_month_id) = $${queryParams.length}`;
	}

	if (req.query.status) {
		const rawStatus = String(req.query.status).trim().toUpperCase();
		if (rawStatus === "ACTIVE") {
			filterSql += " AND v.outstanding_balance > 0";
		} else if (rawStatus === "SETTLED") {
			filterSql += " AND v.outstanding_balance = 0 AND v.ledger_borrowed IS NOT NULL";
		} else if (rawStatus === "OUTSTANDING") {
			filterSql += " AND v.outstanding_balance > 0 AND v.ledger_net_repaid = 0";
		} else if (rawStatus === "PARTIAL") {
			filterSql += " AND v.outstanding_balance > 0 AND v.ledger_net_repaid > 0 AND v.outstanding_balance < v.ledger_borrowed";
		} else if (rawStatus !== "ALL") {
			return res.status(400).json({
				status: "error",
				message: "Invalid status filter. Allowed values: active, outstanding, partial, settled, all",
			});
		}
	}

	try {
		// Query authoritative reconciliation view joined with months for tenant isolation
		// Deterministic sort: borrowing date DESC NULLS LAST, borrowing_event_id DESC
		const result = await pool.query(
			`SELECT
				COALESCE(v.liability_id, v.borrowing_event_id) AS id,
				v.borrowing_event_id,
				COALESCE(v.event_month_id, v.liability_month_id) AS originating_month_id,
				m.month AS originating_month,
				m.year AS originating_year,
				v.commodity,
				v.unit,
				v.ledger_borrowed AS borrowed_quantity,
				v.ledger_net_repaid AS repaid_quantity,
				v.outstanding_balance,
				v.derived_status AS status,
				v.cached_borrowed,
				v.cached_repaid,
				v.cached_status AS stored_status,
				v.borrowed_discrepancy,
				v.repaid_discrepancy,
				v.reconciliation_status,
				ie.event_date::text AS borrowing_date,
				ie.lender_or_recipient AS lender,
				ie.notes,
				bl.created_at,
				bl.updated_at
			 FROM v_borrowed_liability_reconciliation v
			 JOIN months m ON COALESCE(v.event_month_id, v.liability_month_id) = m.id
			 LEFT JOIN borrowed_stock_liabilities bl ON v.liability_id = bl.id
			 LEFT JOIN inventory_events ie ON v.borrowing_event_id = ie.id AND ie.event_type = 'BORROWED_INFLOW'
			 WHERE m.user_id = $1${filterSql}
			 ORDER BY ie.event_date DESC NULLS LAST, v.borrowing_event_id DESC`,
			queryParams,
		);

		const liabilities = result.rows.map((row) => ({
			id: row.id,
			borrowing_event_id: row.borrowing_event_id,
			originating_month_id: row.originating_month_id,
			originating_month: row.originating_month,
			originating_year: row.originating_year,
			commodity: row.commodity,
			unit: row.unit,
			borrowed_quantity: row.borrowed_quantity !== null && row.borrowed_quantity !== undefined ? Number(row.borrowed_quantity) : null,
			repaid_quantity: row.repaid_quantity !== null && row.repaid_quantity !== undefined ? Number(row.repaid_quantity) : null,
			outstanding_balance: row.outstanding_balance !== null && row.outstanding_balance !== undefined ? Number(row.outstanding_balance) : null,
			status: row.status,
			stored_status: row.stored_status,
			reconciliation_status: row.reconciliation_status,
			cached_borrowed: row.cached_borrowed !== null && row.cached_borrowed !== undefined ? Number(row.cached_borrowed) : null,
			cached_repaid: row.cached_repaid !== null && row.cached_repaid !== undefined ? Number(row.cached_repaid) : null,
			borrowed_discrepancy: row.borrowed_discrepancy !== null && row.borrowed_discrepancy !== undefined ? Number(row.borrowed_discrepancy) : null,
			repaid_discrepancy: row.repaid_discrepancy !== null && row.repaid_discrepancy !== undefined ? Number(row.repaid_discrepancy) : null,
			borrowing_date: row.borrowing_date || null,
			lender: row.lender || null,
			notes: row.notes || null,
			created_at: row.created_at || null,
			updated_at: row.updated_at || null,
		}));

		return res.json({
			status: "ok",
			liabilities,
		});
	} catch (error) {
		return handleDatabaseError(error, res);
	}
});

module.exports = router;
