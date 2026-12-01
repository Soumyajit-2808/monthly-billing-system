const express = require("express");
const defaultPool = require("../../db");
const { authenticateToken, requireActiveUser } = require("../middleware/auth.middleware");
const { guestSummaryLimiter } = require("../middleware/rate-limit.middleware");
const { validatePositiveInteger } = require("../utils/inventory-validation");
const defaultBillingService = require("../services/billing.service");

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

function extractStockWarnings(form1) {
	const warnings = [];
	for (const commodity of ["rice", "dal", "oil", "salt"]) {
		if (form1[commodity] && form1[commodity].remaining < 0) {
			warnings.push({
				commodity,
				remaining: form1[commodity].remaining,
				message: `Insufficient ${commodity} stock: remaining quantity is ${form1[commodity].remaining}`,
			});
		}
	}
	return warnings;
}

function createBillingRouter(deps = {}) {
	const pool = deps.pool || defaultPool;
	const {
		calculateForm1MonthlySummary,
		calculateForm1DailyLedger,
		calculateMonthlyForm2Summary,
		calculateForm2DailyLedger,
		getAllForm2Rates,
		loadMonthSchedule,
		loadDefaultSchedule,
		parseBillingSnapshot,
	} = deps.billingService || defaultBillingService;

	const router = express.Router({ mergeParams: true });

// POST /api/billing/guest-summary (Stateless in-memory calculation)
router.post("/guest-summary", guestSummaryLimiter, async (req, res) => {
	const {
		month,
		year,
		rate_status,
		rateStatus: altRateStatus,
		opening_stock,
		daily_records,
		records,
	} = req.body;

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

	const chosenRateStatus = (rate_status || altRateStatus || "CURRENT").toUpperCase();
	if (!["CURRENT", "PREVIOUS"].includes(chosenRateStatus)) {
		return res.status(400).json({
			status: "error",
			message: "Rate status must be CURRENT or PREVIOUS",
		});
	}

	const rawStock = opening_stock || {
		rice: req.body.opening_rice,
		dal: req.body.opening_dal,
		oil: req.body.opening_oil,
		salt: req.body.opening_salt,
	};

	if (!rawStock || typeof rawStock !== "object") {
		return res.status(400).json({
			status: "error",
			message: "Opening stock object is required with rice, dal, oil, salt",
		});
	}

	const openingStock = {
		rice: Number(rawStock.rice ?? rawStock.opening_rice),
		dal: Number(rawStock.dal ?? rawStock.opening_dal),
		oil: Number(rawStock.oil ?? rawStock.opening_oil),
		salt: Number(rawStock.salt ?? rawStock.opening_salt),
	};

	for (const [key, val] of Object.entries(openingStock)) {
		if (!Number.isFinite(val) || val < 0) {
			return res.status(400).json({
				status: "error",
				message: `Opening stock for ${key} must be a non-negative number`,
			});
		}
	}

	const dailyRecordsList = Array.isArray(daily_records)
		? daily_records
		: Array.isArray(records)
		? records
		: [];

	if (!Array.isArray(dailyRecordsList) || dailyRecordsList.length === 0) {
		return res.status(400).json({
			status: "error",
			message: "daily_records must be a non-empty array",
		});
	}

	const daysInMonth = new Date(y, m, 0).getDate();
	const seenDates = new Set();
	const sanitizedRecords = [];
	const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

	for (let i = 0; i < dailyRecordsList.length; i++) {
		const rec = dailyRecordsList[i];
		if (!rec.date || typeof rec.date !== "string") {
			return res.status(400).json({
				status: "error",
				message: `Record ${i + 1}: Date is required (YYYY-MM-DD)`,
			});
		}

		if (!DATE_REGEX.test(rec.date)) {
			return res.status(400).json({
				status: "error",
				message: `Record ${i + 1}: Invalid date format for "${rec.date}". Expected YYYY-MM-DD`,
			});
		}

		const [ry, rm, rd] = rec.date.split("-").map(Number);
		if (ry !== y || rm !== m) {
			return res.status(400).json({
				status: "error",
				message: `Record ${i + 1}: Date ${rec.date} does not belong to month ${m}/${y}`,
			});
		}

		if (rd < 1 || rd > daysInMonth) {
			return res.status(400).json({
				status: "error",
				message: `Record ${i + 1}: Impossible calendar date ${rec.date} for month ${m}/${y}`,
			});
		}

		if (seenDates.has(rec.date)) {
			return res.status(400).json({
				status: "error",
				message: `Record ${i + 1}: Duplicate date ${rec.date} found in daily_records`,
			});
		}
		seenDates.add(rec.date);

		if (!rec.status || !["WORKING", "HOLIDAY"].includes(rec.status)) {
			return res.status(400).json({
				status: "error",
				message: `Record ${i + 1}: Status must be WORKING or HOLIDAY for date ${rec.date}`,
			});
		}

		const sanitized = {
			date: rec.date,
			status: rec.status,
		};

		for (const field of HEADCOUNT_FIELDS) {
			const val = Number(rec[field] ?? 0);
			if (!Number.isInteger(val) || val < 0) {
				return res.status(400).json({
					status: "error",
					message: `Record ${i + 1}: ${field} must be a non-negative integer`,
				});
			}
			sanitized[field] = val;
		}

		for (const field of COMMODITY_FIELDS) {
			const val = Number(rec[field] ?? 0);
			if (!Number.isFinite(val) || val < 0) {
				return res.status(400).json({
					status: "error",
					message: `Record ${i + 1}: ${field} must be a non-negative number`,
				});
			}
			sanitized[field] = val;
		}

		sanitizedRecords.push(sanitized);
	}

	try {
		const defaultScheduleConfig = await loadDefaultSchedule(pool);
		const ratesMap = await getAllForm2Rates(defaultScheduleConfig.scheduleId, pool);
		const form1 = calculateForm1MonthlySummary(
			openingStock,
			sanitizedRecords,
			defaultScheduleConfig,
		);
		const form1Daily = calculateForm1DailyLedger(
			openingStock,
			sanitizedRecords,
			defaultScheduleConfig,
		);
		const form2 = await calculateMonthlyForm2Summary(
			sanitizedRecords,
			chosenRateStatus,
			ratesMap,
			defaultScheduleConfig,
			pool,
		);
		const form2Daily = await calculateForm2DailyLedger(
			sanitizedRecords,
			chosenRateStatus,
			ratesMap,
			defaultScheduleConfig,
			pool,
		);
		const stockWarnings = extractStockWarnings(form1);

		return res.json({
			status: "ok",
			month: {
				month: m,
				year: y,
			},
			rateStatus: chosenRateStatus,
			dailyRecordCount: sanitizedRecords.length,
			hasStockWarnings: stockWarnings.length > 0,
			stockWarnings,
			form1,
			form2,
			form1Daily,
			form2Daily,
		});
	} catch (error) {
		console.error("Guest billing summary failed:", error.message);
		return res.status(500).json({
			status: "error",
			message: "Failed to calculate guest billing summary",
		});
	}
});

// GET /api/months/:monthId/summary (Authenticated summary)
router.get("/", authenticateToken, requireActiveUser, async (req, res) => {
	const { monthId } = req.params;

	const monthIdError = validatePositiveInteger(monthId, "Month ID");
	if (monthIdError) {
		return res.status(400).json({
			status: "error",
			message: "Month ID must be a positive integer",
		});
	}
	const numericMonthId = Number(monthId);

	const rateStatus = (req.query.rateStatus || "CURRENT").toUpperCase();
	if (!["CURRENT", "PREVIOUS"].includes(rateStatus)) {
		return res.status(400).json({
			status: "error",
			message: "rateStatus query parameter must be CURRENT or PREVIOUS",
		});
	}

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
				COALESCE((to_jsonb(months.*)->>'status'), 'DRAFT') AS status,
				(to_jsonb(months.*)->'rate_snapshot') AS rate_snapshot,
				COALESCE((to_jsonb(months.*)->>'calendar_source'), 'WB_GOVT_NOTIFICATION') AS calendar_source,
				COALESCE((to_jsonb(months.*)->>'calendar_revision')::int, 1) AS calendar_revision,
				COALESCE((to_jsonb(months.*)->>'formula_version')::int, 1) AS formula_version
			FROM months
			WHERE id = $1
			  AND user_id = $2`,
			[numericMonthId, req.user.userId],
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
			[numericMonthId],
		);

		const records = recordsResult.rows;
		const isHistoricalStatus = month.status === "SUBMITTED" || month.status === "LOCKED";
		const hasSnapshot = month.rate_snapshot !== null && month.rate_snapshot !== undefined;

		let scheduleConfig;
		let ratesMap;
		let snapshotBacked = false;

		if (isHistoricalStatus && hasSnapshot) {
			const parsedSnapshot = parseBillingSnapshot(month.rate_snapshot, rateStatus, {
				calendarSource: month.calendar_source ?? null,
				calendarRevision: month.calendar_revision ?? null,
				formulaVersion: month.formula_version ?? null,
			});
			scheduleConfig = parsedSnapshot.scheduleConfig;
			ratesMap = parsedSnapshot.ratesMap;
			snapshotBacked = true;
		} else {
			scheduleConfig = await loadMonthSchedule(numericMonthId, pool);
			ratesMap = await getAllForm2Rates(scheduleConfig.scheduleId, pool);
		}

		const form1 = calculateForm1MonthlySummary(
			{
				rice: month.opening_rice,
				dal: month.opening_dal,
				oil: month.opening_oil,
				salt: month.opening_salt,
			},
			records,
			scheduleConfig,
		);
		const form1Daily = calculateForm1DailyLedger(
			{
				rice: month.opening_rice,
				dal: month.opening_dal,
				oil: month.opening_oil,
				salt: month.opening_salt,
			},
			records,
			scheduleConfig,
		);

		const form2 = await calculateMonthlyForm2Summary(
			records,
			rateStatus,
			ratesMap,
			scheduleConfig,
			pool,
		);
		const form2Daily = await calculateForm2DailyLedger(
			records,
			rateStatus,
			ratesMap,
			scheduleConfig,
			pool,
		);
		const stockWarnings = extractStockWarnings(form1);

		return res.json({
			status: "ok",
			month: {
				id: month.id,
				month: month.month,
				year: month.year,
				scheduleId: scheduleConfig.scheduleId,
				scheduleCode: scheduleConfig.scheduleCode,
				calendarSource: scheduleConfig.calendarSource,
				calendarRevision: scheduleConfig.calendarRevision,
				formulaVersion: scheduleConfig.formulaVersion,
			},
			rateStatus,
			snapshotBacked,
			dailyRecordCount: records.length,
			hasStockWarnings: stockWarnings.length > 0,
			stockWarnings,
			form1,
			form2,
			form1Daily,
			form2Daily,
		});
	} catch (error) {
		console.error("Monthly billing summary failed:", error.message);
		return res.status(500).json({
			status: "error",
			message: "Failed to calculate monthly billing summary",
		});
	}
});

	return router;
}

const defaultRouter = createBillingRouter();
defaultRouter.createBillingRouter = createBillingRouter;

module.exports = defaultRouter;
