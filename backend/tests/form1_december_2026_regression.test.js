"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
	calculateTotalPeople,
	calculateHeadcountGroups,
	calculateRiceUsage,
	calculateDalUsage,
	calculateOilUsage,
	calculateSaltUsage,
	calculateForm1MonthlySummary,
	calculateForm1DailyLedger,
} = require("../src/services/billing.service");

const OPENING_STOCK = {
	rice: 100,
	dal: 100,
	oil: 1000,
	salt: 10,
};

const ATTENDANCE = {
	pregnant_mothers: 2,
	lactating_mothers: 2,
	boys_6m_3y: 7,
	girls_6m_3y: 4,
	boys_3y_6y: 2,
	girls_3y_6y: 3,
};

function buildDecember2026Records() {
	const records = [];
	const holidays = new Set(["2026-12-06", "2026-12-13", "2026-12-20", "2026-12-25", "2026-12-27"]);

	for (let day = 1; day <= 31; day++) {
		const date = `2026-12-${String(day).padStart(2, "0")}`;
		const isHoliday = holidays.has(date);

		let rice_received = 0;
		let dal_received = 0;
		let oil_received = 0;
		let salt_received = 0;

		if (day === 1) {
			rice_received = 200;
			dal_received = 200;
			oil_received = 2000;
			salt_received = 20;
		} else if (day === 2) {
			rice_received = -100;
			dal_received = -100;
			oil_received = -1000;
			salt_received = -10;
		}

		records.push({
			date,
			status: isHoliday ? "HOLIDAY" : "WORKING",
			...(isHoliday
				? {
						pregnant_mothers: 0,
						lactating_mothers: 0,
						boys_6m_3y: 0,
						girls_6m_3y: 0,
						boys_3y_6y: 0,
						girls_3y_6y: 0,
					}
				: ATTENDANCE),
			rice_received,
			dal_received,
			oil_received,
			salt_received,
		});
	}
	return records;
}

test("DEC2026-1: All six attendance fields are summed exactly once (4 mothers + 16 children = 20)", () => {
	const groups = calculateHeadcountGroups(ATTENDANCE);
	assert.equal(groups.mothers, 4);
	assert.equal(groups.children, 16);
	assert.equal(groups.total, 20);
	assert.equal(calculateTotalPeople(ATTENDANCE), 20);
});

test("DEC2026-2: Daily Form 1 norms for Group 1, Group 2, Sunday holiday, Christmas, and working Sunday", () => {
	// Group 1 (Wed Dec 2)
	const g1 = { date: "2026-12-02", status: "WORKING", ...ATTENDANCE };
	assert.equal(Number(calculateRiceUsage(g1).toFixed(3)), 1.24);
	assert.equal(calculateDalUsage(g1), 0);
	assert.equal(calculateOilUsage(g1), 40);
	assert.equal(Number(calculateSaltUsage(g1).toFixed(3)), 0.04);

	// Group 2 (Tue Dec 1)
	const g2 = { date: "2026-12-01", status: "WORKING", ...ATTENDANCE };
	assert.equal(Number(calculateRiceUsage(g2).toFixed(3)), 1.5);
	assert.equal(Number(calculateDalUsage(g2).toFixed(3)), 0.6);
	assert.equal(calculateOilUsage(g2), 40);
	assert.equal(Number(calculateSaltUsage(g2).toFixed(3)), 0.04);

	// Sunday holiday (Dec 6) and Christmas holiday (Dec 25)
	for (const date of ["2026-12-06", "2026-12-25"]) {
		const hol = { date, status: "HOLIDAY", ...ATTENDANCE };
		assert.equal(calculateRiceUsage(hol), 0);
		assert.equal(calculateDalUsage(hol), 0);
		assert.equal(calculateOilUsage(hol), 0);
		assert.equal(calculateSaltUsage(hol), 0);
	}

	// Working Sunday (Dec 6 marked WORKING) follows Group 2 rules
	const workingSun = { date: "2026-12-06", status: "WORKING", ...ATTENDANCE };
	assert.equal(Number(calculateRiceUsage(workingSun).toFixed(3)), 1.5);
	assert.equal(Number(calculateDalUsage(workingSun).toFixed(3)), 0.6);
	assert.equal(calculateOilUsage(workingSun), 40);
	assert.equal(Number(calculateSaltUsage(workingSun).toFixed(3)), 0.04);
});

test("DEC2026-3: December 2026 monthly consumption and closing stock match exact specification without floating-point drift", () => {
	const records = buildDecember2026Records();
	const summary = calculateForm1MonthlySummary(OPENING_STOCK, records);

	assert.strictEqual(summary.rice.used, 35.88);
	assert.strictEqual(summary.rice.remaining, 164.12);

	assert.strictEqual(summary.dal.used, 8.4);
	assert.strictEqual(summary.dal.remaining, 191.6);

	assert.strictEqual(summary.oil.used, 1040);
	assert.strictEqual(summary.oil.remaining, 960);

	assert.strictEqual(summary.salt.used, 1.04);
	assert.strictEqual(summary.salt.remaining, 18.96);
});

test("DEC2026-4: First-week daily closing balances and final day balance match ledger identically", () => {
	const records = buildDecember2026Records();
	const ledger = calculateForm1DailyLedger(OPENING_STOCK, records);
	const byDate = new Map(ledger.map((row) => [row.date, row]));

	const expectedFirstWeek = [
		{ date: "2026-12-01", rice: 298.5, dal: 299.4, oil: 2960, salt: 29.96 },
		{ date: "2026-12-02", rice: 197.26, dal: 199.4, oil: 1920, salt: 19.92 },
		{ date: "2026-12-03", rice: 195.76, dal: 198.8, oil: 1880, salt: 19.88 },
		{ date: "2026-12-04", rice: 194.52, dal: 198.8, oil: 1840, salt: 19.84 },
		{ date: "2026-12-05", rice: 193.02, dal: 198.2, oil: 1800, salt: 19.8 },
		{ date: "2026-12-06", rice: 193.02, dal: 198.2, oil: 1800, salt: 19.8 },
		{ date: "2026-12-07", rice: 191.78, dal: 198.2, oil: 1760, salt: 19.76 },
	];

	for (const exp of expectedFirstWeek) {
		const row = byDate.get(exp.date);
		assert.ok(row, `Missing ledger row for ${exp.date}`);
		assert.strictEqual(row.riceBalance, exp.rice, `${exp.date} riceBalance`);
		assert.strictEqual(row.dalBalance, exp.dal, `${exp.date} dalBalance`);
		assert.strictEqual(row.oilBalance, exp.oil, `${exp.date} oilBalance`);
		assert.strictEqual(row.saltBalance, exp.salt, `${exp.date} saltBalance`);
	}

	// Final ledger closing balance matches monthly summary exactly
	const last = ledger.at(-1);
	const summary = calculateForm1MonthlySummary(OPENING_STOCK, records);
	assert.strictEqual(last.riceBalance, summary.rice.remaining);
	assert.strictEqual(last.dalBalance, summary.dal.remaining);
	assert.strictEqual(last.oilBalance, summary.oil.remaining);
	assert.strictEqual(last.saltBalance, summary.salt.remaining);
});

test("DEC2026-5: calculateRiceUsage respects custom scheduleConfig weekday mapping", () => {
	// Monday mapped to GROUP_2 in custom schedule
	const customSchedule = {
		weekdayMap: new Map([[1, "GROUP_2"]]),
		form1Norms: {
			rice_mother: 0.11,
			rice_child: 0.05,
			rice_g2_mother: 0.075,
			rice_g2_child: 0.075,
			dal_group2_person: 0.03,
			oil_person_ml: 2,
			salt_person: 0.002,
		},
	};
	const mon = { date: "2026-12-07", status: "WORKING", ...ATTENDANCE };
	assert.strictEqual(Number(calculateRiceUsage(mon, customSchedule).toFixed(3)), 1.5);
	assert.strictEqual(Number(calculateDalUsage(mon, customSchedule).toFixed(3)), 0.6);
});

test("DEC2026-6: Negative closing stock is never silently clamped to zero", () => {
	const summary = calculateForm1MonthlySummary(
		{ rice: 0, dal: 0, oil: 0, salt: 0 },
		[{ date: "2026-12-01", status: "WORKING", ...ATTENDANCE, rice_received: 0, dal_received: 0, oil_received: 0, salt_received: 0 }],
	);
	assert.strictEqual(summary.rice.remaining, -1.5);
	assert.strictEqual(summary.dal.remaining, -0.6);
	assert.strictEqual(summary.oil.remaining, -40);
	assert.strictEqual(summary.salt.remaining, -0.04);
});
