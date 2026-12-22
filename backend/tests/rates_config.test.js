"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-for-rates-config";

const jwt = require("../src/utils/jwt");
const { authenticateToken, requireActiveUser } = require("../src/middleware/auth.middleware");
const { createRatesConfigRouter } = require("../src/routes/rates-config.routes");
const {
	INITIAL_FORM1_DEFAULTS,
	INITIAL_FORM2_DEFAULTS,
	validateForm1Weights,
	validateForm2RatesConfig,
	validateSaveRatesConfigInput,
	getActiveRatesConfig,
	getRatesConfigHistory,
	saveActiveRatesConfig,
} = require("../src/services/rates-config.service");
const {
	loadDefaultSchedule,
	loadMonthSchedule,
	parseBillingSnapshot,
} = require("../src/services/billing.service");
const { CANONICAL_MIGRATION_SEQUENCE } = require("../src/migrate");

const MIGRATION_020_PATH = path.resolve(
	__dirname,
	"../migrations/020_persistent_rates_weights_config.sql",
);
const MIGRATION_021_PATH = path.resolve(
	__dirname,
	"../migrations/021_billing_func_owner_governance_select.sql",
);
const MIGRATION_022_PATH = path.resolve(
	__dirname,
	"../migrations/022_billing_func_owner_form2_rates_seq.sql",
);

function cloneInitialForm1() {
	return { ...INITIAL_FORM1_DEFAULTS };
}

function cloneInitialForm2() {
	return INITIAL_FORM2_DEFAULTS.map((row) => ({ ...row }));
}

function makeFakePool({
	activeUser = { id: 101, email: "worker101@test.local", is_active: true },
	initialVersion = 1,
} = {}) {
	let currentConfig = {
		schedule_id: 1,
		schedule_code: "ICDS_WB_CENTRE_236_STD",
		version: initialVersion,
		...cloneInitialForm1(),
		form2_rates: cloneInitialForm2(),
		updated_by_user_id: null,
		updated_by_name: null,
		updated_at: "2026-03-01T00:00:00.000Z",
	};

	const historyRows = [
		{
			id: 1,
			schedule_id: 1,
			version: initialVersion,
			actor_user_id: null,
			actor_name: null,
			previous_config: null,
			new_config: { form1: cloneInitialForm1(), form2: cloneInitialForm2() },
			created_at: "2026-03-01T00:00:00.000Z",
		},
	];

	return {
		getCurrentConfig: () => currentConfig,
		async query(sql, params = []) {
			const text = String(sql).trim();

			if (text === "BEGIN" || text === "COMMIT" || text === "ROLLBACK") {
				return { rows: [] };
			}

			if (text.includes("FROM users WHERE id = $1")) {
				const requestedId = Number(params[0]);
				if (activeUser && requestedId === activeUser.id) {
					return { rows: [activeUser] };
				}
				return { rows: [] };
			}

			if (text.includes("FROM public.schedules WHERE code = $1")) {
				if (params[0] === currentConfig.schedule_code) {
					return { rows: [{ id: currentConfig.schedule_id }] };
				}
				return { rows: [] };
			}

			if (text.includes("FROM public.app_rate_configurations arc")) {
				return { rows: [currentConfig] };
			}

			if (text.includes("FROM public.app_rate_config_history h")) {
				const limit = Number(params[1] || params[0]) || 20;
				return { rows: historyRows.slice(0, limit) };
			}

			if (text.includes("FROM public.fn_save_app_rate_config")) {
				const [
					scheduleId,
					expectedVersion,
					actorUserId,
					riceMother,
					riceChild,
					riceG2Mother,
					riceG2Child,
					dalGroup2,
					oilMl,
					saltPerson,
					form2Json,
				] = params;
				if (Number(scheduleId) !== currentConfig.schedule_id) {
					throw new Error("RATE_CONFIG_NOT_FOUND: Active schedule not found");
				}
				if (Number(expectedVersion) !== currentConfig.version) {
					const err = new Error(
						`STALE_CONFIG_VERSION: Expected version ${expectedVersion} but active version is ${currentConfig.version}`,
					);
					err.code = "P0001";
					throw err;
				}
				const nextVersion = currentConfig.version + 1;
				const parsedF1 = {
					rice_mother: Number(riceMother),
					rice_child: Number(riceChild),
					rice_g2_mother: Number(riceG2Mother),
					rice_g2_child: Number(riceG2Child),
					dal_group2_person: Number(dalGroup2),
					oil_person_ml: Number(oilMl),
					salt_person: Number(saltPerson),
				};
				const parsedF2 = JSON.parse(form2Json);
				const actorName = activeUser && activeUser.id === Number(actorUserId)
					? "Worker 101"
					: "Active Worker";
				const nowIso = "2026-03-15T10:30:00.000Z";
				const previousConfig = {
					form1: {
						rice_mother: currentConfig.rice_mother,
						rice_child: currentConfig.rice_child,
						dal_group2_person: currentConfig.dal_group2_person,
						oil_person_ml: currentConfig.oil_person_ml,
						salt_person: currentConfig.salt_person,
					},
					form2: currentConfig.form2_rates,
				};

				currentConfig = {
					...currentConfig,
					version: nextVersion,
					...parsedF1,
					form2_rates: parsedF2,
					updated_by_user_id: Number(actorUserId),
					updated_by_name: actorName,
					updated_at: nowIso,
				};
				historyRows.unshift({
					id: historyRows.length + 1,
					schedule_id: 1,
					version: nextVersion,
					actor_user_id: Number(actorUserId),
					actor_name: actorName,
					previous_config: previousConfig,
					new_config: { form1: parsedF1, form2: parsedF2 },
					created_at: nowIso,
				});
				return { rows: [{ new_version: nextVersion, updated_at: nowIso }] };
			}

			throw new Error(`Unexpected SQL in fake pool: ${text}`);
		},
	};
}

test("Migration 020, 021, and 022 are registered and define persistent configuration schema & grants", () => {
	assert.ok(CANONICAL_MIGRATION_SEQUENCE.length >= 24);
	assert.equal(
		CANONICAL_MIGRATION_SEQUENCE[20],
		"020_persistent_rates_weights_config.sql",
	);
	assert.equal(
		CANONICAL_MIGRATION_SEQUENCE[21],
		"021_billing_func_owner_governance_select.sql",
	);
	assert.equal(
		CANONICAL_MIGRATION_SEQUENCE[22],
		"022_billing_func_owner_form2_rates_seq.sql",
	);

	const sql = fs.readFileSync(MIGRATION_020_PATH, "utf8");
	assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.app_rate_configurations/i);
	assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.app_rate_config_history/i);
	assert.match(sql, /CREATE OR REPLACE FUNCTION public\.fn_save_app_rate_config/i);
	assert.match(sql, /CREATE OR REPLACE FUNCTION (?:public\.)?fn_submit_month/i);
	assert.match(sql, /STALE_CONFIG_VERSION/);
	assert.match(sql, /RATES_WEIGHTS_UPDATED/);
	assert.match(sql, /REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public\.app_rate_configurations FROM app_user/i);
	assert.match(sql, /REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public\.app_rate_config_history FROM app_user/i);
	assert.match(sql, /GRANT SELECT ON public\.app_rate_configurations TO app_user/i);
	assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.fn_save_app_rate_config/i);

	// 8G-14 corrective checks:
	// 1. fn_submit_month uses record + IF FOUND so missing config rows do not NULL out defaults
	assert.match(sql, /INTO v_arc\s+FROM public\.app_rate_configurations[\s\S]*IF FOUND THEN/i);
	// 2. fn_save_app_rate_config validates active user and 6-slot Form 2 JSON array in SQL
	assert.match(sql, /INACTIVE_OR_MISSING_ACTOR/);
	assert.match(sql, /jsonb_typeof\(p_form2_rates\) IS DISTINCT FROM 'array'/i);
	assert.match(sql, /jsonb_array_length\(p_form2_rates\) <> 6/i);
	assert.match(sql, /Duplicate Form 2 slot/i);
	// 3. PUBLIC EXECUTE revocation appears outside the IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') block
	const revokePublicIdx = sql.search(/REVOKE EXECUTE ON FUNCTION public\.fn_save_app_rate_config\([^)]+\) FROM PUBLIC;/i);
	const appUserBlockIdx = sql.search(/IF EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = 'app_user'\)/i);
	assert.ok(revokePublicIdx > 0 && appUserBlockIdx > revokePublicIdx);
	// 4. Migration 021 grants billing_func_owner least-privilege SELECT + key-column UPDATE for FOR SHARE
	const sql021 = fs.readFileSync(MIGRATION_021_PATH, "utf8");
	assert.match(sql021, /GRANT SELECT, UPDATE \(schedule_id\) ON public\.schedule_active_governance TO billing_func_owner/i);
	assert.match(sql021, /GRANT SELECT, UPDATE \(id\) ON public\.form_1_norm_sets TO billing_func_owner/i);
	assert.match(sql021, /GRANT SELECT, UPDATE \(id\) ON public\.documentary_evidence TO billing_func_owner/i);
	assert.match(sql021, /GRANT SELECT, UPDATE \(id\) ON public\.form_2_rate_batches TO billing_func_owner/i);
	assert.doesNotMatch(sql021, /^\s*GRANT\b.*\bTO\s+app_user\b/im);

	// 5. Migration 022 grants billing_func_owner USAGE on form_2_rates_id_seq without granting to app_user
	const sql022 = fs.readFileSync(MIGRATION_022_PATH, "utf8");
	assert.match(sql022, /GRANT USAGE ON SEQUENCE public\.form_2_rates_id_seq TO billing_func_owner/i);
	assert.doesNotMatch(sql022, /^\s*GRANT\b.*\bTO\s+app_user\b/im);
});

test("Initial Form 1 weights and Form 2 rates match the exact specification", () => {
	assert.deepEqual(INITIAL_FORM1_DEFAULTS, {
		rice_mother: 0.11,
		rice_child: 0.05,
		rice_g2_mother: 0.075,
		rice_g2_child: 0.075,
		dal_group2_person: 0.03,
		oil_person_ml: 2,
		salt_person: 0.002,
	});
	assert.equal(INITIAL_FORM2_DEFAULTS.length, 6);
	assert.deepEqual(INITIAL_FORM2_DEFAULTS, [
		{ menu_group: "GROUP_1", category: "CHATU", mother_rate: 0.0, child_rate: 1.67 },
		{ menu_group: "GROUP_1", category: "EGG", mother_rate: 8.5, child_rate: 8.5 },
		{ menu_group: "GROUP_1", category: "POTATO", mother_rate: 0.84, child_rate: 0.0 },
		{ menu_group: "GROUP_2", category: "VEGETABLE", mother_rate: 0.23, child_rate: 0.41 },
		{ menu_group: "GROUP_2", category: "EGG", mother_rate: 8.5, child_rate: 4.25 },
		{ menu_group: "GROUP_2", category: "POTATO", mother_rate: 1.4, child_rate: 1.68 },
	]);
});

test("Validation rejects invalid weights, rates, slots, and stale/invalid versions", () => {
	// Valid baseline passes
	const valid = validateSaveRatesConfigInput({
		expected_version: 1,
		form1: cloneInitialForm1(),
		form2: cloneInitialForm2(),
	});
	assert.equal(valid.expected_version, 1);
	assert.equal(valid.form1.rice_mother, 0.11);
	assert.equal(valid.form2.length, 6);

	// Negative or excessive precision oil_person_ml rejected
	assert.throws(
		() => validateForm1Weights({ ...cloneInitialForm1(), oil_person_ml: 2.555 }),
		(err) => err.code === "INVALID_RATE_CONFIG",
	);
	assert.throws(
		() => validateForm1Weights({ ...cloneInitialForm1(), rice_mother: -0.01 }),
		(err) => err.code === "INVALID_RATE_CONFIG",
	);
	assert.throws(
		() => validateForm1Weights({ ...cloneInitialForm1(), salt_person: 0.0025 }),
		(err) => err.code === "INVALID_RATE_CONFIG",
	);

	// Form 2 missing slot or duplicate slot rejected
	assert.throws(
		() => validateForm2RatesConfig(cloneInitialForm2().slice(0, 5)),
		(err) => err.code === "INVALID_RATE_CONFIG",
	);
	const dupForm2 = cloneInitialForm2();
	dupForm2[5] = { ...dupForm2[0] };
	assert.throws(
		() => validateForm2RatesConfig(dupForm2),
		(err) => err.code === "INVALID_RATE_CONFIG",
	);

	// Invalid monetary precision rejected
	const badPrecision = cloneInitialForm2();
	badPrecision[1].mother_rate = 8.505;
	assert.throws(
		() => validateForm2RatesConfig(badPrecision),
		(err) => err.code === "INVALID_RATE_VALUE",
	);

	// Invalid expected_version rejected
	assert.throws(
		() =>
			validateSaveRatesConfigInput({
				expected_version: 0,
				form1: cloneInitialForm1(),
				form2: cloneInitialForm2(),
			}),
		(err) => err.code === "INVALID_RATE_CONFIG",
	);
});

test("Service getActiveRatesConfig, saveActiveRatesConfig, and getRatesConfigHistory work and enforce optimistic concurrency", async () => {
	const pool = makeFakePool();

	const initial = await getActiveRatesConfig(pool);
	assert.equal(initial.version, 1);
	assert.equal(initial.form1.rice_mother, 0.11);
	assert.equal(initial.form2.length, 6);

	const updatedForm1 = { ...cloneInitialForm1(), rice_mother: 0.125 };
	const updatedForm2 = cloneInitialForm2();
	updatedForm2[1].mother_rate = 9.0;

	const saved = await saveActiveRatesConfig({
		dbPool: pool,
		actorUserId: 101,
		input: {
			expected_version: 1,
			form1: updatedForm1,
			form2: updatedForm2,
		},
	});

	assert.equal(saved.version, 2);
	assert.equal(saved.form1.rice_mother, 0.125);
	assert.equal(saved.form2[1].mother_rate, 9.0);
	assert.equal(saved.updated_by_user_id, 101);

	const history = await getRatesConfigHistory(pool, 10);
	assert.equal(history.length, 2);
	assert.equal(history[0].version, 2);

	// Stale version fails with STALE_CONFIG_VERSION
	await assert.rejects(
		() =>
			saveActiveRatesConfig({
				dbPool: pool,
				actorUserId: 101,
				input: {
					expected_version: 1,
					form1: updatedForm1,
					form2: updatedForm2,
				},
			}),
		(err) => err.code === "STALE_CONFIG_VERSION",
	);
});

test("HTTP /api/rates-config enforces guest 401, inactive user 403, active user GET/PUT 200, invalid 400, and stale 409", async () => {
	let activeUser = { id: 101, email: "worker101@test.local", is_active: true };
	const pool = makeFakePool({ activeUser });

	const router = createRatesConfigRouter({
		pool,
		authenticateToken,
		requireActiveUser: (req, res, next) =>
			requireActiveUser(req, res, next, {
				// req.user check uses real db pool unless mocked; mount custom wrapper or override
			}),
	});

	// Build express app with real authenticateToken & pool-backed active check
	const testApp = express();
	testApp.use(express.json());
	testApp.use(
		"/api/rates-config",
		createRatesConfigRouter({
			pool,
			authenticateToken,
			requireActiveUser: async (req, res, next) => {
				const result = await pool.query("SELECT id, email, is_active FROM users WHERE id = $1", [req.user.userId]);
				if (result.rows.length === 0 || result.rows[0].is_active === false) {
					return res.status(403).json({
						status: "error",
						message: "Account is inactive or not found.",
					});
				}
				next();
			},
		}),
	);

	const server = await new Promise((resolve) => {
		const s = testApp.listen(0, () => resolve(s));
	});
	const baseUrl = `http://127.0.0.1:${server.address().port}`;
	const tokenActive = jwt.generateToken({ id: 101, email: "worker101@test.local", name: "Worker 101" });
	const tokenInactive = jwt.generateToken({ id: 999, email: "inactive@test.local", name: "Inactive" });

	try {
		// 1. Guest GET -> 401
		const guestGet = await fetch(`${baseUrl}/api/rates-config`);
		assert.equal(guestGet.status, 401);

		// 2. Guest PUT -> 401
		const guestPut = await fetch(`${baseUrl}/api/rates-config`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ expected_version: 1, form1: cloneInitialForm1(), form2: cloneInitialForm2() }),
		});
		assert.equal(guestPut.status, 401);

		// 3. Inactive / missing user -> 403
		const inactiveGet = await fetch(`${baseUrl}/api/rates-config`, {
			headers: { Authorization: `Bearer ${tokenInactive}` },
		});
		assert.equal(inactiveGet.status, 403);

		const inactivePut = await fetch(`${baseUrl}/api/rates-config`, {
			method: "PUT",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${tokenInactive}`,
			},
			body: JSON.stringify({ expected_version: 1, form1: cloneInitialForm1(), form2: cloneInitialForm2() }),
		});
		assert.equal(inactivePut.status, 403);

		// 4. Active user GET -> 200
		const okGet = await fetch(`${baseUrl}/api/rates-config`, {
			headers: { Authorization: `Bearer ${tokenActive}` },
		});
		assert.equal(okGet.status, 200);
		const getBody = await okGet.json();
		assert.equal(getBody.status, "ok");
		assert.equal(getBody.config.version, 1);
		assert.equal(getBody.config.form1.rice_mother, 0.11);
		assert.equal(getBody.config.form2.length, 6);

		// 5. Invalid payload -> 400
		const badPut = await fetch(`${baseUrl}/api/rates-config`, {
			method: "PUT",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${tokenActive}`,
			},
			body: JSON.stringify({
				expected_version: 1,
				form1: { ...cloneInitialForm1(), rice_mother: -1 },
				form2: cloneInitialForm2(),
			}),
		});
		assert.equal(badPut.status, 400);

		// 6. Active user PUT -> 200
		const nextForm1 = { ...cloneInitialForm1(), rice_mother: 0.12 };
		const nextForm2 = cloneInitialForm2();
		nextForm2[0].child_rate = 2.0;

		const okPut = await fetch(`${baseUrl}/api/rates-config`, {
			method: "PUT",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${tokenActive}`,
			},
			body: JSON.stringify({
				expected_version: 1,
				form1: nextForm1,
				form2: nextForm2,
			}),
		});
		assert.equal(okPut.status, 200);
		const putBody = await okPut.json();
		assert.equal(putBody.config.version, 2);
		assert.equal(putBody.config.form1.rice_mother, 0.12);
		assert.equal(putBody.config.form2[0].child_rate, 2.0);

		// 7. Stale expected_version -> 409
		const stalePut = await fetch(`${baseUrl}/api/rates-config`, {
			method: "PUT",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${tokenActive}`,
			},
			body: JSON.stringify({
				expected_version: 1,
				form1: nextForm1,
				form2: nextForm2,
			}),
		});
		assert.equal(stalePut.status, 409);
		const staleBody = await stalePut.json();
		assert.equal(staleBody.code, "STALE_CONFIG_VERSION");
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
	assert.ok(router);
});

test("Billing service loads active app_rate_configurations for draft/guest months while preserving immutable snapshots", async () => {
	const customArcForm1 = {
		rice_mother: 0.135,
		rice_child: 0.065,
		dal_group2_person: 0.04,
		oil_person_ml: 3,
		salt_person: 0.003,
	};
	const customArcForm2 = [
		{ menu_group: "GROUP_1", category: "CHATU", mother_rate: 0.0, child_rate: 2.1 },
		{ menu_group: "GROUP_1", category: "EGG", mother_rate: 9.5, child_rate: 9.5 },
		{ menu_group: "GROUP_1", category: "POTATO", mother_rate: 1.0, child_rate: 0.0 },
		{ menu_group: "GROUP_2", category: "VEGETABLE", mother_rate: 0.5, child_rate: 0.6 },
		{ menu_group: "GROUP_2", category: "EGG", mother_rate: 9.5, child_rate: 4.75 },
		{ menu_group: "GROUP_2", category: "POTATO", mother_rate: 1.8, child_rate: 2.0 },
	];

	const mockBillingClient = {
		async query(sql) {
			const text = String(sql);
			if (text.includes("FROM months m") || text.includes("FROM schedules s")) {
				return {
					rows: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
						month_id: 10,
						schedule_id: 1,
						calendar_source: "GOVT_WB_2026",
						calendar_revision: 1,
						formula_version: 1,
						schedule_code: "ICDS_WB_CENTRE_236_STD",
						schedule_name: "Standard",
						schedule_is_active: true,
						weekday,
						menu_group: weekday % 2 === 1 ? "GROUP_1" : "GROUP_2",
						dal_group2_person: 0.03,
						oil_person_ml: 2,
						salt_person: 0.002,
						rice_mother: 0.11,
						rice_child: 0.05,
						arc_rice_mother: customArcForm1.rice_mother,
						arc_rice_child: customArcForm1.rice_child,
						arc_dal_group2_person: customArcForm1.dal_group2_person,
						arc_oil_person_ml: customArcForm1.oil_person_ml,
						arc_salt_person: customArcForm1.salt_person,
						arc_form2_rates: customArcForm2,
						arc_version: 3,
						active_form1_norm_set_id: null,
						active_form2_batch_id: null,
						active_form1_norms_json: null,
					})),
				};
			}
			if (text.includes("FROM form_2_rates")) {
				return {
					rows: customArcForm2.map((r) => ({ ...r, rate_status: "CURRENT" })),
				};
			}
			throw new Error(`Unexpected SQL in mockBillingClient: ${text}`);
		},
	};

	const monthSchedule = await loadMonthSchedule(10, mockBillingClient);
	assert.equal(monthSchedule.form1Norms.rice_mother, 0.135);
	assert.equal(monthSchedule.form1Norms.rice_child, 0.065);
	assert.equal(monthSchedule.form1Norms.oil_person_ml, 3);
	assert.equal(monthSchedule.form1Norms.dal_group2_person, 0.04);
	assert.equal(monthSchedule.form1Norms.salt_person, 0.003);
	assert.equal(monthSchedule.rateConfigVersion, 3);

	const defaultSchedule = await loadDefaultSchedule(mockBillingClient);
	assert.equal(defaultSchedule.form1Norms.rice_mother, 0.135);
	assert.equal(defaultSchedule.form1Norms.rice_child, 0.065);

	// Historical submitted/locked snapshot remains immutable regardless of later config edits
	const historicalSnapshot = {
		snapshot_version: 3,
		schedule: {
			schedule_id: 1,
			schedule_code: "ICDS_WB_CENTRE_236_STD",
			weekday_map: {
				0: "GROUP_2",
				1: "GROUP_1",
				2: "GROUP_2",
				3: "GROUP_1",
				4: "GROUP_2",
				5: "GROUP_1",
				6: "GROUP_2",
			},
		},
		form_1_norms: {
			rice_mother: 0.11,
			rice_child: 0.05,
			dal_group2_person: 0.03,
			oil_person_ml: 2,
			salt_person: 0.002,
		},
		rates_by_status: {
			PREVIOUS: {
				g1_chatu_mother: 0,
				g1_chatu_child: 1.5,
				g1_egg_mother: 7.0,
				g1_egg_child: 7.0,
				g1_potato_mother: 0.8,
				g1_potato_child: 0,
				g2_vegetable_mother: 0.2,
				g2_vegetable_child: 0.4,
				g2_egg_mother: 7.0,
				g2_egg_child: 3.5,
				g2_potato_mother: 1.2,
				g2_potato_child: 1.4,
			},
		},
		governance_provenance: {
			active_form1_norm_set_id: null,
			active_form2_batch_id: null,
		},
	};

	const parsedHistorical = parseBillingSnapshot(historicalSnapshot, "PREVIOUS");
	assert.equal(parsedHistorical.scheduleConfig.form1Norms.rice_mother, 0.11);
	assert.equal(parsedHistorical.ratesMap.get("EGG_PREVIOUS_GROUP_1").mother_rate, 7.0);
});
