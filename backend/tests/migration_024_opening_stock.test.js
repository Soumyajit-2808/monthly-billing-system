"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Pool } = require("pg");

require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const {
	CANONICAL_MIGRATION_SEQUENCE,
	computeFileChecksum,
	runMigrations,
} = require("../src/migrate");
const { calculateForm1MonthlySummary } = require("../src/services/billing.service");

const MIGRATIONS_DIR = path.resolve(__dirname, "../migrations");
const BASELINE_PATH = path.resolve(__dirname, "../schema/baseline_schema.sql");
const MIGRATION_024_NAME = "024_months_opening_stock_non_negative.sql";
const MIGRATION_024_PATH = path.join(MIGRATIONS_DIR, MIGRATION_024_NAME);

const EXPECTED_CONSTRAINTS = [
	"chk_months_opening_rice_non_negative",
	"chk_months_opening_dal_non_negative",
	"chk_months_opening_oil_non_negative",
	"chk_months_opening_salt_non_negative",
];

function getAdminConnConfig() {
	return {
		host: process.env.DB_HOST || "localhost",
		port: parseInt(process.env.DB_PORT || "5432", 10),
		user: process.env.DB_USER || "postgres",
		password: process.env.DB_PASSWORD,
		database: "postgres",
	};
}

async function createDisposableDb(suffix) {
	const adminConfig = getAdminConnConfig();
	const dbName = `mbs_m24_${suffix}_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`;
	const adminPool = new Pool(adminConfig);
	await adminPool.query(`CREATE DATABASE "${dbName}"`);

	const testPool = new Pool({ ...adminConfig, database: dbName });
	const baselineSql = fs.readFileSync(BASELINE_PATH, "utf8");
	await testPool.query(baselineSql);

	const drop = async () => {
		await testPool.end().catch(() => {});
		await adminPool
			.query(
				`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
				[dbName],
			)
			.catch(() => {});
		await adminPool.query(`DROP DATABASE IF EXISTS "${dbName}"`).catch(() => {});
		await adminPool.end().catch(() => {});
	};

	return { pool: testPool, dbName, drop };
}

test("M24-1: Migration 024 is registered in CANONICAL_MIGRATION_SEQUENCE with valid checksum and safe SQL", () => {
	assert.equal(CANONICAL_MIGRATION_SEQUENCE.at(-1), MIGRATION_024_NAME);
	assert.ok(fs.existsSync(MIGRATION_024_PATH), "Migration 024 file must exist");

	const sql = fs.readFileSync(MIGRATION_024_PATH, "utf8");
	const checksum = computeFileChecksum(sql);
	assert.match(checksum, /^[0-9a-f]{64}$/);

	// Must not contain top-level transaction control statements
	assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)\s*;/im);

	// Must add NOT VALID first and VALIDATE CONSTRAINT after negative-row check
	for (const name of EXPECTED_CONSTRAINTS) {
		assert.ok(sql.includes(name), `Expected constraint ${name} in migration 024`);
	}
	assert.match(sql, /NOT VALID/i);
	assert.match(sql, /VALIDATE CONSTRAINT/i);
	assert.ok(
		sql.indexOf("NOT VALID") < sql.indexOf("MIGRATION_024_INVALID_OPENING_STOCK") &&
			sql.indexOf("MIGRATION_024_INVALID_OPENING_STOCK") < sql.indexOf("VALIDATE CONSTRAINT"),
		"Expected ordering: ADD NOT VALID -> check existing rows -> VALIDATE CONSTRAINT",
	);
});

test("M24-2: Migration 024 validates cleanly via runMigrations, permits zero/positive, rejects negative opening stock", async () => {
	const { pool, dbName, drop } = await createDisposableDb("valid");
	let verifyPool;
	try {
		await runMigrations(pool, MIGRATIONS_DIR);
		// runMigrations() closes the passed pool; open a fresh verification pool on the same disposable DB
		verifyPool = new Pool({ ...getAdminConnConfig(), database: dbName });

		// Confirm all four constraints exist and are validated on public.months
		const conRes = await verifyPool.query(
			`SELECT conname, convalidated
			 FROM pg_constraint
			 WHERE conrelid = 'public.months'::regclass
			   AND conname = ANY($1::text[])
			 ORDER BY conname`,
			[EXPECTED_CONSTRAINTS],
		);
		assert.equal(conRes.rows.length, 4);
		for (const row of conRes.rows) {
			assert.equal(row.convalidated, true, `Constraint ${row.conname} must be validated`);
		}

		// Confirm checksum recorded in schema_migrations matches file
		const migSql = fs.readFileSync(MIGRATION_024_PATH, "utf8");
		const expectedChecksum = computeFileChecksum(migSql);
		const migRow = await verifyPool.query(
			"SELECT version, checksum FROM schema_migrations WHERE version = $1",
			[MIGRATION_024_NAME],
		);
		assert.equal(migRow.rows.length, 1);
		assert.equal(migRow.rows[0].checksum, expectedChecksum);

		// Seed a user and lookup canonical schedule_id
		const uRes = await verifyPool.query(
			"INSERT INTO users (name, email, password_hash) VALUES ('Worker', 'm24@test.local', 'h') RETURNING id",
		);
		const userId = uRes.rows[0].id;
		const sRes = await verifyPool.query("SELECT id FROM schedules LIMIT 1");
		const scheduleId = sRes.rows[0].id;

		// Zero and positive opening stock succeed
		const mZero = await verifyPool.query(
			`INSERT INTO months (month, year, opening_rice, opening_dal, opening_oil, opening_salt, user_id, schedule_id)
			 VALUES (1, 2026, 0, 0, 0, 0, $1, $2) RETURNING id`,
			[userId, scheduleId],
		);
		const mPos = await verifyPool.query(
			`INSERT INTO months (month, year, opening_rice, opening_dal, opening_oil, opening_salt, user_id, schedule_id)
			 VALUES (2, 2026, 10.5, 4.25, 1000, 1.5, $1, $2) RETURNING id`,
			[userId, scheduleId],
		);
		assert.ok(mZero.rows[0].id);
		assert.ok(mPos.rows[0].id);

		// Negative opening stock rejected for each of the four commodities
		const negCases = [
			{ col: "opening_rice", values: [-0.001, 0, 0, 0], constraint: "chk_months_opening_rice_non_negative" },
			{ col: "opening_dal", values: [0, -1, 0, 0], constraint: "chk_months_opening_dal_non_negative" },
			{ col: "opening_oil", values: [0, 0, -50, 0], constraint: "chk_months_opening_oil_non_negative" },
			{ col: "opening_salt", values: [0, 0, 0, -0.5], constraint: "chk_months_opening_salt_non_negative" },
		];
		for (let i = 0; i < negCases.length; i++) {
			const c = negCases[i];
			await assert.rejects(
				() =>
					verifyPool.query(
						`INSERT INTO months (month, year, opening_rice, opening_dal, opening_oil, opening_salt, user_id, schedule_id)
						 VALUES ($1, 2026, $2, $3, $4, $5, $6, $7)`,
						[3 + i, ...c.values, userId, scheduleId],
					),
				(err) => err.code === "23514" && err.constraint === c.constraint,
				`Expected 23514 ${c.constraint} for negative ${c.col}`,
			);
		}

		// Negative *_received on daily_records remains permitted for stock loans/adjustments
		const drRes = await verifyPool.query(
			`INSERT INTO daily_records (month_id, date, status, rice_received, dal_received, oil_received, salt_received)
			 VALUES ($1, '2026-02-01', 'WORKING', -2.5, -0.5, -100, -0.1)
			 RETURNING rice_received, dal_received, oil_received, salt_received`,
			[mPos.rows[0].id],
		);
		assert.equal(Number(drRes.rows[0].rice_received), -2.5);
		assert.equal(Number(drRes.rows[0].dal_received), -0.5);
		assert.equal(Number(drRes.rows[0].oil_received), -100);
		assert.equal(Number(drRes.rows[0].salt_received), -0.1);
	} finally {
		if (verifyPool) await verifyPool.end().catch(() => {});
		await drop();
	}
});

test("M24-3: Existing negative opening stock stops constraint validation with diagnostic and leaves data untouched", async () => {
	const { pool, drop } = await createDisposableDb("invalid_existing");
	try {
		const uRes = await pool.query(
			"INSERT INTO users (name, email, password_hash) VALUES ('Legacy', 'm24legacy@test.local', 'h') RETURNING id",
		);
		const userId = uRes.rows[0].id;

		// Seed negative opening stock prior to migration 024
		const badRes = await pool.query(
			`INSERT INTO months (month, year, opening_rice, opening_dal, opening_oil, opening_salt, user_id)
			 VALUES (3, 2026, -3.25, 2, -10, 1, $1) RETURNING id`,
			[userId],
		);
		const badId = badRes.rows[0].id;

		const migSql = fs.readFileSync(MIGRATION_024_PATH, "utf8");
		await pool.query("BEGIN");
		await assert.rejects(
			() => pool.query(migSql),
			(err) => {
				assert.equal(err.code, "23514");
				assert.match(err.message, /MIGRATION_024_INVALID_OPENING_STOCK/);
				assert.match(err.message, /public\.months/);
				assert.match(err.message, new RegExp(`id=${badId}`));
				assert.match(err.message, /opening_rice=-3\.25/);
				assert.match(err.message, /opening_oil=-10/);
				return true;
			},
		);
		await pool.query("ROLLBACK");

		// Confirm data was NOT silently altered or deleted
		const checkRow = await pool.query(
			"SELECT opening_rice, opening_dal, opening_oil, opening_salt FROM months WHERE id = $1",
			[badId],
		);
		assert.equal(checkRow.rows.length, 1);
		assert.equal(Number(checkRow.rows[0].opening_rice), -3.25);
		assert.equal(Number(checkRow.rows[0].opening_dal), 2);
		assert.equal(Number(checkRow.rows[0].opening_oil), -10);
		assert.equal(Number(checkRow.rows[0].opening_salt), 1);

		// Confirm constraints were NOT left validated or partially applied after rollback
		const conRes = await pool.query(
			`SELECT conname FROM pg_constraint
			 WHERE conrelid = 'public.months'::regclass
			   AND conname = ANY($1::text[])`,
			[EXPECTED_CONSTRAINTS],
		);
		assert.equal(conRes.rows.length, 0);
	} finally {
		await drop();
	}
});

test("M24-4: Form 1 stock calculation with negative *_received loan adjustment remains unaffected", () => {
	const summary = calculateForm1MonthlySummary(
		{ rice: 20, dal: 10, oil: 500, salt: 5 },
		[
			{
				date: "2026-10-02", // Friday (Group 1)
				status: "WORKING",
				pregnant_mothers: 2,
				lactating_mothers: 2,
				boys_6m_3y: 4,
				girls_6m_3y: 4,
				boys_3y_6y: 4,
				girls_3y_6y: 4,
				rice_received: -2.5,
				dal_received: -0.5,
				oil_received: -40,
				salt_received: -0.1,
			},
		],
	);
	// Opening 20 + (-2.5) loan out = 17.5 available; usage = 4*0.11 + 16*0.05 = 1.24; remaining = 16.26
	assert.equal(summary.rice.used, 1.24);
	assert.equal(summary.rice.remaining, 16.26);
	assert.equal(summary.dal.used, 0);
	assert.equal(summary.dal.remaining, 9.5);
	assert.equal(summary.oil.used, 40);
	assert.equal(summary.oil.remaining, 420);
	assert.equal(summary.salt.used, 0.04);
	assert.equal(summary.salt.remaining, 4.86);
});
