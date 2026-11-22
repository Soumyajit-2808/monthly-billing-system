const pool = require("../../db");

async function getAllForm2Rates() {
	const result = await pool.query(
		`SELECT
            r.category,
            r.rate_status,
            s.name AS schedule_group,
            r.mother_rate,
            r.child_rate
         FROM form_2_rates r
         JOIN schedules s ON r.schedule_id = s.id`,
	);

	const ratesMap = new Map();
	for (const row of result.rows) {
		const key = `${row.category}_${row.rate_status}_${row.schedule_group}`;
		ratesMap.set(key, row);
	}

	return ratesMap;
}

function getForm2RateFromMap(ratesMap, category, rateStatus, scheduleGroup) {
	const key = `${category}_${rateStatus}_${scheduleGroup}`;
	const rate = ratesMap.get(key);
	if (!rate) {
		throw new Error(
			`Form 2 rate not found for ${category}, ${rateStatus}, ${scheduleGroup}`,
		);
	}
	return rate;
}

async function getForm2Rate(category, rateStatus, scheduleGroup) {
	const result = await pool.query(
		`SELECT
            category,
            rate_status,
            mother_rate,
            child_rate
         FROM form_2_rates
         WHERE category = $1
           AND rate_status = $2
           AND schedule_id = (
               SELECT id
               FROM schedules
               WHERE name = $3
           )`,
		[category, rateStatus, scheduleGroup],
	);

	if (result.rows.length === 0) {
		throw new Error(
			`Form 2 rate not found for ${category}, ${rateStatus}, ${scheduleGroup}`,
		);
	}

	return result.rows[0];
}

function roundToTwo(value) {
	return Math.round((value + Number.EPSILON) * 100) / 100;
}

function calculateTotalPeople(record) {
	return (
		record.pregnant_mothers +
		record.lactating_mothers +
		record.boys_6m_3y +
		record.girls_6m_3y +
		record.boys_3y_6y +
		record.girls_3y_6y
	);
}

function calculateHeadcountGroups(record) {
	const mothers = record.pregnant_mothers + record.lactating_mothers;

	const children =
		record.boys_6m_3y +
		record.girls_6m_3y +
		record.boys_3y_6y +
		record.girls_3y_6y;

	return {
		mothers,
		children,
		total: mothers + children,
	};
}

function calculateRiceUsage(record) {
	if (record.status !== "WORKING") {
		return 0;
	}

	const { mothers, children } = calculateHeadcountGroups(record);

	return mothers * 0.11 + children * 0.05;
}

function getWeekday(date) {
	return new Date(`${date}T00:00:00`).getDay();
}

function isGroup2Day(date, status) {
	if (status !== "WORKING") {
		return false;
	}

	const weekday = getWeekday(date);

	// Tuesday, Thursday, Saturday
	if ([2, 4, 6].includes(weekday)) {
		return true;
	}

	// A Sunday manually marked as WORKING follows Group 2
	if (weekday === 0) {
		return true;
	}

	return false;
}

function getScheduleGroup(date, status) {
	if (status !== "WORKING") {
		return null;
	}

	const weekday = getWeekday(date);

	if ([1, 3, 5].includes(weekday)) {
		return "GROUP_1";
	}

	if ([0, 2, 4, 6].includes(weekday)) {
		return "GROUP_2";
	}

	return null;
}

/**
 * Loads authoritative schedule configuration, calendar metadata, and formula version for a month.
 *
 * @param {number|string} monthId - The ID of the month.
 * @param {import('pg').Pool|import('pg').PoolClient} [dbClient=pool] - PostgreSQL pool or client.
 * @returns {Promise<object>} Schedule metadata and weekday mapping.
 */
async function loadMonthSchedule(monthId, dbClient = pool) {
	const numericMonthId = Number(monthId);
	if (!Number.isInteger(numericMonthId) || numericMonthId <= 0) {
		throw new Error(`INVALID_MONTH_ID: Expected positive integer, got ${monthId}`);
	}

	const result = await dbClient.query(
		`SELECT 
			m.id AS month_id,
			m.schedule_id,
			m.calendar_source,
			m.calendar_revision,
			m.formula_version,
			s.code AS schedule_code,
			s.name AS schedule_name,
			s.is_active AS schedule_is_active,
			sd.weekday,
			sd.menu_group
		 FROM months m
		 LEFT JOIN schedules s ON m.schedule_id = s.id
		 LEFT JOIN schedule_days sd ON s.id = sd.schedule_id
		 WHERE m.id = $1`,
		[numericMonthId],
	);

	if (result.rows.length === 0) {
		throw new Error(`MONTH_NOT_FOUND: Month ${numericMonthId} does not exist`);
	}

	const first = result.rows[0];
	if (!first.schedule_id || !first.schedule_code) {
		throw new Error(`MISSING_SCHEDULE_DEPENDENCY: Month ${numericMonthId} has no valid schedule_id assigned`);
	}

	const weekdayMap = new Map();
	for (const row of result.rows) {
		if (row.weekday !== null && row.weekday !== undefined) {
			weekdayMap.set(Number(row.weekday), row.menu_group);
		}
	}

	if (weekdayMap.size < 7) {
		throw new Error(
			`INCOMPLETE_SCHEDULE_DAYS: Schedule ${first.schedule_id} does not configure all 7 days (found ${weekdayMap.size})`,
		);
	}

	return {
		monthId: first.month_id,
		scheduleId: first.schedule_id,
		scheduleCode: first.schedule_code,
		scheduleName: first.schedule_name,
		calendarSource: first.calendar_source,
		calendarRevision: first.calendar_revision,
		formulaVersion: first.formula_version,
		weekdayMap,
	};
}

/**
 * Resolves the authoritative menu group for a daily record using the database schedule mapping.
 * Enforces Centre 236 weekday and Sunday rules:
 * - Non-working status -> null
 * - Sunday (weekday 0) manually marked as WORKING -> GROUP_2
 * - Sunday (weekday 0) as HOLIDAY -> null
 * - Weekdays 1-6 -> mapped group from schedule_days (GROUP_1 or GROUP_2)
 *
 * @param {object} record - Daily record object with date and status.
 * @param {object|Map} [scheduleConfig] - Schedule configuration from loadMonthSchedule or weekday Map.
 * @returns {string|null} 'GROUP_1', 'GROUP_2', or null.
 */
function resolveScheduleGroup(record, scheduleConfig = null) {
	if (!record || record.status !== "WORKING") {
		return null;
	}

	const weekday = getWeekday(record.date);

	// Centre 236 Sunday Rule: A Sunday manually marked as WORKING follows Group 2
	if (weekday === 0) {
		return "GROUP_2";
	}

	if (scheduleConfig) {
		const weekdayMap = scheduleConfig.weekdayMap || scheduleConfig;
		let menuGroup = null;

		if (weekdayMap instanceof Map) {
			menuGroup = weekdayMap.get(weekday);
		} else if (typeof weekdayMap === "object" && weekdayMap[weekday] !== undefined) {
			menuGroup = weekdayMap[weekday];
		}

		if (!menuGroup) {
			throw new Error(`SCHEDULE_DAY_UNCONFIGURED: Weekday ${weekday} is not configured in schedule`);
		}

		if (menuGroup === "SUNDAY") {
			return "GROUP_2"; // Working Sunday
		}

		if (!["GROUP_1", "GROUP_2"].includes(menuGroup)) {
			throw new Error(`INVALID_MENU_GROUP: Unexpected menu group ${menuGroup} for weekday ${weekday}`);
		}

		return menuGroup;
	}

	// Safe fallback to Centre 236 standard schedule for unconfigured offline callers
	return getScheduleGroup(record.date, record.status);
}

function calculateDalUsage(record, scheduleConfig = null) {
	if (record.status !== "WORKING") {
		return 0;
	}

	const group = scheduleConfig
		? resolveScheduleGroup(record, scheduleConfig)
		: (isGroup2Day(record.date, record.status) ? "GROUP_2" : "GROUP_1");

	if (group !== "GROUP_2") {
		return 0;
	}

	return calculateTotalPeople(record) * 0.03;
}

function calculateOilUsage(record) {
	if (record.status !== "WORKING") {
		return 0;
	}

	return calculateTotalPeople(record) * 2;
}

function calculateSaltUsage(record) {
	if (record.status !== "WORKING") {
		return 0;
	}

	return calculateTotalPeople(record) * 0.002;
}

function calculateForm1Usage(record, scheduleConfig = null) {
	return {
		rice: calculateRiceUsage(record),
		dal: calculateDalUsage(record, scheduleConfig),
		oil: calculateOilUsage(record),
		salt: calculateSaltUsage(record),
	};
}

function calculateMonthlyRiceUsage(records) {
	return records.reduce((total, record) => {
		return total + calculateRiceUsage(record);
	}, 0);
}

function calculateMonthlyDalUsage(records, scheduleConfig = null) {
	return records.reduce((total, record) => {
		return total + calculateDalUsage(record, scheduleConfig);
	}, 0);
}

function calculateMonthlyOilUsage(records) {
	return records.reduce((total, record) => {
		return total + calculateOilUsage(record);
	}, 0);
}

function calculateMonthlySaltUsage(records) {
	return records.reduce((total, record) => {
		return total + calculateSaltUsage(record);
	}, 0);
}

function calculateMonthlyRiceRemaining(openingRice, records) {
	const totalReceived = records.reduce((total, record) => {
		return total + Number(record.rice_received || 0);
	}, 0);

	const totalUsed = calculateMonthlyRiceUsage(records);

	return Number(openingRice) + totalReceived - totalUsed;
}

function calculateMonthlyDalRemaining(openingDal, records, scheduleConfig = null) {
	const totalReceived = records.reduce((total, record) => {
		return total + Number(record.dal_received || 0);
	}, 0);

	const totalUsed = calculateMonthlyDalUsage(records, scheduleConfig);

	return Number(openingDal) + totalReceived - totalUsed;
}

function calculateMonthlyOilRemaining(openingOil, records) {
	const totalReceived = records.reduce((total, record) => {
		return total + Number(record.oil_received || 0);
	}, 0);

	const totalUsed = calculateMonthlyOilUsage(records);

	return Number(openingOil) + totalReceived - totalUsed;
}

function calculateMonthlySaltRemaining(openingSalt, records) {
	const totalReceived = records.reduce((total, record) => {
		return total + Number(record.salt_received || 0);
	}, 0);

	const totalUsed = calculateMonthlySaltUsage(records);

	return Number(openingSalt) + totalReceived - totalUsed;
}

function calculateForm1MonthlySummary(openingStock, records, scheduleConfig = null) {
	return {
		rice: {
			used: calculateMonthlyRiceUsage(records),
			remaining: calculateMonthlyRiceRemaining(
				openingStock.rice,
				records,
			),
		},
		dal: {
			used: calculateMonthlyDalUsage(records, scheduleConfig),
			remaining: calculateMonthlyDalRemaining(openingStock.dal, records, scheduleConfig),
		},
		oil: {
			used: calculateMonthlyOilUsage(records),
			remaining: calculateMonthlyOilRemaining(openingStock.oil, records),
		},
		salt: {
			used: calculateMonthlySaltUsage(records),
			remaining: calculateMonthlySaltRemaining(
				openingStock.salt,
				records,
			),
		},
	};
}

async function calculateForm2Commodity(
	record,
	category,
	rateStatus = "CURRENT",
	ratesMap = null,
	scheduleConfig = null,
) {
	const scheduleGroup = scheduleConfig
		? resolveScheduleGroup(record, scheduleConfig)
		: getScheduleGroup(record.date, record.status);

	if (!scheduleGroup) {
		return 0;
	}

	const rate = ratesMap
		? getForm2RateFromMap(ratesMap, category, rateStatus, scheduleGroup)
		: await getForm2Rate(category, rateStatus, scheduleGroup);

	const { mothers, children } = calculateHeadcountGroups(record);

	return roundToTwo(
		mothers * Number(rate.mother_rate) + children * Number(rate.child_rate),
	);
}

async function calculateForm2DailySummary(
	record,
	rateStatus = "CURRENT",
	ratesMap = null,
	scheduleConfig = null,
) {
	const scheduleGroup = scheduleConfig
		? resolveScheduleGroup(record, scheduleConfig)
		: getScheduleGroup(record.date, record.status);

	if (!scheduleGroup) {
		return {
			schedule: null,
			vegetables: 0,
			potato: 0,
			egg: 0,
			chatu: 0,
			total: 0,
		};
	}

	let vegetables = 0;
	let potato = 0;
	let egg = 0;
	let chatu = 0;

	if (scheduleGroup === "GROUP_2") {
		vegetables = await calculateForm2Commodity(
			record,
			"VEGETABLE",
			rateStatus,
			ratesMap,
			scheduleConfig,
		);
	}

	if (scheduleGroup === "GROUP_1" || scheduleGroup === "GROUP_2") {
		potato = await calculateForm2Commodity(
			record,
			"POTATO",
			rateStatus,
			ratesMap,
			scheduleConfig,
		);

		egg = await calculateForm2Commodity(
			record,
			"EGG",
			rateStatus,
			ratesMap,
			scheduleConfig,
		);
	}

	if (scheduleGroup === "GROUP_1") {
		chatu = await calculateForm2Commodity(
			record,
			"CHATU",
			rateStatus,
			ratesMap,
			scheduleConfig,
		);
	}

	return {
		schedule: scheduleGroup,
		vegetables,
		potato,
		egg,
		chatu,
		total: roundToTwo(vegetables + potato + egg + chatu),
	};
}

async function calculateMonthlyForm2Summary(
	records,
	rateStatus = "CURRENT",
	ratesMap = null,
	scheduleConfig = null,
) {
	const activeRatesMap = ratesMap || (await getAllForm2Rates());

	const summary = {
		vegetables: 0,
		potato: 0,
		egg: 0,
		chatu: 0,
		total: 0,
	};

	for (const record of records) {
		const daily = await calculateForm2DailySummary(
			record,
			rateStatus,
			activeRatesMap,
			scheduleConfig,
		);

		summary.vegetables += daily.vegetables;
		summary.potato += daily.potato;
		summary.egg += daily.egg;
		summary.chatu += daily.chatu;
		summary.total += daily.total;
	}

	summary.vegetables = roundToTwo(summary.vegetables);
	summary.potato = roundToTwo(summary.potato);
	summary.egg = roundToTwo(summary.egg);
	summary.chatu = roundToTwo(summary.chatu);
	summary.total = roundToTwo(summary.total);

	return summary;
}

function roundToThree(value) {
	return Math.round((Number(value) + Number.EPSILON) * 1000) / 1000;
}

function calculateForm1DailyLedger(openingStock, records, scheduleConfig = null) {
	let currRice = Number(openingStock.rice || 0);
	let currDal = Number(openingStock.dal || 0);
	let currOil = Number(openingStock.oil || 0);
	let currSalt = Number(openingStock.salt || 0);

	return records.map((record) => {
		const usage = calculateForm1Usage(record, scheduleConfig);
		const riceRec = Number(record.rice_received || 0);
		const dalRec = Number(record.dal_received || 0);
		const oilRec = Number(record.oil_received || 0);
		const saltRec = Number(record.salt_received || 0);

		const riceUsed = roundToThree(usage.rice);
		const dalUsed = roundToThree(usage.dal);
		const oilUsed = Math.round(usage.oil);
		const saltUsed = roundToThree(usage.salt);

		currRice = roundToThree(currRice + riceRec - riceUsed);
		currDal = roundToThree(currDal + dalRec - dalUsed);
		currOil = Math.round(currOil + oilRec - oilUsed);
		currSalt = roundToThree(currSalt + saltRec - saltUsed);

		return {
			date: record.date,
			status: record.status,
			riceReceived: riceRec,
			riceUsed,
			riceBalance: currRice,
			dalReceived: dalRec,
			dalUsed,
			dalBalance: currDal,
			oilReceived: oilRec,
			oilUsed,
			oilBalance: currOil,
			saltReceived: saltRec,
			saltUsed,
			saltBalance: currSalt,
		};
	});
}

async function calculateForm2DailyLedger(
	records,
	rateStatus = "CURRENT",
	ratesMap = null,
	scheduleConfig = null,
) {
	const activeRatesMap = ratesMap || (await getAllForm2Rates());
	const dailyList = [];

	for (const record of records) {
		const daily = await calculateForm2DailySummary(
			record,
			rateStatus,
			activeRatesMap,
			scheduleConfig,
		);
		dailyList.push({
			date: record.date,
			status: record.status,
			schedule: daily.schedule,
			vegetables: daily.vegetables,
			potato: daily.potato,
			egg: daily.egg,
			chatu: daily.chatu,
			total: daily.total,
		});
	}

	return dailyList;
}

module.exports = {
	calculateTotalPeople,
	calculateHeadcountGroups,
	calculateRiceUsage,
	calculateDalUsage,
	calculateOilUsage,
	calculateSaltUsage,
	calculateForm1Usage,
	calculateMonthlyRiceUsage,
	calculateMonthlyDalUsage,
	calculateMonthlyOilUsage,
	calculateMonthlySaltUsage,
	calculateMonthlyRiceRemaining,
	calculateMonthlyDalRemaining,
	calculateMonthlyOilRemaining,
	calculateMonthlySaltRemaining,
	calculateForm1MonthlySummary,
	calculateForm1DailyLedger,
	getScheduleGroup,
	loadMonthSchedule,
	resolveScheduleGroup,
	getAllForm2Rates,
	getForm2RateFromMap,
	getForm2Rate,
	calculateForm2Commodity,
	calculateForm2DailySummary,
	calculateForm2DailyLedger,
	calculateMonthlyForm2Summary,
};
