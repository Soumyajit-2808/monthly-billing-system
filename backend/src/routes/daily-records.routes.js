const express = require("express");
const pool = require("../../db");
const { authenticateToken } = require("../middleware/auth.middleware");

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

function validateSingleRecord(record, monthRow) {
	if (!record.date || typeof record.date !== "string") {
		return "Date is required and must be a string (YYYY-MM-DD)";
	}

	const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
	if (!dateRegex.test(record.date)) {
		return `Invalid date format for ${record.date}. Expected YYYY-MM-DD`;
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
			return `Date ${record.date} does not belong to month ${monthRow.month}/${monthRow.year}`;
		}
	}

	if (!record.status || !["WORKING", "HOLIDAY"].includes(record.status)) {
		return `Status must be WORKING or HOLIDAY for date ${record.date}`;
	}

	for (const field of HEADCOUNT_FIELDS) {
		if (record[field] !== undefined && record[field] !== null && record[field] !== "") {
			const val = Number(record[field]);
			if (!Number.isInteger(val) || val < 0) {
				return `${field} must be a non-negative integer for date ${record.date}`;
			}
		}
	}

	for (const field of COMMODITY_FIELDS) {
		if (record[field] !== undefined && record[field] !== null && record[field] !== "") {
			const val = Number(record[field]);
			if (!Number.isFinite(val) || val < 0) {
				return `${field} must be a non-negative number for date ${record.date}`;
			}
		}
	}

	return null;
}

// GET /api/months/:monthId/daily-records
router.get("/", authenticateToken, async (req, res) => {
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
				salt_received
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
router.post("/", authenticateToken, async (req, res) => {
	const { monthId } = req.params;

	try {
		const monthResult = await pool.query(
			`SELECT id, month, year FROM months WHERE id = $1 AND user_id = $2`,
			[monthId, req.user.userId],
		);

		if (monthResult.rows.length === 0) {
			return res.status(404).json({
				status: "error",
				message: "Month not found",
			});
		}

		const monthRow = monthResult.rows[0];
		const validationError = validateSingleRecord(req.body, monthRow);
		if (validationError) {
			return res.status(400).json({
				status: "error",
				message: validationError,
			});
		}

		const {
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
			salt_received,
		} = req.body;

		const result = await pool.query(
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
				salt_received`,
			[
				monthId,
				date,
				status,
				pregnant_mothers ?? 0,
				lactating_mothers ?? 0,
				boys_6m_3y ?? 0,
				girls_6m_3y ?? 0,
				boys_3y_6y ?? 0,
				girls_3y_6y ?? 0,
				rice_received ?? 0,
				dal_received ?? 0,
				oil_received ?? 0,
				salt_received ?? 0,
			],
		);

		return res.status(201).json({
			status: "ok",
			message: "Daily record created successfully",
			dailyRecord: result.rows[0],
		});
	} catch (error) {
		if (error.code === "23505") {
			return res.status(409).json({
				status: "error",
				message: "A daily record already exists for this date",
			});
		}

		console.error("Daily record creation failed:", error.message);
		return res.status(500).json({
			status: "error",
			message: "Failed to create daily record",
		});
	}
});

// PUT /api/months/:monthId/daily-records/batch
router.put("/batch", authenticateToken, async (req, res) => {
	const { monthId } = req.params;

	const records = Array.isArray(req.body)
		? req.body
		: req.body.daily_records || req.body.records;

	if (!Array.isArray(records) || records.length === 0) {
		return res.status(400).json({
			status: "error",
			message: "An array of daily records is required",
		});
	}

	try {
		const monthResult = await pool.query(
			`SELECT id, month, year FROM months WHERE id = $1 AND user_id = $2`,
			[monthId, req.user.userId],
		);

		if (monthResult.rows.length === 0) {
			return res.status(404).json({
				status: "error",
				message: "Month not found",
			});
		}

		const monthRow = monthResult.rows[0];

		// Validate every record upfront before starting transaction
		for (let i = 0; i < records.length; i++) {
			const record = records[i];
			const validationError = validateSingleRecord(record, monthRow);
			if (validationError) {
				return res.status(400).json({
					status: "error",
					message: `Record ${i + 1}: ${validationError}`,
				});
			}
		}

		// Check for duplicate dates in the payload itself
		const dateSet = new Set();
		for (const record of records) {
			if (dateSet.has(record.date)) {
				return res.status(400).json({
					status: "error",
					message: `Duplicate date ${record.date} found in batch request`,
				});
			}
			dateSet.add(record.date);
		}

		const client = await pool.connect();
		try {
			await client.query("BEGIN");

			for (const record of records) {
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
						monthId,
						record.date,
						record.status,
						record.pregnant_mothers ?? 0,
						record.lactating_mothers ?? 0,
						record.boys_6m_3y ?? 0,
						record.girls_6m_3y ?? 0,
						record.boys_3y_6y ?? 0,
						record.girls_3y_6y ?? 0,
						record.rice_received ?? 0,
						record.dal_received ?? 0,
						record.oil_received ?? 0,
						record.salt_received ?? 0,
					],
				);
			}

			await client.query("COMMIT");

			return res.json({
				status: "ok",
				message: "Daily records saved successfully",
				savedCount: records.length,
				monthId: Number(monthId),
			});
		} catch (txError) {
			await client.query("ROLLBACK");
			throw txError;
		} finally {
			client.release();
		}
	} catch (error) {
		console.error("Batch daily records failed:", error.message);
		return res.status(500).json({
			status: "error",
			message: "Failed to save daily records batch",
		});
	}
});

module.exports = router;
