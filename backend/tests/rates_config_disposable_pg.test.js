"use strict";

/**
 * Disposable PostgreSQL Integration Test Suite for 8G-14 Persistent Rates & Weights Configuration.
 *
 * GATED BY DEFAULT: Executes ONLY when RUN_DISPOSABLE_PG_RATES_CONFIG_TESTS=1 is
 * explicitly set with dedicated TEST_PG_* local loopback credentials and a
 * retained disposable database (disposable_test_bootstrap_<hex8>).
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const {
	getActiveRatesConfig,
	getRatesConfigHistory,
	saveActiveRatesConfig,
	INITIAL_FORM1_DEFAULTS,
	INITIAL_FORM2_DEFAULTS,
} = require("../src/services/rates-config.service");
const {
	loadDefaultSchedule,
	loadMonthSchedule,
	parseBillingSnapshot,
} = require("../src/services/billing.service");
const {
	isHarnessExecutionAuthorized,
	resolveHarnessConfig,
	validateDisposableDbName,
	validateHarnessHost,
	captureServerIdentity,
	captureDatabaseOid,
} = require("./harness/disposable_db_harness");
const { createTargetClient } = require("./harness/run_disposable_integration");

const RUN_PG = process.env.RUN_DISPOSABLE_PG_RATES_CONFIG_TESTS === "1";
const EXPECTED_RETAINED_DB = "disposable_test_bootstrap_8ca9f8cf";
const EXPECTED_SYSTEM_IDENTIFIER = "7664094302412860440";
const EXPECTED_DATABASE_OID = "795137";

const sortForm2BySlot = (rows) =>
	[...rows].sort((a, b) =>
		`${a.menu_group}|${a.category}`.localeCompare(`${b.menu_group}|${b.category}`),
	);

function resolveAuthorizedTarget() {
	assert.strictEqual(
		isHarnessExecutionAuthorized(process.env),
		true,
		"TEST_PG_INTEGRATION_HARNESS=1 and TEST_PG_OPT_IN=1 are required.",
	);
	const config = resolveHarnessConfig({}, process.env);
	assert.strictEqual(
		config.retainDatabase,
		true,
		"TEST_PG_RETAIN_DATABASE=1 is required to use the retained disposable database.",
	);
	validateHarnessHost(config.host);
	const dbName = validateDisposableDbName(process.env.TEST_PG_DATABASE);
	assert.strictEqual(
		dbName,
		EXPECTED_RETAINED_DB,
		`Expected retained disposable database '${EXPECTED_RETAINED_DB}', got '${dbName}'.`,
	);
	return { config, dbName };
}

function buildDailyRecordsForMonth(year, month) {
	const daysInMonth = new Date(year, month, 0).getDate();
	const rows = [];
	for (let day = 1; day <= daysInMonth; day += 1) {
		const dateStr = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
		const weekday = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
		const isWorking = weekday !== 0;
		const isGroup2 = [0, 2, 4, 6].includes(weekday);
		rows.push({
			date: dateStr,
			status: isWorking ? "WORKING" : "HOLIDAY",
			headcount: isWorking ? 5 : 0,
			riceIssued: isWorking ? 2.1 : 0,
			dalIssued: isWorking && isGroup2 ? 0.6 : 0,
			oilIssued: isWorking ? 60 : 0,
			saltIssued: isWorking ? 0.06 : 0,
		});
	}
	return rows;
}

async function seedTestMonth(client, { userId, scheduleId, month, year }) {
	const mRes = await client.query(
		`INSERT INTO public.months (
			user_id, schedule_id, month, year,
			opening_rice, opening_dal, opening_oil, opening_salt, status
		) VALUES ($1, $2, $3, $4, 100, 50, 5000, 10, 'DRAFT')
		ON CONFLICT (user_id, month, year) DO UPDATE
		SET schedule_id = EXCLUDED.schedule_id
		RETURNING id`,
		[userId, scheduleId, month, year],
	);
	const monthId = Number(mRes.rows[0].id);

	const days = buildDailyRecordsForMonth(year, month);
	for (const d of days) {
		const recRes = await client.query(
			`INSERT INTO public.daily_records (
				month_id, date, record_date, status,
				pregnant_mothers, lactating_mothers,
				boys_6m_3y, girls_6m_3y, boys_3y_6y, girls_3y_6y,
				rice_received, dal_received, oil_received, salt_received,
				rice_issued, dal_issued, oil_issued, salt_issued
			) VALUES ($1, $2::date, $2::date, $3, $4, $4, $4, $4, $4, $4, 0, 0, 0, 0, $5, $6, $7, $8)
			ON CONFLICT (month_id, date) DO UPDATE
			SET record_date = EXCLUDED.record_date,
				status = EXCLUDED.status,
				pregnant_mothers = EXCLUDED.pregnant_mothers,
				lactating_mothers = EXCLUDED.lactating_mothers,
				boys_6m_3y = EXCLUDED.boys_6m_3y,
				girls_6m_3y = EXCLUDED.girls_6m_3y,
				boys_3y_6y = EXCLUDED.boys_3y_6y,
				girls_3y_6y = EXCLUDED.girls_3y_6y,
				rice_issued = EXCLUDED.rice_issued,
				dal_issued = EXCLUDED.dal_issued,
				oil_issued = EXCLUDED.oil_issued,
				salt_issued = EXCLUDED.salt_issued
			RETURNING id`,
			[monthId, d.date, d.status, d.headcount, d.riceIssued, d.dalIssued, d.oilIssued, d.saltIssued],
		);
		if (d.status === "WORKING") {
			await client.query("CALL sp_confirm_daily_issue($1, $2, $3)", [
				Number(recRes.rows[0].id),
				userId,
				userId,
			]);
		}
	}
	return monthId;
}

test(
	"Disposable PG (8G-14): Migration 020 defaults, SQL validation, Architecture C grants, and billing snapshot immutability",
	{ skip: !RUN_PG },
	async () => {
		const { config, dbName } = resolveAuthorizedTarget();
		const client = await createTargetClient(config, dbName);

		try {
			const serverIdentity = await captureServerIdentity(client);
			assert.strictEqual(
				serverIdentity.inRecovery,
				false,
				"Target PostgreSQL instance must not be in recovery.",
			);
			assert.strictEqual(
				serverIdentity.systemIdentifier,
				EXPECTED_SYSTEM_IDENTIFIER,
				`Expected system_identifier '${EXPECTED_SYSTEM_IDENTIFIER}', got '${serverIdentity.systemIdentifier}'.`,
			);
			const databaseOid = await captureDatabaseOid(client, dbName);
			assert.strictEqual(
				String(databaseOid),
				EXPECTED_DATABASE_OID,
				`Expected database OID '${EXPECTED_DATABASE_OID}', got '${databaseOid}'.`,
			);

			// Seed a run-unique active user and inactive user for integration testing
			const runTag = Date.now();
			const activeUserRes = await client.query(
				`INSERT INTO public.users (name, email, password_hash, email_verified, is_active, role)
				 VALUES ('8G14 Active Worker', $1, 'hash', TRUE, TRUE, 'WORKER')
				 ON CONFLICT (email) DO UPDATE SET is_active = TRUE
				 RETURNING id`,
				[`8g14-active-${runTag}@test.local`],
			);
			const actorUserId = Number(activeUserRes.rows[0].id);

			const inactiveUserRes = await client.query(
				`INSERT INTO public.users (name, email, password_hash, email_verified, is_active, role)
				 VALUES ('8G14 Inactive Worker', $1, 'hash', TRUE, FALSE, 'WORKER')
				 ON CONFLICT (email) DO UPDATE SET is_active = FALSE
				 RETURNING id`,
				[`8g14-inactive-${runTag}@test.local`],
			);
			const inactiveUserId = Number(inactiveUserRes.rows[0].id);

			// 1. Verify active configuration & initial defaults (when version === 1)
			const initial = await getActiveRatesConfig(client);
			assert.ok(initial.version >= 1);
			const startVersion = initial.version;
			const startForm1 = initial.form1;
			assert.equal(initial.schedule_code, "ICDS_WB_CENTRE_236_STD");
			if (startVersion === 1) {
				assert.deepEqual(initial.form1, INITIAL_FORM1_DEFAULTS);
				assert.deepEqual(
					sortForm2BySlot(initial.form2),
					sortForm2BySlot(INITIAL_FORM2_DEFAULTS),
				);
			}
			const scheduleId = initial.schedule_id;

			// 2. Verify Architecture C permissions for app_user (SELECT-only on tables, EXECUTE on fn_save_app_rate_config)
			const appUserRoleRes = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'app_user'");
			if (appUserRoleRes.rows.length > 0) {
				await client.query("BEGIN");
				await client.query("SET LOCAL ROLE app_user");
				await assert.rejects(
					() => client.query("UPDATE public.app_rate_configurations SET version = 999"),
					/permission denied/i,
				);
				await client.query("ROLLBACK");

				await client.query("BEGIN");
				await client.query("SET LOCAL ROLE app_user");
				await assert.rejects(
					() => client.query("DELETE FROM public.app_rate_config_history"),
					/permission denied/i,
				);
				await client.query("ROLLBACK");
			}

			// 3. Billing snapshot integration: Submit Month A with initial defaults
			const monthAId = await seedTestMonth(client, {
				userId: actorUserId,
				scheduleId,
				month: 7,
				year: 2026,
			});
			await client.query("SELECT fn_submit_month($1, $2)", [monthAId, actorUserId]);

			const monthARow = await client.query(
				"SELECT status, rate_snapshot FROM public.months WHERE id = $1",
				[monthAId],
			);
			assert.equal(monthARow.rows[0].status, "SUBMITTED");
			const snapshotA = monthARow.rows[0].rate_snapshot;
			const startEggRow = initial.form2.find(
				(r) => r.menu_group === "GROUP_1" && r.category === "EGG",
			);
			assert.equal(Number(snapshotA.form_1_norms.rice_mother), startForm1.rice_mother);
			assert.equal(Number(snapshotA.form_1_norms.rice_child), startForm1.rice_child);
			assert.equal(Number(snapshotA.rates_by_status.CURRENT.g1_egg_mother), startEggRow.mother_rate);
			const parsedSnapshotA = parseBillingSnapshot(snapshotA, "CURRENT");
			assert.equal(parsedSnapshotA.scheduleConfig.form1Norms.rice_mother, startForm1.rice_mother);

			// 4. SQL-level validation checks on fn_save_app_rate_config()
			// 4a. Inactive actor rejected
			await assert.rejects(
				() =>
					client.query(
						"SELECT * FROM public.fn_save_app_rate_config($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)",
						[scheduleId, startVersion, inactiveUserId, 0.12, 0.05, 0.03, 2, 0.002, JSON.stringify(INITIAL_FORM2_DEFAULTS)],
					),
				/INACTIVE_OR_MISSING_ACTOR/,
			);

			// 4b. Missing actor rejected
			await assert.rejects(
				() =>
					client.query(
						"SELECT * FROM public.fn_save_app_rate_config($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)",
						[scheduleId, startVersion, 9999999, 0.12, 0.05, 0.03, 2, 0.002, JSON.stringify(INITIAL_FORM2_DEFAULTS)],
					),
				/INACTIVE_OR_MISSING_ACTOR/,
			);

			// 4c. Incomplete Form 2 JSON (< 6 slots) rejected
			await assert.rejects(
				() =>
					client.query(
						"SELECT * FROM public.fn_save_app_rate_config($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)",
						[scheduleId, startVersion, actorUserId, 0.12, 0.05, 0.03, 2, 0.002, JSON.stringify(INITIAL_FORM2_DEFAULTS.slice(0, 5))],
					),
				/INVALID_RATE_CONFIG/,
			);

			// 4d. Duplicate Form 2 slot rejected
			const dupForm2 = INITIAL_FORM2_DEFAULTS.map((r) => ({ ...r }));
			dupForm2[5] = { ...dupForm2[0] };
			await assert.rejects(
				() =>
					client.query(
						"SELECT * FROM public.fn_save_app_rate_config($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)",
						[scheduleId, startVersion, actorUserId, 0.12, 0.05, 0.03, 2, 0.002, JSON.stringify(dupForm2)],
					),
				/Duplicate Form 2 slot/,
			);

			// 4e. Excessive decimal precision in Form 2 JSON rejected
			const badPrecForm2 = INITIAL_FORM2_DEFAULTS.map((r) => ({ ...r }));
			badPrecForm2[1].mother_rate = 8.505;
			await assert.rejects(
				() =>
					client.query(
						"SELECT * FROM public.fn_save_app_rate_config($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)",
						[scheduleId, startVersion, actorUserId, 0.12, 0.05, 0.03, 2, 0.002, JSON.stringify(badPrecForm2)],
					),
				/Invalid monetary rate precision/,
			);

			// Verify version is unchanged after failed calls
			const stillStartVer = await getActiveRatesConfig(client);
			assert.equal(stillStartVer.version, startVersion);

			// 5. Save updated Form 1 weights & Form 2 rates via service
			const nextRiceMother = startForm1.rice_mother === 0.135 ? 0.145 : 0.135;
			const nextOilMl = startForm1.oil_person_ml === 3 ? 4 : 3;
			const nextEggMother = startEggRow.mother_rate === 9.75 ? 10.25 : 9.75;
			const nextForm1 = { ...INITIAL_FORM1_DEFAULTS, rice_mother: nextRiceMother, oil_person_ml: nextOilMl };
			const nextForm2 = INITIAL_FORM2_DEFAULTS.map((row) =>
				row.menu_group === "GROUP_1" && row.category === "EGG"
					? { ...row, mother_rate: nextEggMother, child_rate: nextEggMother }
					: { ...row },
			);

			const connectedPoolAdapter = {
				query: (...args) => client.query(...args),
			};

			const saved = await saveActiveRatesConfig({
				dbPool: connectedPoolAdapter,
				actorUserId,
				input: {
					expected_version: startVersion,
					form1: nextForm1,
					form2: nextForm2,
				},
			});
			assert.equal(saved.version, startVersion + 1);
			assert.equal(saved.form1.rice_mother, nextRiceMother);
			assert.equal(saved.form1.oil_person_ml, nextOilMl);
			assert.equal(saved.updated_by_user_id, actorUserId);

			// 6. Stale expected_version rejected
			await assert.rejects(
				() =>
					saveActiveRatesConfig({
						dbPool: connectedPoolAdapter,
						actorUserId,
						input: {
							expected_version: startVersion,
							form1: nextForm1,
							form2: nextForm2,
						},
					}),
				(err) => err.code === "STALE_CONFIG_VERSION",
			);

			// 7. History & Audit log verification
			const history = await getRatesConfigHistory(client, 5);
			assert.ok(history.length >= 2);
			assert.equal(history[0].version, startVersion + 1);
			assert.equal(Number(history[0].actor_user_id), actorUserId);
			assert.equal(Number(history[0].previous_config.form1.rice_mother), startForm1.rice_mother);
			assert.equal(Number(history[0].new_config.form1.rice_mother), nextRiceMother);
			assert.ok(history[0].created_at);

			const auditRes = await client.query(
				"SELECT action, entity_type, actor_user_id, details FROM public.audit_logs WHERE action = 'RATES_WEIGHTS_UPDATED' ORDER BY id DESC LIMIT 1",
			);
			assert.equal(auditRes.rows.length, 1);
			assert.equal(Number(auditRes.rows[0].actor_user_id), actorUserId);
			assert.equal(auditRes.rows[0].details.previous_version, startVersion);
			assert.equal(auditRes.rows[0].details.new_version, startVersion + 1);

			// 8. Default & Draft schedule loader picks up updated config
			const defaultSched = await loadDefaultSchedule(client);
			assert.equal(defaultSched.form1Norms.rice_mother, nextRiceMother);
			assert.equal(defaultSched.form1Norms.oil_person_ml, nextOilMl);

			// 9. Submit future Month B -> uses updated configuration
			const monthBId = await seedTestMonth(client, {
				userId: actorUserId,
				scheduleId,
				month: 8,
				year: 2026,
			});
			await client.query("SELECT fn_submit_month($1, $2)", [monthBId, actorUserId]);

			const monthBRow = await client.query(
				"SELECT status, rate_snapshot FROM public.months WHERE id = $1",
				[monthBId],
			);
			const snapshotB = monthBRow.rows[0].rate_snapshot;
			assert.equal(Number(snapshotB.form_1_norms.rice_mother), nextRiceMother);
			assert.equal(Number(snapshotB.form_1_norms.oil_person_ml), nextOilMl);
			assert.equal(Number(snapshotB.rates_by_status.CURRENT.g1_egg_mother), nextEggMother);

			// 10. Verify Month A snapshot remained completely unchanged
			const monthAAfterRow = await client.query(
				"SELECT rate_snapshot FROM public.months WHERE id = $1",
				[monthAId],
			);
			assert.deepEqual(monthAAfterRow.rows[0].rate_snapshot, snapshotA);

			// 11. Verify missing app_rate_configurations fallback in fn_submit_month() preserves defaults (not NULL)
			const fallbackSchedRes = await client.query(
				`INSERT INTO public.schedules (code, name, is_active)
				 VALUES ($1, $2, TRUE)
				 RETURNING id`,
				[`TEST_FALLBACK_SCHED_${runTag}`, `Fallback Test Schedule ${runTag}`],
			);
			const fallbackSchedId = Number(fallbackSchedRes.rows[0].id);
			for (let wd = 0; wd <= 6; wd += 1) {
				const menuGroup = wd === 0 ? "SUNDAY" : [1, 3, 5].includes(wd) ? "GROUP_1" : "GROUP_2";
				await client.query(
					"INSERT INTO public.schedule_days (schedule_id, weekday, menu_group) VALUES ($1, $2, $3)",
					[fallbackSchedId, wd, menuGroup],
				);
			}
			for (const status of ["CURRENT", "PREVIOUS"]) {
				for (const r of INITIAL_FORM2_DEFAULTS) {
					await client.query(
						`INSERT INTO public.form_2_rates (category, rate_status, schedule_id, menu_group, mother_rate, child_rate)
						 VALUES ($1, $2, $3, $4, $5, $6)`,
						[r.category, status, fallbackSchedId, r.menu_group, r.mother_rate, r.child_rate],
					);
				}
			}
			const fallbackMonthId = await seedTestMonth(client, {
				userId: actorUserId,
				scheduleId: fallbackSchedId,
				month: 9,
				year: 2026,
			});
			await client.query("SELECT fn_submit_month($1, $2)", [fallbackMonthId, actorUserId]);
			const fallbackSnap = (
				await client.query("SELECT rate_snapshot FROM public.months WHERE id = $1", [fallbackMonthId])
			).rows[0].rate_snapshot;
			assert.equal(Number(fallbackSnap.form_1_norms.rice_mother), 0.11);
			assert.equal(Number(fallbackSnap.form_1_norms.rice_child), 0.05);
			assert.equal(Number(fallbackSnap.form_1_norms.dal_group2_person), 0.03);
			assert.equal(Number(fallbackSnap.form_1_norms.oil_person_ml), 2);
			assert.equal(Number(fallbackSnap.form_1_norms.salt_person), 0.002);

			// Also verify loadMonthSchedule works on fallback schedule
			const loadedFallbackSched = await loadMonthSchedule(fallbackMonthId, client);
			assert.equal(loadedFallbackSched.form1Norms.rice_mother, 0.11);
		} finally {
			await client.end();
		}
	},
);
