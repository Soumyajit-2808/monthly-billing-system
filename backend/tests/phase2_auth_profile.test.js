const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const app = require("../src/app");
const pool = require("../db");
const bcrypt = require("bcrypt");
const jwt = require("../src/utils/jwt");

let server;
let baseUrl;
const createdUserIds = [];

test.before(async () => {
	await new Promise((resolve) => {
		server = app.listen(0, () => {
			const port = server.address().port;
			baseUrl = `http://127.0.0.1:${port}`;
			resolve();
		});
	});
});

test.after(async () => {
	if (createdUserIds.length > 0) {
		await pool.query("DELETE FROM users WHERE id = ANY($1::int[])", [createdUserIds]);
	}
	await pool.end();
	await new Promise((resolve) => server.close(resolve));
});

test("Phase 2 - 1. Invalid registration payload validation", async () => {
	const invalidPayloads = [
		{},
		{ email: "worker@test.local", password: "Password123!" }, // Missing name
		{ name: "Worker", password: "Password123!" },             // Missing email
		{ name: "Worker", email: "worker@test.local" },             // Missing password
	];

	for (const payload of invalidPayloads) {
		const res = await fetch(`${baseUrl}/api/users/register`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(payload),
		});

		assert.strictEqual(res.status, 400);
		const data = await res.json();
		assert.strictEqual(data.status, "error");
		assert.match(data.message, /required/i);
	}
});

test("Phase 2 - 2. External email delivery behavior in Resend sandbox", async () => {
	// Attempt registration with an unverified external email address.
	// In the Resend development sandbox, sending to arbitrary external addresses is restricted.
	const testEmail = `sandbox_check_${Date.now()}@unverified-domain.local`;
	const res = await fetch(`${baseUrl}/api/users/register`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			name: "Sandbox Worker",
			email: testEmail,
			password: "Password123!",
		}),
	});

	// The backend should handle the Resend sandbox restriction cleanly (status 500) without crashing the server.
	const data = await res.json();
	assert.strictEqual(res.status, 500);
	assert.strictEqual(data.status, "error");
	assert.match(data.message, /registration failed/i);
});

test("Phase 2 - 3. OTP verification with incorrect OTP", async () => {
	// Create an unverified user directly in the database with known OTP '123456'
	const testEmail = `otp_test_wrong_${Date.now()}@test.local`;
	const otpHash = await bcrypt.hash("123456", 10);
	const passwordHash = await bcrypt.hash("Password123!", 10);
	const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

	const insertRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified, verification_otp_hash, verification_otp_expires_at, verification_otp_attempts)
		 VALUES ($1, $2, $3, false, $4, $5, 0)
		 RETURNING id`,
		["OTP Test User", testEmail, passwordHash, otpHash, expiresAt],
	);
	const userId = insertRes.rows[0].id;
	createdUserIds.push(userId);

	// Try wrong OTP '999999'
	const verifyRes = await fetch(`${baseUrl}/api/users/verify-email`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ email: testEmail, otp: "999999" }),
	});

	assert.strictEqual(verifyRes.status, 400);
	const verifyData = await verifyRes.json();
	assert.strictEqual(verifyData.status, "error");
	assert.match(verifyData.message, /invalid otp/i);

	// Confirm attempts count incremented
	const checkUser = await pool.query("SELECT verification_otp_attempts FROM users WHERE id = $1", [userId]);
	assert.strictEqual(checkUser.rows[0].verification_otp_attempts, 1);
});

test("Phase 2 - 4. OTP verification with expired OTP", async () => {
	const testEmail = `otp_test_expired_${Date.now()}@test.local`;
	const otpHash = await bcrypt.hash("123456", 10);
	const passwordHash = await bcrypt.hash("Password123!", 10);
	const expiredAt = new Date(Date.now() - 5 * 60 * 1000); // 5 minutes ago

	const insertRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified, verification_otp_hash, verification_otp_expires_at, verification_otp_attempts)
		 VALUES ($1, $2, $3, false, $4, $5, 0)
		 RETURNING id`,
		["Expired OTP User", testEmail, passwordHash, otpHash, expiredAt],
	);
	createdUserIds.push(insertRes.rows[0].id);

	const verifyRes = await fetch(`${baseUrl}/api/users/verify-email`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ email: testEmail, otp: "123456" }),
	});

	assert.strictEqual(verifyRes.status, 400);
	const verifyData = await verifyRes.json();
	assert.strictEqual(verifyData.status, "error");
	assert.match(verifyData.message, /expired/i);
});

test("Phase 2 - 5. OTP verification lockout after 5 incorrect attempts", async () => {
	const testEmail = `otp_test_lockout_${Date.now()}@test.local`;
	const otpHash = await bcrypt.hash("123456", 10);
	const passwordHash = await bcrypt.hash("Password123!", 10);
	const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

	const insertRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified, verification_otp_hash, verification_otp_expires_at, verification_otp_attempts)
		 VALUES ($1, $2, $3, false, $4, $5, 5)
		 RETURNING id`,
		["Lockout User", testEmail, passwordHash, otpHash, expiresAt],
	);
	createdUserIds.push(insertRes.rows[0].id);

	const verifyRes = await fetch(`${baseUrl}/api/users/verify-email`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ email: testEmail, otp: "123456" }),
	});

	assert.strictEqual(verifyRes.status, 400);
	const verifyData = await verifyRes.json();
	assert.strictEqual(verifyData.status, "error");
	assert.match(verifyData.message, /too many incorrect attempts/i);
});

test("Phase 2 - 6. Successful OTP verification", async () => {
	const testEmail = `otp_test_success_${Date.now()}@test.local`;
	const otpHash = await bcrypt.hash("654321", 10);
	const passwordHash = await bcrypt.hash("Password123!", 10);
	const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

	const insertRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified, verification_otp_hash, verification_otp_expires_at, verification_otp_attempts)
		 VALUES ($1, $2, $3, false, $4, $5, 0)
		 RETURNING id`,
		["Valid OTP User", testEmail, passwordHash, otpHash, expiresAt],
	);
	const userId = insertRes.rows[0].id;
	createdUserIds.push(userId);

	const verifyRes = await fetch(`${baseUrl}/api/users/verify-email`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ email: testEmail, otp: "654321" }),
	});

	assert.strictEqual(verifyRes.status, 200);
	const verifyData = await verifyRes.json();
	assert.strictEqual(verifyData.status, "ok");
	assert.match(verifyData.message, /verified successfully/i);

	// Confirm user email_verified flag is now true
	const checkUser = await pool.query("SELECT email_verified, verification_otp_hash FROM users WHERE id = $1", [userId]);
	assert.strictEqual(checkUser.rows[0].email_verified, true);
	assert.strictEqual(checkUser.rows[0].verification_otp_hash, null);
});

test("Phase 2 - 6b. Successful OTP verification using /api/users/verify-otp alias", async () => {
	const testEmail = `valid_otp_alias_${Date.now()}@test.local`;
	const passwordHash = await bcrypt.hash("Secret123!", 10);
	const otpHash = await bcrypt.hash("123987", 10);
	const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

	const insertRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, verification_otp_hash, verification_otp_expires_at, email_verified)
		 VALUES ($1, $2, $3, $4, $5, false)
		 RETURNING id`,
		["Alias OTP User", testEmail, passwordHash, otpHash, expiresAt],
	);
	const userId = insertRes.rows[0].id;
	createdUserIds.push(userId);

	const verifyRes = await fetch(`${baseUrl}/api/users/verify-otp`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ email: testEmail, otp: "123987" }),
	});

	assert.strictEqual(verifyRes.status, 200);
	const verifyData = await verifyRes.json();
	assert.strictEqual(verifyData.status, "ok");
	assert.match(verifyData.message, /verified successfully/i);

	const checkUser = await pool.query("SELECT email_verified FROM users WHERE id = $1", [userId]);
	assert.strictEqual(checkUser.rows[0].email_verified, true);
});

test("Phase 2 - 7. Login blocked for unverified user (HTTP 403)", async () => {
	const testEmail = `login_unverified_${Date.now()}@test.local`;
	const passwordHash = await bcrypt.hash("Secret123!", 10);

	const insertRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ($1, $2, $3, false)
		 RETURNING id`,
		["Unverified User", testEmail, passwordHash],
	);
	createdUserIds.push(insertRes.rows[0].id);

	const loginRes = await fetch(`${baseUrl}/api/users/login`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ email: testEmail, password: "Secret123!" }),
	});

	assert.strictEqual(loginRes.status, 403);
	const loginData = await loginRes.json();
	assert.strictEqual(loginData.status, "error");
	assert.match(loginData.message, /please verify your email/i);
});

test("Phase 2 - 8. Invalid login credentials (wrong password & non-existent user)", async () => {
	// 8.1 Wrong password on existing verified user
	const testEmail = `login_wrong_pwd_${Date.now()}@test.local`;
	const passwordHash = await bcrypt.hash("CorrectPassword123!", 10);

	const insertRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ($1, $2, $3, true)
		 RETURNING id`,
		["Verified Worker", testEmail, passwordHash],
	);
	createdUserIds.push(insertRes.rows[0].id);

	const wrongPwdRes = await fetch(`${baseUrl}/api/users/login`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ email: testEmail, password: "WrongPassword!" }),
	});

	assert.strictEqual(wrongPwdRes.status, 401);
	const wrongPwdData = await wrongPwdRes.json();
	assert.strictEqual(wrongPwdData.status, "error");
	assert.match(wrongPwdData.message, /invalid email or password/i);

	// 8.2 Non-existent user
	const nonExistentRes = await fetch(`${baseUrl}/api/users/login`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ email: "does_not_exist@test.local", password: "AnyPassword123!" }),
	});

	assert.strictEqual(nonExistentRes.status, 401);
});

test("Phase 2 - 9. Successful login and JWT issuance", async () => {
	const testEmail = `login_success_${Date.now()}@test.local`;
	const passwordHash = await bcrypt.hash("ValidPass123!", 10);

	const insertRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ($1, $2, $3, true)
		 RETURNING id, name, email`,
		["Synthetic Worker", testEmail, passwordHash],
	);
	const user = insertRes.rows[0];
	createdUserIds.push(user.id);

	const loginRes = await fetch(`${baseUrl}/api/users/login`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ email: testEmail, password: "ValidPass123!" }),
	});

	assert.strictEqual(loginRes.status, 200);
	const loginData = await loginRes.json();
	assert.strictEqual(loginData.status, "ok");
	assert.ok(typeof loginData.token === "string" && loginData.token.length > 20);
	assert.strictEqual(loginData.user.id, user.id);
	assert.strictEqual(loginData.user.name, "Synthetic Worker");
	assert.strictEqual(loginData.user.email, testEmail);
});

test("Phase 2 - 10. Centre Profile retrieval and default initial state", async () => {
	const testEmail = `profile_test_${Date.now()}@test.local`;
	const passwordHash = await bcrypt.hash("ValidPass123!", 10);

	const insertRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ($1, $2, $3, true)
		 RETURNING id, name, email`,
		["New Worker", testEmail, passwordHash],
	);
	const user = insertRes.rows[0];
	createdUserIds.push(user.id);
	const token = jwt.generateToken(user);

	const getProfileRes = await fetch(`${baseUrl}/api/users/profile`, {
		headers: { Authorization: `Bearer ${token}` },
	});

	assert.strictEqual(getProfileRes.status, 200);
	const profileData = await getProfileRes.json();
	assert.strictEqual(profileData.status, "ok");
	assert.strictEqual(profileData.profile.user_id, user.id);
	assert.strictEqual(profileData.profile.centre_name, null);
	assert.strictEqual(profileData.profile.centre_no, null);
});

test("Phase 2 - 11. Centre Profile update with synthetic details", async () => {
	const testEmail = `profile_update_${Date.now()}@test.local`;
	const passwordHash = await bcrypt.hash("ValidPass123!", 10);

	const insertRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ($1, $2, $3, true)
		 RETURNING id, name, email`,
		["Synthetic Worker", testEmail, passwordHash],
	);
	const user = insertRes.rows[0];
	createdUserIds.push(user.id);
	const token = jwt.generateToken(user);

	const updatePayload = {
		centre_name: "Synthetic Centre",
		centre_no: "999",
		awc_code: "99999999999",
		worker_name: "Synthetic Worker",
		project_name: "Synthetic Project",
		gram_panchayat: "Synthetic Gram Panchayat",
		block: "Synthetic Block",
		district: "Synthetic District",
	};

	const putRes = await fetch(`${baseUrl}/api/users/profile`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify(updatePayload),
	});

	assert.strictEqual(putRes.status, 200);
	const putData = await putRes.json();
	assert.strictEqual(putData.status, "ok");
	assert.strictEqual(putData.profile.centre_no, "999");
	assert.strictEqual(putData.profile.worker_name, "Synthetic Worker");
	assert.strictEqual(putData.profile.bank_account_number, undefined);
	assert.strictEqual(putData.profile.bank_account_full, undefined);
	assert.strictEqual(putData.profile.ifsc_code, undefined);

	// Confirm persistence on fresh GET
	const getAgainRes = await fetch(`${baseUrl}/api/users/profile`, {
		headers: { Authorization: `Bearer ${token}` },
	});
	const getAgainData = await getAgainRes.json();
	assert.strictEqual(getAgainData.profile.centre_no, "999");
	assert.strictEqual(getAgainData.profile.project_name, "Synthetic Project");
	assert.strictEqual(getAgainData.profile.bank_account_number, undefined);
	assert.strictEqual(getAgainData.profile.bank_account_full, undefined);

	// Confirm dedicated endpoint is removed (HTTP 404)
	const bankRes = await fetch(`${baseUrl}/api/users/profile/bank-account`, {
		headers: { Authorization: `Bearer ${token}` },
	});
	assert.strictEqual(bankRes.status, 404);
});

test("Phase 2 - 12. Expired / Invalid JWT rejection (HTTP 401)", async () => {
	const invalidToken = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.invalidpayload.signature";

	const res = await fetch(`${baseUrl}/api/users/profile`, {
		headers: { Authorization: `Bearer ${invalidToken}` },
	});

	assert.strictEqual(res.status, 401);
	const data = await res.json();
	assert.strictEqual(data.status, "error");
	assert.match(data.message, /invalid or expired token/i);
});

test("Phase 2 - 13. Guest Mode accessibility without token or profile", async () => {
	// Guest summary calculation must succeed without any Authorization header
	const guestPayload = {
		month: 10,
		year: 2026,
		rate_status: "CURRENT",
		opening_stock: { rice: 50, dal: 20, oil: 500, salt: 5 },
		daily_records: [
			{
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

	assert.strictEqual(res.status, 200);
	const data = await res.json();
	assert.strictEqual(data.status, "ok");
	assert.ok(data.form1);
	assert.ok(data.form2);
	// Form 2 calculations only contain Vegetables, Potato, Egg, Chatu
	assert.strictEqual(typeof data.form2.vegetables, "number");
	assert.strictEqual(typeof data.form2.potato, "number");
	assert.strictEqual(typeof data.form2.egg, "number");
	assert.strictEqual(typeof data.form2.chatu, "number");
	assert.strictEqual(data.form2.dal, undefined); // Dal is Form 1 only
});
