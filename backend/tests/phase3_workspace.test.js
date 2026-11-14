const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const app = require("../src/app");
const pool = require("../db");
const jwt = require("../src/utils/jwt");
const { getDaysInMonth, createInitialDailyRecords, formatDate } = require("../../frontend/src/utils/calendar");

let server;
let baseUrl;
let testUser;
let testToken;

test.before(async () => {
	await new Promise((resolve) => {
		server = app.listen(0, () => {
			const port = server.address().port;
			baseUrl = `http://127.0.0.1:${port}`;
			resolve();
		});
	});

	// Create test user for logged-in save & reload testing
	const email = `phase3_user_${Date.now()}@test.local`;
	const res = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ($1, $2, 'dummy_hash', true)
		 RETURNING id, name, email`,
		["Phase 3 Worker", email],
	);
	testUser = res.rows[0];
	testToken = jwt.generateToken(testUser);
});

test.after(async () => {
	if (testUser) {
		await pool.query("DELETE FROM daily_records WHERE month_id IN (SELECT id FROM months WHERE user_id = $1)", [testUser.id]);
		await pool.query("DELETE FROM months WHERE user_id = $1", [testUser.id]);
		await pool.query("DELETE FROM users WHERE id = $1", [testUser.id]);
	}
	await pool.end();
	await new Promise((resolve) => server.close(resolve));
});

test("Phase 3 - 1. Calendar date generation: February leap years, 30-day and 31-day months", () => {
	// Leap year February (2024) -> 29 days
	const febLeapDays = getDaysInMonth(2024, 2);
	assert.strictEqual(febLeapDays, 29, "February 2024 must have 29 days");
	const febLeapRecords = createInitialDailyRecords(2024, 2);
	assert.strictEqual(febLeapRecords.length, 29);
	assert.strictEqual(febLeapRecords[28].date, "2024-02-29");

	// Non-leap February (2026) -> 28 days
	const febNonLeapDays = getDaysInMonth(2026, 2);
	assert.strictEqual(febNonLeapDays, 28, "February 2026 must have 28 days");
	const febNonLeapRecords = createInitialDailyRecords(2026, 2);
	assert.strictEqual(febNonLeapRecords.length, 28);
	assert.strictEqual(febNonLeapRecords[27].date, "2026-02-28");

	// 30-day month (April 2026) -> 30 days
	const aprDays = getDaysInMonth(2026, 4);
	assert.strictEqual(aprDays, 30, "April must have 30 days");
	const aprRecords = createInitialDailyRecords(2026, 4);
	assert.strictEqual(aprRecords.length, 30);
	assert.strictEqual(aprRecords[29].date, "2026-04-30");

	// 31-day month (October 2026) -> 31 days
	const octDays = getDaysInMonth(2026, 10);
	assert.strictEqual(octDays, 31, "October must have 31 days");
	const octRecords = createInitialDailyRecords(2026, 10);
	assert.strictEqual(octRecords.length, 31);
	assert.strictEqual(octRecords[30].date, "2026-10-31");
});

test("Phase 3 - 2. Sunday holiday defaults and manual override to WORKING (Group 2)", async () => {
	const octRecords = createInitialDailyRecords(2026, 10);

	// In October 2026: 4, 11, 18, 25 are Sundays
	const sundayIndices = [3, 10, 17, 24]; // 0-based for day 4, 11, 18, 25
	for (const idx of sundayIndices) {
		assert.strictEqual(octRecords[idx].isSunday, true);
		assert.strictEqual(octRecords[idx].status, "HOLIDAY", `Sunday on date ${octRecords[idx].date} must default to HOLIDAY`);
	}

	// Override Sunday 2026-10-04 to WORKING with headcounts
	const workingSundayRecord = {
		date: "2026-10-04",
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

	const res = await fetch(`${baseUrl}/api/billing/guest-summary`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			month: 10,
			year: 2026,
			rate_status: "CURRENT",
			opening_stock: { rice: 10, dal: 10, oil: 100, salt: 1 },
			daily_records: [workingSundayRecord],
		}),
	});

	assert.strictEqual(res.status, 200);
	const data = await res.json();
	// Working Sunday must calculate Group 2 commodities:
	// Dal: 20 beneficiaries * 0.03 kg = 0.60 kg
	assert.strictEqual(data.form1.dal.used, 0.6);
	// Vegetables (Group 2): 4 mothers * 0.23 + 16 children * 0.41 = 0.92 + 6.56 = 7.48
	assert.strictEqual(data.form2.vegetables, 7.48);
	// Potato (Group 2): 4 * 1.40 + 16 * 1.68 = 5.6 + 26.88 = 32.48
	assert.strictEqual(data.form2.potato, 32.48);
	// Egg (Group 2): 4 * 8.50 + 16 * 4.25 = 34 + 68 = 102
	assert.strictEqual(data.form2.egg, 102);
	// Chatu must be 0 (Chatu is strictly Group 1)
	assert.strictEqual(data.form2.chatu, 0);
	// Dal is NOT in Form 2
	assert.strictEqual(data.form2.dal, undefined);
});

test("Phase 3 - 3. All six headcount fields and commodity consumption", async () => {
	// Thursday, Group 2
	const testDay = {
		date: "2026-10-01",
		status: "WORKING",
		pregnant_mothers: 3,   // 3 preg
		lactating_mothers: 2,  // 2 lact -> 5 mothers
		boys_6m_3y: 5,
		girls_6m_3y: 4,
		boys_3y_6y: 6,
		girls_3y_6y: 5,        // 20 children
		rice_received: 0,
		dal_received: 0,
		oil_received: 0,
		salt_received: 0,
	};

	const res = await fetch(`${baseUrl}/api/billing/guest-summary`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			month: 10,
			year: 2026,
			rate_status: "CURRENT",
			opening_stock: { rice: 50, dal: 20, oil: 500, salt: 5 },
			daily_records: [testDay],
		}),
	});

	assert.strictEqual(res.status, 200);
	const data = await res.json();

	// Rice: 5 mothers * 0.110 kg = 0.55 kg; 20 children * 0.050 kg = 1.00 kg. Total Rice = 1.55 kg
	assert.strictEqual(data.form1.rice.used, 1.55);
	assert.strictEqual(data.form1.rice.remaining, 50 - 1.55);

	// Dal (Group 2): 25 beneficiaries * 0.030 kg = 0.75 kg
	assert.strictEqual(data.form1.dal.used, 0.75);
	assert.strictEqual(data.form1.dal.remaining, 20 - 0.75);

	// Oil: 25 beneficiaries * 2 g = 50 g
	assert.strictEqual(data.form1.oil.used, 50);
	assert.strictEqual(data.form1.oil.remaining, 500 - 50);

	// Salt: 25 beneficiaries * 0.002 kg = 0.05 kg
	assert.strictEqual(data.form1.salt.used, 0.05);
	assert.strictEqual(data.form1.salt.remaining, 5 - 0.05);
});

test("Phase 3 - 4. Opening stock + received stock and negative stock warning", async () => {
	const testDay = {
		date: "2026-10-01",
		status: "WORKING",
		pregnant_mothers: 4,
		lactating_mothers: 4,
		boys_6m_3y: 10,
		girls_6m_3y: 10,
		boys_3y_6y: 10,
		girls_3y_6y: 10,
		rice_received: 5.0,  // Received 5 kg rice
		dal_received: 2.0,
		oil_received: 50,
		salt_received: 0.5,
	};

	// 8 mothers * 0.11 + 40 children * 0.05 = 0.88 + 2.0 = 2.88 kg rice consumed.
	// Opening rice = 1.0, received = 5.0 -> available = 6.0 -> remaining = 3.12 (Positive, no warning)
	const resPos = await fetch(`${baseUrl}/api/billing/guest-summary`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			month: 10,
			year: 2026,
			opening_stock: { rice: 1.0, dal: 10, oil: 500, salt: 5 },
			daily_records: [testDay],
		}),
	});
	const dataPos = await resPos.json();
	assert.strictEqual(dataPos.hasStockWarnings, false);
	assert.strictEqual(dataPos.form1.rice.used, 2.88);
	assert.strictEqual(dataPos.form1.rice.remaining, 3.12);

	// Negative stock scenario: opening = 0, received = 0 -> consumed = 2.88 -> remaining = -2.88
	const testDayZeroRec = { ...testDay, rice_received: 0 };
	const resNeg = await fetch(`${baseUrl}/api/billing/guest-summary`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			month: 10,
			year: 2026,
			opening_stock: { rice: 0, dal: 10, oil: 500, salt: 5 },
			daily_records: [testDayZeroRec],
		}),
	});
	const dataNeg = await resNeg.json();
	assert.strictEqual(dataNeg.hasStockWarnings, true);
	assert.ok(dataNeg.stockWarnings.some((w) => w.commodity === "rice" && w.remaining < 0));
});

test("Phase 3 - 5. Rate status: CURRENT vs PREVIOUS rates comparison", async () => {
	const dayRecord = {
		date: "2026-10-01",
		status: "WORKING",
		pregnant_mothers: 2,
		lactating_mothers: 2,
		boys_6m_3y: 7,
		girls_6m_3y: 4,
		boys_3y_6y: 2,
		girls_3y_6y: 3,
	};

	// 5.1 CURRENT rates
	const resCur = await fetch(`${baseUrl}/api/billing/guest-summary`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			month: 10,
			year: 2026,
			rate_status: "CURRENT",
			opening_stock: { rice: 10, dal: 10, oil: 100, salt: 1 },
			daily_records: [dayRecord],
		}),
	});
	const dataCur = await resCur.json();
	assert.strictEqual(dataCur.rateStatus, "CURRENT");
	assert.strictEqual(dataCur.form2.vegetables, 7.48);
	assert.strictEqual(dataCur.form2.egg, 102);

	// 5.2 PREVIOUS rates
	const resPrev = await fetch(`${baseUrl}/api/billing/guest-summary`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			month: 10,
			year: 2026,
			rate_status: "PREVIOUS",
			opening_stock: { rice: 10, dal: 10, oil: 100, salt: 1 },
			daily_records: [dayRecord],
		}),
	});
	const dataPrev = await resPrev.json();
	assert.strictEqual(dataPrev.rateStatus, "PREVIOUS");
	assert.strictEqual(dataPrev.form2.vegetables, 2.68);
	assert.strictEqual(dataPrev.form2.egg, 78);
});

test("Phase 3 - 6. Guest calculation statelessness: zero database inserts", async () => {
	const initialMonthsCount = await pool.query("SELECT COUNT(*) FROM months");
	const initialDailyCount = await pool.query("SELECT COUNT(*) FROM daily_records");

	const guestPayload = {
		month: 11,
		year: 2026,
		opening_stock: { rice: 40, dal: 15, oil: 300, salt: 3 },
		daily_records: createInitialDailyRecords(2026, 11),
	};

	const res = await fetch(`${baseUrl}/api/billing/guest-summary`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(guestPayload),
	});

	assert.strictEqual(res.status, 200);
	const data = await res.json();
	assert.strictEqual(data.status, "ok");
	assert.strictEqual(data.dailyRecordCount, 30);

	const finalMonthsCount = await pool.query("SELECT COUNT(*) FROM months");
	const finalDailyCount = await pool.query("SELECT COUNT(*) FROM daily_records");

	assert.strictEqual(Number(finalMonthsCount.rows[0].count), Number(initialMonthsCount.rows[0].count));
	assert.strictEqual(Number(finalDailyCount.rows[0].count), Number(initialDailyCount.rows[0].count));
});

test("Phase 3 - 7. Logged-in full save, reload, and edit workflow", async () => {
	// 7.1 Create month header
	const createMonthRes = await fetch(`${baseUrl}/api/months`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${testToken}`,
		},
		body: JSON.stringify({
			month: 8,
			year: 2026,
			opening_rice: 45.5,
			opening_dal: 18.2,
			opening_oil: 400,
			opening_salt: 4.5,
		}),
	});

	assert.strictEqual(createMonthRes.status, 201);
	const createData = await createMonthRes.json();
	const monthId = createData.month.id;
	assert.ok(monthId > 0);

	// 7.2 Save complete 31 daily records via batch API
	const augustRecords = createInitialDailyRecords(2026, 8);
	// Add some headcounts to day 1 (Saturday)
	augustRecords[0].pregnant_mothers = 2;
	augustRecords[0].lactating_mothers = 2;
	augustRecords[0].boys_6m_3y = 7;
	augustRecords[0].girls_6m_3y = 4;
	augustRecords[0].boys_3y_6y = 2;
	augustRecords[0].girls_3y_6y = 3;

	const batchRes = await fetch(`${baseUrl}/api/months/${monthId}/daily-records/batch`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${testToken}`,
		},
		body: JSON.stringify({ daily_records: augustRecords }),
	});

	assert.strictEqual(batchRes.status, 200);
	const batchData = await batchRes.json();
	assert.strictEqual(batchData.status, "ok");
	assert.strictEqual(batchData.savedCount, 31);

	// 7.3 Reload month and verify data persistence
	const reloadRes = await fetch(`${baseUrl}/api/months/${monthId}`, {
		headers: { Authorization: `Bearer ${testToken}` },
	});
	assert.strictEqual(reloadRes.status, 200);
	const reloadData = await reloadRes.json();
	assert.strictEqual(reloadData.month.month, 8);
	assert.strictEqual(reloadData.month.year, 2026);
	assert.strictEqual(Number(reloadData.month.opening_rice), 45.5);
	assert.strictEqual(reloadData.month.daily_records.length, 31);
	assert.strictEqual(reloadData.month.daily_records[0].pregnant_mothers, 2);

	// 7.4 Edit month opening stock and records
	const editStockRes = await fetch(`${baseUrl}/api/months/${monthId}`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${testToken}`,
		},
		body: JSON.stringify({
			opening_rice: 55.0,
			opening_dal: 20.0,
			opening_oil: 450,
			opening_salt: 5.0,
		}),
	});
	assert.strictEqual(editStockRes.status, 200);

	// 7.5 Verify live summary from database matches
	const summaryRes = await fetch(`${baseUrl}/api/months/${monthId}/summary`, {
		headers: { Authorization: `Bearer ${testToken}` },
	});
	assert.strictEqual(summaryRes.status, 200);
	const summaryData = await summaryRes.json();
	assert.strictEqual(summaryData.status, "ok");
	assert.strictEqual(summaryData.month.month, 8);
	assert.strictEqual(summaryData.form1.rice.remaining, 55.0 - summaryData.form1.rice.used);
	assert.ok(summaryData.form1.rice.used > 0);
	assert.ok(summaryData.form2.total > 0);
	assert.strictEqual(summaryData.form2.dal, undefined); // Dal is NOT in Form 2
});
