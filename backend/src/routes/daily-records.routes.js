const express = require("express");
const pool = require("../../db");
const { authenticateToken, requireActiveUser } = require("../middleware/auth.middleware");
const { acquireMonthLock } = require("../utils/month-lock");
const { handleDatabaseError } = require("../utils/db-error-handler");

const router = express.Router({ mergeParams: true });

const HEADCOUNT_FIELDS = [
	"pregnant_mothers",
	"lactating_mothers",
	"boys_6m_3y",
	"girls_6m_3y",
	"boys_3y_6y",
	"girls_3y_6y",
];

const COMMODITY_FIELDS = [
	"rice_received",
	"dal_received",
	"oil_received",
	"salt_received",
];

function parseStrictNumericField(raw, { integer = false, min = 0 } = {}) {
	if (typeof raw === "boolean" || raw === null || typeof raw === "object") {
		return { valid: false };
	}
	if (typeof raw === "string") {
		if (raw.trim() === "") {
			return { valid: false };
		}
	} else if (typeof raw !== "number") {
		return { valid: false };
	}
	const val = Number(raw);
	if (!Number.isFinite(val)) {
		return { valid: false };
	}
	if (integer && !Number.isInteger(val)) {
		return { valid: false };
	}
	if (min !== null && val < min) {
		return { valid: false };
	}
	return { valid: true, value: val };
}

function validateAndSanitizeRecord(record, monthRow) {
	if (!record || typeof record !== "object" || Array.isArray(record)) {
		return { error: "Each daily record must be an object" };
	}

	if (!record.date || typeof record.date !== "string") {
		return { error: "Date is required and must be a string (YYYY-MM-DD)" };
	}

	const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
	if (!dateRegex.test(record.date)) {
		return { error: `Invalid date format for ${record.date}. Expected YYYY-MM-DD` };
	}

	const [y, m, d] = record.date.split("-").map(Number);
	if (monthRow) {
		const daysInMonth = new Date(monthRow.year, monthRow.month, 0).getDate();
		if (
			y !== monthRow.year ||
			m !== monthRow.month ||
			d < 1 ||
			d > daysInMonth
		) {
			return { error: `Date ${record.date} does not belong to month ${monthRow.month}/${monthRow.year}` };
		}
	}

	if (!record.status || !["WORKING", "HOLIDAY"].includes(record.status)) {
		return { error: `Status must be WORKING or HOLIDAY for date ${record.date}` };
	}

	const sanitized = {
		date: record.date,
		status: record.status,
	};

	for (const field of HEADCOUNT_FIELDS) {
		if (record[field] !== undefined) {
			const parsed = parseStrictNumericField(record[field], { integer: true, min: 0 });
			if (!parsed.valid) {
				return { error: `${field} must be a non-negative integer for date ${record.date}` };
			}
			sanitized[field] = parsed.value;
		} else {
			sanitized[field] = 0;
		}
	}

	for (const field of COMMODITY_FIELDS) {
		if (record[field] !== undefined) {
			const parsed = parseStrictNumericField(record[field], { integer: false, min: null });
			if (!parsed.valid) {
				return { error: `${field} must be a finite number for date ${record.date}` };
			}
			sanitized[field] = parsed.value;
		} else {
			sanitized[field] = 0;
		}
	}

	return { error: null, sanitized };
}

function validateSingleRecord(record, monthRow) {
	return validateAndSanitizeRecord(record, monthRow).error;
}

// GET /api/months/:monthId/daily-records
router.get("/", authenticateToken, requireActiveUser, async (req, res) => {
	const { monthId } = req.params;

	try {
		const monthResult = await pool.query(
			`SELECT id FROM months WHERE id = $1 AND user_id = $2`,
			[monthId, req.user.userId],
		);

		if (monthResult.rows.length === 0) {
			return res.status(404).json({
				status: "error",
				message: "Month not found",
			});
		}

		const result = await pool.query(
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
			monthId: Number(monthId),
			count: result.rows.length,
			dailyRecords: result.rows,
		});
	} catch (error) {
		console.error("Fetch daily records failed:", error.message);
		return res.status(500).json({
			status: "error",
			message: "Failed to fetch daily records",
		});
	}
});

// POST /api/months/:monthId/daily-records (Single record creation)
router.post("/", authenticateToken, requireActiveUser, async (req, res) => {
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

		const monthResult = await client.query(
			`SELECT id, month, year, status FROM months WHERE id = $1 AND user_id = $2`,
			[mId, actorId],
		);

		if (monthResult.rows.length === 0) {
			await client.query("ROLLBACK");
			return res.status(404).json({
				status: "error",
				message: "Month not found",
			});
		}

		const monthRow = monthResult.rows[0];
		if (monthRow.status !== "DRAFT") {
			await client.query("ROLLBACK");
			return res.status(409).json({
				status: "error",
				message: `MONTH_NOT_IN_DRAFT: Parent month is ${monthRow.status}`,
			});
		}

		const { error: validationError, sanitized } = validateAndSanitizeRecord(req.body, monthRow);
		if (validationError) {
			await client.query("ROLLBACK");
			return res.status(400).json({
				status: "error",
				message: validationError,
			});
		}

		const result = await client.query(
			`INSERT INTO daily_records (
				month_id,
				date,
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
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
			RETURNING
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
				confirmed_by`,
			[
				mId,
				sanitized.date,
				sanitized.status,
				sanitized.pregnant_mothers,
				sanitized.lactating_mothers,
				sanitized.boys_6m_3y,
				sanitized.girls_6m_3y,
				sanitized.boys_3y_6y,
				sanitized.girls_3y_6y,
				sanitized.rice_received,
				sanitized.dal_received,
				sanitized.oil_received,
				sanitized.salt_received,
			],
		);

		await client.query("COMMIT");
		return res.status(201).json({
			status: "ok",
			message: "Daily record created successfully",
			dailyRecord: result.rows[0],
		});
	} catch (error) {
		await client.query("ROLLBACK");
		return handleDatabaseError(error, res);
	} finally {
		client.release();
	}
});

// PUT /api/months/:monthId/daily-records/batch
router.put("/batch", authenticateToken, requireActiveUser, async (req, res) => {
	const { monthId } = req.params;
	const actorId = Number(req.user && req.user.userId);
	if (!actorId) {
		return res.status(401).json({ status: "error", message: "Unauthorized actor" });
	}

	const mId = Number(monthId);
	if (!Number.isInteger(mId) || mId <= 0) {
		return res.status(400).json({ status: "error", message: "Invalid month ID" });
	}

	const body = req.body && typeof req.body === "object" ? req.body : {};
	const records = Array.isArray(req.body)
		? req.body
		: body.daily_records || body.records;

	if (!Array.isArray(records) || records.length === 0) {
		return res.status(400).json({
			status: "error",
			message: "An array of daily records is required",
		});
	}

	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await acquireMonthLock(client, mId);

		const monthResult = await client.query(
			`SELECT id, month, year, status FROM months WHERE id = $1 AND user_id = $2`,
			[mId, actorId],
		);

		if (monthResult.rows.length === 0) {
			await client.query("ROLLBACK");
			return res.status(404).json({
				status: "error",
				message: "Month not found",
			});
		}

		const monthRow = monthResult.rows[0];
		if (monthRow.status !== "DRAFT") {
			await client.query("ROLLBACK");
			return res.status(409).json({
				status: "error",
				message: `MONTH_NOT_IN_DRAFT: Parent month is ${monthRow.status}`,
			});
		}

		// Validate and sanitize every record upfront
		const sanitizedRecords = [];
		for (let i = 0; i < records.length; i++) {
			const record = records[i];
			const { error: validationError, sanitized } = validateAndSanitizeRecord(record, monthRow);
			if (validationError) {
				await client.query("ROLLBACK");
				return res.status(400).json({
					status: "error",
					message: `Record ${i + 1}: ${validationError}`,
				});
			}
			sanitizedRecords.push(sanitized);
		}

		// Check for duplicate dates in the payload itself
		const dateSet = new Set();
		for (const record of sanitizedRecords) {
			if (dateSet.has(record.date)) {
				await client.query("ROLLBACK");
				return res.status(400).json({
					status: "error",
					message: `Duplicate date ${record.date} found in batch request`,
				});
			}
			dateSet.add(record.date);
		}

		for (const record of sanitizedRecords) {
			await client.query(
				`INSERT INTO daily_records (
					month_id,
					date,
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
				)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
				ON CONFLICT (month_id, date)
				DO UPDATE SET
					status = EXCLUDED.status,
					pregnant_mothers = EXCLUDED.pregnant_mothers,
					lactating_mothers = EXCLUDED.lactating_mothers,
					boys_6m_3y = EXCLUDED.boys_6m_3y,
					girls_6m_3y = EXCLUDED.girls_6m_3y,
					boys_3y_6y = EXCLUDED.boys_3y_6y,
					girls_3y_6y = EXCLUDED.girls_3y_6y,
					rice_received = EXCLUDED.rice_received,
					dal_received = EXCLUDED.dal_received,
					oil_received = EXCLUDED.oil_received,
					salt_received = EXCLUDED.salt_received`,
				[
					mId,
					record.date,
					record.status,
					record.pregnant_mothers,
					record.lactating_mothers,
					record.boys_6m_3y,
					record.girls_6m_3y,
					record.boys_3y_6y,
					record.girls_3y_6y,
					record.rice_received,
					record.dal_received,
					record.oil_received,
					record.salt_received,
				],
			);
		}

		await client.query("COMMIT");

		return res.json({
			status: "ok",
			message: "Daily records saved successfully",
			savedCount: records.length,
			monthId: mId,
		});
	} catch (txError) {
		await client.query("ROLLBACK");
		return handleDatabaseError(txError, res);
	} finally {
		client.release();
	}
});

// DELETE /api/months/:monthId/daily-records/:recordId
router.delete("/:recordId", authenticateToken, requireActiveUser, async (req, res) => {
	const { monthId, recordId } = req.params;
	const actorId = Number(req.user && req.user.userId);
	if (!actorId) {
		return res.status(401).json({ status: "error", message: "Unauthorized actor" });
	}

	const mId = Number(monthId);
	const rId = Number(recordId);
	if (!Number.isInteger(mId) || mId <= 0 || !Number.isInteger(rId) || rId <= 0) {
		return res.status(400).json({ status: "error", message: "Invalid monthId or recordId" });
	}

	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await acquireMonthLock(client, mId);

		const monthCheck = await client.query(
			"SELECT id, user_id, status FROM months WHERE id = $1",
			[mId],
		);
		if (monthCheck.rows.length === 0 || monthCheck.rows[0].user_id !== actorId) {
			await client.query("ROLLBACK");
			return res.status(404).json({ status: "error", message: "Month not found" });
		}

		if (monthCheck.rows[0].status !== "DRAFT") {
			await client.query("ROLLBACK");
			return res.status(409).json({
				status: "error",
				message: `MONTH_NOT_IN_DRAFT: Parent month is ${monthCheck.rows[0].status}`,
			});
		}

		const delResult = await client.query(
			"DELETE FROM daily_records WHERE id = $1 AND month_id = $2 RETURNING id",
			[rId, mId],
		);

		if (delResult.rows.length === 0) {
			await client.query("ROLLBACK");
			return res.status(404).json({ status: "error", message: "Daily record not found" });
		}

		await client.query("COMMIT");
		return res.json({
			status: "ok",
			message: "Daily record deleted successfully",
			deletedRecordId: rId,
		});
	} catch (error) {
		await client.query("ROLLBACK");
		return handleDatabaseError(error, res);
	} finally {
		client.release();
	}
});

// POST /api/months/:monthId/daily-records/:recordId/confirm
router.post("/:recordId/confirm", authenticateToken, requireActiveUser, async (req, res) => {
	const { monthId, recordId } = req.params;
	const actorId = Number(req.user && req.user.userId);
	if (!actorId) {
		return res.status(401).json({ status: "error", message: "Unauthorized actor" });
	}

	const mId = Number(monthId);
	const rId = Number(recordId);
	if (!Number.isInteger(mId) || mId <= 0 || !Number.isInteger(rId) || rId <= 0) {
		return res.status(400).json({ status: "error", message: "Invalid monthId or recordId" });
	}

	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await acquireMonthLock(client, mId);

		const recCheck = await client.query(
			"SELECT id, month_id FROM daily_records WHERE id = $1",
			[rId],
		);
		if (recCheck.rows.length === 0 || Number(recCheck.rows[0].month_id) !== mId) {
			await client.query("ROLLBACK");
			return res.status(404).json({
				status: "error",
				message: "Daily record not found in specified month",
			});
		}

		// Call stored procedure: sp_confirm_daily_issue(record_id, requesting_user_id, actor_user_id)
		await client.query("CALL sp_confirm_daily_issue($1, $2, $3)", [rId, actorId, actorId]);

		const confirmedRes = await client.query(
			`SELECT 
				id,
				month_id,
				date::text AS date,
				status,
				is_standard_issue_confirmed,
				issue_confirmation_hash,
				confirmed_at,
				confirmed_by
			 FROM daily_records
			 WHERE id = $1`,
			[rId],
		);

		await client.query("COMMIT");
		return res.json({
			status: "ok",
			message: "Daily issue confirmed successfully",
			dailyRecord: confirmedRes.rows[0],
		});
	} catch (error) {
		await client.query("ROLLBACK");
		return handleDatabaseError(error, res);
	} finally {
		client.release();
	}
});

router.validateSingleRecord = validateSingleRecord;
module.exports = router;
