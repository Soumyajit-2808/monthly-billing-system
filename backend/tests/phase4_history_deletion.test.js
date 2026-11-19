const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const app = require("../src/app");
const pool = require("../db");
const jwt = require("../src/utils/jwt");

let server;
let baseUrl;
let userA;
let tokenA;
let userB;
let tokenB;

test.before(async () => {
	await new Promise((resolve) => {
		server = app.listen(0, () => {
			const port = server.address().port;
			baseUrl = `http://127.0.0.1:${port}`;
			resolve();
		});
	});

	// Create User A
	const emailA = `history_user_a_${Date.now()}@test.local`;
	const resA = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ($1, $2, 'dummy_hash_a', true)
		 RETURNING id, name, email`,
		["History User A", emailA],
	);
	userA = resA.rows[0];
	tokenA = jwt.generateToken(userA);

	// Create User B (for cross-user isolation testing)
	const emailB = `history_user_b_${Date.now()}@test.local`;
	const resB = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ($1, $2, 'dummy_hash_b', true)
		 RETURNING id, name, email`,
		["History User B", emailB],
	);
	userB = resB.rows[0];
	tokenB = jwt.generateToken(userB);

	// Create user profile for User A to confirm profile safety
	await pool.query(
		`INSERT INTO user_profiles (user_id, centre_name, centre_no, worker_name)
		 VALUES ($1, 'Synthetic AWC Test', '999', 'Worker A')`,
		[userA.id],
	);
});

test.after(async () => {
	if (userA) {
		await pool.query("DELETE FROM daily_records WHERE month_id IN (SELECT id FROM months WHERE user_id = $1)", [userA.id]);
		await pool.query("DELETE FROM months WHERE user_id = $1", [userA.id]);
		await pool.query("DELETE FROM user_profiles WHERE user_id = $1", [userA.id]);
		await pool.query("DELETE FROM users WHERE id = $1", [userA.id]);
	}
	if (userB) {
		await pool.query("DELETE FROM daily_records WHERE month_id IN (SELECT id FROM months WHERE user_id = $1)", [userB.id]);
		await pool.query("DELETE FROM months WHERE user_id = $1", [userB.id]);
		await pool.query("DELETE FROM user_profiles WHERE user_id = $1", [userB.id]);
		await pool.query("DELETE FROM users WHERE id = $1", [userB.id]);
	}
	await pool.end();
	await new Promise((resolve) => server.close(resolve));
});

let monthSeptId;
let monthOctId;
let monthNovId;

test("Phase 4 - 1. Create multiple months with daily records for User A", async () => {
	// Create September 2026 (Month 9)
	const resSept = await fetch(`${baseUrl}/api/months`, {
		method: "POST",
		headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
		body: JSON.stringify({
			month: 9,
			year: 2026,
			opening_rice: 30,
			opening_dal: 10,
			opening_oil: 200,
			opening_salt: 2,
		}),
	});
	assert.strictEqual(resSept.status, 201);
	const dataSept = await resSept.json();
	monthSeptId = dataSept.month.id;

	// Create October 2026 (Month 10)
	const resOct = await fetch(`${baseUrl}/api/months`, {
		method: "POST",
		headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
		body: JSON.stringify({
			month: 10,
			year: 2026,
			opening_rice: 35,
			opening_dal: 12,
			opening_oil: 250,
			opening_salt: 2.5,
		}),
	});
	assert.strictEqual(resOct.status, 201);
	const dataOct = await resOct.json();
	monthOctId = dataOct.month.id;

	// Create November 2026 (Month 11)
	const resNov = await fetch(`${baseUrl}/api/months`, {
		method: "POST",
		headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
		body: JSON.stringify({
			month: 11,
			year: 2026,
			opening_rice: 40,
			opening_dal: 15,
			opening_oil: 300,
			opening_salt: 3,
		}),
	});
	assert.strictEqual(resNov.status, 201);
	const dataNov = await resNov.json();
	monthNovId = dataNov.month.id;

	// Batch insert daily records for Month 10 (October - 31 days)
	const octDailyRecords = [];
	for (let d = 1; d <= 31; d++) {
		const dayStr = String(d).padStart(2, "0");
		octDailyRecords.push({
			date: `2026-10-${dayStr}`,
			status: "WORKING",
			pregnant_mothers: 2,
			lactating_mothers: 2,
			boys_6m_3y: 5,
			girls_6m_3y: 5,
			boys_3y_6y: 3,
			girls_3y_6y: 3,
			rice_received: d === 1 ? 50 : 0,
			dal_received: 0,
			oil_received: 0,
			salt_received: 0,
		});
	}

	const batchRes = await fetch(`${baseUrl}/api/months/${monthOctId}/daily-records/batch`, {
		method: "PUT",
		headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
		body: JSON.stringify({ daily_records: octDailyRecords }),
	});
	assert.strictEqual(batchRes.status, 200);
	const batchData = await batchRes.json();
	assert.strictEqual(batchData.status, "ok");
	assert.strictEqual(batchData.savedCount, 31);
});

test("Phase 4 - 2. Retrieve monthly history with reverse chronological ordering", async () => {
	const res = await fetch(`${baseUrl}/api/months`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(res.status, 200);
	const data = await res.json();
	assert.strictEqual(data.status, "ok");
	assert.strictEqual(data.count, 3);
	assert.strictEqual(data.months.length, 3);

	// Check reverse chronological order: 11/2026, 10/2026, 9/2026
	assert.strictEqual(data.months[0].month, 11);
	assert.strictEqual(data.months[0].year, 2026);
	assert.strictEqual(data.months[1].month, 10);
	assert.strictEqual(data.months[1].year, 2026);
	assert.strictEqual(data.months[2].month, 9);
	assert.strictEqual(data.months[2].year, 2026);

	// Verify daily record count for October (Month 10)
	assert.strictEqual(data.months[1].daily_record_count, 31);
	assert.strictEqual(Number(data.months[1].opening_rice), 35);
});

test("Phase 4 - 3. User data isolation: User B cannot retrieve User A's monthly history", async () => {
	const res = await fetch(`${baseUrl}/api/months`, {
		headers: { Authorization: `Bearer ${tokenB}` },
	});
	assert.strictEqual(res.status, 200);
	const data = await res.json();
	assert.strictEqual(data.status, "ok");
	assert.strictEqual(data.count, 0);
	assert.deepStrictEqual(data.months, []);
});

test("Phase 4 - 4. Retrieve single month details & verify cross-user isolation", async () => {
	// User A can retrieve their own month with daily records
	const resA = await fetch(`${baseUrl}/api/months/${monthOctId}`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(resA.status, 200);
	const dataA = await resA.json();
	assert.strictEqual(dataA.status, "ok");
	assert.strictEqual(dataA.month.month, 10);
	assert.strictEqual(dataA.month.year, 2026);
	assert.strictEqual(dataA.month.daily_records.length, 31);
	assert.strictEqual(dataA.month.daily_records[0].date, "2026-10-01");

	// User B trying to retrieve User A's month receives 404 Not Found
	const resB = await fetch(`${baseUrl}/api/months/${monthOctId}`, {
		headers: { Authorization: `Bearer ${tokenB}` },
	});
	assert.strictEqual(resB.status, 404);
	const dataB = await resB.json();
	assert.strictEqual(dataB.status, "error");
	assert.strictEqual(dataB.message, "Month not found");
});

test("Phase 4 - 5. Update existing month opening stock without creating duplicate months", async () => {
	const updateRes = await fetch(`${baseUrl}/api/months/${monthOctId}`, {
		method: "PUT",
		headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
		body: JSON.stringify({
			opening_rice: 55.5,
			opening_dal: 20.0,
			opening_oil: 500,
			opening_salt: 5.0,
		}),
	});
	assert.strictEqual(updateRes.status, 200);
	const updateData = await updateRes.json();
	assert.strictEqual(Number(updateData.month.opening_rice), 55.5);
	assert.strictEqual(Number(updateData.month.opening_oil), 500);

	// Verify month count remains 3 (no duplicate created)
	const listRes = await fetch(`${baseUrl}/api/months`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	const listData = await listRes.json();
	assert.strictEqual(listData.count, 3);
});

test("Phase 4 - 6. Month Deletion Security: Reject unauthenticated and cross-user deletion", async () => {
	// Unauthenticated deletion rejected with 401
	const unauthRes = await fetch(`${baseUrl}/api/months/${monthOctId}`, {
		method: "DELETE",
	});
	assert.strictEqual(unauthRes.status, 401);

	// Cross-user deletion: User B tries to delete User A's month -> 404 Not Found
	const crossUserRes = await fetch(`${baseUrl}/api/months/${monthOctId}`, {
		method: "DELETE",
		headers: { Authorization: `Bearer ${tokenB}` },
	});
	assert.strictEqual(crossUserRes.status, 404);
	const crossUserData = await crossUserRes.json();
	assert.strictEqual(crossUserData.message, "Month not found");

	// Confirm October month still exists in database
	const checkDb = await pool.query("SELECT id FROM months WHERE id = $1", [monthOctId]);
	assert.strictEqual(checkDb.rows.length, 1);
});

test("Phase 4 - 7. Successful Month Deletion: Cascade delete daily records while keeping other data intact", async () => {
	// Confirm daily records exist before deletion
	const beforeDaily = await pool.query("SELECT COUNT(*) FROM daily_records WHERE month_id = $1", [monthOctId]);
	assert.strictEqual(Number(beforeDaily.rows[0].count), 31);

	// User A deletes October 2026 month
	const deleteRes = await fetch(`${baseUrl}/api/months/${monthOctId}`, {
		method: "DELETE",
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	assert.strictEqual(deleteRes.status, 200);
	const deleteData = await deleteRes.json();
	assert.strictEqual(deleteData.status, "ok");
	assert.strictEqual(deleteData.deletedMonthId, monthOctId);

	// 1. Confirm month is gone from months table
	const afterMonth = await pool.query("SELECT id FROM months WHERE id = $1", [monthOctId]);
	assert.strictEqual(afterMonth.rows.length, 0);

	// 2. Confirm associated daily records are cascade deleted
	const afterDaily = await pool.query("SELECT COUNT(*) FROM daily_records WHERE month_id = $1", [monthOctId]);
	assert.strictEqual(Number(afterDaily.rows[0].count), 0);

	// 3. Confirm User A's other months (September and November) remain completely intact
	const septMonth = await pool.query("SELECT id FROM months WHERE id = $1", [monthSeptId]);
	assert.strictEqual(septMonth.rows.length, 1);
	const novMonth = await pool.query("SELECT id FROM months WHERE id = $1", [monthNovId]);
	assert.strictEqual(novMonth.rows.length, 1);

	// 4. Confirm User A's profile and user record are completely untouched
	const profileCheck = await pool.query("SELECT * FROM user_profiles WHERE user_id = $1", [userA.id]);
	assert.strictEqual(profileCheck.rows.length, 1);
	assert.strictEqual(profileCheck.rows[0].centre_name, "Synthetic AWC Test");

	const userCheck = await pool.query("SELECT * FROM users WHERE id = $1", [userA.id]);
	assert.strictEqual(userCheck.rows.length, 1);

	// 5. Confirm history list now reflects 2 months
	const listRes = await fetch(`${baseUrl}/api/months`, {
		headers: { Authorization: `Bearer ${tokenA}` },
	});
	const listData = await listRes.json();
	assert.strictEqual(listData.count, 2);
	assert.strictEqual(listData.months.length, 2);
	assert.strictEqual(listData.months[0].month, 11);
	assert.strictEqual(listData.months[1].month, 9);
});
