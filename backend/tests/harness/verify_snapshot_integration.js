/**
 * Milestone 8G-9D: PostgreSQL Integration Verification for Immutable Billing Rate Snapshots
 *
 * SAFETY INVARIANTS:
 * 1. Dedicated TEST_PG_* environment variables only (via resolveHarnessConfig).
 * 2. Requires TEST_PG_INTEGRATION_HARNESS=1 and TEST_PG_OPT_IN=1.
 * 3. Strictly validates target DB name against /^disposable_test_bootstrap_[a-f0-9]{8}$/
 *    and explicitly blocks retained baseline DBs and monthly_billing.
 * 4. Requires creation-time retainedIdentity from the disposable database creation runner
 *    (CLI/env identity overrides are disabled) and revalidates system_identifier,
 *    database OID, current_database(), and pg_is_in_recovery() = false on the actual
 *    target connection before running checks.
 * 5. Enforces loopback socket verification via createTargetClient.
 * 6. Never drops or deletes any database. Never prints passwords.
 *
 * TRUST BOUNDARY:
 * - The normal integrated command (`run_disposable_integration.js --with-snapshot-checks`)
 *   is bound to its own creation-and-retention workflow.
 * - This exported in-process verifier API is not a security boundary against arbitrary
 *   code already executing in the same Node.js process; a structurally validated JS
 *   object is not unforgeable.
 */

"use strict";

const assert = require("node:assert/strict");
const {
	DISPOSABLE_DB_REGEX,
	isHarnessExecutionAuthorized,
	resolveHarnessConfig,
} = require("./disposable_db_harness");
const { createTargetClient } = require("./run_disposable_integration");

const FORBIDDEN_DBS = new Set([
	"disposable_test_bootstrap_375acc04",
	"disposable_test_bootstrap_e5cff9eb",
	"monthly_billing",
]);

const POSITIVE_INT_STRING_REGEX = /^[1-9]\d*$/;

const EXPECTED_CURRENT_RATES = Object.freeze({
	g1_chatu_mother: 0.0,
	g1_chatu_child: 2.17,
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
});

const EXPECTED_PREVIOUS_RATES = Object.freeze({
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
});

function assertSafeDisposableTarget(dbName) {
	if (!dbName || typeof dbName !== "string" || !DISPOSABLE_DB_REGEX.test(dbName)) {
		const err = new Error(
			`INVALID_DISPOSABLE_TARGET: Target DB '${dbName}' must match ${DISPOSABLE_DB_REGEX}.`,
		);
		err.code = "INVALID_DISPOSABLE_TARGET";
		throw err;
	}
	if (FORBIDDEN_DBS.has(dbName)) {
		const err = new Error(
			`FORBIDDEN_TARGET_DATABASE: Refusing to touch protected/retained database '${dbName}'.`,
		);
		err.code = "FORBIDDEN_TARGET_DATABASE";
		throw err;
	}
}

function validateExpectedIdentity(dbName, trustedHandoff) {
	if (!trustedHandoff || typeof trustedHandoff !== "object" || Array.isArray(trustedHandoff)) {
		const err = new Error(
			"MISSING_TRUSTED_IDENTITY: Verifier requires trusted creation-time retainedIdentity from run_disposable_integration.js.",
		);
		err.code = "MISSING_TRUSTED_IDENTITY";
		throw err;
	}
	if (trustedHandoff.retainedConfirmed !== true) {
		const err = new Error(
			"UNCONFIRMED_RETENTION_IDENTITY: Trusted handoff must have retainedConfirmed === true.",
		);
		err.code = "UNCONFIRMED_RETENTION_IDENTITY";
		throw err;
	}
	if (trustedHandoff.dbName !== dbName) {
		const err = new Error(
			`TRUSTED_IDENTITY_DB_MISMATCH: Trusted handoff dbName '${trustedHandoff.dbName}' does not match target '${dbName}'.`,
		);
		err.code = "TRUSTED_IDENTITY_DB_MISMATCH";
		throw err;
	}
	if (trustedHandoff.serverIdentity?.inRecovery !== false) {
		const err = new Error(
			"STANDBY_TARGET_PROHIBITED: Trusted handoff serverIdentity must confirm inRecovery === false.",
		);
		err.code = "STANDBY_TARGET_PROHIBITED";
		throw err;
	}

	const rawSysId = trustedHandoff.serverIdentity?.systemIdentifier;
	const rawDbOid = trustedHandoff.databaseOid;

	const sysId = rawSysId === undefined || rawSysId === null ? "" : String(rawSysId).trim();
	const dbOid = rawDbOid === undefined || rawDbOid === null ? "" : String(rawDbOid).trim();

	if (!sysId || !dbOid) {
		const err = new Error(
			"MISSING_EXPECTED_IDENTITY: Both serverIdentity.systemIdentifier and databaseOid are required in trusted handoff.",
		);
		err.code = "MISSING_EXPECTED_IDENTITY";
		throw err;
	}
	if (!POSITIVE_INT_STRING_REGEX.test(sysId)) {
		const err = new Error(
			`INVALID_EXPECTED_IDENTITY: expectedSystemIdentifier '${sysId}' must be a positive integer string.`,
		);
		err.code = "INVALID_EXPECTED_IDENTITY";
		throw err;
	}
	if (!POSITIVE_INT_STRING_REGEX.test(dbOid)) {
		const err = new Error(
			`INVALID_EXPECTED_IDENTITY: expectedDatabaseOid '${dbOid}' must be a positive integer string.`,
		);
		err.code = "INVALID_EXPECTED_IDENTITY";
		throw err;
	}

	return Object.freeze({
		expectedSystemIdentifier: sysId,
		expectedDatabaseOid: dbOid,
	});
}

async function verifyTargetDatabaseIdentity(client, dbName, expectedIdentity) {
	const res = await client.query(
		`SELECT
			pg_is_in_recovery() AS in_recovery,
			(SELECT system_identifier::text FROM pg_control_system()) AS system_identifier,
			current_database() AS current_db,
			(SELECT oid::text FROM pg_database WHERE datname = current_database()) AS database_oid`,
	);
	const row = res?.rows?.[0];
	if (!row) {
		const err = new Error("SERVER_IDENTITY_UNAVAILABLE: Target identity verification query returned no rows.");
		err.code = "SERVER_IDENTITY_UNAVAILABLE";
		throw err;
	}

	if (row.in_recovery !== false) {
		const err = new Error(
			"STANDBY_TARGET_PROHIBITED: Target PostgreSQL instance is in recovery (pg_is_in_recovery() must be false).",
		);
		err.code = "STANDBY_TARGET_PROHIBITED";
		throw err;
	}

	if (row.current_db !== dbName) {
		const err = new Error(
			`TARGET_DATABASE_MISMATCH: Expected current_database() '${dbName}', got '${row.current_db}'.`,
		);
		err.code = "TARGET_DATABASE_MISMATCH";
		throw err;
	}

	const actualSysId = row.system_identifier === undefined || row.system_identifier === null
		? ""
		: String(row.system_identifier).trim();
	if (!POSITIVE_INT_STRING_REGEX.test(actualSysId)) {
		const err = new Error(
			`SERVER_IDENTITY_UNAVAILABLE: Invalid PostgreSQL system_identifier '${row.system_identifier}'.`,
		);
		err.code = "SERVER_IDENTITY_UNAVAILABLE";
		throw err;
	}
	if (actualSysId !== expectedIdentity.expectedSystemIdentifier) {
		const err = new Error(
			`SERVER_IDENTITY_MISMATCH: Expected system_identifier '${expectedIdentity.expectedSystemIdentifier}', got '${actualSysId}'.`,
		);
		err.code = "SERVER_IDENTITY_MISMATCH";
		throw err;
	}

	const actualDbOid = row.database_oid === undefined || row.database_oid === null
		? ""
		: String(row.database_oid).trim();
	if (!POSITIVE_INT_STRING_REGEX.test(actualDbOid)) {
		const err = new Error(
			`DATABASE_OID_UNAVAILABLE: Invalid database OID '${row.database_oid}' for '${dbName}'.`,
		);
		err.code = "DATABASE_OID_UNAVAILABLE";
		throw err;
	}
	if (actualDbOid !== expectedIdentity.expectedDatabaseOid) {
		const err = new Error(
			`DATABASE_OID_MISMATCH: Expected database OID '${expectedIdentity.expectedDatabaseOid}' for '${dbName}', got '${actualDbOid}'.`,
		);
		err.code = "DATABASE_OID_MISMATCH";
		throw err;
	}

	return {
		inRecovery: false,
		systemIdentifier: actualSysId,
		databaseOid: actualDbOid,
		currentDatabase: row.current_db,
	};
}

async function seedUser(client, emailSuffix) {
	const res = await client.query(
		`INSERT INTO users (name, email, password_hash, role, is_active, email_verified)
		 VALUES ($1, $2, $3, 'WORKER', TRUE, TRUE)
		 RETURNING id`,
		[`Test Worker ${emailSuffix}`, `worker_${emailSuffix}@example.test`, "non_auth_placeholder_hash"],
	);
	return res.rows[0].id;
}

async function seedSchedule(client, code, { isActive = true, daysCount = 7, skipPreviousEggG2 = false } = {}) {
	const schedRes = await client.query(
		`INSERT INTO schedules (code, name, is_active)
		 VALUES ($1, $2, $3)
		 RETURNING id`,
		[code, `Test Schedule ${code}`, isActive],
	);
	const scheduleId = schedRes.rows[0].id;

	const dayMap = [
		[0, "SUNDAY"],
		[1, "GROUP_1"],
		[2, "GROUP_2"],
		[3, "GROUP_1"],
		[4, "GROUP_2"],
		[5, "GROUP_1"],
		[6, "GROUP_2"],
	];
	for (let i = 0; i < daysCount; i += 1) {
		await client.query(
			`INSERT INTO schedule_days (schedule_id, weekday, menu_group) VALUES ($1, $2, $3)`,
			[scheduleId, dayMap[i][0], dayMap[i][1]],
		);
	}

	const rates = [
		["CHATU", "CURRENT", "GROUP_1", 0.0, 2.17],
		["EGG", "CURRENT", "GROUP_1", 8.5, 8.5],
		["POTATO", "CURRENT", "GROUP_1", 0.84, 0.0],
		["VEGETABLE", "CURRENT", "GROUP_2", 0.23, 0.41],
		["EGG", "CURRENT", "GROUP_2", 8.5, 4.25],
		["POTATO", "CURRENT", "GROUP_2", 1.4, 1.68],
		["CHATU", "PREVIOUS", "GROUP_1", 0.0, 1.67],
		["EGG", "PREVIOUS", "GROUP_1", 6.5, 6.5],
		["POTATO", "PREVIOUS", "GROUP_1", 0.84, 0.0],
		["VEGETABLE", "PREVIOUS", "GROUP_2", 0.23, 0.11],
		["EGG", "PREVIOUS", "GROUP_2", 6.5, 3.25],
		["POTATO", "PREVIOUS", "GROUP_2", 1.4, 0.98],
	];

	for (const [cat, status, group, mRate, cRate] of rates) {
		if (skipPreviousEggG2 && cat === "EGG" && status === "PREVIOUS" && group === "GROUP_2") {
			continue;
		}
		await client.query(
			`INSERT INTO form_2_rates (schedule_id, category, rate_status, menu_group, mother_rate, child_rate)
			 VALUES ($1, $2, $3, $4, $5, $6)`,
			[scheduleId, cat, status, group, mRate, cRate],
		);
	}

	return scheduleId;
}

async function seedDraftMonthWithCalendar(client, userId, scheduleId, { month = 10, year = 2026 } = {}) {
	const mRes = await client.query(
		`INSERT INTO months (user_id, month, year, opening_rice, opening_dal, opening_oil, opening_salt, status, schedule_id)
		 VALUES ($1, $2, $3, 100.000, 50.000, 5000.000, 10.000, 'DRAFT', $4)
		 RETURNING id`,
		[userId, month, year, scheduleId],
	);
	const monthId = mRes.rows[0].id;

	const startDate = new Date(Date.UTC(year, month - 1, 1));
	const endDate = new Date(Date.UTC(year, month, 0));
	for (let d = new Date(startDate); d <= endDate; d.setUTCDate(d.getUTCDate() + 1)) {
		const iso = d.toISOString().slice(0, 10);
		await client.query(
			`INSERT INTO daily_records (
				month_id, date, record_date, status,
				pregnant_mothers, lactating_mothers,
				boys_6m_3y, girls_6m_3y, boys_3y_6y, girls_3y_6y,
				rice_received, dal_received, oil_received, salt_received
			) VALUES ($1, $2::date, $2::date, 'HOLIDAY', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)`,
			[monthId, iso],
		);
	}
	return monthId;
}

function assertAllSnapshotRateKeys(snap) {
	for (const [key, expectedVal] of Object.entries(EXPECTED_CURRENT_RATES)) {
		assert.strictEqual(
			Number(snap[key]),
			expectedVal,
			`Top-level snapshot key '${key}' mismatch`,
		);
		assert.strictEqual(
			Number(snap.rates_by_status.CURRENT[key]),
			expectedVal,
			`rates_by_status.CURRENT['${key}'] mismatch`,
		);
	}
	for (const [key, expectedVal] of Object.entries(EXPECTED_PREVIOUS_RATES)) {
		assert.strictEqual(
			Number(snap.rates_by_status.PREVIOUS[key]),
			expectedVal,
			`rates_by_status.PREVIOUS['${key}'] mismatch`,
		);
	}
}

async function verifyNullScheduleRejected(client, userId) {
	await client.query("BEGIN");
	try {
		await assert.rejects(
			() => seedDraftMonthWithCalendar(client, userId, null, { month: 9, year: 2026 }),
			(err) => err.code === "23502",
		);
	} finally {
		await client.query("ROLLBACK");
	}
}

async function runSnapshotIntegrationChecks(dbName, options = {}) {
	if (!isHarnessExecutionAuthorized(process.env)) {
		const err = new Error(
			"HARNESS_EXECUTION_BLOCKED: Set TEST_PG_INTEGRATION_HARNESS=1 and TEST_PG_OPT_IN=1 to authorize snapshot integration verification.",
		);
		err.code = "HARNESS_EXECUTION_BLOCKED";
		throw err;
	}
	assertSafeDisposableTarget(dbName);
	const expectedIdentity = validateExpectedIdentity(dbName, options.trustedRetainedIdentity);
	const config = resolveHarnessConfig(options.configOverrides || {}, process.env);
	const targetFactory = options.targetClientFactory || createTargetClient;
	const client = await targetFactory(config, dbName, options.targetClientOptions);
	const results = [];

	const runTest = async (name, fn) => {
		await fn();
		results.push({ name, passed: true });
	};

	try {
		const verifiedIdentity = await verifyTargetDatabaseIdentity(client, dbName, expectedIdentity);

		// 1. Required roles, function metadata, SECURITY DEFINER, and privilege grants
		await runTest("1. Required roles, fn_submit_month() SECURITY DEFINER, search_path, and privilege grants", async () => {
			const rolesRes = await client.query(
				`SELECT rolname FROM pg_roles WHERE rolname IN ('billing_func_owner', 'app_user')`,
			);
			const existingRoles = new Set(rolesRes.rows.map((r) => r.rolname));
			assert.ok(
				existingRoles.has("billing_func_owner"),
				"MISSING_REQUIRED_ROLE: Role 'billing_func_owner' must exist for SECURITY DEFINER verification",
			);
			assert.ok(
				existingRoles.has("app_user"),
				"MISSING_REQUIRED_ROLE: Role 'app_user' must exist for application execution verification",
			);

			const procRes = await client.query(
				`SELECT p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) AS owner_name
				 FROM pg_proc p
				 JOIN pg_namespace n ON n.oid = p.pronamespace
				 WHERE n.nspname = 'public' AND p.proname = 'fn_submit_month'`,
			);
			assert.strictEqual(procRes.rows.length, 1, "fn_submit_month must exist in public schema");
			const proc = procRes.rows[0];
			assert.strictEqual(proc.prosecdef, true, "fn_submit_month must be SECURITY DEFINER");
			assert.ok(
				Array.isArray(proc.proconfig) && proc.proconfig.includes("search_path=pg_catalog, public, pg_temp"),
				`Expected pinned search_path, got: ${JSON.stringify(proc.proconfig)}`,
			);
			assert.strictEqual(proc.owner_name, "billing_func_owner");

			const colPriv = await client.query(
				`SELECT has_column_privilege('billing_func_owner', 'months', 'rate_snapshot', 'UPDATE') AS can_upd`,
			);
			assert.strictEqual(colPriv.rows[0].can_upd, true);

			const pubPriv = await client.query(
				`SELECT has_function_privilege('public', 'fn_submit_month(integer, integer)', 'EXECUTE') AS pub_exec`,
			);
			assert.strictEqual(pubPriv.rows[0].pub_exec, false, "PUBLIC must not have EXECUTE on fn_submit_month");

			const appPriv = await client.query(
				`SELECT has_function_privilege('app_user', 'fn_submit_month(integer, integer)', 'EXECUTE') AS app_exec`,
			);
			assert.strictEqual(appPriv.rows[0].app_exec, true, "app_user must have EXECUTE on fn_submit_month");
		});

		let submittedMonthId;
		let testUserId;

		// 2. Successful snapshot capture via app_user
		await runTest("2. Successful snapshot capture via fn_submit_month() as app_user produces complete v2 snapshot", async () => {
			testUserId = await seedUser(client, `snap_ok_${Date.now()}`);
			const schedId = await seedSchedule(client, `SNAP_OK_${Date.now()}`);
			submittedMonthId = await seedDraftMonthWithCalendar(client, testUserId, schedId, { month: 10, year: 2026 });

			await client.query("BEGIN");
			try {
				await client.query("SET LOCAL ROLE app_user");
				await client.query("SELECT fn_submit_month($1, $2)", [submittedMonthId, testUserId]);
				await client.query("COMMIT");
			} catch (err) {
				await client.query("ROLLBACK");
				throw err;
			}

			const mRes = await client.query(
				`SELECT status, rate_snapshot FROM months WHERE id = $1`,
				[submittedMonthId],
			);
			assert.strictEqual(mRes.rows[0].status, "SUBMITTED");
			const snap = mRes.rows[0].rate_snapshot;
			assert.ok(snap && typeof snap === "object", "rate_snapshot must be populated");
			assert.strictEqual(snap.snapshot_version, 2);
			assert.ok(typeof snap.captured_at === "string" && snap.captured_at.length > 0);
			assert.strictEqual(snap.schedule.schedule_id, schedId);
			assert.strictEqual(Object.keys(snap.schedule.weekday_map).length, 7);
			assert.strictEqual(snap.schedule.weekday_map["0"], "SUNDAY");
			assert.strictEqual(snap.schedule.weekday_map["1"], "GROUP_1");
			assert.strictEqual(snap.schedule.weekday_map["2"], "GROUP_2");
			assert.strictEqual(snap.schedule.weekday_map["3"], "GROUP_1");
			assert.strictEqual(snap.schedule.weekday_map["4"], "GROUP_2");
			assert.strictEqual(snap.schedule.weekday_map["5"], "GROUP_1");
			assert.strictEqual(snap.schedule.weekday_map["6"], "GROUP_2");

			assertAllSnapshotRateKeys(snap);

			assert.deepStrictEqual(snap.form_1_norms, {
				rice_mother: 0.11,
				rice_child: 0.05,
				dal_group2_person: 0.03,
				oil_person_ml: 2,
				salt_person: 0.002,
			});

			const auditRes = await client.query(
				`SELECT action, details FROM audit_logs WHERE entity_type = 'months' AND entity_id = $1 AND action = 'MONTH_SUBMITTED'`,
				[submittedMonthId],
			);
			assert.strictEqual(auditRes.rows.length, 1);
			assert.strictEqual(auditRes.rows[0].details.snapshot_version, 2);
		});

		// 3. Negative: Missing schedule dependency (schedule_id = NULL)
		await runTest("3. Fail-closed: NULL schedule_id is rejected by months.schedule_id NOT NULL constraint (23502)", async () => {
			await verifyNullScheduleRejected(client, testUserId);
		});

		// 4. Negative: Inactive schedule dependency
		await runTest("4. Fail-closed: inactive schedule dependency raises MISSING_SCHEDULE_DEPENDENCY", async () => {
			const schedId = await seedSchedule(client, `SNAP_INACT_${Date.now()}`, { isActive: false });
			const mId = await seedDraftMonthWithCalendar(client, testUserId, schedId, { month: 11, year: 2026 });

			await assert.rejects(
				() => client.query("SELECT fn_submit_month($1, $2)", [mId, testUserId]),
				(err) => err.message.includes("MISSING_SCHEDULE_DEPENDENCY"),
			);

			const mCheck = await client.query(`SELECT status, rate_snapshot FROM months WHERE id = $1`, [mId]);
			assert.strictEqual(mCheck.rows[0].status, "DRAFT");
			assert.strictEqual(mCheck.rows[0].rate_snapshot, null);
		});

		// 5. Negative: Incomplete schedule_days (6 days instead of 7)
		await runTest("5. Fail-closed: incomplete schedule_days raises INCOMPLETE_SCHEDULE_DAYS", async () => {
			const schedId = await seedSchedule(client, `SNAP_6DAYS_${Date.now()}`, { daysCount: 6 });
			const mId = await seedDraftMonthWithCalendar(client, testUserId, schedId, { month: 12, year: 2026 });

			await assert.rejects(
				() => client.query("SELECT fn_submit_month($1, $2)", [mId, testUserId]),
				(err) => err.message.includes("INCOMPLETE_SCHEDULE_DAYS"),
			);

			const mCheck = await client.query(`SELECT status, rate_snapshot FROM months WHERE id = $1`, [mId]);
			assert.strictEqual(mCheck.rows[0].status, "DRAFT");
			assert.strictEqual(mCheck.rows[0].rate_snapshot, null);
		});

		// 6. Negative: Incomplete Form 2 rates (missing PREVIOUS GROUP_2 EGG)
		await runTest("6. Fail-closed: missing Form 2 rate raises INCOMPLETE_RATE_SNAPSHOT", async () => {
			const schedId = await seedSchedule(client, `SNAP_NORATE_${Date.now()}`, { skipPreviousEggG2: true });
			const mId = await seedDraftMonthWithCalendar(client, testUserId, schedId, { month: 1, year: 2027 });

			await assert.rejects(
				() => client.query("SELECT fn_submit_month($1, $2)", [mId, testUserId]),
				(err) => err.message.includes("INCOMPLETE_RATE_SNAPSHOT"),
			);

			const mCheck = await client.query(`SELECT status, rate_snapshot FROM months WHERE id = $1`, [mId]);
			assert.strictEqual(mCheck.rows[0].status, "DRAFT");
			assert.strictEqual(mCheck.rows[0].rate_snapshot, null);
		});

		// 7. Immutability (SUBMITTED & LOCKED) and app_user privilege boundaries (including DRAFT rate_snapshot write denial)
		await runTest("7. Snapshot immutability on SUBMITTED/LOCKED months and app_user privilege boundaries", async () => {
			const draftSchedId = await seedSchedule(client, `SNAP_PRIV_${Date.now()}`);
			const draftMonthId = await seedDraftMonthWithCalendar(client, testUserId, draftSchedId, { month: 2, year: 2027 });

			// app_user must NOT be able to directly update months.rate_snapshot on a DRAFT month
			await client.query("BEGIN");
			try {
				await client.query("SET LOCAL ROLE app_user");
				await assert.rejects(
					() => client.query(`UPDATE months SET rate_snapshot = '{}'::jsonb WHERE id = $1`, [draftMonthId]),
					(err) => /permission denied/i.test(err.message),
				);
			} finally {
				await client.query("ROLLBACK");
			}

			// SUBMITTED month immutability
			await assert.rejects(
				() => client.query(`UPDATE months SET rate_snapshot = '{}'::jsonb WHERE id = $1`, [submittedMonthId]),
				(err) => err.message.includes("SUBMITTED_MONTH_METADATA_IMMUTABLE"),
			);

			// LOCKED month immutability
			await client.query(`UPDATE months SET status = 'LOCKED' WHERE id = $1`, [submittedMonthId]);
			await assert.rejects(
				() => client.query(`UPDATE months SET rate_snapshot = '{}'::jsonb WHERE id = $1`, [submittedMonthId]),
				(err) => err.message.includes("MONTH_PERMANENTLY_LOCKED"),
			);

			// app_user must NOT be able to delete audit_logs
			await client.query("BEGIN");
			try {
				await client.query("SET LOCAL ROLE app_user");
				await assert.rejects(
					() => client.query(`DELETE FROM audit_logs WHERE entity_id = $1`, [submittedMonthId]),
					(err) => /permission denied|AUDIT_LOG_IMMUTABLE/i.test(err.message),
				);
			} finally {
				await client.query("ROLLBACK");
			}
		});

		return {
			success: true,
			dbName,
			verifiedIdentity,
			totalTests: results.length,
			passedTests: results.length,
			results,
		};
	} finally {
		await client.end().catch(() => {});
	}
}

// Standalone CLI execution is prohibited: identity must come programmatically
// from the disposable database creation workflow in run_disposable_integration.js.
if (require.main === module) {
	console.error(
		"[SNAPSHOT_INTEGRATION_FAILED]",
		"STANDALONE_VERIFIER_PROHIBITED",
		"verify_snapshot_integration.js cannot be executed standalone; invoke via run_disposable_integration.js --with-snapshot-checks.",
	);
	process.exit(1);
}

module.exports = {
	FORBIDDEN_DBS,
	EXPECTED_CURRENT_RATES,
	EXPECTED_PREVIOUS_RATES,
	assertSafeDisposableTarget,
	validateExpectedIdentity,
	verifyTargetDatabaseIdentity,
	assertAllSnapshotRateKeys,
	seedUser,
	verifyNullScheduleRejected,
	runSnapshotIntegrationChecks,
};
