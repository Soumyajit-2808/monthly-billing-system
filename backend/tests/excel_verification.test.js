const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const billingService = require("../src/services/billing.service");

test("Excel Data Verification — October 2026 (Centre 236)", async () => {
	// From 236 veg 26 oct .xlsx and 236rice 26 oct .xlsx
	// Opening stock:
	const openingStock = {
		rice: 32.125,
		dal: 40.77,
		oil: 1538,
		salt: 2.388,
	};

	// October 2026:
	// Day 1 (Thursday, Group 2): 4 mothers (2 pregnant, 2 lactating), 16 children (7, 4, 2, 3)
	// Day 2 (Friday, Group 1): 4 mothers, 16 children
	// Day 3 (Saturday, Group 2): 4 mothers, 16 children
	// Day 4 (Sunday, Holiday): 0
	// Day 5 (Monday, Group 1): 4 mothers, 16 children
	// Day 6 (Tuesday, Group 2): 4 mothers, 16 children

	const recThu = {
		date: "2026-10-01",
		status: "WORKING",
		pregnant_mothers: 2,
		lactating_mothers: 2,
		boys_6m_3y: 7,
		girls_6m_3y: 4,
		boys_3y_6y: 2,
		girls_3y_6y: 3,
		rice_received: 0,
		dal_received: 0,
		oil_received: 0,
		salt_received: 0,
	};

	const recFri = {
		date: "2026-10-02",
		status: "WORKING",
		pregnant_mothers: 2,
		lactating_mothers: 2,
		boys_6m_3y: 7,
		girls_6m_3y: 4,
		boys_3y_6y: 2,
		girls_3y_6y: 3,
		rice_received: 0,
		dal_received: 0,
		oil_received: 0,
		salt_received: 0,
	};

	// Rates
	const defaultSchedule = await billingService.loadDefaultSchedule();
	const ratesMap = await billingService.getAllForm2Rates(defaultSchedule.scheduleId);

	// Day 1 (Thursday, Group 2):
	const thuSummary = await billingService.calculateForm2DailySummary(
		recThu,
		"CURRENT",
		ratesMap,
	);
	assert.strictEqual(thuSummary.schedule, "GROUP_2");
	// Excel Row 18: Veg = 7.48, Potato = 32.48, Egg = 102, Total = 141.96
	assert.strictEqual(thuSummary.vegetables, 7.48);
	assert.strictEqual(thuSummary.potato, 32.48);
	assert.strictEqual(thuSummary.egg, 102);
	assert.strictEqual(thuSummary.chatu, 0);
	assert.strictEqual(thuSummary.total, 141.96);

	// Day 2 (Friday, Group 1):
	const friSummary = await billingService.calculateForm2DailySummary(
		recFri,
		"CURRENT",
		ratesMap,
	);
	assert.strictEqual(friSummary.schedule, "GROUP_1");
	// Excel Row 3: Potato = 3.36, Egg = 170, Chatu = 26.72, Total = 200.08
	assert.strictEqual(friSummary.vegetables, 0);
	assert.strictEqual(friSummary.potato, 3.36);
	assert.strictEqual(friSummary.egg, 170);
	assert.strictEqual(friSummary.chatu, 26.72);
	assert.strictEqual(friSummary.total, 200.08);

	// Form 1 Consumption:
	// Rice: 4 mothers * 0.11 + 16 children * 0.05 = 0.44 + 0.80 = 1.24 kg
	assert.strictEqual(billingService.calculateRiceUsage(recFri), 1.24);

	// Dal: Group 2 day (Thursday): 20 * 0.03 = 0.60 kg
	assert.strictEqual(billingService.calculateDalUsage(recThu), 0.6);
	// Group 1 day (Friday): 0 kg
	assert.strictEqual(billingService.calculateDalUsage(recFri), 0);

	// Oil: 20 * 2 = 40 ml
	assert.strictEqual(billingService.calculateOilUsage(recFri), 40);

	// Salt: 20 * 0.002 = 0.04 kg
	assert.strictEqual(billingService.calculateSaltUsage(recFri), 0.04);
});
