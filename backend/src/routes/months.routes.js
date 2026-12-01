const express = require("express");
const pool = require("../../db");
const { authenticateToken, requireActiveUser } = require("../middleware/auth.middleware");
const { handleDatabaseError } = require("../utils/db-error-handler");
const { loadDefaultSchedule } = require("../services/billing.service");
const {
	acquireMonthLock,
	acquireMultiMonthLock,
} = require("../utils/month-lock");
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

/**
 * Resolves and validates an active schedule ID within an active DB client/transaction.
 * - When rawScheduleId is provided: validates positive integer, verifies schedule exists and is_active === true.
 * - When rawScheduleId is omitted: resolves the canonical active schedule via loadDefaultSchedule.
 */
async function resolveActiveScheduleId(
	client,
	rawScheduleId,
	defaultScheduleResolver = loadDefaultSchedule,
) {
	if (rawScheduleId !== undefined) {
		const scheduleIdError = validatePositiveInteger(rawScheduleId, "Schedule ID");
		if (scheduleIdError) {
			return { errorStatus: 400, errorMessage: scheduleIdError };
		}

		const numericScheduleId = Number(rawScheduleId);
		const schedCheck = await client.query(
			"SELECT id, is_active FROM schedules WHERE id = $1",
			[numericScheduleId],
		);
		if (schedCheck.rows.length === 0) {
			return { errorStatus: 404, errorMessage: "Schedule not found" };
		}
		if (schedCheck.rows[0].is_active !== true) {
			return {
				errorStatus: 400,
				errorMessage:
					"INACTIVE_SCHEDULE: Selected schedule is inactive and cannot be assigned to a draft month",
			};
		}
		return { scheduleId: numericScheduleId };
	}

	const defaultSchedule = await defaultScheduleResolver(client);
	return { scheduleId: defaultSchedule.scheduleId };
}

// GET /api/months - List all months for the authenticated user
router.get("/", authenticateToken, requireActiveUser, async (req, res) => {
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
router.get("/:monthId", authenticateToken, requireActiveUser, async (req, res) => {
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
				COALESCE((to_jsonb(months.*)->>'status'), 'DRAFT') AS status,
				COALESCE((to_jsonb(months.*)->>'schedule_id')::int, 1) AS schedule_id,
				COALESCE((to_jsonb(months.*)->>'calendar_source'), 'WB_GOVT_NOTIFICATION') AS calendar_source,
				COALESCE((to_jsonb(months.*)->>'calendar_revision')::int, 1) AS calendar_revision,
				COALESCE((to_jsonb(months.*)->>'formula_version')::int, 1) AS formula_version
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
				salt_received,
				is_standard_issue_confirmed,
				issue_confirmation_hash,
				confirmed_at,
				confirmed_by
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
async function createMonth(req, res, dbPool = pool, deps = {}) {
	const {
		month,
		year,
		opening_rice,
		opening_dal,
		opening_oil,
		opening_salt,
	} = req.body || {};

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

	if (req.body.schedule_id !== undefined) {
		const scheduleIdError = validatePositiveInteger(req.body.schedule_id, "Schedule ID");
		if (scheduleIdError) {
			return res.status(400).json({
				status: "error",
				message: scheduleIdError,
			});
		}
	}

	const client = await dbPool.connect();
	try {
		await client.query("BEGIN");

		const resolvedSchedule = await resolveActiveScheduleId(
			client,
			req.body.schedule_id,
			deps.loadDefaultSchedule || loadDefaultSchedule,
		);
		if (resolvedSchedule.errorStatus) {
			await client.query("ROLLBACK");
			return res.status(resolvedSchedule.errorStatus).json({
				status: "error",
				message: resolvedSchedule.errorMessage,
			});
		}

		const scheduleId = resolvedSchedule.scheduleId;
		const calendarSource = String(req.body.calendar_source || "WB_GOVT_NOTIFICATION").trim();
		const calendarRevision = Number(req.body.calendar_revision || 1);
		const formulaVersion = Number(req.body.formula_version || 1);

		const result = await client.query(
			`INSERT INTO months (
				month,
				year,
				opening_rice,
				opening_dal,
				opening_oil,
				opening_salt,
				user_id,
				schedule_id,
				calendar_source,
				calendar_revision,
				formula_version
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
			RETURNING
				id,
				month,
				year,
				opening_rice,
				opening_dal,
				opening_oil,
				opening_salt,
				user_id,
				schedule_id,
				calendar_source,
				calendar_revision,
				formula_version`,
			[
				m,
				y,
				opening_rice,
				opening_dal,
				opening_oil,
				opening_salt,
				req.user.userId,
				scheduleId,
				calendarSource,
				calendarRevision,
				formulaVersion,
			],
		);

		await client.query("COMMIT");
		return res.status(201).json({
			status: "ok",
			message: "Month created successfully",
			month: result.rows[0],
		});
	} catch (error) {
		await client.query("ROLLBACK");
		if (error.code === "23505") {
			return res.status(409).json({
				status: "error",
				message: "A bill already exists for this month",
			});
		}

		return handleDatabaseError(error, res);
	} finally {
		client.release();
	}
}

router.post("/", authenticateToken, requireActiveUser, (req, res) =>
	createMonth(req, res, pool),
);

// PUT /api/months/:monthId - Update opening stock
router.put("/:monthId", authenticateToken, requireActiveUser, async (req, res) => {
	const { monthId } = req.params;
	const actorId = Number(req.user && req.user.userId);
	if (!actorId) {
		return res.status(401).json({ status: "error", message: "Unauthorized actor" });
	}

	const mId = Number(monthId);
	if (!Number.isInteger(mId) || mId <= 0) {
		return res.status(400).json({ status: "error", message: "Invalid month ID" });
	}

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

	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await acquireMonthLock(client, mId);

		const checkResult = await client.query(
			`SELECT id, status FROM months WHERE id = $1 AND user_id = $2`,
			[mId, actorId],
		);

		if (checkResult.rows.length === 0) {
			await client.query("ROLLBACK");
			return res.status(404).json({
				status: "error",
				message: "Month not found",
			});
		}

		if (checkResult.rows[0].status !== "DRAFT") {
			await client.query("ROLLBACK");
			return res.status(409).json({
				status: "error",
				message: `MONTH_NOT_IN_DRAFT: Cannot update opening stock of month in status ${checkResult.rows[0].status}`,
			});
		}

		const result = await client.query(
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
				mId,
				actorId,
			],
		);

		await client.query("COMMIT");

		return res.json({
			status: "ok",
			message: "Opening stock updated successfully",
			month: result.rows[0],
		});
	} catch (error) {
		await client.query("ROLLBACK");
		return handleDatabaseError(error, res);
	} finally {
		client.release();
	}
});

// DELETE /api/months/:monthId - Delete month and associated daily records
router.delete("/:monthId", authenticateToken, requireActiveUser, async (req, res) => {
	const { monthId } = req.params;
	const actorId = Number(req.user && req.user.userId);
	if (!actorId) {
		return res.status(401).json({ status: "error", message: "Unauthorized actor" });
	}

	const mId = Number(monthId);
	if (!Number.isInteger(mId) || mId <= 0) {
		return res.status(400).json({ status: "error", message: "Invalid month ID" });
	}

	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await acquireMonthLock(client, mId);

		const checkResult = await client.query(
			`SELECT id, month, year, status FROM months WHERE id = $1 AND user_id = $2`,
			[mId, actorId],
		);

		if (checkResult.rows.length === 0) {
			await client.query("ROLLBACK");
			return res.status(404).json({
				status: "error",
				message: "Month not found",
			});
		}

		if (checkResult.rows[0].status !== "DRAFT") {
			await client.query("ROLLBACK");
			return res.status(409).json({
				status: "error",
				message: `CANNOT_DELETE_NON_DRAFT: Month ${mId} has status ${checkResult.rows[0].status}; must be DRAFT to delete`,
			});
		}

		await client.query(`DELETE FROM daily_records WHERE month_id = $1`, [mId]);
		await client.query(`DELETE FROM months WHERE id = $1 AND user_id = $2`, [
			mId,
			actorId,
		]);
		await client.query("COMMIT");

		return res.json({
			status: "ok",
			message: "Month and associated records deleted successfully",
			deletedMonthId: mId,
		});
	} catch (txError) {
		await client.query("ROLLBACK");
		return handleDatabaseError(txError, res);
	} finally {
		client.release();
	}
});
// ----------------------------------------------------------------------------
// Milestone 7B: Month Lifecycle Routes
// ----------------------------------------------------------------------------

// POST /api/months/:id/submit - Submit a month (triggers validation gate)
router.post("/:id/submit", authenticateToken, requireActiveUser, async (req, res) => {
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

	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await acquireMonthLock(client, monthId);

		// Month ownership check
		const checkResult = await client.query(
			"SELECT id, user_id, status FROM months WHERE id = $1",
			[monthId],
		);
		if (checkResult.rows.length === 0 || checkResult.rows[0].user_id !== actorId) {
			await client.query("ROLLBACK");
			return res.status(404).json({ status: "error", message: "Month not found" });
		}

		await client.query("SELECT fn_submit_month($1, $2)", [monthId, actorId]);
		await client.query("COMMIT");

		return res.json({
			status: "ok",
			message: "Month submitted successfully",
		});
	} catch (error) {
		await client.query("ROLLBACK");
		return handleDatabaseError(error, res);
	} finally {
		client.release();
	}
});

// POST /api/months/:id/retract - Retract a submitted month back to DRAFT
router.post("/:id/retract", authenticateToken, requireActiveUser, async (req, res) => {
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

	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await acquireMonthLock(client, monthId);

		// Month ownership check
		const checkResult = await client.query(
			"SELECT id, user_id, status FROM months WHERE id = $1",
			[monthId],
		);
		if (checkResult.rows.length === 0 || checkResult.rows[0].user_id !== actorId) {
			await client.query("ROLLBACK");
			return res.status(404).json({ status: "error", message: "Month not found" });
		}

		await client.query("SELECT fn_retract_month($1, $2, $3)", [
			monthId,
			actorId,
			reason.trim(),
		]);
		await client.query("COMMIT");

		return res.json({
			status: "ok",
			message: "Month retracted successfully",
		});
	} catch (error) {
		await client.query("ROLLBACK");
		return handleDatabaseError(error, res);
	} finally {
		client.release();
	}
});

// POST /api/months/:id/finalize - Finalize (lock permanently) a month
router.post("/:id/finalize", authenticateToken, requireActiveUser, async (req, res) => {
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

	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await acquireMonthLock(client, monthId);

		// Month ownership check
		const checkResult = await client.query(
			"SELECT id, user_id, status FROM months WHERE id = $1",
			[monthId],
		);
		if (checkResult.rows.length === 0 || checkResult.rows[0].user_id !== actorId) {
			await client.query("ROLLBACK");
			return res.status(404).json({ status: "error", message: "Month not found" });
		}

		await client.query("SELECT fn_finalize_month($1, $2)", [monthId, actorId]);
		await client.query("COMMIT");

		return res.json({
			status: "ok",
			message: "Month finalized successfully",
		});
	} catch (error) {
		await client.query("ROLLBACK");
		return handleDatabaseError(error, res);
	} finally {
		client.release();
	}
});

// ----------------------------------------------------------------------------
// Milestone 7B & 8A: Inventory Routes
// ----------------------------------------------------------------------------

// GET /api/months/:monthId/inventory/events - List inventory events for a month
router.get("/:monthId/inventory/events", authenticateToken, requireActiveUser, async (req, res) => {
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

	try {
		// 1. Verify month exists and belongs to authenticated user (Tenant Isolation)
		const checkResult = await pool.query(
			"SELECT id, user_id, status, month, year FROM months WHERE id = $1",
			[monthId],
		);
		if (checkResult.rows.length === 0 || checkResult.rows[0].user_id !== actorId) {
			return res.status(404).json({ status: "error", message: "Month not found" });
		}

		// 2. Fetch inventory events in deterministic chronological order (secondary sort: id ASC)
		const eventsResult = await pool.query(
			`SELECT
				ie.id,
				ie.month_id,
				ie.event_date::text AS event_date,
				ie.event_type,
				ie.commodity,
				ie.quantity,
				ie.unit,
				ie.borrowing_event_id,
				ie.reversal_of_event_id,
				ie.incident_id,
				oi.incident_type,
				ie.lender_or_recipient,
				ie.notes,
				ie.created_at
			 FROM inventory_events ie
			 LEFT JOIN operational_incidents oi ON ie.incident_id = oi.id
			 WHERE ie.month_id = $1
			 ORDER BY ie.event_date ASC, ie.id ASC`,
			[monthId],
		);

		const events = eventsResult.rows.map((row) => ({
			id: row.id,
			month_id: row.month_id,
			event_date: row.event_date,
			event_type: row.event_type,
			commodity: row.commodity,
			quantity: Number(row.quantity),
			unit: row.unit,
			borrowing_event_id: row.borrowing_event_id,
			reversal_of_event_id: row.reversal_of_event_id,
			incident_id: row.incident_id,
			incident_type: row.incident_type || null,
			lender_or_recipient: row.lender_or_recipient,
			notes: row.notes,
			created_at: row.created_at,
		}));

		return res.json({
			status: "ok",
			monthId,
			events,
		});
	} catch (error) {
		return handleDatabaseError(error, res);
	}
});

// POST /api/months/:monthId/inventory/borrowed-inflows - Record borrowed stock inflow
router.post("/:monthId/inventory/borrowed-inflows", authenticateToken, requireActiveUser, async (req, res) => {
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

	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await acquireMonthLock(client, monthId);

		// Month ownership check with authoritative month and year
		const checkResult = await client.query(
			"SELECT id, user_id, status, month, year FROM months WHERE id = $1",
			[monthId],
		);
		if (checkResult.rows.length === 0 || checkResult.rows[0].user_id !== actorId) {
			await client.query("ROLLBACK");
			return res.status(404).json({ status: "error", message: "Month not found" });
		}

		const targetMonth = checkResult.rows[0];
		if (targetMonth.status !== "DRAFT") {
			await client.query("ROLLBACK");
			return res.status(409).json({
				status: "error",
				message: `MONTH_NOT_IN_DRAFT: Parent month is ${targetMonth.status}`,
			});
		}

		// Verify event_date belongs to target month/year
		const monthBoundError = validateDateInMonth(
			event_date,
			targetMonth.month,
			targetMonth.year,
			"Event date",
		);
		if (monthBoundError) {
			await client.query("ROLLBACK");
			return res.status(400).json({ status: "error", message: monthBoundError });
		}

		const result = await client.query(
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

		await client.query("COMMIT");
		return res.status(201).json({
			status: "ok",
			message: "Borrowed inflow recorded successfully",
			eventId: result.rows[0].event_id,
		});
	} catch (error) {
		await client.query("ROLLBACK");
		return handleDatabaseError(error, res);
	} finally {
		client.release();
	}
});

// POST /api/months/:monthId/inventory/repayments - Record repayment of borrowed stock
router.post("/:monthId/inventory/repayments", authenticateToken, requireActiveUser, async (req, res) => {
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

	const client = await pool.connect();
	try {
		await client.query("BEGIN");

		// 1. Verify borrowing liability exists and find originating month
		const liabilityResult = await client.query(
			`SELECT b.id, b.originating_month_id, b.borrowed_quantity, b.repaid_quantity, b.commodity, b.unit, m.user_id
			 FROM borrowed_stock_liabilities b
			 JOIN months m ON b.originating_month_id = m.id
			 WHERE b.borrowing_event_id = $1`,
			[Number(borrowing_event_id)],
		);
		if (liabilityResult.rows.length === 0 || liabilityResult.rows[0].user_id !== actorId) {
			await client.query("ROLLBACK");
			return res.status(404).json({ status: "error", message: "Borrowing event not found" });
		}

		const liability = liabilityResult.rows[0];
		const originatingMonthId = Number(liability.originating_month_id);

		// 2. Deterministic ascending multi-month lock acquisition
		await acquireMultiMonthLock(client, [repaymentMonthId, originatingMonthId]);

		// 3. Verify repayment month exists and belongs to authenticated user
		const monthResult = await client.query(
			"SELECT id, user_id, status, month, year FROM months WHERE id = $1",
			[repaymentMonthId],
		);
		if (monthResult.rows.length === 0 || monthResult.rows[0].user_id !== actorId) {
			await client.query("ROLLBACK");
			return res.status(404).json({ status: "error", message: "Month not found" });
		}

		const repaymentMonth = monthResult.rows[0];
		if (repaymentMonth.status !== "DRAFT") {
			await client.query("ROLLBACK");
			return res.status(409).json({
				status: "error",
				message: `MONTH_NOT_IN_DRAFT: Repayment month is ${repaymentMonth.status}`,
			});
		}

		// Verify event_date belongs to repayment month/year
		const monthBoundError = validateDateInMonth(
			event_date,
			repaymentMonth.month,
			repaymentMonth.year,
			"Repayment event date",
		);
		if (monthBoundError) {
			await client.query("ROLLBACK");
			return res.status(400).json({ status: "error", message: monthBoundError });
		}

		// Commodity and unit precision validation
		const commodityQtyError = validateCommodityQuantityUnit(
			liability.commodity,
			quantity,
			liability.unit,
			{ allowSigned: false },
		);
		if (commodityQtyError) {
			await client.query("ROLLBACK");
			return res.status(400).json({ status: "error", message: commodityQtyError });
		}

		const result = await client.query(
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

		await client.query("COMMIT");
		return res.status(201).json({
			status: "ok",
			message: "Borrowed repayment recorded successfully",
			eventId: result.rows[0].event_id,
		});
	} catch (error) {
		await client.query("ROLLBACK");
		return handleDatabaseError(error, res);
	} finally {
		client.release();
	}
});

// POST /api/months/:monthId/inventory/repayment-reversals - Record repayment reversal
router.post("/:monthId/inventory/repayment-reversals", authenticateToken, requireActiveUser, async (req, res) => {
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

	const client = await pool.connect();
	try {
		await client.query("BEGIN");

		// 1. Verify target repayment event exists and retrieve borrowing liability originating month
		const eventResult = await client.query(
			`SELECT e.id, e.month_id, e.commodity, e.unit, e.quantity, e.borrowing_event_id, m.user_id,
			        b.originating_month_id
			 FROM inventory_events e
			 JOIN months m ON e.month_id = m.id
			 LEFT JOIN borrowed_stock_liabilities b ON e.borrowing_event_id = b.borrowing_event_id
			 WHERE e.id = $1 AND e.event_type = 'BORROWED_REPAYMENT'`,
			[Number(target_repayment_id)],
		);
		if (eventResult.rows.length === 0 || eventResult.rows[0].user_id !== actorId) {
			await client.query("ROLLBACK");
			return res.status(404).json({
				status: "error",
				message: "Target repayment event not found",
			});
		}

		const repayEvent = eventResult.rows[0];
		const affectedMonths = [
			reversalMonthId,
			Number(repayEvent.month_id),
			repayEvent.originating_month_id ? Number(repayEvent.originating_month_id) : null,
		];

		// 2. Deterministic ascending multi-month lock acquisition
		await acquireMultiMonthLock(client, affectedMonths);

		// 3. Verify reversal month exists and is in DRAFT
		const monthResult = await client.query(
			"SELECT id, user_id, status FROM months WHERE id = $1",
			[reversalMonthId],
		);
		if (monthResult.rows.length === 0 || monthResult.rows[0].user_id !== actorId) {
			await client.query("ROLLBACK");
			return res.status(404).json({ status: "error", message: "Month not found" });
		}

		if (monthResult.rows[0].status !== "DRAFT") {
			await client.query("ROLLBACK");
			return res.status(409).json({
				status: "error",
				message: `MONTH_NOT_IN_DRAFT: Reversal month is ${monthResult.rows[0].status}`,
			});
		}

		const commodityQtyError = validateCommodityQuantityUnit(
			repayEvent.commodity,
			quantity,
			repayEvent.unit,
			{ allowSigned: false },
		);
		if (commodityQtyError) {
			await client.query("ROLLBACK");
			return res.status(400).json({ status: "error", message: commodityQtyError });
		}

		const result = await client.query(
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

		await client.query("COMMIT");
		return res.status(201).json({
			status: "ok",
			message: "Repayment reversal recorded successfully",
			eventId: result.rows[0].event_id,
		});
	} catch (error) {
		await client.query("ROLLBACK");
		return handleDatabaseError(error, res);
	} finally {
		client.release();
	}
});

// POST /api/months/:monthId/inventory/physical-adjustments - Record physical adjustment
router.post("/:monthId/inventory/physical-adjustments", authenticateToken, requireActiveUser, async (req, res) => {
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

	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await acquireMonthLock(client, monthId);

		// Month ownership check
		const checkResult = await client.query(
			"SELECT id, user_id, status FROM months WHERE id = $1",
			[monthId],
		);
		if (checkResult.rows.length === 0 || checkResult.rows[0].user_id !== actorId) {
			await client.query("ROLLBACK");
			return res.status(404).json({ status: "error", message: "Month not found" });
		}

		if (checkResult.rows[0].status !== "DRAFT") {
			await client.query("ROLLBACK");
			return res.status(409).json({
				status: "error",
				message: `MONTH_NOT_IN_DRAFT: Parent month is ${checkResult.rows[0].status}`,
			});
		}

		const result = await client.query(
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

		await client.query("COMMIT");
		return res.status(201).json({
			status: "ok",
			message: "Physical adjustment recorded successfully",
			eventId: result.rows[0].event_id,
		});
	} catch (error) {
		await client.query("ROLLBACK");
		return handleDatabaseError(error, res);
	} finally {
		client.release();
	}
});

// PATCH /api/months/:monthId/schedule - Update schedule and calendar dependencies
async function updateDraftMonthSchedule(req, res, dbPool = pool) {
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

	const { schedule_id, calendar_source, calendar_revision, formula_version } = req.body || {};

	if (schedule_id !== undefined) {
		const scheduleIdError = validatePositiveInteger(schedule_id, "Schedule ID");
		if (scheduleIdError) {
			return res.status(400).json({ status: "error", message: scheduleIdError });
		}
	}

	const client = await dbPool.connect();
	try {
		await client.query("BEGIN");
		await acquireMonthLock(client, monthId);

		const monthCheck = await client.query(
			"SELECT id, user_id, status FROM months WHERE id = $1",
			[monthId],
		);
		if (monthCheck.rows.length === 0 || monthCheck.rows[0].user_id !== actorId) {
			await client.query("ROLLBACK");
			return res.status(404).json({ status: "error", message: "Month not found" });
		}

		if (monthCheck.rows[0].status !== "DRAFT") {
			await client.query("ROLLBACK");
			return res.status(409).json({
				status: "error",
				message: `MONTH_NOT_IN_DRAFT: Cannot update schedule of month in status ${monthCheck.rows[0].status}`,
			});
		}

		if (schedule_id !== undefined) {
			const resolvedSchedule = await resolveActiveScheduleId(client, schedule_id);
			if (resolvedSchedule.errorStatus) {
				await client.query("ROLLBACK");
				return res.status(resolvedSchedule.errorStatus).json({
					status: "error",
					message: resolvedSchedule.errorMessage,
				});
			}
		}

		const updateResult = await client.query(
			`UPDATE months
			 SET schedule_id = COALESCE($1, schedule_id),
			     calendar_source = COALESCE($2, calendar_source),
			     calendar_revision = COALESCE($3, calendar_revision),
			     formula_version = COALESCE($4, formula_version)
			 WHERE id = $5
			 RETURNING id, month, year, status, schedule_id, calendar_source, calendar_revision, formula_version`,
			[
				schedule_id !== undefined ? Number(schedule_id) : null,
				calendar_source !== undefined ? String(calendar_source).trim() : null,
				calendar_revision !== undefined ? Number(calendar_revision) : null,
				formula_version !== undefined ? Number(formula_version) : null,
				monthId,
			],
		);

		await client.query("COMMIT");
		return res.json({
			status: "ok",
			message: "Month schedule updated successfully",
			month: updateResult.rows[0],
		});
	} catch (error) {
		await client.query("ROLLBACK");
		return handleDatabaseError(error, res);
	} finally {
		client.release();
	}
}

router.patch("/:monthId/schedule", authenticateToken, requireActiveUser, (req, res) =>
	updateDraftMonthSchedule(req, res, pool),
);

router.createMonth = createMonth;
router.updateDraftMonthSchedule = updateDraftMonthSchedule;

module.exports = router;
