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
			baseUrl = `http://localhost:${port}`;
			resolve();
		});
	});
});

test.after(async () => {
	if (createdUserIds.length > 0) {
		await pool.query("DELETE FROM user_profiles WHERE user_id = ANY($1)", [createdUserIds]);
		await pool.query("DELETE FROM users WHERE id = ANY($1)", [createdUserIds]);
	}
	if (server) {
		await new Promise((resolve) => server.close(resolve));
	}
});

test("Phase 5A - 1. Default localization preferences on fresh user profile ('bn' & 'en')", async () => {
	const testEmail = `i18n_default_${Date.now()}@test.local`;
	const passwordHash = await bcrypt.hash("Password123!", 10);

	const insertRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ($1, $2, $3, true)
		 RETURNING id, name, email`,
		["Bengali Default Worker", testEmail, passwordHash],
	);
	const user = insertRes.rows[0];
	createdUserIds.push(user.id);
	const token = jwt.generateToken(user);

	const res = await fetch(`${baseUrl}/api/users/profile`, {
		headers: { Authorization: `Bearer ${token}` },
	});

	assert.strictEqual(res.status, 200);
	const data = await res.json();
	assert.strictEqual(data.status, "ok");
	assert.strictEqual(data.profile.language_preference, "bn", "Default language must be 'bn' (Bengali)");
	assert.strictEqual(data.profile.digit_preference, "en", "Default digits must be 'en' (English 0-9)");
});

test("Phase 5A - 2. Update preferences to English interface + Bengali digits ('en' + 'bn')", async () => {
	const testEmail = `i18n_update_${Date.now()}@test.local`;
	const passwordHash = await bcrypt.hash("Password123!", 10);

	const insertRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ($1, $2, $3, true)
		 RETURNING id, name, email`,
		["Language Switcher", testEmail, passwordHash],
	);
	const user = insertRes.rows[0];
	createdUserIds.push(user.id);
	const token = jwt.generateToken(user);

	// Update to en + bn
	const putRes = await fetch(`${baseUrl}/api/users/profile`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({
			centre_name: "Testing Centre",
			centre_no: "999",
			language_preference: "en",
			digit_preference: "bn",
		}),
	});

	assert.strictEqual(putRes.status, 200);
	const putData = await putRes.json();
	assert.strictEqual(putData.profile.language_preference, "en");
	assert.strictEqual(putData.profile.digit_preference, "bn");
	assert.strictEqual(putData.profile.centre_name, "Testing Centre");

	// Verify persistence via GET
	const getRes = await fetch(`${baseUrl}/api/users/profile`, {
		headers: { Authorization: `Bearer ${token}` },
	});
	assert.strictEqual(getRes.status, 200);
	const getData = await getRes.json();
	assert.strictEqual(getData.profile.language_preference, "en");
	assert.strictEqual(getData.profile.digit_preference, "bn");
});

test("Phase 5A - 3. Partial update preserves existing centre details and complementary preference", async () => {
	const testEmail = `i18n_partial_${Date.now()}@test.local`;
	const passwordHash = await bcrypt.hash("Password123!", 10);

	const insertRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ($1, $2, $3, true)
		 RETURNING id, name, email`,
		["Partial Update Worker", testEmail, passwordHash],
	);
	const user = insertRes.rows[0];
	createdUserIds.push(user.id);
	const token = jwt.generateToken(user);

	// First set full profile
	await fetch(`${baseUrl}/api/users/profile`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({
			centre_name: "Permanent Centre Name",
			centre_no: "999",
			awc_code: "99999999999",
			language_preference: "bn",
			digit_preference: "en",
		}),
	});

	// Partial update: only switch digit_preference to 'bn'
	const partialRes = await fetch(`${baseUrl}/api/users/profile`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({
			digit_preference: "bn",
		}),
	});

	assert.strictEqual(partialRes.status, 200);
	const partialData = await partialRes.json();
	assert.strictEqual(partialData.profile.digit_preference, "bn");
	assert.strictEqual(partialData.profile.language_preference, "bn", "Language preference must remain 'bn'");
	assert.strictEqual(partialData.profile.centre_name, "Permanent Centre Name", "Centre name must be preserved");
	assert.strictEqual(partialData.profile.awc_code, "99999999999", "AWC code must be preserved");
});

test("Phase 5A - 4. Validation: Reject invalid language and digit preferences (HTTP 400)", async () => {
	const testEmail = `i18n_invalid_${Date.now()}@test.local`;
	const passwordHash = await bcrypt.hash("Password123!", 10);

	const insertRes = await pool.query(
		`INSERT INTO users (name, email, password_hash, email_verified)
		 VALUES ($1, $2, $3, true)
		 RETURNING id, name, email`,
		["Validation Worker", testEmail, passwordHash],
	);
	const user = insertRes.rows[0];
	createdUserIds.push(user.id);
	const token = jwt.generateToken(user);

	// 4.1 Invalid language
	const invalidLangRes = await fetch(`${baseUrl}/api/users/profile`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({ language_preference: "fr" }),
	});
	assert.strictEqual(invalidLangRes.status, 400);
	const invalidLangData = await invalidLangRes.json();
	assert.strictEqual(invalidLangData.status, "error");
	assert.match(invalidLangData.message, /invalid language preference/i);

	// 4.2 Invalid digit
	const invalidDigitRes = await fetch(`${baseUrl}/api/users/profile`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({ digit_preference: "roman" }),
	});
	assert.strictEqual(invalidDigitRes.status, 400);
	const invalidDigitData = await invalidDigitRes.json();
	assert.strictEqual(invalidDigitData.status, "error");
	assert.match(invalidDigitData.message, /invalid digit preference/i);
});
