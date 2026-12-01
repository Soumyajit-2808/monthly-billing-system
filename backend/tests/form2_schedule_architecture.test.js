/**
 * Milestone 8G-8A: Form 2 Schedule Architecture Unit & Static Verification Suite
 *
 * Strictly database-free test suite validating:
 * - Migration 014 SQL structure, fail-closed safety guards, constraint replacement, and registration
 * - billing.service.js Form 2 lookup contracts (schedule_id + menu_group, loadDefaultSchedule)
 * - billing.routes.js guest-summary & month-summary schedule propagation using mocked DB pools
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const express = require("express");

const billingService = require("../src/services/billing.service");
const billingRouter = require("../src/routes/billing.routes");
const {
	CANONICAL_MIGRATION_SEQUENCE,
	prepareMigrationExecutionSql,
} = require("../src/migrate");
const {
	CANONICAL_MIGRATIONS,
	MIGRATION_ALTERED_COLUMNS,
} = require("./harness/run_disposable_integration");

const MIGRATION_014_PATH = path.resolve(
	__dirname,
	"../migrations/014_form2_rates_menu_group.sql",
);
const MIGRATION_015_PATH = path.resolve(
	__dirname,
	"../migrations/015_immutable_billing_rate_snapshot.sql",
);

const APPROVED_LEGACY_RATE_ROWS = [
	{ category: "VEGETABLE", rate_status: "PREVIOUS", menu_group: "GROUP_2", schedule_id: 1, mother_rate: "0.23", child_rate: "0.11" },
	{ category: "VEGETABLE", rate_status: "CURRENT", menu_group: "GROUP_2", schedule_id: 1, mother_rate: "0.23", child_rate: "0.41" },
	{ category: "POTATO", rate_status: "PREVIOUS", menu_group: "GROUP_1", schedule_id: 1, mother_rate: "0.84", child_rate: "0.00" },
	{ category: "POTATO", rate_status: "CURRENT", menu_group: "GROUP_1", schedule_id: 1, mother_rate: "0.84", child_rate: "0.00" },
	{ category: "POTATO", rate_status: "PREVIOUS", menu_group: "GROUP_2", schedule_id: 1, mother_rate: "1.40", child_rate: "0.98" },
	{ category: "POTATO", rate_status: "CURRENT", menu_group: "GROUP_2", schedule_id: 1, mother_rate: "1.40", child_rate: "1.68" },
	{ category: "EGG", rate_status: "PREVIOUS", menu_group: "GROUP_1", schedule_id: 1, mother_rate: "6.50", child_rate: "6.50" },
	{ category: "EGG", rate_status: "CURRENT", menu_group: "GROUP_1", schedule_id: 1, mother_rate: "8.50", child_rate: "8.50" },
	{ category: "EGG", rate_status: "PREVIOUS", menu_group: "GROUP_2", schedule_id: 1, mother_rate: "6.50", child_rate: "3.25" },
	{ category: "EGG", rate_status: "CURRENT", menu_group: "GROUP_2", schedule_id: 1, mother_rate: "8.50", child_rate: "4.25" },
	{ category: "CHATU", rate_status: "PREVIOUS", menu_group: "GROUP_1", schedule_id: 1, mother_rate: "0.00", child_rate: "1.67" },
	{ category: "CHATU", rate_status: "CURRENT", menu_group: "GROUP_1", schedule_id: 1, mother_rate: "0.00", child_rate: "1.67" },
];

function makeScheduleRows({
	scheduleId = 1,
	code = "ICDS_WB_CENTRE_236_STD",
	name = "Standard Centre 236 Weekly Rotation",
	isActive = true,
} = {}) {
	const days = [
		[0, "SUNDAY"],
		[1, "GROUP_1"],
		[2, "GROUP_2"],
		[3, "GROUP_1"],
		[4, "GROUP_2"],
		[5, "GROUP_1"],
		[6, "GROUP_2"],
	];
	return days.map(([weekday, menu_group]) => ({
		schedule_id: scheduleId,
		schedule_code: code,
		schedule_name: name,
		schedule_is_active: isActive,
		weekday,
		menu_group,
	}));
}

async function sendRequest(app, method, reqPath, body = null) {
	return new Promise((resolve, reject) => {
		const server = http.createServer(app);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			const payload = body ? JSON.stringify(body) : null;
			const req = http.request(
				{
					hostname: "127.0.0.1",
					port,
					path: reqPath,
					method,
					headers: payload
						? {
								"Content-Type": "application/json",
								"Content-Length": Buffer.byteLength(payload),
							}
						: {},
				},
				(res) => {
					let raw = "";
					res.setEncoding("utf8");
					res.on("data", (chunk) => {
						raw += chunk;
					});
					res.on("end", () => {
						server.close(() => {
							try {
								resolve({ status: res.statusCode, body: JSON.parse(raw) });
							} catch (err) {
								resolve({ status: res.statusCode, body: raw });
							}
						});
					});
				},
			);
			req.on("error", (err) => {
				server.close(() => reject(err));
			});
			if (payload) req.write(payload);
			req.end();
		});
	});
}

test("8G-8A - 1. Migration 014 is registered in CANONICAL_MIGRATION_SEQUENCE and disposable harness", () => {
	assert.ok(fs.existsSync(MIGRATION_014_PATH), "014_form2_rates_menu_group.sql must exist");

	const idx13 = CANONICAL_MIGRATION_SEQUENCE.indexOf("013_account_lifecycle.sql");
	const idx14 = CANONICAL_MIGRATION_SEQUENCE.indexOf("014_form2_rates_menu_group.sql");
	assert.ok(idx13 >= 0, "013_account_lifecycle.sql must be registered");
	assert.strictEqual(idx14, idx13 + 1, "014_form2_rates_menu_group.sql must follow 013_account_lifecycle.sql");
	assert.strictEqual(
		CANONICAL_MIGRATIONS.indexOf("014_form2_rates_menu_group.sql"),
		idx13 + 1,
	);
	assert.ok(
		MIGRATION_ALTERED_COLUMNS.some(
			(c) => c.table === "form_2_rates" && c.column === "menu_group",
		),
		"MIGRATION_ALTERED_COLUMNS must include form_2_rates.menu_group",
	);
});

test("8G-8A - 2. Migration 014 SQL passes migrate.js transaction wrapper rules cleanly", () => {
	const sql = fs.readFileSync(MIGRATION_014_PATH, "utf8");
	const prepared = prepareMigrationExecutionSql("014_form2_rates_menu_group.sql", sql);
	assert.strictEqual(prepared, sql);
});

function assertMigration014StatementOrder(sql) {
	const conflictCheckMatch = sql.match(/IF v_conflict_count > 0 THEN/i);
	const dropOldMatch = sql.match(/EXECUTE format\('ALTER TABLE form_2_rates DROP CONSTRAINT %I', v_conname\)/i);
	const consolidateMatch = sql.match(/UPDATE form_2_rates\s+SET schedule_id = 1,\s+menu_group = 'GROUP_2'/i);
	const addNewUniqueMatch = sql.match(/ADD CONSTRAINT uq_form_2_rates_cat_status_sched_group\s+UNIQUE \(category, rate_status, schedule_id, menu_group\)/i);

	assert.ok(conflictCheckMatch, "Migration 014 must include pre-consolidation conflict check");
	assert.ok(dropOldMatch, "Migration 014 must dynamically drop legacy 3-column unique constraint");
	assert.ok(consolidateMatch, "Migration 014 must consolidate GROUP_2 rows onto schedule_id = 1");
	assert.ok(addNewUniqueMatch, "Migration 014 must create 4-column unique constraint");

	assert.ok(
		conflictCheckMatch.index < dropOldMatch.index,
		"Pre-consolidation conflict check must execute before dropping legacy unique constraint",
	);
	assert.ok(
		dropOldMatch.index < consolidateMatch.index,
		"Legacy 3-column unique constraint must be dropped BEFORE consolidating GROUP_2 rows onto schedule_id = 1",
	);
	assert.ok(
		consolidateMatch.index < addNewUniqueMatch.index,
		"New 4-column unique constraint must be created AFTER GROUP_2 row reconciliation",
	);
}

test("8G-8A - 3. Migration 014 enforces fail-closed reconciliation, statement ordering, constraints, and safe schedule deactivation", () => {
	const sql = fs.readFileSync(MIGRATION_014_PATH, "utf8");

	// Column & safety checks
	assert.match(sql, /ADD COLUMN IF NOT EXISTS menu_group VARCHAR\(20\)/i);
	assert.match(sql, /WHERE schedule_id IS NULL/i);
	assert.match(sql, /category NOT IN \('VEGETABLE', 'POTATO', 'EGG', 'CHATU'\)/i);
	assert.match(sql, /rate_status NOT IN \('CURRENT', 'PREVIOUS'\)/i);
	assert.match(sql, /WHERE code = 'ICDS_WB_CENTRE_236_STD'/i);
	assert.match(sql, /IF v_total_rows = 0 THEN/i);
	assert.match(sql, /IF v_total_rows <> 12 THEN/i);

	// Exact 12-row reconciliation preserving monetary rates and schedule id=2 preservation + deactivation
	assert.match(sql, /WHERE id IN \(3, 4, 7, 8, 11, 12\)/i);
	assert.match(sql, /WHERE id IN \(1, 2, 5, 6, 9, 10\)/i);
	assert.match(sql, /UPDATE schedules\s+SET is_active = FALSE\s+WHERE id = 2/i);
	assert.doesNotMatch(sql, /DELETE\s+FROM\s+schedules/i);

	// Constraints, pg_constraint dynamic discovery, FK verification, and grants
	assert.match(sql, /ALTER COLUMN schedule_id SET NOT NULL/i);
	assert.match(sql, /ALTER COLUMN menu_group SET NOT NULL/i);
	assert.match(sql, /CHECK \(menu_group IN \('GROUP_1', 'GROUP_2'\)\)/i);
	assert.match(sql, /FROM pg_constraint c/i);
	assert.match(sql, /DROP CONSTRAINT %I/i);
	assert.match(sql, /UNIQUE \(category, rate_status, schedule_id, menu_group\)/i);
	assert.match(sql, /GRANT SELECT ON schedules, schedule_days, form_2_rates TO billing_func_owner/i);

	// Verify strict execution order: pre-check -> drop old 3-col unique -> GROUP_2 consolidation -> add new 4-col unique
	assertMigration014StatementOrder(sql);

	// Regression guard: prove order assertion fails if drop is moved below consolidation UPDATE
	const brokenSql = [
		"IF v_conflict_count > 0 THEN RAISE EXCEPTION 'x'; END IF;",
		"UPDATE form_2_rates SET schedule_id = 1, menu_group = 'GROUP_2' WHERE id IN (1);",
		"EXECUTE format('ALTER TABLE form_2_rates DROP CONSTRAINT %I', v_conname);",
		"ADD CONSTRAINT uq_form_2_rates_cat_status_sched_group UNIQUE (category, rate_status, schedule_id, menu_group);",
	].join("\n");
	assert.throws(
		() => assertMigration014StatementOrder(brokenSql),
		/dropped BEFORE consolidating/,
	);
});

test("8G-8A - 4. getAllForm2Rates queries by schedule_id without schedules.name and keys by menu_group", async () => {
	const captured = [];
	const mockClient = {
		query: async (sql, params) => {
			captured.push({ sql, params });
			return { rows: APPROVED_LEGACY_RATE_ROWS };
		},
	};

	const ratesMap = await billingService.getAllForm2Rates(1, mockClient);
	assert.strictEqual(captured.length, 1);
	assert.deepStrictEqual(captured[0].params, [1]);
	assert.doesNotMatch(captured[0].sql, /schedules/i);
	assert.match(captured[0].sql, /WHERE\s+r\.schedule_id\s*=\s*\$1/i);
	assert.strictEqual(ratesMap.size, 12);
	assert.strictEqual(ratesMap.get("EGG_CURRENT_GROUP_1").child_rate, "8.50");
	assert.strictEqual(ratesMap.get("EGG_CURRENT_GROUP_2").child_rate, "4.25");
});

test("8G-8A - 5. getAllForm2Rates fails closed on missing or invalid scheduleId", async () => {
	const mockClient = {
		query: async () => {
			throw new Error("DB query must not run on invalid scheduleId");
		},
	};

	for (const badId of [undefined, null, "", 0, -1, 1.5, "abc"]) {
		await assert.rejects(
			() => billingService.getAllForm2Rates(badId, mockClient),
			/MISSING_SCHEDULE_ID|INVALID_SCHEDULE_ID/,
		);
	}
});

test("8G-8A - 6. getAllForm2Rates fails closed on invalid row menu_group", async () => {
	const mockClient = {
		query: async () => ({
			rows: [
				{
					category: "EGG",
					rate_status: "CURRENT",
					menu_group: "SUNDAY",
					schedule_id: 1,
					mother_rate: "8.50",
					child_rate: "8.50",
				},
			],
		}),
	};

	await assert.rejects(
		() => billingService.getAllForm2Rates(1, mockClient),
		/INVALID_MENU_GROUP/,
	);
});

test("8G-8A - 7. getForm2RateFromMap resolves distinct GROUP_1 and GROUP_2 rates for same category/status", () => {
	const ratesMap = new Map(
		APPROVED_LEGACY_RATE_ROWS.map((r) => [`${r.category}_${r.rate_status}_${r.menu_group}`, r]),
	);

	const g1Potato = billingService.getForm2RateFromMap(ratesMap, "POTATO", "CURRENT", "GROUP_1");
	const g2Potato = billingService.getForm2RateFromMap(ratesMap, "POTATO", "CURRENT", "GROUP_2");

	assert.strictEqual(Number(g1Potato.mother_rate), 0.84);
	assert.strictEqual(Number(g1Potato.child_rate), 0.0);
	assert.strictEqual(Number(g2Potato.mother_rate), 1.4);
	assert.strictEqual(Number(g2Potato.child_rate), 1.68);
});

test("8G-8A - 8. getForm2RateFromMap fails closed on invalid menuGroup or missing key", () => {
	const ratesMap = new Map();
	assert.throws(
		() => billingService.getForm2RateFromMap(ratesMap, "EGG", "CURRENT", "SUNDAY"),
		/INVALID_MENU_GROUP/,
	);
	assert.throws(
		() => billingService.getForm2RateFromMap(ratesMap, "EGG", "CURRENT", "GROUP_1"),
		/Form 2 rate not found/,
	);
});

test("8G-8A - 9. getForm2Rate queries by (category, rate_status, menu_group, schedule_id)", async () => {
	const captured = [];
	const mockClient = {
		query: async (sql, params) => {
			captured.push({ sql, params });
			return {
				rows: [
					{
						category: "VEGETABLE",
						rate_status: "CURRENT",
						menu_group: "GROUP_2",
						schedule_id: 5,
						mother_rate: "0.23",
						child_rate: "0.41",
					},
				],
			};
		},
	};

	const rate = await billingService.getForm2Rate(
		"VEGETABLE",
		"CURRENT",
		"GROUP_2",
		5,
		mockClient,
	);
	assert.strictEqual(captured.length, 1);
	assert.doesNotMatch(captured[0].sql, /schedules/i);
	assert.deepStrictEqual(captured[0].params, ["VEGETABLE", "CURRENT", "GROUP_2", 5]);
	assert.strictEqual(rate.menu_group, "GROUP_2");
	assert.strictEqual(rate.schedule_id, 5);
});

test("8G-8A - 10. getForm2Rate fails closed on invalid inputs or empty result", async () => {
	const mockEmpty = { query: async () => ({ rows: [] }) };
	await assert.rejects(
		() => billingService.getForm2Rate("EGG", "CURRENT", "GROUP_1", null, mockEmpty),
		/MISSING_SCHEDULE_ID/,
	);
	await assert.rejects(
		() => billingService.getForm2Rate("EGG", "CURRENT", "GROUP_3", 1, mockEmpty),
		/INVALID_MENU_GROUP/,
	);
	await assert.rejects(
		() => billingService.getForm2Rate("EGG", "CURRENT", "GROUP_1", 1, mockEmpty),
		/Form 2 rate not found for EGG, CURRENT, GROUP_1, schedule 1/,
	);
});

test("8G-8A - 11. loadDefaultSchedule resolves canonical schedule by code regardless of numeric id", async () => {
	const captured = [];
	const mockClient = {
		query: async (sql, params) => {
			captured.push({ sql, params });
			return { rows: makeScheduleRows({ scheduleId: 42 }) };
		},
	};

	const cfg = await billingService.loadDefaultSchedule(mockClient);
	assert.strictEqual(captured.length, 1);
	assert.deepStrictEqual(captured[0].params, ["ICDS_WB_CENTRE_236_STD"]);
	assert.strictEqual(cfg.scheduleId, 42);
	assert.strictEqual(cfg.scheduleCode, "ICDS_WB_CENTRE_236_STD");
	assert.strictEqual(cfg.weekdayMap.size, 7);
	assert.strictEqual(cfg.weekdayMap.get(1), "GROUP_1");
	assert.strictEqual(cfg.weekdayMap.get(2), "GROUP_2");
	assert.strictEqual(cfg.weekdayMap.get(0), "SUNDAY");
});

test("8G-8A - 12. loadDefaultSchedule fails closed when canonical schedule is missing", async () => {
	const mockClient = { query: async () => ({ rows: [] }) };
	await assert.rejects(
		() => billingService.loadDefaultSchedule(mockClient),
		/DEFAULT_SCHEDULE_NOT_FOUND/,
	);
});

test("8G-8A - 13. loadDefaultSchedule fails closed when canonical schedule is inactive", async () => {
	const mockClient = {
		query: async () => ({ rows: makeScheduleRows({ isActive: false }) }),
	};
	await assert.rejects(
		() => billingService.loadDefaultSchedule(mockClient),
		/DEFAULT_SCHEDULE_INACTIVE/,
	);
});

test("8G-8A - 14. loadDefaultSchedule fails closed on incomplete, duplicate, or invalid schedule_days", async () => {
	const incompleteClient = {
		query: async () => ({ rows: makeScheduleRows().slice(0, 6) }),
	};
	await assert.rejects(
		() => billingService.loadDefaultSchedule(incompleteClient),
		/INCOMPLETE_SCHEDULE_DAYS/,
	);

	const dupRows = makeScheduleRows();
	dupRows[6] = { ...dupRows[6], weekday: 1 };
	await assert.rejects(
		() => billingService.loadDefaultSchedule({ query: async () => ({ rows: dupRows }) }),
		/DUPLICATE_SCHEDULE_DAY/,
	);

	const badGroupRows = makeScheduleRows();
	badGroupRows[1] = { ...badGroupRows[1], menu_group: "GROUP_99" };
	await assert.rejects(
		() => billingService.loadDefaultSchedule({ query: async () => ({ rows: badGroupRows }) }),
		/INVALID_SCHEDULE_MENU_GROUP/,
	);
});

test("8G-8A - 15. calculateForm2Commodity queries by scheduleConfig.scheduleId when ratesMap is null", async () => {
	const calls = [];
	const mockClient = {
		query: async (_sql, params) => {
			calls.push(params);
			return { rows: [{ mother_rate: "8.50", child_rate: "4.25" }] };
		},
	};
	const cfg = await billingService.loadDefaultSchedule({
		query: async () => ({ rows: makeScheduleRows({ scheduleId: 7 }) }),
	});

	// 2026-10-01 is Thursday -> GROUP_2
	const cost = await billingService.calculateForm2Commodity(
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
		"EGG",
		"CURRENT",
		null,
		cfg,
		mockClient,
	);
	assert.deepStrictEqual(calls, [["EGG", "CURRENT", "GROUP_2", 7]]);
	assert.strictEqual(cost, 102);
});

test("8G-8A - 16. calculateForm2Commodity fails closed without ratesMap and scheduleId", async () => {
	await assert.rejects(
		() =>
			billingService.calculateForm2Commodity(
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
				"EGG",
				"CURRENT",
				null,
				null,
			),
		/MISSING_SCHEDULE_ID/,
	);
});

test("8G-8A - 17. calculateForm2DailySummary uses menu_group on same schedule for GROUP_1, GROUP_2, and HOLIDAY/SUNDAY", async () => {
	const ratesMap = new Map(
		APPROVED_LEGACY_RATE_ROWS.map((r) => [`${r.category}_${r.rate_status}_${r.menu_group}`, r]),
	);
	const cfg = await billingService.loadDefaultSchedule({
		query: async () => ({ rows: makeScheduleRows({ scheduleId: 1 }) }),
	});

	const thu = await billingService.calculateForm2DailySummary(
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
		"CURRENT",
		ratesMap,
		cfg,
	);
	assert.strictEqual(thu.schedule, "GROUP_2");
	assert.strictEqual(thu.vegetables, 7.48);
	assert.strictEqual(thu.potato, 32.48);
	assert.strictEqual(thu.egg, 102);
	assert.strictEqual(thu.chatu, 0);
	assert.strictEqual(thu.total, 141.96);

	const fri = await billingService.calculateForm2DailySummary(
		{
			date: "2026-10-02",
			status: "WORKING",
			pregnant_mothers: 2,
			lactating_mothers: 2,
			boys_6m_3y: 7,
			girls_6m_3y: 4,
			boys_3y_6y: 2,
			girls_3y_6y: 3,
		},
		"CURRENT",
		ratesMap,
		cfg,
	);
	assert.strictEqual(fri.schedule, "GROUP_1");
	assert.strictEqual(fri.vegetables, 0);
	assert.strictEqual(fri.potato, 3.36);
	assert.strictEqual(fri.egg, 170);
	assert.strictEqual(fri.chatu, 26.72);
	assert.strictEqual(fri.total, 200.08);

	const sunWorking = await billingService.calculateForm2DailySummary(
		{
			date: "2026-10-04",
			status: "WORKING",
			pregnant_mothers: 2,
			lactating_mothers: 2,
			boys_6m_3y: 7,
			girls_6m_3y: 4,
			boys_3y_6y: 2,
			girls_3y_6y: 3,
		},
		"CURRENT",
		ratesMap,
		cfg,
	);
	assert.strictEqual(sunWorking.schedule, "GROUP_2");
	assert.strictEqual(sunWorking.vegetables, 7.48);
	assert.strictEqual(sunWorking.potato, 32.48);
	assert.strictEqual(sunWorking.egg, 102);
	assert.strictEqual(sunWorking.chatu, 0);
	assert.strictEqual(sunWorking.total, 141.96);

	const sunHoliday = await billingService.calculateForm2DailySummary(
		{
			date: "2026-10-04",
			status: "HOLIDAY",
			pregnant_mothers: 0,
			lactating_mothers: 0,
			boys_6m_3y: 0,
			girls_6m_3y: 0,
			boys_3y_6y: 0,
			girls_3y_6y: 0,
		},
		"CURRENT",
		ratesMap,
		cfg,
	);
	assert.strictEqual(sunHoliday.schedule, null);
	assert.strictEqual(sunHoliday.vegetables, 0);
	assert.strictEqual(sunHoliday.potato, 0);
	assert.strictEqual(sunHoliday.egg, 0);
	assert.strictEqual(sunHoliday.chatu, 0);
	assert.strictEqual(sunHoliday.total, 0);
});

test("8G-8A - 18. calculateMonthlyForm2Summary and calculateForm2DailyLedger load by scheduleConfig.scheduleId and fail closed if missing", async () => {
	await assert.rejects(
		() => billingService.calculateMonthlyForm2Summary([], "CURRENT", null, null),
		/MISSING_SCHEDULE_ID/,
	);
	await assert.rejects(
		() => billingService.calculateForm2DailyLedger([], "CURRENT", null, null),
		/MISSING_SCHEDULE_ID/,
	);

	const seenScheduleIds = [];
	const mockClient = {
		query: async (_sql, [scheduleId]) => {
			seenScheduleIds.push(scheduleId);
			return { rows: APPROVED_LEGACY_RATE_ROWS };
		},
	};
	const cfg = await billingService.loadDefaultSchedule({
		query: async () => ({ rows: makeScheduleRows({ scheduleId: 1 }) }),
	});
	const recs = [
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
	];

	const monthly = await billingService.calculateMonthlyForm2Summary(recs, "CURRENT", null, cfg, mockClient);
	const ledger = await billingService.calculateForm2DailyLedger(recs, "CURRENT", null, cfg, mockClient);
	assert.deepStrictEqual(seenScheduleIds, [1, 1]);
	assert.strictEqual(monthly.total, 141.96);
	assert.strictEqual(ledger[0].total, 141.96);
});

test("8G-8A - 19. Non-default schedule isolation guarantees scheduleId=9 uses its own rates", async () => {
	const customScheduleRows = [
		{ category: "POTATO", rate_status: "CURRENT", menu_group: "GROUP_1", schedule_id: 9, mother_rate: "10.00", child_rate: "5.00" },
		{ category: "EGG", rate_status: "CURRENT", menu_group: "GROUP_1", schedule_id: 9, mother_rate: "20.00", child_rate: "10.00" },
		{ category: "CHATU", rate_status: "CURRENT", menu_group: "GROUP_1", schedule_id: 9, mother_rate: "0.00", child_rate: "2.00" },
	];
	const mockClient = {
		query: async (_sql, [scheduleId]) => {
			if (scheduleId !== 9) throw new Error(`Expected schedule 9, got ${scheduleId}`);
			return { rows: customScheduleRows };
		},
	};
	const cfg = {
		scheduleId: 9,
		weekdayMap: new Map([
			[0, "SUNDAY"],
			[1, "GROUP_1"],
			[2, "GROUP_2"],
			[3, "GROUP_1"],
			[4, "GROUP_2"],
			[5, "GROUP_1"],
			[6, "GROUP_2"],
		]),
	};
	const summary = await billingService.calculateMonthlyForm2Summary(
		[
			{
				date: "2026-10-02", // Friday -> GROUP_1
				status: "WORKING",
				pregnant_mothers: 1,
				lactating_mothers: 0,
				boys_6m_3y: 1,
				girls_6m_3y: 0,
				boys_3y_6y: 0,
				girls_3y_6y: 0,
			},
		],
		"CURRENT",
		null,
		cfg,
		mockClient,
	);
	assert.strictEqual(summary.potato, 15);
	assert.strictEqual(summary.egg, 30);
	assert.strictEqual(summary.chatu, 2);
	assert.strictEqual(summary.total, 47);
});

test("8G-8A - 20. POST /api/billing/guest-summary resolves default schedule from DB and computes Form 1 + Form 2", async () => {
	const queriedSql = [];
	const mockPool = {
		query: async (sql, params) => {
			queriedSql.push({ sql, params });
			if (sql.includes("WHERE s.code = $1")) {
				return { rows: makeScheduleRows({ scheduleId: 11 }) };
			}
			if (sql.includes("FROM form_2_rates r")) {
				assert.deepStrictEqual(params, [11]);
				return { rows: APPROVED_LEGACY_RATE_ROWS.map((r) => ({ ...r, schedule_id: 11 })) };
			}
			throw new Error(`Unexpected query in /guest-summary: ${sql}`);
		},
	};

	const app = express();
	app.use(express.json());
	app.use("/api/billing", billingRouter.createBillingRouter({ pool: mockPool }));

	const res = await sendRequest(app, "POST", "/api/billing/guest-summary", {
		month: 10,
		year: 2026,
		rateStatus: "CURRENT",
		opening_stock: { rice: 100, dal: 50, oil: 5000, salt: 10 },
		records: [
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
			{
				date: "2026-10-02",
				status: "WORKING",
				pregnant_mothers: 2,
				lactating_mothers: 2,
				boys_6m_3y: 7,
				girls_6m_3y: 4,
				boys_3y_6y: 2,
				girls_3y_6y: 3,
			},
		],
	});

	assert.strictEqual(res.status, 200);
	assert.strictEqual(res.body.status, "ok");
	assert.strictEqual(res.body.form2.total, 342.04);
	assert.strictEqual(res.body.form2Daily[0].schedule, "GROUP_2");
	assert.strictEqual(res.body.form2Daily[1].schedule, "GROUP_1");
	assert.ok(queriedSql.some((q) => q.sql.includes("WHERE s.code = $1")));
	const form2RateQueries = queriedSql.filter((q) => q.sql.includes("FROM form_2_rates r"));
	assert.strictEqual(
		form2RateQueries.length,
		1,
		"POST /api/billing/guest-summary must load Form 2 rate map exactly once per request",
	);
	assert.match(form2RateQueries[0].sql, /WHERE r\.schedule_id = \$1/);
});

test("8G-8A - 21. POST /api/billing/guest-summary fails closed (500) when default schedule is inactive or missing", async () => {
	const mockPool = {
		query: async () => ({ rows: makeScheduleRows({ isActive: false }) }),
	};

	const app = express();
	app.use(express.json());
	app.use("/api/billing", billingRouter.createBillingRouter({ pool: mockPool }));

	const res = await sendRequest(app, "POST", "/api/billing/guest-summary", {
		month: 10,
		year: 2026,
		rateStatus: "CURRENT",
		opening_stock: { rice: 100, dal: 50, oil: 5000, salt: 10 },
		records: [
			{
				date: "2026-10-01",
				status: "WORKING",
				pregnant_mothers: 1,
				lactating_mothers: 0,
				boys_6m_3y: 1,
				girls_6m_3y: 0,
				boys_3y_6y: 0,
				girls_3y_6y: 0,
			},
		],
	});

	assert.strictEqual(res.status, 500);
	assert.strictEqual(res.body.status, "error");
	assert.strictEqual(res.body.message, "Failed to calculate guest billing summary");
});

test("8G-8A - 22. Authenticated GET month summary passes month scheduleId through billing route cleanly", async () => {
	const jwt = require("jsonwebtoken");
	const originalSecret = process.env.JWT_SECRET;
	process.env.JWT_SECRET = process.env.JWT_SECRET || "unit-test-secret";

	try {
		const token = jwt.sign(
			{ userId: 7, role: "AWW", tokenVersion: 1 },
			process.env.JWT_SECRET,
		);
		const seenRateScheduleIds = [];

		const mockPool = {
			query: async (sql, params) => {
				if (sql.includes("FROM users")) {
					return { rows: [{ is_active: true, role: "AWW", token_version: 1 }] };
				}
				if (sql.includes("FROM months") && sql.includes("AND user_id = $2")) {
					return {
						rows: [
							{
								id: 99,
								month: 10,
								year: 2026,
								opening_rice: "100",
								opening_dal: "50",
								opening_oil: "5000",
								opening_salt: "10",
							},
						],
					};
				}
				if (sql.includes("FROM daily_records")) {
					return {
						rows: [
							{
								id: 1,
								month_id: 99,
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
						],
					};
				}
				if (sql.includes("FROM months m") && sql.includes("LEFT JOIN schedule_days")) {
					return {
						rows: makeScheduleRows({ scheduleId: 15 }).map((r) => ({
							...r,
							month_id: 99,
							calendar_source: "ICDS_TEST",
							calendar_revision: "1.0",
							formula_version: "1.0",
						})),
					};
				}
				if (sql.includes("FROM form_2_rates r")) {
					seenRateScheduleIds.push(params[0]);
					return { rows: APPROVED_LEGACY_RATE_ROWS.map((r) => ({ ...r, schedule_id: 15 })) };
				}
				throw new Error(`Unexpected query in GET summary: ${sql}`);
			},
		};

		// Inject mocked pool for auth middleware requireActiveUser lookup via clean module reload
		const dbModulePath = require.resolve("../db");
		const authMwPath = require.resolve("../src/middleware/auth.middleware");
		const billingRoutesPath = require.resolve("../src/routes/billing.routes");
		const originalDbEntry = require.cache[dbModulePath];
		const originalAuthEntry = require.cache[authMwPath];
		const originalRoutesEntry = require.cache[billingRoutesPath];

		require.cache[dbModulePath] = {
			id: dbModulePath,
			filename: dbModulePath,
			loaded: true,
			exports: mockPool,
		};
		delete require.cache[authMwPath];
		delete require.cache[billingRoutesPath];

		try {
			const isolatedBillingRouter = require("../src/routes/billing.routes");
			const app = express();
			app.use("/api/months/:monthId/summary", isolatedBillingRouter.createBillingRouter({ pool: mockPool }));

			const res = await new Promise((resolve, reject) => {
				const server = http.createServer(app);
				server.listen(0, "127.0.0.1", () => {
					const { port } = server.address();
					const req = http.request(
						{
							hostname: "127.0.0.1",
							port,
							path: "/api/months/99/summary?rateStatus=CURRENT",
							method: "GET",
							headers: { Authorization: `Bearer ${token}` },
						},
						(r) => {
							let raw = "";
							r.on("data", (c) => { raw += c; });
							r.on("end", () => {
								server.close(() => resolve({ status: r.statusCode, body: JSON.parse(raw) }));
							});
						},
					);
					req.on("error", (err) => server.close(() => reject(err)));
					req.end();
				});
			});

			assert.strictEqual(res.status, 200);
			assert.strictEqual(res.body.status, "ok");
			assert.strictEqual(res.body.month.scheduleId, 15);
			assert.strictEqual(res.body.form2.total, 141.96);
			assert.deepStrictEqual(
				seenRateScheduleIds,
				[15],
				"GET month summary must load Form 2 rate map exactly once per request",
			);
		} finally {
			if (originalDbEntry) require.cache[dbModulePath] = originalDbEntry;
			else delete require.cache[dbModulePath];
			if (originalAuthEntry) require.cache[authMwPath] = originalAuthEntry;
			else delete require.cache[authMwPath];
			if (originalRoutesEntry) require.cache[billingRoutesPath] = originalRoutesEntry;
			else delete require.cache[billingRoutesPath];
		}
	} finally {
		if (originalSecret === undefined) {
			delete process.env.JWT_SECRET;
		} else {
			process.env.JWT_SECRET = originalSecret;
		}
	}
});

function createMockMonthsPool({ monthRow, scheduleRow }) {
	const calls = [];
	const mockClient = {
		query: async (sql, params) => {
			calls.push({ sql, params });
			if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
				return { rows: [] };
			}
			if (sql.includes("pg_advisory_xact_lock")) {
				return { rows: [] };
			}
			if (sql.includes("SELECT id, user_id, status FROM months")) {
				return { rows: monthRow ? [monthRow] : [] };
			}
			if (sql.includes("FROM schedules WHERE id = $1")) {
				return { rows: scheduleRow ? [scheduleRow] : [] };
			}
			if (sql.includes("UPDATE months")) {
				return {
					rows: [
						{
							id: monthRow.id,
							month: 10,
							year: 2026,
							status: "DRAFT",
							schedule_id: params[0],
							calendar_source: params[1] || "ICDS_WB",
							calendar_revision: params[2] || 1,
							formula_version: params[3] || 1,
						},
					],
				};
			}
			throw new Error(`Unexpected SQL in mockMonthsPool: ${sql}`);
		},
		release: () => {},
	};

	return {
		calls,
		pool: {
			connect: async () => mockClient,
		},
	};
}

function createMockRes() {
	return {
		statusCode: 200,
		body: null,
		status(code) {
			this.statusCode = code;
			return this;
		},
		json(payload) {
			this.body = payload;
			return this;
		},
	};
}

test("8G-8B-1 - 23. Draft month schedule assignment succeeds when target schedule is active", async () => {
	const monthsRouter = require("../src/routes/months.routes");
	const { pool, calls } = createMockMonthsPool({
		monthRow: { id: 10, user_id: 7, status: "DRAFT" },
		scheduleRow: { id: 1, is_active: true },
	});

	const req = {
		user: { userId: 7 },
		params: { monthId: "10" },
		body: { schedule_id: 1 },
	};
	const res = createMockRes();

	await monthsRouter.updateDraftMonthSchedule(req, res, pool);

	assert.strictEqual(res.statusCode, 200);
	assert.strictEqual(res.body.status, "ok");
	assert.strictEqual(res.body.month.schedule_id, 1);
	assert.ok(calls.some((c) => c.sql === "COMMIT"));
	assert.ok(calls.some((c) => c.sql.includes("UPDATE months")));
});

test("8G-8B-1 - 24. Draft month schedule assignment rejects inactive or nonexistent schedule", async () => {
	const monthsRouter = require("../src/routes/months.routes");

	// Inactive schedule (e.g., legacy schedule_id = 2 deactivated by Migration 014)
	const inactiveMock = createMockMonthsPool({
		monthRow: { id: 10, user_id: 7, status: "DRAFT" },
		scheduleRow: { id: 2, is_active: false },
	});
	const resInactive = createMockRes();
	await monthsRouter.updateDraftMonthSchedule(
		{ user: { userId: 7 }, params: { monthId: "10" }, body: { schedule_id: 2 } },
		resInactive,
		inactiveMock.pool,
	);
	assert.strictEqual(resInactive.statusCode, 400);
	assert.match(resInactive.body.message, /INACTIVE_SCHEDULE/);
	assert.ok(inactiveMock.calls.some((c) => c.sql === "ROLLBACK"));
	assert.ok(!inactiveMock.calls.some((c) => c.sql.includes("UPDATE months")));

	// Missing schedule
	const missingMock = createMockMonthsPool({
		monthRow: { id: 10, user_id: 7, status: "DRAFT" },
		scheduleRow: null,
	});
	const resMissing = createMockRes();
	await monthsRouter.updateDraftMonthSchedule(
		{ user: { userId: 7 }, params: { monthId: "10" }, body: { schedule_id: 999 } },
		resMissing,
		missingMock.pool,
	);
	assert.strictEqual(resMissing.statusCode, 404);
	assert.match(resMissing.body.message, /Schedule not found/);
	assert.ok(missingMock.calls.some((c) => c.sql === "ROLLBACK"));
});

test("8G-8B-1 - 25. loadMonthSchedule continues to support historical months referencing an inactive schedule", async () => {
	const mockClient = {
		query: async () => ({
			rows: makeScheduleRows({
				scheduleId: 2,
				code: "LEGACY_HIST",
				name: "Historical Schedule",
				isActive: false,
			}).map((r) => ({
				...r,
				month_id: 55,
				calendar_source: "ICDS_HIST",
				calendar_revision: "1.0",
				formula_version: "1.0",
			})),
		}),
	};

	const cfg = await billingService.loadMonthSchedule(55, mockClient);
	assert.strictEqual(cfg.monthId, 55);
	assert.strictEqual(cfg.scheduleId, 2);
	assert.strictEqual(cfg.weekdayMap.size, 7);
});

test("8G-8B-1 - 26. loadDefaultSchedule rejects out-of-range weekday and calculateForm2DailySummary rejects missing scheduleId without ratesMap", async () => {
	const outOfRangeRows = makeScheduleRows();
	outOfRangeRows[0] = { ...outOfRangeRows[0], weekday: 7 };
	await assert.rejects(
		() => billingService.loadDefaultSchedule({ query: async () => ({ rows: outOfRangeRows }) }),
		/INVALID_SCHEDULE_DAY/,
	);

	await assert.rejects(
		() =>
			billingService.calculateForm2DailySummary(
				{
					date: "2026-10-01",
					status: "WORKING",
					pregnant_mothers: 1,
					lactating_mothers: 0,
					boys_6m_3y: 1,
					girls_6m_3y: 0,
					boys_3y_6y: 0,
					girls_3y_6y: 0,
				},
				"CURRENT",
				null,
				null,
			),
		/MISSING_SCHEDULE_ID/,
	);
});

function createMockCreateMonthPool({ scheduleRow = null, defaultScheduleRows = null } = {}) {
	const calls = [];
	const mockClient = {
		query: async (sql, params) => {
			calls.push({ sql, params });
			if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
				return { rows: [] };
			}
			if (sql.includes("FROM schedules WHERE id = $1")) {
				return { rows: scheduleRow ? [scheduleRow] : [] };
			}
			if (sql.includes("WHERE s.code = $1")) {
				return { rows: defaultScheduleRows || [] };
			}
			if (sql.includes("INSERT INTO months")) {
				return {
					rows: [
						{
							id: 101,
							month: params[0],
							year: params[1],
							opening_rice: params[2],
							opening_dal: params[3],
							opening_oil: params[4],
							opening_salt: params[5],
							user_id: params[6],
							schedule_id: params[7],
							calendar_source: params[8],
							calendar_revision: params[9],
							formula_version: params[10],
						},
					],
				};
			}
			throw new Error(`Unexpected SQL in createMockCreateMonthPool: ${sql}`);
		},
		release: () => {},
	};

	return {
		calls,
		pool: {
			connect: async () => mockClient,
		},
	};
}

test("8G-8B-2 - 27. POST /api/months creates month when explicitly supplied schedule is active", async () => {
	const monthsRouter = require("../src/routes/months.routes");
	const { pool, calls } = createMockCreateMonthPool({
		scheduleRow: { id: 5, is_active: true },
	});

	const req = {
		user: { userId: 7 },
		body: {
			month: 10,
			year: 2026,
			opening_rice: 50,
			opening_dal: 20,
			opening_oil: 5000,
			opening_salt: 5,
			schedule_id: 5,
		},
	};
	const res = createMockRes();

	await monthsRouter.createMonth(req, res, pool);

	assert.strictEqual(res.statusCode, 201);
	assert.strictEqual(res.body.status, "ok");
	assert.strictEqual(res.body.message, "Month created successfully");
	assert.strictEqual(res.body.month.schedule_id, 5);
	assert.ok(calls.some((c) => c.sql === "COMMIT"));
	const insertCall = calls.find((c) => c.sql.includes("INSERT INTO months"));
	assert.ok(insertCall);
	assert.strictEqual(insertCall.params[7], 5);
});

test("8G-8B-2 - 28. POST /api/months rejects explicitly supplied inactive schedule and rolls back", async () => {
	const monthsRouter = require("../src/routes/months.routes");
	const { pool, calls } = createMockCreateMonthPool({
		scheduleRow: { id: 2, is_active: false },
	});

	const req = {
		user: { userId: 7 },
		body: {
			month: 10,
			year: 2026,
			opening_rice: 50,
			opening_dal: 20,
			opening_oil: 5000,
			opening_salt: 5,
			schedule_id: 2,
		},
	};
	const res = createMockRes();

	await monthsRouter.createMonth(req, res, pool);

	assert.strictEqual(res.statusCode, 400);
	assert.strictEqual(res.body.status, "error");
	assert.match(res.body.message, /INACTIVE_SCHEDULE/);
	assert.ok(calls.some((c) => c.sql === "ROLLBACK"));
	assert.ok(!calls.some((c) => c.sql.includes("INSERT INTO months")));
});

test("8G-8B-2 - 29. POST /api/months rejects invalid schedule_id values and nonexistent schedules", async () => {
	const monthsRouter = require("../src/routes/months.routes");

	for (const badScheduleId of [0, -1, 1.5, "abc", null, ""]) {
		const { pool, calls } = createMockCreateMonthPool();
		const res = createMockRes();
		await monthsRouter.createMonth(
			{
				user: { userId: 7 },
				body: {
					month: 10,
					year: 2026,
					opening_rice: 50,
					opening_dal: 20,
					opening_oil: 5000,
					opening_salt: 5,
					schedule_id: badScheduleId,
				},
			},
			res,
			pool,
		);
		assert.strictEqual(res.statusCode, 400);
		assert.strictEqual(res.body.status, "error");
		assert.strictEqual(calls.length, 0, "Invalid schedule_id must fail before DB transaction");
	}

	const missingMock = createMockCreateMonthPool({ scheduleRow: null });
	const resMissing = createMockRes();
	await monthsRouter.createMonth(
		{
			user: { userId: 7 },
			body: {
				month: 10,
				year: 2026,
				opening_rice: 50,
				opening_dal: 20,
				opening_oil: 5000,
				opening_salt: 5,
				schedule_id: 999,
			},
		},
		resMissing,
		missingMock.pool,
	);
	assert.strictEqual(resMissing.statusCode, 404);
	assert.strictEqual(resMissing.body.status, "error");
	assert.match(resMissing.body.message, /Schedule not found/);
	assert.ok(missingMock.calls.some((c) => c.sql === "ROLLBACK"));
	assert.ok(!missingMock.calls.some((c) => c.sql.includes("INSERT INTO months")));
});

test("8G-8B-2 - 30. POST /api/months resolves omitted schedule_id via canonical default schedule and rolls back on failure", async () => {
	const monthsRouter = require("../src/routes/months.routes");
	const { pool, calls } = createMockCreateMonthPool({
		defaultScheduleRows: makeScheduleRows({ scheduleId: 42 }),
	});

	const res = createMockRes();
	await monthsRouter.createMonth(
		{
			user: { userId: 7 },
			body: {
				month: 10,
				year: 2026,
				opening_rice: 50,
				opening_dal: 20,
				opening_oil: 5000,
				opening_salt: 5,
			},
		},
		res,
		pool,
	);

	assert.strictEqual(res.statusCode, 201);
	assert.strictEqual(res.body.status, "ok");
	assert.strictEqual(res.body.month.schedule_id, 42);
	const insertCall = calls.find((c) => c.sql.includes("INSERT INTO months"));
	assert.ok(insertCall);
	assert.strictEqual(insertCall.params[7], 42);
	assert.ok(calls.some((c) => c.sql === "COMMIT"));

	// Failure in canonical default schedule resolution must roll back without inserting
	const inactiveDefaultMock = createMockCreateMonthPool({
		defaultScheduleRows: makeScheduleRows({ scheduleId: 1, isActive: false }),
	});
	const resFail = createMockRes();
	await monthsRouter.createMonth(
		{
			user: { userId: 7 },
			body: {
				month: 10,
				year: 2026,
				opening_rice: 50,
				opening_dal: 20,
				opening_oil: 5000,
				opening_salt: 5,
			},
		},
		resFail,
		inactiveDefaultMock.pool,
	);
	assert.strictEqual(resFail.statusCode, 500);
	assert.strictEqual(resFail.body.status, "error");
	assert.ok(inactiveDefaultMock.calls.some((c) => c.sql === "ROLLBACK"));
	assert.ok(!inactiveDefaultMock.calls.some((c) => c.sql.includes("INSERT INTO months")));
});

test("8G-8D-1 - 31. PREVIOUS rate selection resolves PREVIOUS rates (not CURRENT) in guest and authenticated summary routes", async () => {
	// 1. Guest summary route with rateStatus = PREVIOUS
	const mockGuestPool = {
		query: async (sql, params) => {
			if (sql.includes("WHERE s.code = $1")) {
				return { rows: makeScheduleRows({ scheduleId: 11 }) };
			}
			if (sql.includes("FROM form_2_rates r")) {
				assert.deepStrictEqual(params, [11]);
				return { rows: APPROVED_LEGACY_RATE_ROWS.map((r) => ({ ...r, schedule_id: 11 })) };
			}
			throw new Error(`Unexpected query in guest PREVIOUS test: ${sql}`);
		},
	};

	const guestApp = express();
	guestApp.use(express.json());
	guestApp.use("/api/billing", billingRouter.createBillingRouter({ pool: mockGuestPool }));

	const guestRes = await sendRequest(guestApp, "POST", "/api/billing/guest-summary", {
		month: 10,
		year: 2026,
		rateStatus: "PREVIOUS",
		opening_stock: { rice: 100, dal: 50, oil: 5000, salt: 10 },
		records: [
			{
				date: "2026-10-01", // Thu GROUP_2: veg 2.68, potato 21.28, egg 78.00, total 101.96
				status: "WORKING",
				pregnant_mothers: 2,
				lactating_mothers: 2,
				boys_6m_3y: 7,
				girls_6m_3y: 4,
				boys_3y_6y: 2,
				girls_3y_6y: 3,
			},
			{
				date: "2026-10-02", // Fri GROUP_1: potato 3.36, egg 130.00, chatu 26.72, total 160.08
				status: "WORKING",
				pregnant_mothers: 2,
				lactating_mothers: 2,
				boys_6m_3y: 7,
				girls_6m_3y: 4,
				boys_3y_6y: 2,
				girls_3y_6y: 3,
			},
		],
	});

	assert.strictEqual(guestRes.status, 200);
	assert.strictEqual(guestRes.body.rateStatus, "PREVIOUS");
	assert.strictEqual(guestRes.body.form2.vegetables, 2.68);
	assert.strictEqual(guestRes.body.form2.potato, 24.64);
	assert.strictEqual(guestRes.body.form2.egg, 208);
	assert.strictEqual(guestRes.body.form2.chatu, 26.72);
	assert.strictEqual(guestRes.body.form2.total, 262.04);
	assert.notStrictEqual(guestRes.body.form2.total, 342.04, "Must not use CURRENT rates when PREVIOUS is requested");

	// 2. Authenticated GET /api/months/:monthId/summary?rateStatus=PREVIOUS
	const jwt = require("jsonwebtoken");
	const originalSecret = process.env.JWT_SECRET;
	process.env.JWT_SECRET = process.env.JWT_SECRET || "unit-test-secret";

	try {
		const token = jwt.sign({ userId: 7, role: "AWW", tokenVersion: 1 }, process.env.JWT_SECRET);
		const mockAuthPool = {
			query: async (sql) => {
				if (sql.includes("FROM users")) {
					return { rows: [{ is_active: true, role: "AWW", token_version: 1 }] };
				}
				if (sql.includes("FROM months") && sql.includes("AND user_id = $2")) {
					return {
						rows: [{
							id: 99,
							month: 10,
							year: 2026,
							opening_rice: "100",
							opening_dal: "50",
							opening_oil: "5000",
							opening_salt: "10",
						}],
					};
				}
				if (sql.includes("FROM daily_records")) {
					return {
						rows: [
							{
								id: 1,
								month_id: 99,
								date: "2026-10-01", // Thu GROUP_2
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
								id: 2,
								month_id: 99,
								date: "2026-10-02", // Fri GROUP_1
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
				}
				if (sql.includes("FROM months m") && sql.includes("LEFT JOIN schedule_days")) {
					return {
						rows: makeScheduleRows({ scheduleId: 15 }).map((r) => ({
							...r,
							month_id: 99,
							calendar_source: "ICDS_TEST",
							calendar_revision: "1.0",
							formula_version: "1.0",
						})),
					};
				}
				if (sql.includes("FROM form_2_rates r")) {
					return { rows: APPROVED_LEGACY_RATE_ROWS.map((r) => ({ ...r, schedule_id: 15 })) };
				}
				throw new Error(`Unexpected query in GET PREVIOUS test: ${sql}`);
			},
		};

		const dbModulePath = require.resolve("../db");
		const authMwPath = require.resolve("../src/middleware/auth.middleware");
		const billingRoutesPath = require.resolve("../src/routes/billing.routes");
		const originalDbEntry = require.cache[dbModulePath];
		const originalAuthEntry = require.cache[authMwPath];
		const originalRoutesEntry = require.cache[billingRoutesPath];

		require.cache[dbModulePath] = {
			id: dbModulePath,
			filename: dbModulePath,
			loaded: true,
			exports: mockAuthPool,
		};
		delete require.cache[authMwPath];
		delete require.cache[billingRoutesPath];

		try {
			const isolatedBillingRouter = require("../src/routes/billing.routes");
			const authApp = express();
			authApp.use("/api/months/:monthId/summary", isolatedBillingRouter.createBillingRouter({ pool: mockAuthPool }));

			const authRes = await new Promise((resolve, reject) => {
				const server = http.createServer(authApp);
				server.listen(0, "127.0.0.1", () => {
					const { port } = server.address();
					const req = http.request(
						{
							hostname: "127.0.0.1",
							port,
							path: "/api/months/99/summary?rateStatus=PREVIOUS",
							method: "GET",
							headers: { Authorization: `Bearer ${token}` },
						},
						(r) => {
							let raw = "";
							r.on("data", (c) => { raw += c; });
							r.on("end", () => server.close(() => resolve({ status: r.statusCode, body: JSON.parse(raw) })));
						},
					);
					req.on("error", (err) => server.close(() => reject(err)));
					req.end();
				});
			});

			assert.strictEqual(authRes.status, 200);
			assert.strictEqual(authRes.body.rateStatus, "PREVIOUS");
			assert.strictEqual(authRes.body.form2.vegetables, 2.68);
			assert.strictEqual(authRes.body.form2.potato, 24.64);
			assert.strictEqual(authRes.body.form2.egg, 208);
			assert.strictEqual(authRes.body.form2.chatu, 26.72);
			assert.strictEqual(authRes.body.form2.total, 262.04);
			assert.notStrictEqual(authRes.body.form2.total, 342.04, "Must not use CURRENT rates when PREVIOUS is requested");

			assert.strictEqual(authRes.body.form2Daily.length, 2);
			assert.deepStrictEqual(authRes.body.form2Daily[0], {
				date: "2026-10-01",
				status: "WORKING",
				schedule: "GROUP_2",
				vegetables: 2.68,
				potato: 21.28,
				egg: 78,
				chatu: 0,
				total: 101.96,
			});
			assert.deepStrictEqual(authRes.body.form2Daily[1], {
				date: "2026-10-02",
				status: "WORKING",
				schedule: "GROUP_1",
				vegetables: 0,
				potato: 3.36,
				egg: 130,
				chatu: 26.72,
				total: 160.08,
			});
		} finally {
			if (originalDbEntry) require.cache[dbModulePath] = originalDbEntry;
			else delete require.cache[dbModulePath];
			if (originalAuthEntry) require.cache[authMwPath] = originalAuthEntry;
			else delete require.cache[authMwPath];
			if (originalRoutesEntry) require.cache[billingRoutesPath] = originalRoutesEntry;
			else delete require.cache[billingRoutesPath];
		}
	} finally {
		if (originalSecret === undefined) delete process.env.JWT_SECRET;
		else process.env.JWT_SECRET = originalSecret;
	}
});

test("8G-8D-1 - 32. Missing GROUP_1 or GROUP_2 rates never fall back to the other menu group", async () => {
	const cfg = await billingService.loadDefaultSchedule({
		query: async () => ({ rows: makeScheduleRows({ scheduleId: 1 }) }),
	});
	const group1OnlyMap = new Map(
		APPROVED_LEGACY_RATE_ROWS
			.filter((r) => r.menu_group === "GROUP_1")
			.map((r) => [`${r.category}_${r.rate_status}_${r.menu_group}`, r]),
	);
	const group2OnlyMap = new Map(
		APPROVED_LEGACY_RATE_ROWS
			.filter((r) => r.menu_group === "GROUP_2")
			.map((r) => [`${r.category}_${r.rate_status}_${r.menu_group}`, r]),
	);

	const baseRec = {
		status: "WORKING",
		pregnant_mothers: 2,
		lactating_mothers: 2,
		boys_6m_3y: 7,
		girls_6m_3y: 4,
		boys_3y_6y: 2,
		girls_3y_6y: 3,
	};

	// Thursday (GROUP_2) must fail when only GROUP_1 rates exist
	await assert.rejects(
		() => billingService.calculateForm2DailySummary({ ...baseRec, date: "2026-10-01" }, "CURRENT", group1OnlyMap, cfg),
		/Form 2 rate not found for VEGETABLE, CURRENT, GROUP_2/,
	);

	// Working Sunday (GROUP_2) must fail when only GROUP_1 rates exist
	await assert.rejects(
		() => billingService.calculateForm2DailySummary({ ...baseRec, date: "2026-10-04" }, "CURRENT", group1OnlyMap, cfg),
		/Form 2 rate not found for VEGETABLE, CURRENT, GROUP_2/,
	);

	// Friday (GROUP_1) must fail when only GROUP_2 rates exist (must not fall back to GROUP_2 POTATO/EGG)
	await assert.rejects(
		() => billingService.calculateForm2DailySummary({ ...baseRec, date: "2026-10-02" }, "CURRENT", group2OnlyMap, cfg),
		/Form 2 rate not found for POTATO, CURRENT, GROUP_1/,
	);
});

test("8G-8D-1 - 33. POST /api/billing/guest-summary returns 500 when a required Form 2 rate is missing", async () => {
	const mockPool = {
		query: async (sql) => {
			if (sql.includes("WHERE s.code = $1")) {
				return { rows: makeScheduleRows({ scheduleId: 1 }) };
			}
			if (sql.includes("FROM form_2_rates r")) {
				// Omit EGG_CURRENT_GROUP_2
				return {
					rows: APPROVED_LEGACY_RATE_ROWS.filter(
						(r) => !(r.category === "EGG" && r.rate_status === "CURRENT" && r.menu_group === "GROUP_2"),
					),
				};
			}
			throw new Error(`Unexpected query: ${sql}`);
		},
	};

	const app = express();
	app.use(express.json());
	app.use("/api/billing", billingRouter.createBillingRouter({ pool: mockPool }));

	const res = await sendRequest(app, "POST", "/api/billing/guest-summary", {
		month: 10,
		year: 2026,
		rateStatus: "CURRENT",
		opening_stock: { rice: 100, dal: 50, oil: 5000, salt: 10 },
		records: [
			{
				date: "2026-10-01",
				status: "WORKING",
				pregnant_mothers: 1,
				lactating_mothers: 0,
				boys_6m_3y: 1,
				girls_6m_3y: 0,
				boys_3y_6y: 0,
				girls_3y_6y: 0,
			},
		],
	});

	assert.strictEqual(res.status, 500);
	assert.strictEqual(res.body.status, "error");
	assert.strictEqual(res.body.message, "Failed to calculate guest billing summary");
});

test("8G-8D-1 - 34. Empty rate-map contract: WORKING day fails closed, all-HOLIDAY month yields zero totals", async () => {
	const mockEmptyRateClient = {
		query: async () => ({ rows: [] }),
	};
	const cfg = await billingService.loadDefaultSchedule({
		query: async () => ({ rows: makeScheduleRows({ scheduleId: 1 }) }),
	});

	const emptyRatesMap = await billingService.getAllForm2Rates(1, mockEmptyRateClient);
	assert.strictEqual(emptyRatesMap.size, 0);

	// WORKING day fails closed
	await assert.rejects(
		() =>
			billingService.calculateMonthlyForm2Summary(
				[
					{
						date: "2026-10-01",
						status: "WORKING",
						pregnant_mothers: 1,
						lactating_mothers: 0,
						boys_6m_3y: 1,
						girls_6m_3y: 0,
						boys_3y_6y: 0,
						girls_3y_6y: 0,
					},
				],
				"CURRENT",
				emptyRatesMap,
				cfg,
			),
		/Form 2 rate not found/,
	);

	// All-HOLIDAY month produces zero totals without requiring Form 2 rates
	const holidayOnly = await billingService.calculateMonthlyForm2Summary(
		[
			{
				date: "2026-10-04",
				status: "HOLIDAY",
				pregnant_mothers: 0,
				lactating_mothers: 0,
				boys_6m_3y: 0,
				girls_6m_3y: 0,
				boys_3y_6y: 0,
				girls_3y_6y: 0,
			},
		],
		"CURRENT",
		emptyRatesMap,
		cfg,
	);
	assert.deepStrictEqual(holidayOnly, {
		vegetables: 0,
		potato: 0,
		egg: 0,
		chatu: 0,
		total: 0,
	});
});

function makeValidV2Snapshot({ scheduleId = 15 } = {}) {
	const currentRates = {
		g1_chatu_mother: 0.0,
		g1_chatu_child: 1.67,
		g1_egg_mother: 8.5,
		g1_egg_child: 8.5,
		g1_potato_mother: 0.84,
		g1_potato_child: 0.0,
		g2_vegetable_mother: 0.23,
		g2_vegetable_child: 0.41,
		g2_egg_mother: 8.5,
		g2_egg_child: 4.25,
		g2_potato_mother: 1.4,
		g2_potato_child: 1.68,
	};
	const previousRates = {
		g1_chatu_mother: 0.0,
		g1_chatu_child: 1.67,
		g1_egg_mother: 6.5,
		g1_egg_child: 6.5,
		g1_potato_mother: 0.84,
		g1_potato_child: 0.0,
		g2_vegetable_mother: 0.23,
		g2_vegetable_child: 0.11,
		g2_egg_mother: 6.5,
		g2_egg_child: 3.25,
		g2_potato_mother: 1.4,
		g2_potato_child: 0.98,
	};
	return {
		...currentRates,
		snapshot_version: 2,
		captured_at: "2026-11-30T16:52:00Z",
		schedule: {
			schedule_id: scheduleId,
			schedule_code: "ICDS_WB_CENTRE_236_STD",
			weekday_map: {
				0: "SUNDAY",
				1: "GROUP_1",
				2: "GROUP_2",
				3: "GROUP_1",
				4: "GROUP_2",
				5: "GROUP_1",
				6: "GROUP_2",
			},
		},
		rates_by_status: {
			CURRENT: currentRates,
			PREVIOUS: previousRates,
		},
		form_1_norms: {
			rice_mother: 0.11,
			rice_child: 0.05,
			dal_group2_person: 0.03,
			oil_person_ml: 2,
			salt_person: 0.002,
		},
	};
}

test("8G-9A - 35. Migration 015 is registered, transaction-wrapper compliant, and enforces locked snapshot capture + immutability", () => {
	assert.ok(fs.existsSync(MIGRATION_015_PATH), "015_immutable_billing_rate_snapshot.sql must exist");

	const idx14 = CANONICAL_MIGRATION_SEQUENCE.indexOf("014_form2_rates_menu_group.sql");
	const idx15 = CANONICAL_MIGRATION_SEQUENCE.indexOf("015_immutable_billing_rate_snapshot.sql");
	assert.strictEqual(idx15, idx14 + 1);
	assert.strictEqual(
		CANONICAL_MIGRATIONS.indexOf("015_immutable_billing_rate_snapshot.sql"),
		CANONICAL_MIGRATIONS.indexOf("014_form2_rates_menu_group.sql") + 1,
	);

	const sql = fs.readFileSync(MIGRATION_015_PATH, "utf8");
	assert.strictEqual(prepareMigrationExecutionSql("015_immutable_billing_rate_snapshot.sql", sql), sql);

	assert.match(sql, /GRANT UPDATE \(rate_snapshot\) ON months TO billing_func_owner/i);
	assert.match(sql, /GRANT UPDATE \(category\) ON form_2_rates TO billing_func_owner/i);
	assert.doesNotMatch(sql, /GRANT[^;]*\bUPDATE\b[^;]*\bform_2_rates\b[^;]*\bapp_user\b/i);
	assert.doesNotMatch(sql, /GRANT[^;]*\bALL\b[^;]*\bform_2_rates\b[^;]*\bapp_user\b/i);
	assert.match(sql, /FROM months\s+WHERE id = p_month_id\s+FOR UPDATE/i);
	assert.match(sql, /pg_advisory_xact_lock\(hashtext\('snapshot_schedule_' \|\| v_schedule_id::TEXT\)\)/i);
	assert.match(sql, /WITH\s+locked_schedule\s+AS\s*\([\s\S]*FROM schedules\s+WHERE id = v_schedule_id\s+FOR SHARE/i);
	assert.match(sql, /locked_days\s+AS\s*\([\s\S]*FROM schedule_days[\s\S]*FOR SHARE/i);
	assert.match(sql, /locked_rates\s+AS\s*\([\s\S]*FROM form_2_rates[\s\S]*FOR SHARE/i);
	assert.match(sql, /FROM day_agg da\s+CROSS JOIN rate_agg ra\s+LEFT JOIN locked_schedule ls ON TRUE/i);
	assert.match(sql, /INCOMPLETE_RATE_SNAPSHOT/i);
	assert.match(sql, /'snapshot_version', 2/i);
	assert.match(sql, /'rates_by_status'/i);
	assert.match(sql, /'form_1_norms'/i);
	assert.match(sql, /fn_validate_rate_snapshot\(v_snapshot\)/i);
	assert.match(sql, /UPDATE months\s+SET rate_snapshot = v_snapshot,\s+status = 'SUBMITTED'/i);

	// Confirm Milestone 7A immutability trigger still blocks SUBMITTED/LOCKED rate_snapshot mutations
	const m7aSql = fs.readFileSync(
		path.resolve(__dirname, "../migrations/milestone7a_lifecycle_and_inventory.sql"),
		"utf8",
	);
	assert.match(m7aSql, /NEW\.rate_snapshot IS DISTINCT FROM OLD\.rate_snapshot/);
	assert.match(m7aSql, /SUBMITTED_MONTH_METADATA_IMMUTABLE/);
	assert.match(m7aSql, /MONTH_PERMANENTLY_LOCKED/);
});

test("8G-9A - 36. parseBillingSnapshot parses v2 CURRENT/PREVIOUS snapshots and rejects unsupported versions or missing rates", () => {
	const snap = makeValidV2Snapshot({ scheduleId: 15 });

	const parsedCur = billingService.parseBillingSnapshot(snap, "CURRENT");
	assert.strictEqual(parsedCur.snapshotVersion, 2);
	assert.strictEqual(parsedCur.scheduleConfig.scheduleId, 15);
	assert.strictEqual(parsedCur.scheduleConfig.weekdayMap.size, 7);
	assert.strictEqual(parsedCur.ratesMap.size, 6);
	assert.strictEqual(parsedCur.ratesMap.get("EGG_CURRENT_GROUP_2").child_rate, 4.25);

	const parsedPrev = billingService.parseBillingSnapshot(snap, "PREVIOUS");
	assert.strictEqual(parsedPrev.ratesMap.get("EGG_PREVIOUS_GROUP_2").child_rate, 3.25);

	// Unsupported versions
	for (const badVersion of [undefined, null, 1, 99, "2"]) {
		assert.throws(
			() => billingService.parseBillingSnapshot({ ...snap, snapshot_version: badVersion }, "CURRENT"),
			/UNSUPPORTED_SNAPSHOT_VERSION/,
		);
	}

	// Missing required rate key
	const brokenSnap = makeValidV2Snapshot();
	delete brokenSnap.rates_by_status.CURRENT.g2_egg_child;
	assert.throws(
		() => billingService.parseBillingSnapshot(brokenSnap, "CURRENT"),
		/INVALID_RATE_SNAPSHOT/,
	);
});

async function runAuthenticatedSummaryRequest({ monthRow, dailyRows, scheduleRows, liveRateRows, queryPath }) {
	const jwt = require("jsonwebtoken");
	const originalSecret = process.env.JWT_SECRET;
	process.env.JWT_SECRET = process.env.JWT_SECRET || "unit-test-secret";
	const queriedSql = [];

	try {
		const token = jwt.sign({ userId: 7, role: "AWW", tokenVersion: 1 }, process.env.JWT_SECRET);
		const mockAuthPool = {
			query: async (sql, params) => {
				queriedSql.push({ sql, params });
				if (sql.includes("FROM users")) {
					return { rows: [{ is_active: true, role: "AWW", token_version: 1 }] };
				}
				if (sql.includes("FROM months") && sql.includes("AND user_id = $2")) {
					return { rows: monthRow ? [monthRow] : [] };
				}
				if (sql.includes("FROM daily_records")) {
					return { rows: dailyRows || [] };
				}
				if (sql.includes("FROM months m") && sql.includes("LEFT JOIN schedule_days")) {
					return { rows: scheduleRows || [] };
				}
				if (sql.includes("FROM form_2_rates r")) {
					return { rows: liveRateRows || [] };
				}
				throw new Error(`Unexpected query in summary test: ${sql}`);
			},
		};

		const dbModulePath = require.resolve("../db");
		const authMwPath = require.resolve("../src/middleware/auth.middleware");
		const billingRoutesPath = require.resolve("../src/routes/billing.routes");
		const originalDbEntry = require.cache[dbModulePath];
		const originalAuthEntry = require.cache[authMwPath];
		const originalRoutesEntry = require.cache[billingRoutesPath];

		require.cache[dbModulePath] = {
			id: dbModulePath,
			filename: dbModulePath,
			loaded: true,
			exports: mockAuthPool,
		};
		delete require.cache[authMwPath];
		delete require.cache[billingRoutesPath];

		try {
			const isolatedBillingRouter = require("../src/routes/billing.routes");
			const authApp = express();
			authApp.use("/api/months/:monthId/summary", isolatedBillingRouter.createBillingRouter({ pool: mockAuthPool }));

			const res = await new Promise((resolve, reject) => {
				const server = http.createServer(authApp);
				server.listen(0, "127.0.0.1", () => {
					const { port } = server.address();
					const req = http.request(
						{
							hostname: "127.0.0.1",
							port,
							path: queryPath,
							method: "GET",
							headers: { Authorization: `Bearer ${token}` },
						},
						(r) => {
							let raw = "";
							r.on("data", (c) => { raw += c; });
							r.on("end", () => server.close(() => resolve({ status: r.statusCode, body: JSON.parse(raw) })));
						},
					);
					req.on("error", (err) => server.close(() => reject(err)));
					req.end();
				});
			});

			return { res, queriedSql };
		} finally {
			if (originalDbEntry) require.cache[dbModulePath] = originalDbEntry;
			else delete require.cache[dbModulePath];
			if (originalAuthEntry) require.cache[authMwPath] = originalAuthEntry;
			else delete require.cache[authMwPath];
			if (originalRoutesEntry) require.cache[billingRoutesPath] = originalRoutesEntry;
			else delete require.cache[billingRoutesPath];
		}
	} finally {
		if (originalSecret === undefined) delete process.env.JWT_SECRET;
		else process.env.JWT_SECRET = originalSecret;
	}
}

test("8G-9A - 37. SUBMITTED/LOCKED months use stored snapshot for CURRENT and PREVIOUS without querying live form_2_rates", async () => {
	const snap = makeValidV2Snapshot({ scheduleId: 15 });
	const alteredLiveRates = APPROVED_LEGACY_RATE_ROWS.map((r) => ({
		...r,
		schedule_id: 15,
		mother_rate: "99.00",
		child_rate: "99.00",
	}));
	const dailyRows = [
		{
			id: 1,
			month_id: 99,
			date: "2026-10-01", // Thu GROUP_2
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
			id: 2,
			month_id: 99,
			date: "2026-10-02", // Fri GROUP_1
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
	];

	// SUBMITTED + CURRENT
	const subCur = await runAuthenticatedSummaryRequest({
		monthRow: {
			id: 99,
			month: 10,
			year: 2026,
			opening_rice: "100",
			opening_dal: "50",
			opening_oil: "5000",
			opening_salt: "10",
			status: "SUBMITTED",
			calendar_source: "WB_GOVT_NOTIFICATION_2026",
			calendar_revision: 3,
			formula_version: 2,
			rate_snapshot: snap,
		},
		dailyRows,
		liveRateRows: alteredLiveRates,
		queryPath: "/api/months/99/summary?rateStatus=CURRENT",
	});
	assert.strictEqual(subCur.res.status, 200);
	assert.strictEqual(subCur.res.body.snapshotBacked, true);
	assert.strictEqual(subCur.res.body.month.calendarSource, "WB_GOVT_NOTIFICATION_2026");
	assert.strictEqual(subCur.res.body.month.calendarRevision, 3);
	assert.strictEqual(subCur.res.body.month.formulaVersion, 2);
	assert.strictEqual(subCur.res.body.form2.total, 342.04);
	assert.ok(!subCur.queriedSql.some((q) => q.sql.includes("FROM form_2_rates")));
	assert.ok(!subCur.queriedSql.some((q) => q.sql.includes("LEFT JOIN schedule_days")));

	// LOCKED + PREVIOUS
	const lockPrev = await runAuthenticatedSummaryRequest({
		monthRow: {
			id: 99,
			month: 10,
			year: 2026,
			opening_rice: "100",
			opening_dal: "50",
			opening_oil: "5000",
			opening_salt: "10",
			status: "LOCKED",
			calendar_source: "ICDS_LEGACY_CAL",
			calendar_revision: 1,
			formula_version: 1,
			rate_snapshot: snap,
		},
		dailyRows,
		liveRateRows: alteredLiveRates,
		queryPath: "/api/months/99/summary?rateStatus=PREVIOUS",
	});
	assert.strictEqual(lockPrev.res.status, 200);
	assert.strictEqual(lockPrev.res.body.snapshotBacked, true);
	assert.strictEqual(lockPrev.res.body.month.calendarSource, "ICDS_LEGACY_CAL");
	assert.strictEqual(lockPrev.res.body.month.calendarRevision, 1);
	assert.strictEqual(lockPrev.res.body.month.formulaVersion, 1);
	assert.strictEqual(lockPrev.res.body.form2.total, 262.04);
	assert.ok(!lockPrev.queriedSql.some((q) => q.sql.includes("FROM form_2_rates")));
});

test("8G-9A - 38. DRAFT months and legacy NULL-snapshot SUBMITTED/LOCKED months fall back cleanly to live rates", async () => {
	const dailyRows = [
		{
			id: 1,
			month_id: 99,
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
	];
	const scheduleRows = makeScheduleRows({ scheduleId: 15 }).map((r) => ({
		...r,
		month_id: 99,
		calendar_source: "ICDS_TEST",
		calendar_revision: "1.0",
		formula_version: "1.0",
	}));
	const liveRateRows = APPROVED_LEGACY_RATE_ROWS.map((r) => ({ ...r, schedule_id: 15 }));

	// DRAFT uses live rates even if rate_snapshot is null
	const draftRes = await runAuthenticatedSummaryRequest({
		monthRow: {
			id: 99,
			month: 10,
			year: 2026,
			opening_rice: "100",
			opening_dal: "50",
			opening_oil: "5000",
			opening_salt: "10",
			status: "DRAFT",
			rate_snapshot: null,
		},
		dailyRows,
		scheduleRows,
		liveRateRows,
		queryPath: "/api/months/99/summary?rateStatus=CURRENT",
	});
	assert.strictEqual(draftRes.res.status, 200);
	assert.strictEqual(draftRes.res.body.snapshotBacked, false);
	assert.strictEqual(draftRes.res.body.month.calendarSource, "ICDS_TEST");
	assert.strictEqual(draftRes.res.body.month.calendarRevision, "1.0");
	assert.strictEqual(draftRes.res.body.month.formulaVersion, "1.0");
	assert.strictEqual(draftRes.res.body.form2.total, 141.96);
	assert.ok(draftRes.queriedSql.some((q) => q.sql.includes("FROM form_2_rates")));

	// Legacy SUBMITTED with NULL rate_snapshot falls back to live rates
	const legacyNullRes = await runAuthenticatedSummaryRequest({
		monthRow: {
			id: 99,
			month: 10,
			year: 2026,
			opening_rice: "100",
			opening_dal: "50",
			opening_oil: "5000",
			opening_salt: "10",
			status: "SUBMITTED",
			rate_snapshot: null,
		},
		dailyRows,
		scheduleRows,
		liveRateRows,
		queryPath: "/api/months/99/summary?rateStatus=CURRENT",
	});
	assert.strictEqual(legacyNullRes.res.status, 200);
	assert.strictEqual(legacyNullRes.res.body.snapshotBacked, false);
	assert.strictEqual(legacyNullRes.res.body.month.calendarSource, "ICDS_TEST");
	assert.strictEqual(legacyNullRes.res.body.form2.total, 141.96);
});

test("8G-9A - 39. GET /api/months/:monthId/summary rejects invalid monthId with 400 before DB access and rejects unsupported snapshot versions", async () => {
	for (const badMonthId of ["abc", "0", "-5", "1.5"]) {
		const out = await runAuthenticatedSummaryRequest({
			monthRow: null,
			queryPath: `/api/months/${badMonthId}/summary?rateStatus=CURRENT`,
		});
		assert.strictEqual(out.res.status, 400);
		assert.deepStrictEqual(out.res.body, {
			status: "error",
			message: "Month ID must be a positive integer",
		});
		assert.ok(
			!out.queriedSql.some((q) => q.sql.includes("FROM months")),
			`Invalid monthId '${badMonthId}' must not query months`,
		);
	}

	// Unsupported snapshot_version in SUBMITTED month fails closed (500)
	const badSnap = makeValidV2Snapshot({ scheduleId: 15 });
	badSnap.snapshot_version = 99;
	const badSnapOut = await runAuthenticatedSummaryRequest({
		monthRow: {
			id: 99,
			month: 10,
			year: 2026,
			opening_rice: "100",
			opening_dal: "50",
			opening_oil: "5000",
			opening_salt: "10",
			status: "SUBMITTED",
			rate_snapshot: badSnap,
		},
		dailyRows: [],
		queryPath: "/api/months/99/summary?rateStatus=CURRENT",
	});
	assert.strictEqual(badSnapOut.res.status, 500);
	assert.strictEqual(badSnapOut.res.body.status, "error");
});

test("8G-9A - 40. Snapshot-backed historical playback uses captured non-default form_1_norms and non-default weekday_map", async () => {
	const customSnap = makeValidV2Snapshot({ scheduleId: 15 });
	// Swap Monday (1) -> GROUP_2 and Tuesday (2) -> GROUP_1
	customSnap.schedule.weekday_map = {
		...customSnap.schedule.weekday_map,
		1: "GROUP_2",
		2: "GROUP_1",
	};
	// Override all Form 1 norms with non-default values
	customSnap.form_1_norms = {
		rice_mother: 0.2,
		rice_child: 0.1,
		dal_group2_person: 0.05,
		oil_person_ml: 5,
		salt_person: 0.004,
	};

	const mondayRow = [
		{
			id: 1,
			month_id: 99,
			date: "2026-10-05", // Monday (weekday 1): swapped to GROUP_2 in customSnap
			status: "WORKING",
			pregnant_mothers: 2,
			lactating_mothers: 2, // mothers = 4
			boys_6m_3y: 7,
			girls_6m_3y: 4,
			boys_3y_6y: 2,
			girls_3y_6y: 3, // children = 16, total persons = 20
			rice_received: 0,
			dal_received: 0,
			oil_received: 0,
			salt_received: 0,
		},
	];

	const out = await runAuthenticatedSummaryRequest({
		monthRow: {
			id: 99,
			month: 10,
			year: 2026,
			opening_rice: "100",
			opening_dal: "50",
			opening_oil: "5000",
			opening_salt: "10",
			status: "SUBMITTED",
			calendar_source: "CUSTOM_ARCHIVED_CAL",
			calendar_revision: 4,
			formula_version: 2,
			rate_snapshot: customSnap,
		},
		dailyRows: mondayRow,
		queryPath: "/api/months/99/summary?rateStatus=CURRENT",
	});

	assert.strictEqual(out.res.status, 200);
	assert.strictEqual(out.res.body.snapshotBacked, true);
	assert.strictEqual(out.res.body.month.calendarSource, "CUSTOM_ARCHIVED_CAL");
	assert.strictEqual(out.res.body.month.calendarRevision, 4);
	assert.strictEqual(out.res.body.month.formulaVersion, 2);

	// Form 1 must use captured non-default norms AND swapped Monday=GROUP_2 (so dal > 0):
	// rice: 4*0.2 + 16*0.1 = 2.4 (default would be 1.24)
	// dal: 20*0.05 = 1.0 (default GROUP_1 would be 0; default norm would be 0.6)
	// oil: 20*5 = 100 (default would be 40)
	// salt: 20*0.004 = 0.08 (default would be 0.04)
	assert.strictEqual(Number(out.res.body.form1.rice.used.toFixed(6)), 2.4);
	assert.strictEqual(out.res.body.form1.dal.used, 1);
	assert.strictEqual(out.res.body.form1.oil.used, 100);
	assert.strictEqual(out.res.body.form1.salt.used, 0.08);

	// Form 2 must treat Monday 2026-10-05 as GROUP_2 (default Monday=GROUP_1 would total 208.08 with chatu=34.72)
	assert.strictEqual(out.res.body.form2.vegetables, 7.48);
	assert.strictEqual(out.res.body.form2.egg, 102);
	assert.strictEqual(out.res.body.form2.potato, 32.48);
	assert.strictEqual(out.res.body.form2.chatu, 0);
	assert.strictEqual(out.res.body.form2.total, 141.96);
});

