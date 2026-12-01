/**
 * Static Validation Test Suite for Baseline Schema Artifact
 * Milestone 8G-4A & 8G-4C: Source-Backed Baseline Schema Artifact & Test Hardening
 * 
 * Verifies that backend/schema/baseline_schema.sql strictly implements the pure pre-001
 * foundation database schema required by the canonical migration pipeline without
 * executing SQL or connecting to a live database.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const BASELINE_SQL_PATH = path.resolve(__dirname, "../schema/baseline_schema.sql");
const MIGRATIONS_DIR = path.resolve(__dirname, "../migrations");

test("Milestone 8G-4A Static - 1. Baseline artifact exists outside migrations directory", () => {
	assert.ok(fs.existsSync(BASELINE_SQL_PATH), "baseline_schema.sql must exist at backend/schema/baseline_schema.sql");
	
	// Assert it is NOT inside backend/migrations
	const migrationFiles = fs.readdirSync(MIGRATIONS_DIR);
	assert.ok(!migrationFiles.includes("baseline_schema.sql"), "baseline_schema.sql must remain outside backend/migrations");
	assert.ok(!migrationFiles.some(f => f.toLowerCase().includes("baseline")), "No baseline file should exist inside backend/migrations");
});

test("Milestone 8G-4A Static - 2. Baseline creates exactly the eight original foundation tables", () => {
	const sql = fs.readFileSync(BASELINE_SQL_PATH, "utf8");
	
	const tableMatches = [...sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)/gi)]
		.map(m => m[1].toLowerCase());
	
	const expectedTables = [
		"users",
		"schedules",
		"schedule_days",
		"form_1_rates",
		"form_2_rates",
		"months",
		"daily_records",
		"holidays"
	];
	
	assert.deepStrictEqual(tableMatches.sort(), expectedTables.sort(), "Must create exactly the eight original tables");
});

test("Milestone 8G-4A Static - 3. Table users includes required OTP foundation columns and excludes migration additions", () => {
	const sql = fs.readFileSync(BASELINE_SQL_PATH, "utf8");
	
	// Extract CREATE TABLE users block
	const usersMatch = sql.match(/CREATE\s+TABLE\s+users\s*\(([\s\S]*?)\);/i);
	assert.ok(usersMatch, "CREATE TABLE users must be present");
	const usersBody = usersMatch[1];
	
	// Foundation columns required by users.routes.js
	assert.ok(/id\s+SERIAL\s+PRIMARY\s+KEY/i.test(usersBody), "users.id must be SERIAL PRIMARY KEY");
	assert.ok(/name\s+VARCHAR\(100\)\s+NOT\s+NULL/i.test(usersBody), "users.name must be VARCHAR(100) NOT NULL");
	assert.ok(/email\s+VARCHAR\(255\)\s+NOT\s+NULL\s+UNIQUE/i.test(usersBody), "users.email must be VARCHAR(255) NOT NULL UNIQUE");
	assert.ok(/password_hash\s+TEXT\s+NOT\s+NULL/i.test(usersBody), "users.password_hash must be TEXT NOT NULL");
	assert.ok(/email_verified\s+BOOLEAN\s+DEFAULT\s+false\s+NOT\s+NULL/i.test(usersBody), "users.email_verified must be BOOLEAN DEFAULT false NOT NULL");
	assert.ok(/verification_otp_hash\s+TEXT/i.test(usersBody), "users.verification_otp_hash must be present for OTP auth");
	assert.ok(/verification_otp_expires_at\s+TIMESTAMP/i.test(usersBody), "users.verification_otp_expires_at must be present for OTP auth");
	assert.ok(/verification_otp_attempts\s+INTEGER\s+DEFAULT\s+0\s+NOT\s+NULL/i.test(usersBody), "users.verification_otp_attempts must be present");
	assert.ok(/created_at\s+TIMESTAMP/i.test(usersBody), "users.created_at must be present");
	
	// Excluded migration-added columns
	assert.ok(!/verification_otp_sent_at/i.test(usersBody), "verification_otp_sent_at must NOT exist in baseline (added by migration 004)");
	assert.ok(!/\brole\b/i.test(usersBody), "role column must NOT exist in baseline (added by migration 012)");
	assert.ok(!/is_active/i.test(usersBody), "is_active column must NOT exist in baseline (added by migration 012)");
	assert.ok(!/token_version/i.test(usersBody), "token_version must NOT exist in baseline (added by migration 013)");
	assert.ok(!/password_changed_at/i.test(usersBody), "password_changed_at must NOT exist in baseline (added by migration 013)");
	assert.ok(!/password_reset/i.test(usersBody), "password_reset columns must NOT exist in baseline (added by migration 013)");
});

test("Milestone 8G-4A Static - 4. Table months satisfies Migration 002 compatibility invariants", () => {
	const sql = fs.readFileSync(BASELINE_SQL_PATH, "utf8");
	
	const monthsMatch = sql.match(/CREATE\s+TABLE\s+months\s*\(([\s\S]*?)\);/i);
	assert.ok(monthsMatch, "CREATE TABLE months must be present");
	const monthsBody = monthsMatch[1];
	
	// Foundation columns
	assert.ok(/id\s+SERIAL\s+PRIMARY\s+KEY/i.test(monthsBody), "months.id must be SERIAL PRIMARY KEY");
	assert.ok(/month\s+INTEGER\s+NOT\s+NULL/i.test(monthsBody), "months.month must be INTEGER NOT NULL");
	assert.ok(/year\s+INTEGER\s+NOT\s+NULL/i.test(monthsBody), "months.year must be INTEGER NOT NULL");
	assert.ok(/opening_rice\s+NUMERIC\s+NOT\s+NULL/i.test(monthsBody), "months.opening_rice must be NUMERIC NOT NULL");
	assert.ok(/opening_dal\s+NUMERIC\s+NOT\s+NULL/i.test(monthsBody), "months.opening_dal must be NUMERIC NOT NULL");
	assert.ok(/opening_oil\s+NUMERIC\s+NOT\s+NULL/i.test(monthsBody), "months.opening_oil must be NUMERIC NOT NULL");
	assert.ok(/opening_salt\s+NUMERIC\s+NOT\s+NULL/i.test(monthsBody), "months.opening_salt must be NUMERIC NOT NULL");
	assert.ok(/user_id\s+INTEGER\s+NOT\s+NULL\s+REFERENCES\s+users\(id\)/i.test(monthsBody), "months.user_id must reference users(id)");
	
	// Critical Invariant: unique_user_month_year
	assert.ok(
		/CONSTRAINT\s+unique_user_month_year\s+UNIQUE\s*\(\s*user_id\s*,\s*month\s*,\s*year\s*\)/i.test(monthsBody),
		"Must define CONSTRAINT unique_user_month_year UNIQUE (user_id, month, year)"
	);
	
	// Migration 002 Compatibility: created_at must NOT already exist
	assert.ok(
		!/\bcreated_at\b/i.test(monthsBody),
		"months.created_at must NOT exist in baseline (added by migration 002)"
	);
	
	// Migration 002 Compatibility: months_month_year_key must NOT exist
	assert.ok(
		!/months_month_year_key/i.test(monthsBody),
		"obsolete months_month_year_key must NOT exist in baseline"
	);
	
	// Milestone 7A and 008 extensions must NOT exist
	assert.ok(!/\bstatus\b/i.test(monthsBody), "months.status must NOT exist in baseline (added by M7A)");
	assert.ok(!/rate_snapshot/i.test(monthsBody), "months.rate_snapshot must NOT exist in baseline (added by M7A)");
	assert.ok(!/schedule_id/i.test(monthsBody), "months.schedule_id must NOT exist in baseline (added by 008)");
});

test("Milestone 8G-4A Static - 5. Migration 001 compatibility: user_profiles is NOT in baseline", () => {
	const sql = fs.readFileSync(BASELINE_SQL_PATH, "utf8");
	assert.ok(
		!/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?user_profiles/i.test(sql),
		"user_profiles must NOT exist in baseline (created by migration 001)"
	);
});

test("Milestone 8G-4A Static - 6. Schedules and Schedule Days satisfy foundation contracts", () => {
	const sql = fs.readFileSync(BASELINE_SQL_PATH, "utf8");
	
	// Schedules
	const schedMatch = sql.match(/CREATE\s+TABLE\s+schedules\s*\(([\s\S]*?)\);/i);
	assert.ok(schedMatch, "CREATE TABLE schedules must be present");
	const schedBody = schedMatch[1];
	assert.ok(/name\s+VARCHAR\(100\)\s+NOT\s+NULL\s+UNIQUE/i.test(schedBody), "schedules.name must be UNIQUE");
	assert.ok(!/\bcode\b/i.test(schedBody), "schedules.code must NOT exist in baseline (added by 008)");
	
	// Schedule Days
	const schedDaysMatch = sql.match(/CREATE\s+TABLE\s+schedule_days\s*\(([\s\S]*?)\);/i);
	assert.ok(schedDaysMatch, "CREATE TABLE schedule_days must be present");
	const schedDaysBody = schedDaysMatch[1];
	assert.ok(/schedule_id\s+INTEGER\s+NOT\s+NULL\s+REFERENCES\s+schedules\(id\)/i.test(schedDaysBody), "schedule_days must reference schedules");
	assert.ok(/weekday\s+INTEGER\s+NOT\s+NULL/i.test(schedDaysBody), "schedule_days.weekday must be INTEGER NOT NULL");
	assert.ok(/UNIQUE\s*\(\s*schedule_id\s*,\s*weekday\s*\)/i.test(schedDaysBody), "schedule_days must have UNIQUE(schedule_id, weekday)");
	assert.ok(!/menu_group/i.test(schedDaysBody), "schedule_days.menu_group must NOT exist in baseline (added by 008)");
});

test("Milestone 8G-4A Static - 7. Form 2 Rates and Holidays definitions match foundation contracts", () => {
	const sql = fs.readFileSync(BASELINE_SQL_PATH, "utf8");
	
	// Form 2 Rates
	const f2Match = sql.match(/CREATE\s+TABLE\s+form_2_rates\s*\(([\s\S]*?)\);/i);
	assert.ok(f2Match, "CREATE TABLE form_2_rates must be present");
	const f2Body = f2Match[1];
	assert.ok(/category\s+VARCHAR\(50\)\s+NOT\s+NULL/i.test(f2Body), "form_2_rates.category must be VARCHAR(50) NOT NULL");
	assert.ok(/rate_status\s+VARCHAR\(10\)\s+NOT\s+NULL/i.test(f2Body), "form_2_rates.rate_status must be VARCHAR(10) NOT NULL");
	assert.ok(/schedule_id\s+INTEGER\s+NOT\s+NULL\s+REFERENCES\s+schedules\(id\)/i.test(f2Body), "form_2_rates must reference schedules");
	assert.ok(/mother_rate\s+NUMERIC\s+NOT\s+NULL/i.test(f2Body), "form_2_rates.mother_rate must be NUMERIC NOT NULL");
	assert.ok(/child_rate\s+NUMERIC\s+NOT\s+NULL/i.test(f2Body), "form_2_rates.child_rate must be NUMERIC NOT NULL");
	assert.ok(
		/UNIQUE\s*\(\s*category\s*,\s*rate_status\s*,\s*schedule_id\s*\)/i.test(f2Body),
		"form_2_rates must define UNIQUE(category, rate_status, schedule_id)"
	);
	
	// Holidays
	const holMatch = sql.match(/CREATE\s+TABLE\s+holidays\s*\(([\s\S]*?)\);/i);
	assert.ok(holMatch, "CREATE TABLE holidays must be present");
	const holBody = holMatch[1];
	assert.ok(/holiday_date\s+DATE\s+NOT\s+NULL\s+UNIQUE/i.test(holBody), "holidays.holiday_date must be DATE NOT NULL UNIQUE");
	assert.ok(/is_default\s+BOOLEAN\s+DEFAULT\s+true\s+NOT\s+NULL/i.test(holBody), "holidays.is_default must be DEFAULT true");
	assert.ok(!/category/i.test(holBody), "holidays.category must NOT exist in baseline (added by 006)");
	assert.ok(!/is_awc_holiday/i.test(holBody), "holidays.is_awc_holiday must NOT exist in baseline (added by 006)");
});

test("Milestone 8G-4C Static - 8. Table daily_records defines all 14 foundation columns with exact types, order, and constraints", () => {
	const sql = fs.readFileSync(BASELINE_SQL_PATH, "utf8");
	
	const dailyMatch = sql.match(/CREATE\s+TABLE\s+daily_records\s*\(([\s\S]*?)\);/i);
	assert.ok(dailyMatch, "CREATE TABLE daily_records must be present");
	const dailyBody = dailyMatch[1];
	
	// Parse individual lines, ignoring comments and whitespace
	const rawLines = dailyBody
		.split("\n")
		.map(line => line.trim().replace(/,$/, ""))
		.filter(line => line.length > 0 && !line.startsWith("--"));
	
	assert.strictEqual(rawLines.length, 14, "daily_records must define exactly 14 columns in baseline");
	
	const expectedColumns = [
		{ name: "id", pattern: /^id\s+SERIAL\s+PRIMARY\s+KEY$/i },
		{ name: "month_id", pattern: /^month_id\s+INTEGER\s+NOT\s+NULL\s+REFERENCES\s+months\s*\(\s*id\s*\)$/i },
		{ name: "date", pattern: /^date\s+DATE\s+NOT\s+NULL$/i },
		{ name: "status", pattern: /^status\s+VARCHAR\(10\)\s+NOT\s+NULL$/i },
		{ name: "pregnant_mothers", pattern: /^pregnant_mothers\s+INTEGER\s+DEFAULT\s+0\s+NOT\s+NULL$/i },
		{ name: "lactating_mothers", pattern: /^lactating_mothers\s+INTEGER\s+DEFAULT\s+0\s+NOT\s+NULL$/i },
		{ name: "boys_6m_3y", pattern: /^boys_6m_3y\s+INTEGER\s+DEFAULT\s+0\s+NOT\s+NULL$/i },
		{ name: "girls_6m_3y", pattern: /^girls_6m_3y\s+INTEGER\s+DEFAULT\s+0\s+NOT\s+NULL$/i },
		{ name: "boys_3y_6y", pattern: /^boys_3y_6y\s+INTEGER\s+DEFAULT\s+0\s+NOT\s+NULL$/i },
		{ name: "girls_3y_6y", pattern: /^girls_3y_6y\s+INTEGER\s+DEFAULT\s+0\s+NOT\s+NULL$/i },
		{ name: "rice_received", pattern: /^rice_received\s+NUMERIC\s+DEFAULT\s+0\s+NOT\s+NULL$/i },
		{ name: "dal_received", pattern: /^dal_received\s+NUMERIC\s+DEFAULT\s+0\s+NOT\s+NULL$/i },
		{ name: "oil_received", pattern: /^oil_received\s+NUMERIC\s+DEFAULT\s+0\s+NOT\s+NULL$/i },
		{ name: "salt_received", pattern: /^salt_received\s+NUMERIC\s+DEFAULT\s+0\s+NOT\s+NULL$/i }
	];
	
	for (let i = 0; i < expectedColumns.length; i++) {
		const expected = expectedColumns[i];
		const actual = rawLines[i];
		assert.ok(
			expected.pattern.test(actual),
			`Column ${i + 1} must match '${expected.name}'. Expected pattern: ${expected.pattern}, Got: '${actual}'`
		);
	}
	
	// Explicitly verify foreign key constraint
	assert.ok(
		/month_id\s+INTEGER\s+NOT\s+NULL\s+REFERENCES\s+months\s*\(\s*id\s*\)/i.test(dailyBody),
		"month_id must explicitly declare FOREIGN KEY REFERENCES months(id)"
	);
	
	// Excluded migration-added columns (Milestone 7A)
	assert.ok(!/rice_issued/i.test(dailyBody), "rice_issued must NOT exist in baseline (added by M7A)");
	assert.ok(!/dal_issued/i.test(dailyBody), "dal_issued must NOT exist in baseline (added by M7A)");
	assert.ok(!/oil_issued/i.test(dailyBody), "oil_issued must NOT exist in baseline (added by M7A)");
	assert.ok(!/salt_issued/i.test(dailyBody), "salt_issued must NOT exist in baseline (added by M7A)");
	assert.ok(!/is_standard_issue_confirmed/i.test(dailyBody), "is_standard_issue_confirmed must NOT exist in baseline (added by M7A)");
	assert.ok(!/issue_confirmation_hash/i.test(dailyBody), "issue_confirmation_hash must NOT exist in baseline (added by M7A)");
	assert.ok(!/is_custom_issue/i.test(dailyBody), "is_custom_issue must NOT exist in baseline (added by M7A)");
	assert.ok(!/is_meal_omitted/i.test(dailyBody), "is_meal_omitted must NOT exist in baseline (added by M7A)");
	assert.ok(!/variance_needs_review/i.test(dailyBody), "variance_needs_review must NOT exist in baseline (added by M7A)");
	assert.ok(!/uq_daily_records_month_date/i.test(dailyBody), "uq_daily_records_month_date must NOT exist in baseline (added by M7A)");
	assert.ok(!/chk_daily_records/i.test(dailyBody), "chk_daily_records constraints must NOT exist in baseline (added by M7A)");
	
	// Excluded migration-added columns (Migration 008)
	assert.ok(!/confirmed_at/i.test(dailyBody), "confirmed_at must NOT exist in baseline (added by 008)");
	assert.ok(!/confirmed_by/i.test(dailyBody), "confirmed_by must NOT exist in baseline (added by 008)");
});

test("Milestone 8G-4C Static - 9. Table form_1_rates defines foundation columns and foreign key", () => {
	const sql = fs.readFileSync(BASELINE_SQL_PATH, "utf8");
	
	const f1Match = sql.match(/CREATE\s+TABLE\s+form_1_rates\s*\(([\s\S]*?)\);/i);
	assert.ok(f1Match, "CREATE TABLE form_1_rates must be present");
	const f1Body = f1Match[1];
	
	const rawLines = f1Body
		.split("\n")
		.map(line => line.trim().replace(/,$/, ""))
		.filter(line => line.length > 0 && !line.startsWith("--"));
	
	assert.strictEqual(rawLines.length, 6, "form_1_rates must define exactly 6 columns in baseline");
	
	const expectedColumns = [
		{ name: "id", pattern: /^id\s+SERIAL\s+PRIMARY\s+KEY$/i },
		{ name: "category", pattern: /^category\s+VARCHAR\(50\)\s+NOT\s+NULL$/i },
		{ name: "mother_rate", pattern: /^mother_rate\s+NUMERIC\s+NOT\s+NULL$/i },
		{ name: "child_rate", pattern: /^child_rate\s+NUMERIC\s+NOT\s+NULL$/i },
		{ name: "unit", pattern: /^unit\s+VARCHAR\(10\)\s+NOT\s+NULL$/i },
		{ name: "schedule_id", pattern: /^schedule_id\s+INTEGER\s+REFERENCES\s+schedules\s*\(\s*id\s*\)$/i }
	];
	
	for (let i = 0; i < expectedColumns.length; i++) {
		const expected = expectedColumns[i];
		const actual = rawLines[i];
		assert.ok(
			expected.pattern.test(actual),
			`Column ${i + 1} must match '${expected.name}'. Expected pattern: ${expected.pattern}, Got: '${actual}'`
		);
	}
	
	assert.ok(
		/schedule_id\s+INTEGER\s+REFERENCES\s+schedules\s*\(\s*id\s*\)/i.test(f1Body),
		"schedule_id must explicitly declare FOREIGN KEY REFERENCES schedules(id)"
	);
});

test("Milestone 8G-4C Static - 10. Foreign-key parent tables appear before dependent tables", () => {
	const sql = fs.readFileSync(BASELINE_SQL_PATH, "utf8");
	
	const getTablePos = (tableName) => {
		const regex = new RegExp(`CREATE\\s+TABLE\\s+${tableName}\\b`, "i");
		const match = sql.search(regex);
		assert.ok(match !== -1, `Table ${tableName} must be declared in baseline SQL`);
		return match;
	};
	
	const posUsers = getTablePos("users");
	const posMonths = getTablePos("months");
	const posDailyRecords = getTablePos("daily_records");
	const posSchedules = getTablePos("schedules");
	const posScheduleDays = getTablePos("schedule_days");
	const posForm1Rates = getTablePos("form_1_rates");
	const posForm2Rates = getTablePos("form_2_rates");
	
	// Parent before dependent
	assert.ok(posUsers < posMonths, "Parent table 'users' must appear before dependent table 'months'");
	assert.ok(posMonths < posDailyRecords, "Parent table 'months' must appear before dependent table 'daily_records'");
	assert.ok(posSchedules < posScheduleDays, "Parent table 'schedules' must appear before dependent table 'schedule_days'");
	assert.ok(posSchedules < posForm1Rates, "Parent table 'schedules' must appear before dependent table 'form_1_rates'");
	assert.ok(posSchedules < posForm2Rates, "Parent table 'schedules' must appear before dependent table 'form_2_rates'");
});

test("Milestone 8G-4A Static - 11. Zero seed data, zero user inserts, zero admin promotions", () => {
	const sql = fs.readFileSync(BASELINE_SQL_PATH, "utf8");
	
	// Must not contain any INSERT statements
	assert.ok(!/INSERT\s+INTO/i.test(sql), "baseline_schema.sql must contain zero INSERT statements");
	
	// Must not contain any UPDATE statements
	assert.ok(!/UPDATE\s+/i.test(sql), "baseline_schema.sql must contain zero UPDATE statements");
	
	// Must not reference admin role or hardcoded credentials
	assert.ok(!/ADMIN/i.test(sql), "baseline_schema.sql must not reference ADMIN role");
	assert.ok(!/password123/i.test(sql), "baseline_schema.sql must not contain hardcoded passwords");
	assert.ok(!/INSERT[\s\S]*?Centre\s*236/i.test(sql), "baseline_schema.sql must not contain specific centre records");
});
