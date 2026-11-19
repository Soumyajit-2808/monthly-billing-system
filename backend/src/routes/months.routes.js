const express = require("express");
const pool = require("../../db");
const { authenticateToken } = require("../middleware/auth.middleware");
const { handleDatabaseError } = require("../utils/db-error-handler");
const {
	validatePositiveInteger,
	validateActorId,
	validateDateString,
	validateDateInMonth,
	validateQuantityFormat,
	validateCommodityQuantityUnit,
	validateReason,
	validateIncidentType,
} = require("../utils/inventory-validation");

const router = express.Router();

// GET /api/months - List all months for the authenticated user
router.get("/", authenticateToken, async (req, res) => {
	try {
		const result = await pool.query(
			`SELECT
				m.id,
				m.month,
				m.year,
				m.opening_rice,
				m.opening_dal,
				m.opening_oil,
				m.opening_salt,
				m.created_at,
				COALESCE((to_jsonb(m.*)->>'status'), 'DRAFT') AS status,
				COUNT(d.id)::int AS daily_record_count
			FROM months m
			LEFT JOIN daily_records d ON m.id = d.month_id
			WHERE m.user_id = $1
			GROUP BY m.id, m.month, m.year, m.opening_rice, m.opening_dal, m.opening_oil, m.opening_salt, m.created_at, to_jsonb(m.*)->>'status'
			ORDER BY m.year DESC, m.month DESC`,
			[req.user.userId],
		);

		return res.json({
			status: "ok",
			count: result.rows.length,
			months: result.rows,
		});
	} catch (error) {
		console.error("List months failed:", error.message);
		return res.status(500).json({
			status: "error",
			message: "Failed to retrieve months list",
		});
	}
});

// GET /api/months/:monthId - Get single month and its daily records
router.get("/:monthId", authenticateToken, async (req, res) => {
	const { monthId } = req.params;

	try {
		const monthResult = await pool.query(
			`SELECT
				id,
				month,
				year,
				opening_rice,
				opening_dal,
				opening_oil,
				opening_salt,
				created_at,
				user_id,
				COALESCE((to_jsonb(months.*)->>'status'), 'DRAFT') AS status
			FROM months
			WHERE id = $1 AND user_id = $2`,
			[monthId, req.user.userId],
		);

		if (monthResult.rows.length === 0) {
			return res.status(404).json({
				status: "error",
				message: "Month not found",
			});
		}

		const month = monthResult.rows[0];

		const recordsResult = await pool.query(
			`SELECT
				id,
				month_id,
				date::text AS date,
				status,
				pregnant_mothers,
				lactating_mothers,
				boys_6m_3y,
				girls_6m_3y,
				boys_3y_6y,
				girls_3y_6y,
				rice_received,
				dal_received,
				oil_received,
				salt_received
			FROM daily_records
			WHERE month_id = $1
			ORDER BY date ASC`,
			[monthId],
		);

		return res.json({
			status: "ok",
			month: {
				...month,
				daily_records: recordsResult.rows,
			},
		});
	} catch (error) {
		console.error("Get month details failed:", error.message);
		return res.status(500).json({
			status: "error",
			message: "Failed to retrieve month details",
		});
	}
});

// POST /api/months - Create new month
router.post("/", authenticateToken, async (req, res) => {
	const {
		month,
		year,
		opening_rice,
		opening_dal,
		opening_oil,
		opening_salt,
	} = req.body;

	if (
		month === undefined ||
		year === undefined ||
		opening_rice === undefined ||
		opening_dal === undefined ||
		opening_oil === undefined ||
		opening_salt === undefined
	) {
		return res.status(400).json({
			status: "error",
			message: "Month, year and all opening stock values are required",
		});
	}

	const m = Number(month);
	const y = Number(year);
	if (!Number.isInteger(m) || m < 1 || m > 12) {
		return res.status(400).json({
			status: "error",
			message: "Month must be an integer between 1 and 12",
		});
	}
	if (!Number.isInteger(y) || y < 2000 || y > 2100) {
		return res.status(400).json({
			status: "error",
			message: "Year must be a valid 4-digit year",
		});
	}

	const stockFields = [
		{ name: "opening_rice", val: opening_rice },
		{ name: "opening_dal", val: opening_dal },
		{ name: "opening_oil", val: opening_oil },
		{ name: "opening_salt", val: opening_salt },
	];

	for (const sf of stockFields) {
		const num = Number(sf.val);
		if (!Number.isFinite(num) || num < 0) {
			return res.status(400).json({
				status: "error",
				message: `${sf.name} must be a non-negative number`,
			});
		}
	}

	try {
		const result = await pool.query(
			`INSERT INTO months (
				month,
				year,
				opening_rice,
				opening_dal,
				opening_oil,
				opening_salt,
				user_id
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7)
			RETURNING
				id,
				month,
				year,
				opening_rice,
				opening_dal,
				opening_oil,
				opening_salt,
				user_id`,
			[
				m,
				y,
				opening_rice,
				opening_dal,
				opening_oil,
				opening_salt,
				req.user.userId,
			],
		);

		return res.status(201).json({
			status: "ok",
			message: "Month created successfully",
			month: result.rows[0],
		});
	} catch (error) {
		if (error.code === "23505") {
			return res.status(409).json({
				status: "error",
				message: "A bill already exists for this month",
			});
		}

		console.error("Month creation failed:", error.message);
		return res.status(500).json({
			status: "error",
			message: "Failed to create month",
		});
	}
});

// PUT /api/months/:monthId - Update opening stock
router.put("/:monthId", authenticateToken, async (req, res) => {
	const { monthId } = req.params;
	const {
		opening_rice,
		opening_dal,
		opening_oil,
		opening_salt,
	} = req.body;

	const stockFields = [
		{ name: "opening_rice", val: opening_rice },
		{ name: "opening_dal", val: opening_dal },
		{ name: "opening_oil", val: opening_oil },
		{ name: "opening_salt", val: opening_salt },
	];

	for (const sf of stockFields) {
		if (sf.val !== undefined && sf.val !== null) {
			const num = Number(sf.val);
			if (!Number.isFinite(num) || num < 0) {
				return res.status(400).json({
					status: "error",
					message: `${sf.name} must be a non-negative number`,
				});
			}
		}
	}

	try {
		const checkResult = await pool.query(
			`SELECT id FROM months WHERE id = $1 AND user_id = $2`,
			[monthId, req.user.userId],
		);

		if (checkResult.rows.length === 0) {
			return res.status(404).json({
				status: "error",
				message: "Month not found",
			});
		}

		const result = await pool.query(
			`UPDATE months
			SET
				opening_rice = COALESCE($1, opening_rice),
				opening_dal = COALESCE($2, opening_dal),
				opening_oil = COALESCE($3, opening_oil),
				opening_salt = COALESCE($4, opening_salt)
			WHERE id = $5 AND user_id = $6
			RETURNING
				id,
				month,
				year,
				opening_rice,
				opening_dal,
				opening_oil,
				opening_salt,
				user_id`,
			[
				opening_rice !== undefined ? opening_rice : null,
				opening_dal !== undefined ? opening_dal : null,
				opening_oil !== undefined ? opening_oil : null,
				opening_salt !== undefined ? opening_salt : null,
				monthId,
				req.user.userId,
			],
		);

		return res.json({
			status: "ok",
			message: "Opening stock updated successfully",
			month: result.rows[0],
		});
	} catch (error) {
		console.error("Update opening stock failed:", error.message);
		return res.status(500).json({
			status: "error",
			message: "Failed to update opening stock",
		});
	}
});

// DELETE /api/months/:monthId - Delete month and associated daily records
router.delete("/:monthId", authenticateToken, async (req, res) => {
	const { monthId } = req.params;

	try {
		const checkResult = await pool.query(
			`SELECT id, month, year FROM months WHERE id = $1 AND user_id = $2`,
			[monthId, req.user.userId],
		);

		if (checkResult.rows.length === 0) {
			return res.status(404).json({
				status: "error",
				message: "Month not found",
			});
		}

		const client = await pool.connect();
		try {
			await client.query("BEGIN");
			await client.query(`DELETE FROM daily_records WHERE month_id = $1`, [monthId]);
			await client.query(`DELETE FROM months WHERE id = $1 AND user_id = $2`, [
				monthId,
				req.user.userId,
			]);
			await client.query("COMMIT");

			return res.json({
				status: "ok",
				message: "Month and associated records deleted successfully",
				deletedMonthId: Number(monthId),
			});
		} catch (txError) {
			await client.query("ROLLBACK");
			throw txError;
		} finally {
			client.release();
		}
	} catch (error) {
		console.error("Delete month failed:", error.message);
		return res.status(500).json({
			status: "error",
			message: "Failed to delete month",
		});
	}
});

// ----------------------------------------------------------------------------
// Milestone 7B: Month Lifecycle Routes
// ----------------------------------------------------------------------------

// POST /api/months/:id/submit - Submit a month (triggers validation gate)
router.post("/:id/submit", authenticateToken, async (req, res) => {
	const actorError = validateActorId(req.user && req.user.userId);
	if (actorError) {
		return res.status(401).json({ status: "error", message: actorError });
	}
	const actorId = Number(req.user.userId);

	const idError = validatePositiveInteger(req.params.id, "Month ID");
	if (idError) {
		return res.status(400).json({ status: "error", message: idError });
	}
	const monthId = Number(req.params.id);

	try {
		// Month ownership check
		const checkResult = await pool.query(
			"SELECT id, user_id, status FROM months WHERE id = $1",
			[monthId],
		);
		if (checkResult.rows.length === 0 || checkResult.rows[0].user_id !== actorId) {
			return res.status(404).json({ status: "error", message: "Month not found" });
		}

		await pool.query("SELECT fn_submit_month($1, $2)", [monthId, actorId]);

		return res.json({
			status: "ok",
			message: "Month submitted successfully",
		});
	} catch (error) {
		return handleDatabaseError(error, res);
	}
});

// POST /api/months/:id/retract - Retract a submitted month back to DRAFT
router.post("/:id/retract", authenticateToken, async (req, res) => {
	const actorError = validateActorId(req.user && req.user.userId);
	if (actorError) {
		return res.status(401).json({ status: "error", message: actorError });
	}
	const actorId = Number(req.user.userId);

	const idError = validatePositiveInteger(req.params.id, "Month ID");
	if (idError) {
		return res.status(400).json({ status: "error", message: idError });
	}
	const monthId = Number(req.params.id);

	const { reason } = req.body || {};
	const reasonError = validateReason(reason, "Retraction reason");
	if (reasonError) {
		return res.status(400).json({ status: "error", message: reasonError });
	}

	try {
		// Month ownership check
		const checkResult = await pool.query(
			"SELECT id, user_id, status FROM months WHERE id = $1",
			[monthId],
		);
		if (checkResult.rows.length === 0 || checkResult.rows[0].user_id !== actorId) {
			return res.status(404).json({ status: "error", message: "Month not found" });
		}

		await pool.query("SELECT fn_retract_month($1, $2, $3)", [
			monthId,
			actorId,
			reason.trim(),
		]);

		return res.json({
			status: "ok",
			message: "Month retracted successfully",
		});
	} catch (error) {
		return handleDatabaseError(error, res);
	}
});

// POST /api/months/:id/finalize - Finalize (lock permanently) a month
router.post("/:id/finalize", authenticateToken, async (req, res) => {
	const actorError = validateActorId(req.user && req.user.userId);
	if (actorError) {
		return res.status(401).json({ status: "error", message: actorError });
	}
	const actorId = Number(req.user.userId);

	const idError = validatePositiveInteger(req.params.id, "Month ID");
	if (idError) {
		return res.status(400).json({ status: "error", message: idError });
	}
	const monthId = Number(req.params.id);

	try {
		// Month ownership check
		const checkResult = await pool.query(
			"SELECT id, user_id, status FROM months WHERE id = $1",
			[monthId],
		);
		if (checkResult.rows.length === 0 || checkResult.rows[0].user_id !== actorId) {
			return res.status(404).json({ status: "error", message: "Month not found" });
		}

		await pool.query("SELECT fn_finalize_month($1, $2)", [monthId, actorId]);

		return res.json({
			status: "ok",
			message: "Month finalized successfully",
		});
	} catch (error) {
		return handleDatabaseError(error, res);
	}
});

// ----------------------------------------------------------------------------
// Milestone 7B: Inventory Movement Routes
// ----------------------------------------------------------------------------

// POST /api/months/:monthId/inventory/borrowed-inflows - Record borrowed stock inflow
router.post("/:monthId/inventory/borrowed-inflows", authenticateToken, async (req, res) => {
	const actorError = validateActorId(req.user && req.user.userId);
	if (actorError) {
		return res.status(401).json({ status: "error", message: actorError });
	}
	const actorId = Number(req.user.userId);

	const idError = validatePositiveInteger(req.params.monthId, "Month ID");
	if (idError) {
		return res.status(400).json({ status: "error", message: idError });
	}
	const monthId = Number(req.params.monthId);

	const { event_date, commodity, quantity, unit, lender, notes } = req.body || {};

	const dateError = validateDateString(event_date, "Event date");
	if (dateError) {
		return res.status(400).json({ status: "error", message: dateError });
	}

	const stockError = validateCommodityQuantityUnit(commodity, quantity, unit, {
		allowSigned: false,
	});
	if (stockError) {
		return res.status(400).json({ status: "error", message: stockError });
	}

	if (!lender || typeof lender !== "string" || lender.trim().length === 0) {
		return res.status(400).json({ status: "error", message: "Lender is required" });
	}

	try {
		// Month ownership check with authoritative month and year
		const checkResult = await pool.query(
			"SELECT id, user_id, status, month, year FROM months WHERE id = $1",
			[monthId],
		);
		if (checkResult.rows.length === 0 || checkResult.rows[0].user_id !== actorId) {
			return res.status(404).json({ status: "error", message: "Month not found" });
		}

		const targetMonth = checkResult.rows[0];
		// Verify event_date belongs to target month/year
		const monthBoundError = validateDateInMonth(
			event_date,
			targetMonth.month,
			targetMonth.year,
			"Event date",
		);
		if (monthBoundError) {
			return res.status(400).json({ status: "error", message: monthBoundError });
		}

		const result = await pool.query(
			"SELECT fn_record_borrowed_inflow($1, $2, $3, $4, $5, $6, $7, $8) AS event_id",
			[
				monthId,
				event_date,
				commodity.toLowerCase(),
				Number(quantity),
				unit,
				lender.trim(),
				notes ? String(notes).trim() : null,
				actorId,
			],
		);

		return res.status(201).json({
			status: "ok",
			message: "Borrowed inflow recorded successfully",
			eventId: result.rows[0].event_id,
		});
	} catch (error) {
		return handleDatabaseError(error, res);
	}
});

// POST /api/months/:monthId/inventory/repayments - Record repayment of borrowed stock
router.post("/:monthId/inventory/repayments", authenticateToken, async (req, res) => {
	const actorError = validateActorId(req.user && req.user.userId);
	if (actorError) {
		return res.status(401).json({ status: "error", message: actorError });
	}
	const actorId = Number(req.user.userId);

	const idError = validatePositiveInteger(req.params.monthId, "Repayment Month ID");
	if (idError) {
		return res.status(400).json({ status: "error", message: idError });
	}
	const repaymentMonthId = Number(req.params.monthId);

	const { event_date, borrowing_event_id, quantity, recipient, notes } = req.body || {};

	const dateError = validateDateString(event_date, "Event date");
	if (dateError) {
		return res.status(400).json({ status: "error", message: dateError });
	}

	const borrowingIdError = validatePositiveInteger(borrowing_event_id, "Borrowing Event ID");
	if (borrowingIdError) {
		return res.status(400).json({ status: "error", message: borrowingIdError });
	}

	const qtyFormatError = validateQuantityFormat(quantity, { allowSigned: false });
	if (qtyFormatError) {
		return res.status(400).json({ status: "error", message: qtyFormatError });
	}

	try {
		// 1. Verify repayment month exists and belongs to authenticated user
		const monthResult = await pool.query(
			"SELECT id, user_id, status, month, year FROM months WHERE id = $1",
			[repaymentMonthId],
		);
		if (monthResult.rows.length === 0 || monthResult.rows[0].user_id !== actorId) {
			return res.status(404).json({ status: "error", message: "Month not found" });
		}

		const repaymentMonth = monthResult.rows[0];
		// Verify event_date belongs to repayment month/year
		const monthBoundError = validateDateInMonth(
			event_date,
			repaymentMonth.month,
			repaymentMonth.year,
			"Repayment event date",
		);
		if (monthBoundError) {
			return res.status(400).json({ status: "error", message: monthBoundError });
		}

		// 2. Verify borrowing liability exists and its originating month belongs to authenticated user
		const liabilityResult = await pool.query(
			`SELECT b.id, b.originating_month_id, b.borrowed_quantity, b.repaid_quantity, b.commodity, b.unit, m.user_id
			 FROM borrowed_stock_liabilities b
			 JOIN months m ON b.originating_month_id = m.id
			 WHERE b.borrowing_event_id = $1`,
			[Number(borrowing_event_id)],
		);
		if (liabilityResult.rows.length === 0 || liabilityResult.rows[0].user_id !== actorId) {
			return res.status(404).json({ status: "error", message: "Borrowing event not found" });
		}

		const liability = liabilityResult.rows[0];
		// Commodity and unit precision validation
		const commodityQtyError = validateCommodityQuantityUnit(
			liability.commodity,
			quantity,
			liability.unit,
			{ allowSigned: false },
		);
		if (commodityQtyError) {
			return res.status(400).json({ status: "error", message: commodityQtyError });
		}

		const result = await pool.query(
			"SELECT fn_record_borrowed_repayment($1, $2, $3, $4, $5, $6, $7) AS event_id",
			[
				repaymentMonthId,
				event_date,
				Number(borrowing_event_id),
				Number(quantity),
				recipient ? String(recipient).trim() : null,
				notes ? String(notes).trim() : null,
				actorId,
			],
		);

		return res.status(201).json({
			status: "ok",
			message: "Borrowed repayment recorded successfully",
			eventId: result.rows[0].event_id,
		});
	} catch (error) {
		return handleDatabaseError(error, res);
	}
});

// POST /api/months/:monthId/inventory/repayment-reversals - Record repayment reversal
router.post("/:monthId/inventory/repayment-reversals", authenticateToken, async (req, res) => {
	const actorError = validateActorId(req.user && req.user.userId);
	if (actorError) {
		return res.status(401).json({ status: "error", message: actorError });
	}
	const actorId = Number(req.user.userId);

	const idError = validatePositiveInteger(req.params.monthId, "Reversal Month ID");
	if (idError) {
		return res.status(400).json({ status: "error", message: idError });
	}
	const reversalMonthId = Number(req.params.monthId);

	const { event_date, target_repayment_id, quantity, notes } = req.body || {};

	const dateError = validateDateString(event_date, "Event date");
	if (dateError) {
		return res.status(400).json({ status: "error", message: dateError });
	}

	const targetIdError = validatePositiveInteger(
		target_repayment_id,
		"Target Repayment Event ID",
	);
	if (targetIdError) {
		return res.status(400).json({ status: "error", message: targetIdError });
	}

	const qtyFormatError = validateQuantityFormat(quantity, { allowSigned: false });
	if (qtyFormatError) {
		return res.status(400).json({ status: "error", message: qtyFormatError });
	}

	try {
		// 1. Verify reversal month exists and belongs to authenticated user
		const monthResult = await pool.query(
			"SELECT id, user_id, status FROM months WHERE id = $1",
			[reversalMonthId],
		);
		if (monthResult.rows.length === 0 || monthResult.rows[0].user_id !== actorId) {
			return res.status(404).json({ status: "error", message: "Month not found" });
		}

		// 2. Verify target repayment event exists and belongs to user's month
		const eventResult = await pool.query(
			`SELECT e.id, e.month_id, e.commodity, e.unit, e.quantity, m.user_id
			 FROM inventory_events e
			 JOIN months m ON e.month_id = m.id
			 WHERE e.id = $1 AND e.event_type = 'BORROWED_REPAYMENT'`,
			[Number(target_repayment_id)],
		);
		if (eventResult.rows.length === 0 || eventResult.rows[0].user_id !== actorId) {
			return res.status(404).json({
				status: "error",
				message: "Target repayment event not found",
			});
		}

		const repayEvent = eventResult.rows[0];
		const commodityQtyError = validateCommodityQuantityUnit(
			repayEvent.commodity,
			quantity,
			repayEvent.unit,
			{ allowSigned: false },
		);
		if (commodityQtyError) {
			return res.status(400).json({ status: "error", message: commodityQtyError });
		}

		const result = await pool.query(
			"SELECT fn_record_repayment_reversal($1, $2, $3, $4, $5, $6) AS event_id",
			[
				reversalMonthId,
				event_date,
				Number(target_repayment_id),
				Number(quantity),
				notes ? String(notes).trim() : null,
				actorId,
			],
		);

		return res.status(201).json({
			status: "ok",
			message: "Repayment reversal recorded successfully",
			eventId: result.rows[0].event_id,
		});
	} catch (error) {
		return handleDatabaseError(error, res);
	}
});

// POST /api/months/:monthId/inventory/physical-adjustments - Record physical adjustment
router.post("/:monthId/inventory/physical-adjustments", authenticateToken, async (req, res) => {
	const actorError = validateActorId(req.user && req.user.userId);
	if (actorError) {
		return res.status(401).json({ status: "error", message: actorError });
	}
	const actorId = Number(req.user.userId);

	const idError = validatePositiveInteger(req.params.monthId, "Month ID");
	if (idError) {
		return res.status(400).json({ status: "error", message: idError });
	}
	const monthId = Number(req.params.monthId);

	const { event_date, commodity, quantity, unit, incident_type, reason } = req.body || {};

	const dateError = validateDateString(event_date, "Event date");
	if (dateError) {
		return res.status(400).json({ status: "error", message: dateError });
	}

	const stockError = validateCommodityQuantityUnit(commodity, quantity, unit, {
		allowSigned: true,
	});
	if (stockError) {
		return res.status(400).json({ status: "error", message: stockError });
	}

	const incidentError = validateIncidentType(incident_type);
	if (incidentError) {
		return res.status(400).json({ status: "error", message: incidentError });
	}

	const reasonError = validateReason(reason, "Adjustment reason");
	if (reasonError) {
		return res.status(400).json({ status: "error", message: reasonError });
	}

	try {
		// Month ownership check
		const checkResult = await pool.query(
			"SELECT id, user_id, status FROM months WHERE id = $1",
			[monthId],
		);
		if (checkResult.rows.length === 0 || checkResult.rows[0].user_id !== actorId) {
			return res.status(404).json({ status: "error", message: "Month not found" });
		}

		const result = await pool.query(
			"SELECT fn_record_physical_adjustment($1, $2, $3, $4, $5, $6, $7, $8) AS event_id",
			[
				monthId,
				event_date,
				commodity.toLowerCase(),
				Number(quantity),
				unit,
				incident_type,
				reason.trim(),
				actorId,
			],
		);

		return res.status(201).json({
			status: "ok",
			message: "Physical adjustment recorded successfully",
			eventId: result.rows[0].event_id,
		});
	} catch (error) {
		return handleDatabaseError(error, res);
	}
});

module.exports = router;
