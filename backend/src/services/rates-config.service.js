"use strict";

const { normalizeMonetaryRate } = require("./rate-provisioning.service");

const DEFAULT_SCHEDULE_CODE = "ICDS_WB_CENTRE_236_STD";

const INITIAL_FORM1_DEFAULTS = Object.freeze({
	rice_mother: 0.11,
	rice_child: 0.05,
	rice_g2_mother: 0.075,
	rice_g2_child: 0.075,
	dal_group2_person: 0.03,
	oil_person_ml: 2,
	salt_person: 0.002,
});

/**
 * Centralized authorization policy for editing Rates & Weights (including Group 1 & Group 2 rice norms).
 * Currently permits any authenticated user with access to Rates & Weights.
 * Future authority-only restrictions can be enforced here without changing routes or UI.
 */
function canEditRatesAndWeights(user) {
	return Boolean(user);
}

const REQUIRED_FORM2_SLOTS = Object.freeze([
	{ menu_group: "GROUP_1", category: "CHATU" },
	{ menu_group: "GROUP_1", category: "EGG" },
	{ menu_group: "GROUP_1", category: "POTATO" },
	{ menu_group: "GROUP_2", category: "VEGETABLE" },
	{ menu_group: "GROUP_2", category: "EGG" },
	{ menu_group: "GROUP_2", category: "POTATO" },
]);

const INITIAL_FORM2_DEFAULTS = Object.freeze([
	{ menu_group: "GROUP_1", category: "CHATU", mother_rate: 0.0, child_rate: 1.67 },
	{ menu_group: "GROUP_1", category: "EGG", mother_rate: 8.5, child_rate: 8.5 },
	{ menu_group: "GROUP_1", category: "POTATO", mother_rate: 0.84, child_rate: 0.0 },
	{ menu_group: "GROUP_2", category: "VEGETABLE", mother_rate: 0.23, child_rate: 0.41 },
	{ menu_group: "GROUP_2", category: "EGG", mother_rate: 8.5, child_rate: 4.25 },
	{ menu_group: "GROUP_2", category: "POTATO", mother_rate: 1.4, child_rate: 1.68 },
]);

const REQUIRED_SLOT_KEYS = new Set(
	REQUIRED_FORM2_SLOTS.map((s) => `${s.menu_group}|${s.category}`),
);

function makeError(code, message) {
	const err = new Error(`${code}: ${message}`);
	err.code = code;
	return err;
}

function normalizeBoundedWeight(raw, fieldName, maxDecimals, maxValue) {
	if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean") {
		throw makeError("INVALID_RATE_CONFIG", `Field '${fieldName}' must be a non-negative finite number.`);
	}
	const num = Number(raw);
	if (!Number.isFinite(num) || num < 0 || num > maxValue) {
		throw makeError("INVALID_RATE_CONFIG", `Field '${fieldName}' is out of allowed range [0, ${maxValue}].`);
	}
	const factor = 10 ** maxDecimals;
	const scaled = num * factor;
	if (Math.abs(Math.round(scaled) - scaled) > 1e-9) {
		throw makeError("INVALID_RATE_CONFIG", `Field '${fieldName}' cannot exceed ${maxDecimals} decimal places.`);
	}
	return Number((Math.round(scaled) / factor).toFixed(maxDecimals));
}

function validateForm1Weights(raw) {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw makeError("INVALID_RATE_CONFIG", "Form 1 weights must be an object.");
	}
	return {
		rice_mother: normalizeBoundedWeight(raw.rice_mother, "form1.rice_mother", 3, 9999999.999),
		rice_child: normalizeBoundedWeight(raw.rice_child, "form1.rice_child", 3, 9999999.999),
		rice_g2_mother: normalizeBoundedWeight(
			raw.rice_g2_mother !== undefined ? raw.rice_g2_mother : INITIAL_FORM1_DEFAULTS.rice_g2_mother,
			"form1.rice_g2_mother",
			3,
			9999999.999,
		),
		rice_g2_child: normalizeBoundedWeight(
			raw.rice_g2_child !== undefined ? raw.rice_g2_child : INITIAL_FORM1_DEFAULTS.rice_g2_child,
			"form1.rice_g2_child",
			3,
			9999999.999,
		),
		dal_group2_person: normalizeBoundedWeight(raw.dal_group2_person, "form1.dal_group2_person", 3, 9999999.999),
		oil_person_ml: normalizeBoundedWeight(raw.oil_person_ml, "form1.oil_person_ml", 2, 99999999.99),
		salt_person: normalizeBoundedWeight(raw.salt_person, "form1.salt_person", 3, 9999999.999),
	};
}

function validateForm2RatesConfig(rawRates) {
	if (!Array.isArray(rawRates) || rawRates.length !== REQUIRED_FORM2_SLOTS.length) {
		throw makeError(
			"INVALID_RATE_CONFIG",
			`Form 2 configuration requires exactly ${REQUIRED_FORM2_SLOTS.length} ingredient rows.`,
		);
	}
	const seen = new Set();
	const normalized = [];
	for (let i = 0; i < rawRates.length; i += 1) {
		const row = rawRates[i];
		if (!row || typeof row !== "object") {
			throw makeError("INVALID_RATE_CONFIG", `Form 2 row ${i} must be an object.`);
		}
		const menuGroup = String(row.menu_group || "").trim().toUpperCase();
		const category = String(row.category || "").trim().toUpperCase();
		const key = `${menuGroup}|${category}`;
		if (!REQUIRED_SLOT_KEYS.has(key)) {
			throw makeError("INVALID_RATE_CONFIG", `Unsupported Form 2 slot '${key}'.`);
		}
		if (seen.has(key)) {
			throw makeError("INVALID_RATE_CONFIG", `Duplicate Form 2 slot '${key}'.`);
		}
		seen.add(key);

		const motherRate = normalizeMonetaryRate(row.mother_rate, `form2.${key}.mother_rate`);
		const childRate = normalizeMonetaryRate(row.child_rate, `form2.${key}.child_rate`);
		normalized.push({
			menu_group: menuGroup,
			category,
			mother_rate: motherRate,
			child_rate: childRate,
		});
	}
	return normalized.sort((a, b) =>
		`${a.menu_group}|${a.category}`.localeCompare(`${b.menu_group}|${b.category}`),
	);
}

function validateSaveRatesConfigInput(input) {
	if (!input || typeof input !== "object" || Array.isArray(input)) {
		throw makeError("INVALID_RATE_CONFIG", "Configuration payload must be an object.");
	}
	const expectedVersion = Number(input.expected_version);
	if (!Number.isInteger(expectedVersion) || expectedVersion <= 0) {
		throw makeError("INVALID_RATE_CONFIG", "expected_version must be a positive integer.");
	}
	return {
		expected_version: expectedVersion,
		form1: validateForm1Weights(input.form1),
		form2: validateForm2RatesConfig(input.form2),
	};
}

function formatConfigRow(row) {
	const form1 = validateForm1Weights({
		rice_mother: row.rice_mother,
		rice_child: row.rice_child,
		rice_g2_mother: row.rice_g2_mother !== undefined && row.rice_g2_mother !== null ? row.rice_g2_mother : INITIAL_FORM1_DEFAULTS.rice_g2_mother,
		rice_g2_child: row.rice_g2_child !== undefined && row.rice_g2_child !== null ? row.rice_g2_child : INITIAL_FORM1_DEFAULTS.rice_g2_child,
		dal_group2_person: row.dal_group2_person,
		oil_person_ml: row.oil_person_ml,
		salt_person: row.salt_person,
	});
	const form2 = validateForm2RatesConfig(row.form2_rates);
	return {
		schedule_id: Number(row.schedule_id),
		schedule_code: row.schedule_code || DEFAULT_SCHEDULE_CODE,
		version: Number(row.version),
		form1,
		form2,
		updated_by_user_id: row.updated_by_user_id ?? null,
		updated_by_name: row.updated_by_name || null,
		updated_at: row.updated_at || null,
	};
}

async function getActiveRatesConfig(dbClient) {
	const res = await dbClient.query(
		`SELECT
			arc.schedule_id,
			s.code AS schedule_code,
			arc.version,
			arc.rice_mother,
			arc.rice_child,
			arc.rice_g2_mother,
			arc.rice_g2_child,
			arc.dal_group2_person,
			arc.oil_person_ml,
			arc.salt_person,
			arc.form2_rates,
			arc.updated_by_user_id,
			u.name AS updated_by_name,
			arc.updated_at
		 FROM public.app_rate_configurations arc
		 JOIN public.schedules s ON s.id = arc.schedule_id
		 LEFT JOIN public.users u ON u.id = arc.updated_by_user_id
		 WHERE s.code = $1`,
		[DEFAULT_SCHEDULE_CODE],
	);
	if (res.rows.length === 0) {
		throw makeError("CONFIG_NOT_FOUND", `Active rate configuration not found for ${DEFAULT_SCHEDULE_CODE}.`);
	}
	return formatConfigRow(res.rows[0]);
}

async function getRatesConfigHistory(dbClient, limit = 20) {
	const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
	const res = await dbClient.query(
		`SELECT
			h.id,
			h.schedule_id,
			h.version,
			h.actor_user_id,
			u.name AS actor_name,
			h.previous_config,
			h.new_config,
			h.created_at
		 FROM public.app_rate_config_history h
		 JOIN public.schedules s ON s.id = h.schedule_id
		 LEFT JOIN public.users u ON u.id = h.actor_user_id
		 WHERE s.code = $1
		 ORDER BY h.version DESC, h.id DESC
		 LIMIT $2`,
		[DEFAULT_SCHEDULE_CODE, safeLimit],
	);
	return res.rows;
}

async function saveActiveRatesConfig({ dbPool, actorUserId, input }) {
	const validated = validateSaveRatesConfigInput(input);
	const numericActorId = Number(actorUserId);
	if (!Number.isInteger(numericActorId) || numericActorId <= 0) {
		throw makeError("INVALID_ACTOR", "Authenticated active user ID is required.");
	}

	const client = typeof dbPool.connect === "function" ? await dbPool.connect() : dbPool;
	const shouldRelease = typeof dbPool.connect === "function" && typeof client.release === "function";
	let inTransaction = false;

	try {
		await client.query("BEGIN");
		inTransaction = true;

		const schedRes = await client.query(
			"SELECT id FROM public.schedules WHERE code = $1",
			[DEFAULT_SCHEDULE_CODE],
		);
		if (schedRes.rows.length === 0) {
			throw makeError("SCHEDULE_NOT_FOUND", `Canonical schedule ${DEFAULT_SCHEDULE_CODE} not found.`);
		}
		const scheduleId = Number(schedRes.rows[0].id);

		await client.query(
			`SELECT new_version, updated_at
			 FROM public.fn_save_app_rate_config($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
			[
				scheduleId,
				validated.expected_version,
				numericActorId,
				validated.form1.rice_mother,
				validated.form1.rice_child,
				validated.form1.rice_g2_mother,
				validated.form1.rice_g2_child,
				validated.form1.dal_group2_person,
				validated.form1.oil_person_ml,
				validated.form1.salt_person,
				JSON.stringify(validated.form2),
			],
		);

		await client.query("COMMIT");
		inTransaction = false;

		return await getActiveRatesConfig(client);
	} catch (err) {
		if (inTransaction) {
			await client.query("ROLLBACK").catch(() => {});
		}
		if (err && (err.code === "40001" || /STALE_CONFIG_VERSION/i.test(err.message || ""))) {
			throw makeError(
				"STALE_CONFIG_VERSION",
				"Configuration was updated by another user. Reload the latest values and try again.",
			);
		}
		throw err;
	} finally {
		if (shouldRelease) {
			client.release();
		}
	}
}

module.exports = {
	DEFAULT_SCHEDULE_CODE,
	INITIAL_FORM1_DEFAULTS,
	REQUIRED_FORM2_SLOTS,
	INITIAL_FORM2_DEFAULTS,
	validateForm1Weights,
	validateForm2RatesConfig,
	validateSaveRatesConfigInput,
	getActiveRatesConfig,
	getRatesConfigHistory,
	saveActiveRatesConfig,
};
