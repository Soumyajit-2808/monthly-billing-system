const express = require("express");
const pool = require("../../db");

const router = express.Router();

// GET /api/holidays?year=YYYY&month=MM
router.get("/", async (req, res) => {
	const { year, month } = req.query;

	const y = year ? Number(year) : new Date().getFullYear();
	const m = month ? Number(month) : null;

	if (!Number.isInteger(y) || y < 2000 || y > 2100) {
		return res.status(400).json({
			status: "error",
			message: "Invalid year parameter. Expected 4-digit year",
		});
	}

	if (m !== null && (!Number.isInteger(m) || m < 1 || m > 12)) {
		return res.status(400).json({
			status: "error",
			message: "Invalid month parameter. Expected integer between 1 and 12",
		});
	}

	try {
		let query = `
			SELECT
				id,
				holiday_date::text AS holiday_date,
				name,
				is_default,
				COALESCE(category, 'public') AS category,
				COALESCE(source_notification, 'WB Finance Dept Notification under N.I. Act') AS source_notification,
				COALESCE(is_awc_holiday, true) AS is_awc_holiday
			FROM holidays
			WHERE EXTRACT(YEAR FROM holiday_date) = $1
		`;
		const params = [y];

		if (m !== null) {
			query += ` AND EXTRACT(MONTH FROM holiday_date) = $2`;
			params.push(m);
		}

		query += ` ORDER BY holiday_date ASC`;

		const result = await pool.query(query, params);

		return res.json({
			status: "ok",
			year: y,
			month: m,
			count: result.rows.length,
			seeding_pending: result.rows.length === 0,
			message:
				result.rows.length === 0
					? "No government holidays seeded yet for this period. Official calendar seeding is pending."
					: undefined,
			holidays: result.rows,
		});
	} catch (error) {
		console.error("Fetch holidays failed:", error.message);
		return res.status(500).json({
			status: "error",
			message: "Failed to fetch holidays",
		});
	}
});

module.exports = router;
