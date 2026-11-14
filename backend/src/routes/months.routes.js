const express = require("express");
const pool = require("../../db");
const { authenticateToken } = require("../middleware/auth.middleware");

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
				COUNT(d.id)::int AS daily_record_count
			FROM months m
			LEFT JOIN daily_records d ON m.id = d.month_id
			WHERE m.user_id = $1
			GROUP BY m.id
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
				user_id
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

module.exports = router;
