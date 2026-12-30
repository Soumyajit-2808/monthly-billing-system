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
const {
	getActiveRatesConfig,
	getRatesConfigHistory,
	saveActiveRatesConfig,
} = require("../src/services/rates-config.service");

const MIGRATIONS_DIR = path.resolve(__dirname, "../migrations");
const BASELINE_PATH = path.resolve(__dirname, "../schema/baseline_schema.sql");
const MIGRATION_026_NAME = "026_fix_rate_config_history_timestamp.sql";
const MIGRATION_026_PATH = path.join(MIGRATIONS_DIR, MIGRATION_026_NAME);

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
	const dbName = `mbs_m26_${suffix}_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`;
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

test("M26-1: Migration 026 is registered at the end of CANONICAL_MIGRATION_SEQUENCE with valid checksum and fixed function SQL", () => {
	assert.equal(CANONICAL_MIGRATION_SEQUENCE.at(-1), MIGRATION_026_NAME);
	assert.ok(fs.existsSync(MIGRATION_026_PATH), "Migration 026 file must exist");

	const sql = fs.readFileSync(MIGRATION_026_PATH, "utf8");
	const checksum = computeFileChecksum(sql);
	assert.match(checksum, /^[0-9a-f]{64}$/);

	// Must not contain top-level transaction control statements
	assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)\s*;/im);

	// Extract CREATE OR REPLACE FUNCTION ... $$; block
	const fnMatch = sql.match(
		/CREATE OR REPLACE FUNCTION public\.fn_save_app_rate_config\([\s\S]*?SET search_path = public, pg_temp;/i,
	);
	assert.ok(fnMatch, "Expected CREATE OR REPLACE FUNCTION definition for fn_save_app_rate_config");
	const fnBody = fnMatch[0];

	// Must insert into created_at and never reference changed_at
	assert.match(
		fnBody,
		/INSERT INTO public\.app_rate_config_history\s*\(\s*schedule_id,\s*version,\s*actor_user_id,\s*previous_config,\s*new_config,\s*created_at\s*\)/i,
	);
	assert.doesNotMatch(fnBody, /\bchanged_at\b/i);

	// Must preserve exact security and ownership attributes
	assert.match(fnBody, /SECURITY DEFINER/i);
	assert.match(fnBody, /SET search_path = public, pg_temp;/i);
	assert.match(sql, /OWNER TO billing_func_owner;/i);
	assert.match(sql, /REVOKE ALL ON FUNCTION public\.fn_save_app_rate_config\([\s\S]*?\)\s*FROM PUBLIC;/i);
	assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.fn_save_app_rate_config\([\s\S]*?\)\s*TO app_user;/i);

	// Exact 11-argument signature check
	const sigArgs = fnBody.match(/\bp_\w+/g) || [];
	const allowedArgs = new Set([
		"p_schedule_id",
		"p_expected_version",
		"p_actor_user_id",
		"p_rice_mother",
		"p_rice_child",
		"p_rice_g2_mother",
		"p_rice_g2_child",
		"p_dal_group2_person",
		"p_oil_person_ml",
		"p_salt_person",
		"p_form2_rates",
	]);
	const uniqueArgs = [...new Set(sigArgs.filter((a) => !allowedArgs.has(a)))];
	assert.deepEqual(uniqueArgs, [], "Unexpected parameter names in fn_save_app_rate_config");
	assert.equal(new Set(sigArgs).size, 11, "Expected exactly 11 parameters in fn_save_app_rate_config");
});

test("M26-2: Migration 026 fixes live fn_save_app_rate_config in PostgreSQL, preserves owner/permissions, and records history correctly", async () => {
	const { pool, dbName, drop } = await createDisposableDb("fn_save");
	let verifyPool;
	try {
		await runMigrations(pool, MIGRATIONS_DIR);
		verifyPool = new Pool({ ...getAdminConnConfig(), database: dbName });

		// 1. Verify schema_migrations recorded migration 026 with matching checksum
		const migSql = fs.readFileSync(MIGRATION_026_PATH, "utf8");
		const expectedChecksum = computeFileChecksum(migSql);
		const migRow = await verifyPool.query(
			"SELECT version, checksum FROM schema_migrations WHERE version = $1",
			[MIGRATION_026_NAME],
		);
		assert.equal(migRow.rows.length, 1);
		assert.equal(migRow.rows[0].checksum, expectedChecksum);

		// 2. Verify live catalog metadata for the 11-argument overload
		const procRes = await verifyPool.query(`
			SELECT
				p.oid,
				pg_get_function_identity_arguments(p.oid) AS identity_args,
				pg_get_function_result(p.oid) AS result_type,
				r.rolname AS owner,
				p.prosecdef,
				p.proconfig,
				pg_get_functiondef(p.oid) AS def,
				EXISTS (
					SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f'::"char", p.proowner))) a
					WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
				) AS public_has_execute,
				CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user')
					THEN has_function_privilege('app_user', p.oid, 'EXECUTE')
					ELSE NULL
				END AS app_user_has_execute
			FROM pg_proc p
			JOIN pg_namespace n ON p.pronamespace = n.oid
			JOIN pg_roles r ON p.proowner = r.oid
			WHERE n.nspname = 'public'
			  AND p.proname = 'fn_save_app_rate_config'
		`);
		assert.equal(procRes.rows.length, 1, "Only the 11-argument overload should exist");
		const proc = procRes.rows[0];
		assert.equal(proc.owner, "billing_func_owner");
		assert.equal(proc.prosecdef, true);
		assert.ok(Array.isArray(proc.proconfig) && proc.proconfig.includes("search_path=public, pg_temp"));
		assert.equal(proc.public_has_execute, false, "PUBLIC must not have EXECUTE");
		if (proc.app_user_has_execute !== null) {
			assert.equal(proc.app_user_has_execute, true, "app_user must retain EXECUTE");
		}
		assert.match(proc.def, /created_at/i);
		assert.doesNotMatch(proc.def, /\bchanged_at\b/i);

		// 3. Seed active and inactive users
		const activeRes = await verifyPool.query(
			"INSERT INTO users (name, email, password_hash, is_active) VALUES ('Editor', 'm26-active@test.local', 'h', TRUE) RETURNING id",
		);
		const actorId = activeRes.rows[0].id;
		const inactiveRes = await verifyPool.query(
			"INSERT INTO users (name, email, password_hash, is_active) VALUES ('Inactive', 'm26-inactive@test.local', 'h', FALSE) RETURNING id",
		);
		const inactiveId = inactiveRes.rows[0].id;

		const before = await getActiveRatesConfig(verifyPool);
		const initialVersion = before.version;
		const scheduleId = before.schedule_id;
		const historyCountBefore = (await getRatesConfigHistory(verifyPool, 100)).length;

		// 4. Successful save increments version, updates config, writes history with created_at
		const nextForm1 = {
			...before.form1,
			rice_g2_mother: 0.075,
			rice_g2_child: 0.075,
		};
		const saved = await saveActiveRatesConfig({
			dbPool: verifyPool,
			actorUserId: actorId,
			input: {
				expected_version: initialVersion,
				form1: nextForm1,
				form2: before.form2,
			},
		});

		assert.equal(saved.version, initialVersion + 1);
		assert.equal(saved.form1.rice_g2_mother, 0.075);
		assert.equal(saved.form1.rice_g2_child, 0.075);
		assert.equal(saved.updated_by_user_id, actorId);
		assert.ok(saved.updated_at);

		const historyAfter = await getRatesConfigHistory(verifyPool, 100);
		assert.equal(historyAfter.length, historyCountBefore + 1);
		const latestHist = historyAfter[0];
		assert.equal(Number(latestHist.version), initialVersion + 1);
		assert.equal(Number(latestHist.actor_user_id), actorId);
		assert.equal(
			Number(latestHist.previous_config.form1.rice_g2_mother),
			before.form1.rice_g2_mother,
		);
		assert.equal(
			Number(latestHist.previous_config.form1.rice_g2_child),
			before.form1.rice_g2_child,
		);
		assert.equal(Number(latestHist.new_config.form1.rice_g2_mother), 0.075);
		assert.equal(Number(latestHist.new_config.form1.rice_g2_child), 0.075);
		assert.equal(
			new Date(latestHist.created_at).getTime(),
			new Date(saved.updated_at).getTime(),
		);

		// 5. Authorization: inactive actor rejected; no partial update or history row
		await assert.rejects(
			() =>
				verifyPool.query(
					`SELECT * FROM public.fn_save_app_rate_config($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
					[
						scheduleId,
						saved.version,
						inactiveId,
						0.11,
						0.05,
						0.08,
						0.08,
						0.03,
						2,
						0.002,
						JSON.stringify(before.form2),
					],
				),
			/INACTIVE_OR_MISSING_ACTOR/,
		);

		// 6. Failed save (invalid negative weight) rolls back cleanly
		await assert.rejects(
			() =>
				verifyPool.query(
					`SELECT * FROM public.fn_save_app_rate_config($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
					[
						scheduleId,
						saved.version,
						actorId,
						-0.1,
						0.05,
						0.075,
						0.075,
						0.03,
						2,
						0.002,
						JSON.stringify(before.form2),
					],
				),
			/INVALID_RATE_CONFIG/,
		);

		// 7. Failed save (wrong Form 2 array length) rolls back cleanly
		await assert.rejects(
			() =>
				verifyPool.query(
					`SELECT * FROM public.fn_save_app_rate_config($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
					[
						scheduleId,
						saved.version,
						actorId,
						0.11,
						0.05,
						0.075,
						0.075,
						0.03,
						2,
						0.002,
						JSON.stringify(before.form2.slice(0, 5)),
					],
				),
			/INVALID_RATE_CONFIG/,
		);

		// 8. Stale expected_version rejected without modifying config or history
		await assert.rejects(
			() =>
				verifyPool.query(
					`SELECT * FROM public.fn_save_app_rate_config($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
					[
						scheduleId,
						initialVersion,
						actorId,
						0.11,
						0.05,
						0.09,
						0.09,
						0.03,
						2,
						0.002,
						JSON.stringify(before.form2),
					],
				),
			/STALE_RATE_CONFIG_VERSION/,
		);

		const afterFailures = await getActiveRatesConfig(verifyPool);
		assert.equal(afterFailures.version, saved.version);
		assert.equal(afterFailures.form1.rice_g2_mother, 0.075);
		assert.equal(afterFailures.form1.rice_g2_child, 0.075);
		const historyFinal = await getRatesConfigHistory(verifyPool, 100);
		assert.equal(historyFinal.length, historyCountBefore + 1);
	} finally {
		if (verifyPool) await verifyPool.end().catch(() => {});
		await drop();
	}
});
