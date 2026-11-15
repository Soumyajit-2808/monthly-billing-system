const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const app = require("../src/app");
const pool = require("../db");
const jwt = require("../src/utils/jwt");
const billingService = require("../src/services/billing.service");

let server;
let baseUrl;
let testUserA;
let tokenA;
let testUserB;
let tokenB;

test.before(async () => {
	// Start server on an ephemeral port
	await new Promise((resolve) => {
		server = app.listen(0, () => {
			const port = server.address().port;
			baseUrl = `http://127.0.0.1:${port}`;
			resolve();
		});
	});

	// Create two isolated test users for testing ownership protection
	const emailA = `test_user_a_${Date.now()}@test.local`;
	const emailB = `test_user_b_${Date.now()}@test.local`;

	const resA = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ($1, $2, 'dummy_hash', true)
		 RETURNING id, name, email`,
		["Test User A", emailA],
	);
	testUserA = resA.rows[0];
	tokenA = jwt.generateToken(testUserA);

	const resB = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ($1, $2, 'dummy_hash', true)
		 RETURNING id, name, email`,
		["Test User B", emailB],
	);
	testUserB = resB.rows[0];
	tokenB = jwt.generateToken(testUserB);
});

test.after(async () => {
	if (testUserA && testUserB) {
		// Clean up test users and their cascade data
		await pool.query("DELETE FROM users WHERE id IN ($1, $2)", [
			testUserA.id,
			testUserB.id,
		]);
	}
	await pool.end();
	await new Promise((resolve) => server.close(resolve));
});

test("1. Rate query optimization & in-memory evaluation", async () => {
	const startTime = Date.now();
	const ratesMap = await billingService.getAllForm2Rates();
	const loadDuration = Date.now() - startTime;

	assert.ok(ratesMap instanceof Map, "Rates map must be an instance of Map");
	assert.strictEqual(ratesMap.size, 12, "Must contain all 12 Form 2 rate entries");

	// Verify key rates
	const vegGroup2Current = ratesMap.get("VEGETABLE_CURRENT_GROUP_2");
	assert.ok(vegGroup2Current, "VEGETABLE_CURRENT_GROUP_2 must exist");
	assert.strictEqual(Number(vegGroup2Current.mother_rate), 0.23);
	assert.strictEqual(Number(vegGroup2Current.child_rate), 0.41);

	const eggGroup1Current = ratesMap.get("EGG_CURRENT_GROUP_1");
	assert.ok(eggGroup1Current, "EGG_CURRENT_GROUP_1 must exist");
	assert.strictEqual(Number(eggGroup1Current.mother_rate), 8.5);
	assert.strictEqual(Number(eggGroup1Current.child_rate), 8.5);

	// Test 31 days calculation in-memory speed
	const mockRecord = {
		date: "2026-10-01",
		status: "WORKING",
		pregnant_mothers: 2,
		lactating_mothers: 2,
		boys_6m_3y: 7,
		girls_6m_3y: 4,
		boys_3y_6y: 2,
		girls_3y_6y: 3,
	};
	const records = Array(31).fill(mockRecord);

	const calcStart = performance.now();
	const summary = await billingService.calculateMonthlyForm2Summary(
		records,
		"CURRENT",
		ratesMap,
	);
	const calcDuration = performance.now() - calcStart;

	assert.ok(calcDuration < 200, `Calculation must be fast in-memory, took ${calcDuration}ms`);
	assert.ok(summary.total > 0, "Summary total must be greater than zero");
});

test("2. User Profile CRUD endpoints", async () => {
	// 2.1 Fetch initially empty profile for User A
	const getRes = await fetch(`${baseUrl}/api/users/profile`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(getRes.status, 200);
	const getData = await getRes.json();
	assert.strictEqual(getData.status, "ok");
	assert.strictEqual(getData.profile.user_id, testUserA.id);

	// 2.2 Update profile
	const profilePayload = {
		centre_name: "Miradanga Centre",
		centre_no: "236",
		awc_code: "19338040813",
		worker_name: "Sumitra Dutta",
		project_name: "Balagarh ICDS Project",
		gram_panchayat: "Guptipara No. 1 Panchayat",
		block: "Balagarh",
		district: "Hooghly",
		bank_account_number: "20248660625",
		bank_name: "State Bank of India",
		branch_name: "Jirat",
		ifsc_code: "SBIN0014090",
	};

	const putRes = await fetch(`${baseUrl}/api/users/profile`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${tokenA}`,
		},
		body: JSON.stringify(profilePayload),
	});
	assert.strictEqual(putRes.status, 200);
	const putData = await putRes.json();
	assert.strictEqual(putData.status, "ok");
	assert.strictEqual(putData.profile.centre_no, "236");
	assert.strictEqual(putData.profile.bank_account_number, "•••• •••• 0625");
	assert.strictEqual(putData.profile.bank_account_full, undefined, "bank_account_full must never be exposed in PUT profile");

	// 2.3 Verify persistence and masking on subsequent GET
	const getRes2 = await fetch(`${baseUrl}/api/users/profile`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	const getData2 = await getRes2.json();
	assert.strictEqual(getData2.profile.centre_no, "236");
	assert.strictEqual(getData2.profile.worker_name, "Sumitra Dutta");
	assert.strictEqual(getData2.profile.bank_account_number, "•••• •••• 0625");
	assert.strictEqual(getData2.profile.bank_account_full, undefined, "bank_account_full must never be exposed in GET profile");

	// 2.4 Verify dedicated bank-account endpoint returns decrypted value
	const bankRes = await fetch(`${baseUrl}/api/users/profile/bank-account`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(bankRes.status, 200);
	const bankData = await bankRes.json();
	assert.strictEqual(bankData.bank_account_number, "20248660625");
});

test("3. Month Creation, History, and CRUD", async () => {
	// 3.1 Create Month for User A (October 2026)
	const createRes = await fetch(`${baseUrl}/api/months`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${tokenA}`,
		},
		body: JSON.stringify({
			month: 10,
			year: 2026,
			opening_rice: 32.125,
			opening_dal: 40.77,
			opening_oil: 1538,
			opening_salt: 2.388,
		}),
	});
	assert.strictEqual(createRes.status, 201);
	const createData = await createRes.json();
	const monthIdA = createData.month.id;
	assert.ok(monthIdA, "Created month must have an ID");

	// 3.2 Duplicate creation rejection
	const dupRes = await fetch(`${baseUrl}/api/months`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${tokenA}`,
		},
		body: JSON.stringify({
			month: 10,
			year: 2026,
			opening_rice: 30,
			opening_dal: 40,
			opening_oil: 1500,
			opening_salt: 2,
		}),
	});
	assert.strictEqual(dupRes.status, 409);

	// 3.3 List months for User A
	const listResA = await fetch(`${baseUrl}/api/months`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(listResA.status, 200);
	const listDataA = await listResA.json();
	assert.strictEqual(listDataA.count, 1);
	assert.strictEqual(listDataA.months[0].id, monthIdA);

	// 3.4 List months for User B (must be empty, verifying isolation)
	const listResB = await fetch(`${baseUrl}/api/months`, {
		headers: { Authorization: `Bearer ${tokenB}` },
	});
	assert.strictEqual(listResB.status, 200);
	const listDataB = await listResB.json();
	assert.strictEqual(listDataB.count, 0, "User B must see zero months");

	// 3.5 Update opening stock for User A
	const updateRes = await fetch(`${baseUrl}/api/months/${monthIdA}`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${tokenA}`,
		},
		body: JSON.stringify({
			opening_rice: 35.0,
		}),
	});
	assert.strictEqual(updateRes.status, 200);
	const updateData = await updateRes.json();
	assert.strictEqual(Number(updateData.month.opening_rice), 35.0);
	assert.strictEqual(Number(updateData.month.opening_dal), 40.77);

	// 3.6 User B attempts to update User A's month -> 404 Forbidden/Not Found
	const crossUpdateRes = await fetch(`${baseUrl}/api/months/${monthIdA}`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${tokenB}`,
		},
		body: JSON.stringify({
			opening_rice: 99.0,
		}),
	});
	assert.strictEqual(crossUpdateRes.status, 404);
});

test("4. Batch Daily Records creation and Rollback on invalid data", async () => {
	// Fetch User A's month
	const listRes = await fetch(`${baseUrl}/api/months`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	const listData = await listRes.json();
	const monthId = listData.months[0].id;

	// 4.1 Construct valid 31 days for October 2026
	const validRecords = [];
	for (let day = 1; day <= 31; day++) {
		const dateStr = `2026-10-${String(day).padStart(2, "0")}`;
		const isSunday = new Date(`${dateStr}T00:00:00`).getDay() === 0;
		validRecords.push({
			date: dateStr,
			status: isSunday ? "HOLIDAY" : "WORKING",
			pregnant_mothers: isSunday ? 0 : 2,
			lactating_mothers: isSunday ? 0 : 2,
			boys_6m_3y: isSunday ? 0 : 7,
			girls_6m_3y: isSunday ? 0 : 4,
			boys_3y_6y: isSunday ? 0 : 2,
			girls_3y_6y: isSunday ? 0 : 3,
			rice_received: day === 1 ? 50 : 0,
			dal_received: 0,
			oil_received: 0,
			salt_received: 0,
		});
	}

	// Save all 31 days via batch
	const batchRes = await fetch(
		`${baseUrl}/api/months/${monthId}/daily-records/batch`,
		{
			method: "PUT",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${tokenA}`,
			},
			body: JSON.stringify({ daily_records: validRecords }),
		},
	);
	assert.strictEqual(batchRes.status, 200);
	const batchData = await batchRes.json();
	assert.strictEqual(batchData.status, "ok");
	assert.strictEqual(batchData.savedCount, 31);

	// 4.2 Verify retrieval through GET /api/months/:monthId
	const getMonthRes = await fetch(`${baseUrl}/api/months/${monthId}`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(getMonthRes.status, 200);
	const getMonthData = await getMonthRes.json();
	assert.strictEqual(getMonthData.month.daily_records.length, 31);
	assert.strictEqual(getMonthData.month.daily_records[0].date, "2026-10-01");

	// 4.3 Test Upsert: Update Day 1 headcounts
	const updatedDay1 = [{ ...validRecords[0], pregnant_mothers: 5 }];
	const upsertRes = await fetch(
		`${baseUrl}/api/months/${monthId}/daily-records/batch`,
		{
			method: "PUT",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${tokenA}`,
			},
			body: JSON.stringify({ daily_records: updatedDay1 }),
		},
	);
	assert.strictEqual(upsertRes.status, 200);

	// Verify update took effect and total count remains 31
	const checkUpsert = await fetch(
		`${baseUrl}/api/months/${monthId}/daily-records`,
		{
			headers: { Authorization: `Bearer ${tokenA}` },
		},
	);
	const checkData = await checkUpsert.json();
	assert.strictEqual(checkData.count, 31);
	const day1 = checkData.dailyRecords.find((r) => r.date === "2026-10-01");
	assert.strictEqual(day1.pregnant_mothers, 5);

	// 4.4 Transaction Rollback test: Batch with 1 invalid record
	const invalidBatch = [
		{ ...validRecords[1], pregnant_mothers: 10 },
		{ ...validRecords[2], boys_6m_3y: -5 }, // Negative headcount -> Invalid!
	];
	const failRes = await fetch(
		`${baseUrl}/api/months/${monthId}/daily-records/batch`,
		{
			method: "PUT",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${tokenA}`,
			},
			body: JSON.stringify({ daily_records: invalidBatch }),
		},
	);
	assert.strictEqual(failRes.status, 400);

	// Verify rollback: validRecords[1] must NOT have been updated to 10
	const verifyRollback = await fetch(
		`${baseUrl}/api/months/${monthId}/daily-records`,
		{
			headers: { Authorization: `Bearer ${tokenA}` },
		},
	);
	const rollbackData = await verifyRollback.json();
	const day2 = rollbackData.dailyRecords.find((r) => r.date === "2026-10-02");
	assert.strictEqual(day2.pregnant_mothers, 2, "Must remain 2 due to transaction rollback");
});

test("5. User Ownership Protection on Daily Records & Monthly Summary", async () => {
	const listRes = await fetch(`${baseUrl}/api/months`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	const listData = await listRes.json();
	const monthIdA = listData.months[0].id;

	// User B tries to fetch daily records of User A's month -> 404
	const bFetchDaily = await fetch(
		`${baseUrl}/api/months/${monthIdA}/daily-records`,
		{
			headers: { Authorization: `Bearer ${tokenB}` },
		},
	);
	assert.strictEqual(bFetchDaily.status, 404);

	// User B tries to save batch to User A's month -> 404
	const bBatchDaily = await fetch(
		`${baseUrl}/api/months/${monthIdA}/daily-records/batch`,
		{
			method: "PUT",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${tokenB}`,
			},
			body: JSON.stringify({
				daily_records: [{ date: "2026-10-01", status: "WORKING" }],
			}),
		},
	);
	assert.strictEqual(bBatchDaily.status, 404);

	// User B tries to fetch summary of User A's month -> 404
	const bSummary = await fetch(
		`${baseUrl}/api/months/${monthIdA}/summary`,
		{
			headers: { Authorization: `Bearer ${tokenB}` },
		},
	);
	assert.strictEqual(bSummary.status, 404);
});

test("6. Stateless Guest Calculation API", async () => {
	const guestPayload = {
		month: 10,
		year: 2026,
		rate_status: "CURRENT",
		opening_stock: {
			rice: 32.125,
			dal: 40.77,
			oil: 1538,
			salt: 2.388,
		},
		daily_records: [
			{
				// Thursday, 2026-10-01 -> Group 2 (Veg, Potato, Egg, Dal)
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
			},
			{
				// Friday, 2026-10-02 -> Group 1 (Potato, Egg, Chatu)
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
			},
			{
				// Sunday, 2026-10-04 -> Holiday (No consumption)
				date: "2026-10-04",
				status: "HOLIDAY",
				pregnant_mothers: 0,
				lactating_mothers: 0,
				boys_6m_3y: 0,
				girls_6m_3y: 0,
				boys_3y_6y: 0,
				girls_3y_6y: 0,
				rice_received: 0,
				dal_received: 0,
				oil_received: 0,
				salt_received: 0,
			},
		],
	};

	const res = await fetch(`${baseUrl}/api/billing/guest-summary`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(guestPayload),
	});

	assert.strictEqual(res.status, 200);
	const data = await res.json();
	assert.strictEqual(data.status, "ok");
	assert.strictEqual(data.dailyRecordCount, 3);
	assert.strictEqual(data.rateStatus, "CURRENT");

	// Verify Form 1 math:
	// Day 1: 4 mothers, 16 children. Rice = 4*0.11 + 16*0.05 = 1.24 kg
	// Day 2: 4 mothers, 16 children. Rice = 1.24 kg
	// Day 3: Holiday -> 0
	// Total rice used = 2.48 kg
	assert.strictEqual(data.form1.rice.used, 2.48);
	assert.strictEqual(
		data.form1.rice.remaining,
		32.125 - 2.48,
	);

	// Dal used: Day 1 (Group 2) = 20 * 0.03 = 0.6 kg; Day 2 (Group 1) = 0; Day 3 = 0
	assert.strictEqual(data.form1.dal.used, 0.6);

	// Verify Form 2 math:
	// Day 1 (Thu, Group 2): Veg = 4*0.23 + 16*0.41 = 7.48. Potato = 4*1.40 + 16*1.68 = 32.48. Egg = 4*8.50 + 16*4.25 = 102. Chatu = 0. Daily = 141.96
	// Day 2 (Fri, Group 1): Potato = 4*0.84 + 16*0 = 3.36. Egg = 4*8.50 + 16*8.50 = 170. Chatu = 16*1.67 = 26.72. Daily = 200.08
	// Day 3: 0
	// Total Potato = 32.48 + 3.36 = 35.84
	// Total Egg = 102 + 170 = 272
	// Total Chatu = 26.72
	// Total Veg = 7.48
	// Grand Total = 141.96 + 200.08 = 342.04
	assert.strictEqual(data.form2.vegetables, 7.48);
	assert.strictEqual(data.form2.potato, 35.84);
	assert.strictEqual(data.form2.egg, 272);
	assert.strictEqual(data.form2.chatu, 26.72);
	assert.strictEqual(data.form2.total, 342.04);

	// Verify authoritative daily ledgers for printable views & PDF
	assert.ok(Array.isArray(data.form1Daily), "Must provide form1Daily ledger");
	assert.strictEqual(data.form1Daily.length, 3);
	assert.strictEqual(data.form1Daily[0].riceUsed, 1.24);
	assert.strictEqual(data.form1Daily[0].riceBalance, 30.885);
	assert.strictEqual(data.form1Daily[0].dalUsed, 0.6);
	assert.strictEqual(data.form1Daily[0].dalBalance, 40.17);

	assert.ok(Array.isArray(data.form2Daily), "Must provide form2Daily ledger");
	assert.strictEqual(data.form2Daily.length, 3);
	assert.strictEqual(data.form2Daily[0].schedule, "GROUP_2");
	assert.strictEqual(data.form2Daily[0].total, 141.96);
	assert.strictEqual(data.form2Daily[1].schedule, "GROUP_1");
	assert.strictEqual(data.form2Daily[1].total, 200.08);

	// Verify that guest calculation did NOT insert any records into DB
	const dbMonthsCount = await pool.query(
		"SELECT COUNT(*) FROM months WHERE user_id IS NULL",
	);
	assert.strictEqual(Number(dbMonthsCount.rows[0].count), 0);
});

test("7. Insufficient Stock Warning in Summary", async () => {
	const guestPayload = {
		month: 10,
		year: 2026,
		opening_stock: {
			rice: 1.0, // Insufficient opening rice
			dal: 10,
			oil: 100,
			salt: 1,
		},
		daily_records: [
			{
				date: "2026-10-01",
				status: "WORKING",
				pregnant_mothers: 4,
				lactating_mothers: 4,
				boys_6m_3y: 10,
				girls_6m_3y: 10,
				boys_3y_6y: 10,
				girls_3y_6y: 10,
				rice_received: 0,
				dal_received: 0,
				oil_received: 0,
				salt_received: 0,
			},
		],
	};

	const res = await fetch(`${baseUrl}/api/billing/guest-summary`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(guestPayload),
	});

	const data = await res.json();
	assert.strictEqual(data.hasStockWarnings, true);
	assert.ok(data.stockWarnings.some((w) => w.commodity === "rice"));
	assert.ok(data.form1.rice.remaining < 0);
});

test("8. Working Sunday follows Group 2", async () => {
	const guestPayload = {
		month: 10,
		year: 2026,
		opening_stock: { rice: 10, dal: 10, oil: 100, salt: 1 },
		daily_records: [
			{
				// Sunday 2026-10-04 marked WORKING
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
			},
		],
	};

	const res = await fetch(`${baseUrl}/api/billing/guest-summary`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(guestPayload),
	});

	const data = await res.json();
	// Must receive Dal usage (Group 2 commodity) = 20 * 0.03 = 0.6 kg
	assert.strictEqual(data.form1.dal.used, 0.6);
	// Must receive Vegetables (Group 2 commodity) = 7.48
	assert.strictEqual(data.form2.vegetables, 7.48);
	// Must NOT receive Chatu (Group 1 commodity only) = 0
	assert.strictEqual(data.form2.chatu, 0);
});

test("9. Previous Rates calculation support", async () => {
	const guestPayload = {
		month: 10,
		year: 2026,
		rate_status: "PREVIOUS",
		opening_stock: { rice: 10, dal: 10, oil: 100, salt: 1 },
		daily_records: [
			{
				// Thursday, Group 2
				date: "2026-10-01",
				status: "WORKING",
				pregnant_mothers: 2,
				lactating_mothers: 2,
				boys_6m_3y: 7,
				girls_6m_3y: 4,
				boys_3y_6y: 2,
				girls_3y_6y: 3,
			},
		],
	};

	const res = await fetch(`${baseUrl}/api/billing/guest-summary`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(guestPayload),
	});

	const data = await res.json();
	assert.strictEqual(data.rateStatus, "PREVIOUS");
	// Previous Veg rates: Mother=0.23, Child=0.11 -> 4*0.23 + 16*0.11 = 0.92 + 1.76 = 2.68
	assert.strictEqual(data.form2.vegetables, 2.68);
	// Previous Potato rates Group 2: Mother=1.40, Child=0.98 -> 4*1.40 + 16*0.98 = 5.6 + 15.68 = 21.28
	assert.strictEqual(data.form2.potato, 21.28);
	// Previous Egg rates Group 2: Mother=6.50, Child=3.25 -> 4*6.50 + 16*3.25 = 26 + 52 = 78
	assert.strictEqual(data.form2.egg, 78);
});

test("10. Holidays endpoint", async () => {
	const res = await fetch(`${baseUrl}/api/holidays?year=2026&month=10`);
	assert.strictEqual(res.status, 200);
	const data = await res.json();
	assert.strictEqual(data.status, "ok");
	assert.strictEqual(data.year, 2026);
	assert.strictEqual(data.month, 10);
	assert.strictEqual(typeof data.seeding_pending, "boolean");
	assert.ok(Array.isArray(data.holidays));
});

test("11. Month Deletion with Cascading Daily Records", async () => {
	const listRes = await fetch(`${baseUrl}/api/months`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	const listData = await listRes.json();
	const monthId = listData.months[0].id;

	// Verify month has daily records
	const checkDaily = await pool.query(
		"SELECT COUNT(*) FROM daily_records WHERE month_id = $1",
		[monthId],
	);
	assert.ok(Number(checkDaily.rows[0].count) > 0);

	// Delete Month
	const delRes = await fetch(`${baseUrl}/api/months/${monthId}`, {
		method: "DELETE",
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(delRes.status, 200);
	const delData = await delRes.json();
	assert.strictEqual(delData.status, "ok");

	// Verify daily records were deleted
	const checkDailyAfter = await pool.query(
		"SELECT COUNT(*) FROM daily_records WHERE month_id = $1",
		[monthId],
	);
	assert.strictEqual(Number(checkDailyAfter.rows[0].count), 0);

	// Verify month was deleted
	const checkMonthAfter = await pool.query(
		"SELECT COUNT(*) FROM months WHERE id = $1",
		[monthId],
	);
	assert.strictEqual(Number(checkMonthAfter.rows[0].count), 0);
});

test("12. Guest Summary Validation (Duplicate dates, malformed formats, impossible calendar dates, month mismatch, and full valid month)", async () => {
	const baseOpeningStock = { rice: 50, dal: 20, oil: 500, salt: 5 };

	// 12.1 Reject duplicate dates
	const duplicateDateRes = await fetch(`${baseUrl}/api/billing/guest-summary`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			month: 10,
			year: 2026,
			opening_stock: baseOpeningStock,
			daily_records: [
				{
					date: "2026-10-01",
					status: "WORKING",
					pregnant_mothers: 2,
					lactating_mothers: 2,
					boys_6m_3y: 5,
					girls_6m_3y: 5,
					boys_3y_6y: 5,
					girls_3y_6y: 5,
				},
				{
					date: "2026-10-01", // Duplicate
					status: "WORKING",
					pregnant_mothers: 2,
					lactating_mothers: 2,
					boys_6m_3y: 5,
					girls_6m_3y: 5,
					boys_3y_6y: 5,
					girls_3y_6y: 5,
				},
			],
		}),
	});
	assert.strictEqual(duplicateDateRes.status, 400);
	const dupData = await duplicateDateRes.json();
	assert.strictEqual(dupData.status, "error");
	assert.match(dupData.message, /duplicate date 2026-10-01/i);

	// 12.2 Reject malformed date strings
	const malformedDates = ["2026/10/01", "2026-10-1", "not-a-date", "2026-10-01T00:00:00Z"];
	for (const badDate of malformedDates) {
		const badFormatRes = await fetch(`${baseUrl}/api/billing/guest-summary`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				month: 10,
				year: 2026,
				opening_stock: baseOpeningStock,
				daily_records: [
					{
						date: badDate,
						status: "WORKING",
						pregnant_mothers: 2,
						lactating_mothers: 2,
						boys_6m_3y: 5,
						girls_6m_3y: 5,
						boys_3y_6y: 5,
						girls_3y_6y: 5,
					},
				],
			}),
		});
		assert.strictEqual(badFormatRes.status, 400);
		const badFormatData = await badFormatRes.json();
		assert.strictEqual(badFormatData.status, "error");
		assert.match(badFormatData.message, /invalid date format/i);
	}

	// 12.3 Reject impossible calendar dates (February 30, April 31, non-leap Feb 29)
	const impossibleDates = [
		{ month: 2, year: 2026, date: "2026-02-30" },
		{ month: 2, year: 2026, date: "2026-02-29" },
		{ month: 4, year: 2026, date: "2026-04-31" },
		{ month: 6, year: 2026, date: "2026-06-31" },
	];
	for (const { month, year, date } of impossibleDates) {
		const impossibleRes = await fetch(`${baseUrl}/api/billing/guest-summary`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				month,
				year,
				opening_stock: baseOpeningStock,
				daily_records: [
					{
						date,
						status: "WORKING",
						pregnant_mothers: 2,
						lactating_mothers: 2,
						boys_6m_3y: 5,
						girls_6m_3y: 5,
						boys_3y_6y: 5,
						girls_3y_6y: 5,
					},
				],
			}),
		});
		assert.strictEqual(impossibleRes.status, 400);
		const impossibleData = await impossibleRes.json();
		assert.strictEqual(impossibleData.status, "error");
		assert.match(impossibleData.message, /impossible calendar date/i);
	}

	// 12.4 Reject dates outside the selected month or year
	const outsideDates = [
		{ month: 10, year: 2026, date: "2026-11-01" },
		{ month: 10, year: 2026, date: "2025-10-01" },
	];
	for (const { month, year, date } of outsideDates) {
		const outsideRes = await fetch(`${baseUrl}/api/billing/guest-summary`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				month,
				year,
				opening_stock: baseOpeningStock,
				daily_records: [
					{
						date,
						status: "WORKING",
						pregnant_mothers: 2,
						lactating_mothers: 2,
						boys_6m_3y: 5,
						girls_6m_3y: 5,
						boys_3y_6y: 5,
						girls_3y_6y: 5,
					},
				],
			}),
		});
		assert.strictEqual(outsideRes.status, 400);
		const outsideData = await outsideRes.json();
		assert.strictEqual(outsideData.status, "error");
		assert.match(outsideData.message, /does not belong to month/i);
	}

	// 12.5 Accept valid complete monthly payload (October 2026: 31 days)
	const fullMonthRecords = [];
	for (let day = 1; day <= 31; day++) {
		const dayStr = String(day).padStart(2, "0");
		const dateStr = `2026-10-${dayStr}`;
		// Day of week: 2026-10-04, 11, 18, 25 are Sundays
		const isSunday = [4, 11, 18, 25].includes(day);
		fullMonthRecords.push({
			date: dateStr,
			status: isSunday ? "HOLIDAY" : "WORKING",
			pregnant_mothers: isSunday ? 0 : 2,
			lactating_mothers: isSunday ? 0 : 2,
			boys_6m_3y: isSunday ? 0 : 7,
			girls_6m_3y: isSunday ? 0 : 4,
			boys_3y_6y: isSunday ? 0 : 2,
			girls_3y_6y: isSunday ? 0 : 3,
			rice_received: 0,
			dal_received: 0,
			oil_received: 0,
			salt_received: 0,
		});
	}

	const validFullRes = await fetch(`${baseUrl}/api/billing/guest-summary`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			month: 10,
			year: 2026,
			opening_stock: { rice: 50, dal: 20, oil: 500, salt: 5 },
			daily_records: fullMonthRecords,
		}),
	});
	assert.strictEqual(validFullRes.status, 200);
	const validFullData = await validFullRes.json();
	assert.strictEqual(validFullData.status, "ok");
	assert.strictEqual(validFullData.dailyRecordCount, 31);
	assert.ok(validFullData.form1);
	assert.ok(validFullData.form2);
	assert.strictEqual(typeof validFullData.form1.rice.used, "number");
	assert.ok(validFullData.form1.rice.used > 0);
	assert.strictEqual(typeof validFullData.form2.total, "number");
	assert.ok(validFullData.form2.total > 0);

	// Verify statelessness - confirm zero DB records inserted
	const dbMonthsCount = await pool.query(
		"SELECT COUNT(*) FROM months WHERE user_id IS NULL",
	);
	assert.strictEqual(Number(dbMonthsCount.rows[0].count), 0);
	const dbDailyCount = await pool.query(
		"SELECT COUNT(*) FROM daily_records dr JOIN months m ON dr.month_id = m.id WHERE m.user_id IS NULL",
	);
	assert.strictEqual(Number(dbDailyCount.rows[0].count), 0);
});
