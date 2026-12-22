function getDefaultPool() {
	return require("../../db");
}

const DEFAULT_SCHEDULE_CODE = "ICDS_WB_CENTRE_236_STD";
const VALID_FORM2_MENU_GROUPS = new Set(["GROUP_1", "GROUP_2"]);
const VALID_SCHEDULE_DAY_GROUPS = new Set(["GROUP_1", "GROUP_2", "SUNDAY"]);
const DEFAULT_FORM1_NORMS = Object.freeze({
	rice_mother: 0.11,
	rice_child: 0.05,
	rice_g2_mother: 0.075,
	rice_g2_child: 0.075,
	dal_group2_person: 0.03,
	oil_person_ml: 2,
	salt_person: 0.002,
});

const SNAPSHOT_RATE_KEY_SPECS = Object.freeze([
	{ category: "CHATU", menuGroup: "GROUP_1", motherKey: "g1_chatu_mother", childKey: "g1_chatu_child" },
	{ category: "EGG", menuGroup: "GROUP_1", motherKey: "g1_egg_mother", childKey: "g1_egg_child" },
	{ category: "POTATO", menuGroup: "GROUP_1", motherKey: "g1_potato_mother", childKey: "g1_potato_child" },
	{ category: "VEGETABLE", menuGroup: "GROUP_2", motherKey: "g2_vegetable_mother", childKey: "g2_vegetable_child" },
	{ category: "EGG", menuGroup: "GROUP_2", motherKey: "g2_egg_mother", childKey: "g2_egg_child" },
	{ category: "POTATO", menuGroup: "GROUP_2", motherKey: "g2_potato_mother", childKey: "g2_potato_child" },
]);

function getForm1Norms(scheduleConfig = null) {
	const norms = scheduleConfig && scheduleConfig.form1Norms;
	if (!norms) {
		return DEFAULT_FORM1_NORMS;
	}
	return norms;
}

function parseBillingSnapshot(rawSnapshot, rateStatus = "CURRENT", monthMeta = null) {
	if (!rawSnapshot || typeof rawSnapshot !== "object" || Array.isArray(rawSnapshot)) {
		throw new Error("INVALID_RATE_SNAPSHOT: Snapshot must be a JSON object");
	}
	if (rawSnapshot.snapshot_version !== 2 && rawSnapshot.snapshot_version !== 3) {
		throw new Error(
			`UNSUPPORTED_SNAPSHOT_VERSION: Expected snapshot_version 2 or 3, got ${rawSnapshot.snapshot_version}`,
		);
	}
	if (!["CURRENT", "PREVIOUS"].includes(rateStatus)) {
		throw new Error(`INVALID_RATE_STATUS: Expected CURRENT or PREVIOUS, got ${rateStatus}`);
	}

	let governanceProvenance = null;
	if (rawSnapshot.snapshot_version === 3) {
		const gp = rawSnapshot.governance_provenance;
		if (!gp || typeof gp !== "object" || Array.isArray(gp)) {
			throw new Error("INVALID_RATE_SNAPSHOT: Snapshot v3 is missing governance_provenance");
		}
		governanceProvenance = Object.freeze({
			active_form1_norm_set_id: gp.active_form1_norm_set_id ?? null,
			form1_evidence_id: gp.form1_evidence_id ?? null,
			form1_effective_date: gp.form1_effective_date ?? null,
			active_form2_batch_id: gp.active_form2_batch_id ?? null,
			form2_evidence_id: gp.form2_evidence_id ?? null,
			form2_effective_date: gp.form2_effective_date ?? null,
			form2_provenance_classification: gp.form2_provenance_classification ?? null,
		});
	}

	const sched = rawSnapshot.schedule;
	if (!sched || typeof sched !== "object" || !sched.schedule_code) {
		throw new Error("INVALID_RATE_SNAPSHOT: Snapshot is missing schedule metadata");
	}
	const scheduleId = requireScheduleId(sched.schedule_id, "parseBillingSnapshot");

	const weekdayRows = [];
	const rawWeekdayMap = sched.weekday_map;
	if (!rawWeekdayMap || typeof rawWeekdayMap !== "object") {
		throw new Error("INVALID_RATE_SNAPSHOT: Snapshot is missing schedule.weekday_map");
	}
	for (const [dayKey, menuGroup] of Object.entries(rawWeekdayMap)) {
		weekdayRows.push({ weekday: Number(dayKey), menu_group: menuGroup });
	}
	const weekdayMap = buildValidatedWeekdayMap(weekdayRows, scheduleId);

	const ratesByStatus = rawSnapshot.rates_by_status;
	const statusRates = ratesByStatus && ratesByStatus[rateStatus];
	if (!statusRates || typeof statusRates !== "object") {
		throw new Error(`INVALID_RATE_SNAPSHOT: Snapshot is missing rates_by_status.${rateStatus}`);
	}

	const ratesMap = new Map();
	for (const spec of SNAPSHOT_RATE_KEY_SPECS) {
		const motherRaw = statusRates[spec.motherKey];
		const childRaw = statusRates[spec.childKey];
		const motherNum = Number(motherRaw);
		const childNum = Number(childRaw);
		if (
			motherRaw === undefined ||
			motherRaw === null ||
			childRaw === undefined ||
			childRaw === null ||
			!Number.isFinite(motherNum) ||
			!Number.isFinite(childNum) ||
			motherNum < 0 ||
			childNum < 0
		) {
			throw new Error(
				`INVALID_RATE_SNAPSHOT: Invalid or missing rate for ${spec.motherKey}/${spec.childKey} in ${rateStatus}`,
			);
		}
		ratesMap.set(`${spec.category}_${rateStatus}_${spec.menuGroup}`, {
			category: spec.category,
			rate_status: rateStatus,
			menu_group: spec.menuGroup,
			schedule_id: scheduleId,
			mother_rate: motherNum,
			child_rate: childNum,
		});
	}

	const rawNorms = rawSnapshot.form_1_norms;
	let form1Norms = DEFAULT_FORM1_NORMS;
	if (rawNorms !== undefined) {
		if (!rawNorms || typeof rawNorms !== "object") {
			throw new Error("INVALID_RATE_SNAPSHOT: Invalid form_1_norms object");
		}
		const parsedNorms = {
			rice_mother: Number(rawNorms.rice_mother),
			rice_child: Number(rawNorms.rice_child),
			rice_g2_mother:
				rawNorms.rice_g2_mother !== undefined && rawNorms.rice_g2_mother !== null
					? Number(rawNorms.rice_g2_mother)
					: DEFAULT_FORM1_NORMS.rice_g2_mother,
			rice_g2_child:
				rawNorms.rice_g2_child !== undefined && rawNorms.rice_g2_child !== null
					? Number(rawNorms.rice_g2_child)
					: DEFAULT_FORM1_NORMS.rice_g2_child,
			dal_group2_person: Number(rawNorms.dal_group2_person),
			oil_person_ml: Number(rawNorms.oil_person_ml),
			salt_person: Number(rawNorms.salt_person),
		};
		for (const [k, v] of Object.entries(parsedNorms)) {
			if (!Number.isFinite(v) || v < 0) {
				throw new Error(`INVALID_RATE_SNAPSHOT: Invalid form_1_norms.${k}`);
			}
		}
		form1Norms = Object.freeze(parsedNorms);
	}

	return {
		snapshotVersion: rawSnapshot.snapshot_version,
		capturedAt: rawSnapshot.captured_at || null,
		governanceProvenance,
		ratesMap,
		scheduleConfig: {
			scheduleId,
			scheduleCode: String(sched.schedule_code),
			scheduleName: sched.schedule_name || String(sched.schedule_code),
			calendarSource: monthMeta?.calendarSource ?? null,
			calendarRevision: monthMeta?.calendarRevision ?? null,
			formulaVersion: monthMeta?.formulaVersion ?? null,
			weekdayMap,
			form1Norms,
			governanceProvenance,
		},
	};
}

function requireScheduleId(scheduleId, context = "Form 2 rate lookup") {
	if (scheduleId === null || scheduleId === undefined || scheduleId === "") {
		throw new Error(`MISSING_SCHEDULE_ID: ${context} requires a valid scheduleId`);
	}
	const numericScheduleId = Number(scheduleId);
	if (!Number.isInteger(numericScheduleId) || numericScheduleId <= 0) {
		throw new Error(
			`INVALID_SCHEDULE_ID: ${context} expected positive integer scheduleId, got ${scheduleId}`,
		);
	}
	return numericScheduleId;
}

function validateMenuGroup(menuGroup, context = "Form 2 rate lookup") {
	if (!VALID_FORM2_MENU_GROUPS.has(menuGroup)) {
		throw new Error(
			`INVALID_MENU_GROUP: ${context} expected GROUP_1 or GROUP_2, got ${menuGroup}`,
		);
	}
	return menuGroup;
}

function buildValidatedWeekdayMap(rows, scheduleId) {
	const weekdayMap = new Map();
	for (const row of rows) {
		if (row.weekday !== null && row.weekday !== undefined) {
			const dayNum = Number(row.weekday);
			if (!Number.isInteger(dayNum) || dayNum < 0 || dayNum > 6) {
				throw new Error(
					`INVALID_SCHEDULE_DAY: Schedule ${scheduleId} has invalid weekday ${row.weekday}`,
				);
			}
			if (!VALID_SCHEDULE_DAY_GROUPS.has(row.menu_group)) {
				throw new Error(
					`INVALID_SCHEDULE_MENU_GROUP: Schedule ${scheduleId} day ${dayNum} has invalid menu_group ${row.menu_group}`,
				);
			}
			if (weekdayMap.has(dayNum)) {
				throw new Error(
					`DUPLICATE_SCHEDULE_DAY: Schedule ${scheduleId} defines duplicate weekday ${dayNum}`,
				);
			}
			weekdayMap.set(dayNum, row.menu_group);
		}
	}

	if (weekdayMap.size !== 7) {
		throw new Error(
			`INCOMPLETE_SCHEDULE_DAYS: Schedule ${scheduleId} does not configure all 7 days (found ${weekdayMap.size})`,
		);
	}

	return weekdayMap;
}

async function getAllForm2Rates(scheduleId, dbClient = getDefaultPool()) {
	const numericScheduleId = requireScheduleId(scheduleId, "getAllForm2Rates");

	let result;
	let hasMenuGroup = true;
	try {
		result = await dbClient.query(
			`SELECT
	            r.category,
	            r.rate_status,
	            r.menu_group,
	            r.schedule_id,
	            r.mother_rate,
	            r.child_rate
	         FROM form_2_rates r
	         WHERE r.schedule_id = $1`,
			[numericScheduleId],
		);
	} catch (err) {
		if (err?.code !== '42703') throw err;
		hasMenuGroup = false;
		result = await dbClient.query(
			`SELECT
	            r.category,
	            r.rate_status,
	            r.mother_rate,
	            r.child_rate
	         FROM form_2_rates r`,
		);
	}

	const ratesMap = new Map();
	for (const row of result.rows) {
		if (hasMenuGroup) {
			validateMenuGroup(row.menu_group, "getAllForm2Rates");
			const key = `${row.category}_${row.rate_status}_${row.menu_group}`;
			ratesMap.set(key, row);
		} else {
			for (const mg of ["GROUP_1", "GROUP_2"]) {
				const key = `${row.category}_${row.rate_status}_${mg}`;
				ratesMap.set(key, { ...row, menu_group: mg });
			}
		}
	}

	return ratesMap;
}

function getForm2RateFromMap(ratesMap, category, rateStatus, menuGroup) {
	const validMenuGroup = validateMenuGroup(menuGroup, "getForm2RateFromMap");
	const key = `${category}_${rateStatus}_${validMenuGroup}`;
	const rate = ratesMap.get(key);
	if (!rate) {
		throw new Error(
			`Form 2 rate not found for ${category}, ${rateStatus}, ${validMenuGroup}`,
		);
	}
	return rate;
}

async function getForm2Rate(
	category,
	rateStatus,
	menuGroup,
	scheduleId,
	dbClient = getDefaultPool(),
) {
	const numericScheduleId = requireScheduleId(scheduleId, "getForm2Rate");
	const validMenuGroup = validateMenuGroup(menuGroup, "getForm2Rate");

	const result = await dbClient.query(
		`SELECT
            category,
            rate_status,
            menu_group,
            schedule_id,
            mother_rate,
            child_rate
         FROM form_2_rates
         WHERE category = $1
           AND rate_status = $2
           AND menu_group = $3
           AND schedule_id = $4`,
		[category, rateStatus, validMenuGroup, numericScheduleId],
	);

	if (result.rows.length === 0) {
		throw new Error(
			`Form 2 rate not found for ${category}, ${rateStatus}, ${validMenuGroup}, schedule ${numericScheduleId}`,
		);
	}

	return result.rows[0];
}

function roundToTwo(value) {
	return Math.round((value + Number.EPSILON) * 100) / 100;
}

function calculateTotalPeople(record) {
	return (
		record.pregnant_mothers +
		record.lactating_mothers +
		record.boys_6m_3y +
		record.girls_6m_3y +
		record.boys_3y_6y +
		record.girls_3y_6y
	);
}

function calculateHeadcountGroups(record) {
	const mothers = record.pregnant_mothers + record.lactating_mothers;

	const children =
		record.boys_6m_3y +
		record.girls_6m_3y +
		record.boys_3y_6y +
		record.girls_3y_6y;

	return {
		mothers,
		children,
		total: mothers + children,
	};
}

function calculateRiceUsage(record, scheduleConfig = null) {
	if (record.status !== "WORKING") {
		return 0;
	}

	const { mothers, children } = calculateHeadcountGroups(record);
	const norms = getForm1Norms(scheduleConfig);
	const group = scheduleConfig && scheduleConfig.weekdayMap
		? resolveScheduleGroup(record, scheduleConfig)
		: getScheduleGroup(record.date, record.status);

	if (group === "GROUP_2") {
		const g2Mother =
			norms.rice_g2_mother !== undefined && norms.rice_g2_mother !== null
				? Number(norms.rice_g2_mother)
				: DEFAULT_FORM1_NORMS.rice_g2_mother;
		const g2Child =
			norms.rice_g2_child !== undefined && norms.rice_g2_child !== null
				? Number(norms.rice_g2_child)
				: DEFAULT_FORM1_NORMS.rice_g2_child;
		return mothers * g2Mother + children * g2Child;
	}

	return mothers * norms.rice_mother + children * norms.rice_child;
}

function getWeekday(date) {
	return new Date(`${date}T00:00:00`).getDay();
}

function isGroup2Day(date, status) {
	if (status !== "WORKING") {
		return false;
	}

	const weekday = getWeekday(date);

	// Tuesday, Thursday, Saturday
	if ([2, 4, 6].includes(weekday)) {
		return true;
	}

	// A Sunday manually marked as WORKING follows Group 2
	if (weekday === 0) {
		return true;
	}

	return false;
}

function getScheduleGroup(date, status) {
	if (status !== "WORKING") {
		return null;
	}

	const weekday = getWeekday(date);

	if ([1, 3, 5].includes(weekday)) {
		return "GROUP_1";
	}

	if ([0, 2, 4, 6].includes(weekday)) {
		return "GROUP_2";
	}

	return null;
}

function extractActiveGovernanceConfig(firstRow, scheduleId) {
	let form1Norms = DEFAULT_FORM1_NORMS;
	const activeForm1NormSetId = firstRow.active_form1_norm_set_id ?? null;

	if (firstRow.arc_rice_mother !== undefined && firstRow.arc_rice_mother !== null) {
		const parsedArc = {
			rice_mother: Number(firstRow.arc_rice_mother),
			rice_child: Number(firstRow.arc_rice_child),
			rice_g2_mother:
				firstRow.arc_rice_g2_mother !== undefined && firstRow.arc_rice_g2_mother !== null
					? Number(firstRow.arc_rice_g2_mother)
					: DEFAULT_FORM1_NORMS.rice_g2_mother,
			rice_g2_child:
				firstRow.arc_rice_g2_child !== undefined && firstRow.arc_rice_g2_child !== null
					? Number(firstRow.arc_rice_g2_child)
					: DEFAULT_FORM1_NORMS.rice_g2_child,
			dal_group2_person: Number(firstRow.arc_dal_group2_person),
			oil_person_ml: Number(firstRow.arc_oil_person_ml),
			salt_person: Number(firstRow.arc_salt_person),
		};
		for (const [k, v] of Object.entries(parsedArc)) {
			if (!Number.isFinite(v) || v < 0) {
				throw new Error(
					`INVALID_ACTIVE_FORM1_NORMS: Active app_rate_configurations has invalid ${k} for schedule ${scheduleId}`,
				);
			}
		}
		form1Norms = Object.freeze(parsedArc);
	} else if (activeForm1NormSetId !== null) {
		if (firstRow.f1_rice_mother === undefined || firstRow.f1_rice_mother === null) {
			throw new Error(
				`ACTIVE_FORM1_NORM_SET_MISSING: Active norm set ${activeForm1NormSetId} missing for schedule ${scheduleId}`,
			);
		}
		const parsed = {
			rice_mother: Number(firstRow.f1_rice_mother),
			rice_child: Number(firstRow.f1_rice_child),
			dal_group2_person: Number(firstRow.f1_dal_group2_person),
			oil_person_ml: Number(firstRow.f1_oil_person_ml),
			salt_person: Number(firstRow.f1_salt_person),
		};
		for (const [k, v] of Object.entries(parsed)) {
			if (!Number.isFinite(v) || v < 0) {
				throw new Error(
					`INVALID_ACTIVE_FORM1_NORMS: Active norm set ${activeForm1NormSetId} has invalid ${k}`,
				);
			}
		}
		form1Norms = Object.freeze(parsed);
	}

	const activeForm2BatchId = firstRow.active_form2_batch_id ?? null;
	if (activeForm2BatchId !== null && (firstRow.f2_batch_id === undefined || firstRow.f2_batch_id === null)) {
		throw new Error(
			`ACTIVE_FORM2_BATCH_MISSING: Active Form 2 batch ${activeForm2BatchId} missing for schedule ${scheduleId}`,
		);
	}

	return {
		form1Norms,
		activeForm1NormSetId,
		activeForm2BatchId,
		rateConfigVersion: firstRow.arc_version ?? null,
	};
}

/**
 * Loads authoritative schedule configuration, calendar metadata, and formula version for a month.
 *
 * @param {number|string} monthId - The ID of the month.
 * @param {import('pg').Pool|import('pg').PoolClient} [dbClient=pool] - PostgreSQL pool or client.
 * @returns {Promise<object>} Schedule metadata and weekday mapping.
 */
async function loadMonthSchedule(monthId, dbClient = getDefaultPool()) {
	const numericMonthId = Number(monthId);
	if (!Number.isInteger(numericMonthId) || numericMonthId <= 0) {
		throw new Error(`INVALID_MONTH_ID: Expected positive integer, got ${monthId}`);
	}

	let result;
	try {
		result = await dbClient.query(
			`SELECT 
				m.id AS month_id,
				m.schedule_id,
				m.calendar_source,
				m.calendar_revision,
				m.formula_version,
				s.code AS schedule_code,
				s.name AS schedule_name,
				s.is_active AS schedule_is_active,
				sd.weekday,
				sd.menu_group,
				sag.active_form1_norm_set_id,
				sag.active_form2_batch_id,
				f1ns.rice_mother AS f1_rice_mother,
				f1ns.rice_child AS f1_rice_child,
				f1ns.dal_group2_person AS f1_dal_group2_person,
				f1ns.oil_person_ml AS f1_oil_person_ml,
				f1ns.salt_person AS f1_salt_person,
				f2b.id AS f2_batch_id,
				arc.version AS arc_version,
				arc.rice_mother AS arc_rice_mother,
				arc.rice_child AS arc_rice_child,
				arc.rice_g2_mother AS arc_rice_g2_mother,
				arc.rice_g2_child AS arc_rice_g2_child,
				arc.dal_group2_person AS arc_dal_group2_person,
				arc.oil_person_ml AS arc_oil_person_ml,
				arc.salt_person AS arc_salt_person
			 FROM months m
			 LEFT JOIN schedules s ON m.schedule_id = s.id
			 LEFT JOIN schedule_days sd ON s.id = sd.schedule_id
			 LEFT JOIN schedule_active_governance sag ON sag.schedule_id = s.id
			 LEFT JOIN form_1_norm_sets f1ns ON f1ns.id = sag.active_form1_norm_set_id AND f1ns.schedule_id = s.id
			 LEFT JOIN form_2_rate_batches f2b ON f2b.id = sag.active_form2_batch_id AND f2b.schedule_id = s.id
			 LEFT JOIN app_rate_configurations arc ON arc.schedule_id = s.id
			 WHERE m.id = $1`,
			[numericMonthId],
		);
	} catch (err) {
		if (err?.code !== '42P01') throw err;
		result = await dbClient.query(
			`SELECT 
				m.id AS month_id,
				m.schedule_id,
				m.calendar_source,
				m.calendar_revision,
				m.formula_version,
				s.code AS schedule_code,
				s.name AS schedule_name,
				s.is_active AS schedule_is_active,
				sd.weekday,
				sd.menu_group,
				NULL::integer AS active_form1_norm_set_id,
				NULL::integer AS active_form2_batch_id,
				NULL::numeric AS f1_rice_mother,
				NULL::numeric AS f1_rice_child,
				NULL::numeric AS f1_dal_group2_person,
				NULL::numeric AS f1_oil_person_ml,
				NULL::numeric AS f1_salt_person,
				NULL::integer AS f2_batch_id,
				NULL::integer AS arc_version,
				NULL::numeric AS arc_rice_mother,
				NULL::numeric AS arc_rice_child,
				NULL::numeric AS arc_rice_g2_mother,
				NULL::numeric AS arc_rice_g2_child,
				NULL::numeric AS arc_dal_group2_person,
				NULL::numeric AS arc_oil_person_ml,
				NULL::numeric AS arc_salt_person
			 FROM months m
			 LEFT JOIN schedules s ON m.schedule_id = s.id
			 LEFT JOIN schedule_days sd ON s.id = sd.schedule_id
			 WHERE m.id = $1`,
			[numericMonthId],
		);
	}

	if (result.rows.length === 0) {
		throw new Error(`MONTH_NOT_FOUND: Month ${numericMonthId} does not exist`);
	}

	const first = result.rows[0];
	if (!first.schedule_id || !first.schedule_code) {
		throw new Error(`MISSING_SCHEDULE_DEPENDENCY: Month ${numericMonthId} has no valid schedule_id assigned`);
	}

	const weekdayMap = buildValidatedWeekdayMap(result.rows, first.schedule_id);
	const govConfig = extractActiveGovernanceConfig(first, first.schedule_id);

	return {
		monthId: first.month_id,
		scheduleId: first.schedule_id,
		scheduleCode: first.schedule_code,
		scheduleName: first.schedule_name,
		calendarSource: first.calendar_source,
		calendarRevision: first.calendar_revision,
		formulaVersion: first.formula_version,
		weekdayMap,
		...govConfig,
	};
}

/**
 * Resolves the canonical active weekly schedule from PostgreSQL for guest/stateless billing.
 * Looks up purely by canonical code ('ICDS_WB_CENTRE_236_STD'), failing closed if missing,
 * inactive, or incomplete.
 */
async function loadDefaultSchedule(dbClient = getDefaultPool()) {
	let result;
	try {
		result = await dbClient.query(
			`SELECT
				s.id AS schedule_id,
				s.code AS schedule_code,
				s.name AS schedule_name,
				s.is_active AS schedule_is_active,
				sd.weekday,
				sd.menu_group,
				sag.active_form1_norm_set_id,
				sag.active_form2_batch_id,
				f1ns.rice_mother AS f1_rice_mother,
				f1ns.rice_child AS f1_rice_child,
				f1ns.dal_group2_person AS f1_dal_group2_person,
				f1ns.oil_person_ml AS f1_oil_person_ml,
				f1ns.salt_person AS f1_salt_person,
				f2b.id AS f2_batch_id,
				arc.version AS arc_version,
				arc.rice_mother AS arc_rice_mother,
				arc.rice_child AS arc_rice_child,
				arc.rice_g2_mother AS arc_rice_g2_mother,
				arc.rice_g2_child AS arc_rice_g2_child,
				arc.dal_group2_person AS arc_dal_group2_person,
				arc.oil_person_ml AS arc_oil_person_ml,
				arc.salt_person AS arc_salt_person
			 FROM schedules s
			 LEFT JOIN schedule_days sd ON s.id = sd.schedule_id
			 LEFT JOIN schedule_active_governance sag ON sag.schedule_id = s.id
			 LEFT JOIN form_1_norm_sets f1ns ON f1ns.id = sag.active_form1_norm_set_id AND f1ns.schedule_id = s.id
			 LEFT JOIN form_2_rate_batches f2b ON f2b.id = sag.active_form2_batch_id AND f2b.schedule_id = s.id
			 LEFT JOIN app_rate_configurations arc ON arc.schedule_id = s.id
			 WHERE s.code = $1`,
			[DEFAULT_SCHEDULE_CODE],
		);
	} catch (err) {
		if (err?.code !== '42P01') throw err;
		result = await dbClient.query(
			`SELECT
				s.id AS schedule_id,
				s.code AS schedule_code,
				s.name AS schedule_name,
				s.is_active AS schedule_is_active,
				sd.weekday,
				sd.menu_group,
				NULL::integer AS active_form1_norm_set_id,
				NULL::integer AS active_form2_batch_id,
				NULL::numeric AS f1_rice_mother,
				NULL::numeric AS f1_rice_child,
				NULL::numeric AS f1_dal_group2_person,
				NULL::numeric AS f1_oil_person_ml,
				NULL::numeric AS f1_salt_person,
				NULL::integer AS f2_batch_id,
				NULL::integer AS arc_version,
				NULL::numeric AS arc_rice_mother,
				NULL::numeric AS arc_rice_child,
				NULL::numeric AS arc_rice_g2_mother,
				NULL::numeric AS arc_rice_g2_child,
				NULL::numeric AS arc_dal_group2_person,
				NULL::numeric AS arc_oil_person_ml,
				NULL::numeric AS arc_salt_person
			 FROM schedules s
			 LEFT JOIN schedule_days sd ON s.id = sd.schedule_id
			 WHERE s.code = $1`,
			[DEFAULT_SCHEDULE_CODE],
		);
	}

	if (result.rows.length === 0) {
		throw new Error(
			`DEFAULT_SCHEDULE_NOT_FOUND: Canonical schedule ${DEFAULT_SCHEDULE_CODE} does not exist`,
		);
	}

	const first = result.rows[0];
	if (first.schedule_is_active !== true) {
		throw new Error(
			`DEFAULT_SCHEDULE_INACTIVE: Canonical schedule ${DEFAULT_SCHEDULE_CODE} (id=${first.schedule_id}) is inactive`,
		);
	}

	const weekdayMap = buildValidatedWeekdayMap(result.rows, first.schedule_id);
	const govConfig = extractActiveGovernanceConfig(first, first.schedule_id);

	return {
		scheduleId: first.schedule_id,
		scheduleCode: first.schedule_code,
		scheduleName: first.schedule_name,
		calendarSource: "ICDS_DEFAULT",
		calendarRevision: "1.0",
		formulaVersion: "1.0",
		weekdayMap,
		...govConfig,
	};
}

/**
 * Resolves the authoritative menu group for a daily record using the database schedule mapping.
 * Enforces Centre 236 weekday and Sunday rules:
 * - Non-working status -> null
 * - Sunday (weekday 0) manually marked as WORKING -> GROUP_2
 * - Sunday (weekday 0) as HOLIDAY -> null
 * - Weekdays 1-6 -> mapped group from schedule_days (GROUP_1 or GROUP_2)
 *
 * @param {object} record - Daily record object with date and status.
 * @param {object|Map} [scheduleConfig] - Schedule configuration from loadMonthSchedule or weekday Map.
 * @returns {string|null} 'GROUP_1', 'GROUP_2', or null.
 */
function resolveScheduleGroup(record, scheduleConfig = null) {
	if (!record || record.status !== "WORKING") {
		return null;
	}

	const weekday = getWeekday(record.date);

	// Centre 236 Sunday Rule: A Sunday manually marked as WORKING follows Group 2
	if (weekday === 0) {
		return "GROUP_2";
	}

	if (scheduleConfig) {
		const weekdayMap = scheduleConfig.weekdayMap || scheduleConfig;
		let menuGroup = null;

		if (weekdayMap instanceof Map) {
			menuGroup = weekdayMap.get(weekday);
		} else if (typeof weekdayMap === "object" && weekdayMap[weekday] !== undefined) {
			menuGroup = weekdayMap[weekday];
		}

		if (!menuGroup) {
			throw new Error(`SCHEDULE_DAY_UNCONFIGURED: Weekday ${weekday} is not configured in schedule`);
		}

		if (menuGroup === "SUNDAY") {
			return "GROUP_2"; // Working Sunday
		}

		if (!["GROUP_1", "GROUP_2"].includes(menuGroup)) {
			throw new Error(`INVALID_MENU_GROUP: Unexpected menu group ${menuGroup} for weekday ${weekday}`);
		}

		return menuGroup;
	}

	// Safe fallback to Centre 236 standard schedule for unconfigured offline callers
	return getScheduleGroup(record.date, record.status);
}

function calculateDalUsage(record, scheduleConfig = null) {
	if (record.status !== "WORKING") {
		return 0;
	}

	const group = scheduleConfig
		? resolveScheduleGroup(record, scheduleConfig)
		: (isGroup2Day(record.date, record.status) ? "GROUP_2" : "GROUP_1");

	if (group !== "GROUP_2") {
		return 0;
	}

	const norms = getForm1Norms(scheduleConfig);
	return calculateTotalPeople(record) * norms.dal_group2_person;
}

function calculateOilUsage(record, scheduleConfig = null) {
	if (record.status !== "WORKING") {
		return 0;
	}

	const norms = getForm1Norms(scheduleConfig);
	return calculateTotalPeople(record) * norms.oil_person_ml;
}

function calculateSaltUsage(record, scheduleConfig = null) {
	if (record.status !== "WORKING") {
		return 0;
	}

	const norms = getForm1Norms(scheduleConfig);
	return calculateTotalPeople(record) * norms.salt_person;
}

function calculateForm1Usage(record, scheduleConfig = null) {
	return {
		rice: calculateRiceUsage(record, scheduleConfig),
		dal: calculateDalUsage(record, scheduleConfig),
		oil: calculateOilUsage(record, scheduleConfig),
		salt: calculateSaltUsage(record, scheduleConfig),
	};
}

function calculateMonthlyRiceUsage(records, scheduleConfig = null) {
	return records.reduce((total, record) => {
		return total + calculateRiceUsage(record, scheduleConfig);
	}, 0);
}

function calculateMonthlyDalUsage(records, scheduleConfig = null) {
	return records.reduce((total, record) => {
		return total + calculateDalUsage(record, scheduleConfig);
	}, 0);
}

function calculateMonthlyOilUsage(records, scheduleConfig = null) {
	return records.reduce((total, record) => {
		return total + calculateOilUsage(record, scheduleConfig);
	}, 0);
}

function calculateMonthlySaltUsage(records, scheduleConfig = null) {
	return records.reduce((total, record) => {
		return total + calculateSaltUsage(record, scheduleConfig);
	}, 0);
}

function calculateMonthlyRiceRemaining(openingRice, records, scheduleConfig = null) {
	const totalReceived = records.reduce((total, record) => {
		return total + Number(record.rice_received || 0);
	}, 0);

	const totalUsed = calculateMonthlyRiceUsage(records, scheduleConfig);

	return Number(openingRice) + totalReceived - totalUsed;
}

function calculateMonthlyDalRemaining(openingDal, records, scheduleConfig = null) {
	const totalReceived = records.reduce((total, record) => {
		return total + Number(record.dal_received || 0);
	}, 0);

	const totalUsed = calculateMonthlyDalUsage(records, scheduleConfig);

	return Number(openingDal) + totalReceived - totalUsed;
}

function calculateMonthlyOilRemaining(openingOil, records, scheduleConfig = null) {
	const totalReceived = records.reduce((total, record) => {
		return total + Number(record.oil_received || 0);
	}, 0);

	const totalUsed = calculateMonthlyOilUsage(records, scheduleConfig);

	return Number(openingOil) + totalReceived - totalUsed;
}

function calculateMonthlySaltRemaining(openingSalt, records, scheduleConfig = null) {
	const totalReceived = records.reduce((total, record) => {
		return total + Number(record.salt_received || 0);
	}, 0);

	const totalUsed = calculateMonthlySaltUsage(records, scheduleConfig);

	return Number(openingSalt) + totalReceived - totalUsed;
}

function calculateForm1MonthlySummary(openingStock, records, scheduleConfig = null) {
	return {
		rice: {
			used: roundToThree(calculateMonthlyRiceUsage(records, scheduleConfig)),
			remaining: roundToThree(
				calculateMonthlyRiceRemaining(openingStock.rice, records, scheduleConfig),
			),
		},
		dal: {
			used: roundToThree(calculateMonthlyDalUsage(records, scheduleConfig)),
			remaining: roundToThree(
				calculateMonthlyDalRemaining(openingStock.dal, records, scheduleConfig),
			),
		},
		oil: {
			used: Math.round(calculateMonthlyOilUsage(records, scheduleConfig)),
			remaining: Math.round(
				calculateMonthlyOilRemaining(openingStock.oil, records, scheduleConfig),
			),
		},
		salt: {
			used: roundToThree(calculateMonthlySaltUsage(records, scheduleConfig)),
			remaining: roundToThree(
				calculateMonthlySaltRemaining(openingStock.salt, records, scheduleConfig),
			),
		},
	};
}

async function calculateForm2Commodity(
	record,
	category,
	rateStatus = "CURRENT",
	ratesMap = null,
	scheduleConfig = null,
	dbClient = getDefaultPool(),
) {
	const scheduleGroup = scheduleConfig
		? resolveScheduleGroup(record, scheduleConfig)
		: getScheduleGroup(record.date, record.status);

	if (!scheduleGroup) {
		return 0;
	}

	let rate;
	if (ratesMap) {
		rate = getForm2RateFromMap(ratesMap, category, rateStatus, scheduleGroup);
	} else {
		const scheduleId = requireScheduleId(
			scheduleConfig && scheduleConfig.scheduleId,
			"calculateForm2Commodity",
		);
		rate = await getForm2Rate(
			category,
			rateStatus,
			scheduleGroup,
			scheduleId,
			dbClient,
		);
	}

	const { mothers, children } = calculateHeadcountGroups(record);

	return roundToTwo(
		mothers * Number(rate.mother_rate) + children * Number(rate.child_rate),
	);
}

async function calculateForm2DailySummary(
	record,
	rateStatus = "CURRENT",
	ratesMap = null,
	scheduleConfig = null,
	dbClient = getDefaultPool(),
) {
	const scheduleGroup = scheduleConfig
		? resolveScheduleGroup(record, scheduleConfig)
		: getScheduleGroup(record.date, record.status);

	if (!scheduleGroup) {
		return {
			schedule: null,
			vegetables: 0,
			potato: 0,
			egg: 0,
			chatu: 0,
			total: 0,
		};
	}

	let vegetables = 0;
	let potato = 0;
	let egg = 0;
	let chatu = 0;

	if (scheduleGroup === "GROUP_2") {
		vegetables = await calculateForm2Commodity(
			record,
			"VEGETABLE",
			rateStatus,
			ratesMap,
			scheduleConfig,
			dbClient,
		);
	}

	if (scheduleGroup === "GROUP_1" || scheduleGroup === "GROUP_2") {
		potato = await calculateForm2Commodity(
			record,
			"POTATO",
			rateStatus,
			ratesMap,
			scheduleConfig,
			dbClient,
		);

		egg = await calculateForm2Commodity(
			record,
			"EGG",
			rateStatus,
			ratesMap,
			scheduleConfig,
			dbClient,
		);
	}

	if (scheduleGroup === "GROUP_1") {
		chatu = await calculateForm2Commodity(
			record,
			"CHATU",
			rateStatus,
			ratesMap,
			scheduleConfig,
			dbClient,
		);
	}

	return {
		schedule: scheduleGroup,
		vegetables,
		potato,
		egg,
		chatu,
		total: roundToTwo(vegetables + potato + egg + chatu),
	};
}

async function calculateMonthlyForm2Summary(
	records,
	rateStatus = "CURRENT",
	ratesMap = null,
	scheduleConfig = null,
	dbClient = getDefaultPool(),
) {
	let activeRatesMap = ratesMap;
	if (!activeRatesMap) {
		const scheduleId = requireScheduleId(
			scheduleConfig && scheduleConfig.scheduleId,
			"calculateMonthlyForm2Summary",
		);
		activeRatesMap = await getAllForm2Rates(scheduleId, dbClient);
	}

	const summary = {
		vegetables: 0,
		potato: 0,
		egg: 0,
		chatu: 0,
		total: 0,
	};

	for (const record of records) {
		const daily = await calculateForm2DailySummary(
			record,
			rateStatus,
			activeRatesMap,
			scheduleConfig,
			dbClient,
		);

		summary.vegetables += daily.vegetables;
		summary.potato += daily.potato;
		summary.egg += daily.egg;
		summary.chatu += daily.chatu;
		summary.total += daily.total;
	}

	summary.vegetables = roundToTwo(summary.vegetables);
	summary.potato = roundToTwo(summary.potato);
	summary.egg = roundToTwo(summary.egg);
	summary.chatu = roundToTwo(summary.chatu);
	summary.total = roundToTwo(summary.total);

	return summary;
}

function roundToThree(value) {
	return Math.round((Number(value) + Number.EPSILON) * 1000) / 1000;
}

function calculateForm1DailyLedger(openingStock, records, scheduleConfig = null) {
	let currRice = Number(openingStock.rice || 0);
	let currDal = Number(openingStock.dal || 0);
	let currOil = Number(openingStock.oil || 0);
	let currSalt = Number(openingStock.salt || 0);

	return records.map((record) => {
		const usage = calculateForm1Usage(record, scheduleConfig);
		const riceRec = Number(record.rice_received || 0);
		const dalRec = Number(record.dal_received || 0);
		const oilRec = Number(record.oil_received || 0);
		const saltRec = Number(record.salt_received || 0);

		const riceUsed = roundToThree(usage.rice);
		const dalUsed = roundToThree(usage.dal);
		const oilUsed = Math.round(usage.oil);
		const saltUsed = roundToThree(usage.salt);

		currRice = roundToThree(currRice + riceRec - riceUsed);
		currDal = roundToThree(currDal + dalRec - dalUsed);
		currOil = Math.round(currOil + oilRec - oilUsed);
		currSalt = roundToThree(currSalt + saltRec - saltUsed);

		return {
			date: record.date,
			status: record.status,
			riceReceived: riceRec,
			riceUsed,
			riceBalance: currRice,
			dalReceived: dalRec,
			dalUsed,
			dalBalance: currDal,
			oilReceived: oilRec,
			oilUsed,
			oilBalance: currOil,
			saltReceived: saltRec,
			saltUsed,
			saltBalance: currSalt,
		};
	});
}

async function calculateForm2DailyLedger(
	records,
	rateStatus = "CURRENT",
	ratesMap = null,
	scheduleConfig = null,
	dbClient = getDefaultPool(),
) {
	let activeRatesMap = ratesMap;
	if (!activeRatesMap) {
		const scheduleId = requireScheduleId(
			scheduleConfig && scheduleConfig.scheduleId,
			"calculateForm2DailyLedger",
		);
		activeRatesMap = await getAllForm2Rates(scheduleId, dbClient);
	}
	const dailyList = [];

	for (const record of records) {
		const daily = await calculateForm2DailySummary(
			record,
			rateStatus,
			activeRatesMap,
			scheduleConfig,
			dbClient,
		);
		dailyList.push({
			date: record.date,
			status: record.status,
			schedule: daily.schedule,
			vegetables: daily.vegetables,
			potato: daily.potato,
			egg: daily.egg,
			chatu: daily.chatu,
			total: daily.total,
		});
	}

	return dailyList;
}

module.exports = {
	calculateTotalPeople,
	calculateHeadcountGroups,
	calculateRiceUsage,
	calculateDalUsage,
	calculateOilUsage,
	calculateSaltUsage,
	calculateForm1Usage,
	calculateMonthlyRiceUsage,
	calculateMonthlyDalUsage,
	calculateMonthlyOilUsage,
	calculateMonthlySaltUsage,
	calculateMonthlyRiceRemaining,
	calculateMonthlyDalRemaining,
	calculateMonthlyOilRemaining,
	calculateMonthlySaltRemaining,
	calculateForm1MonthlySummary,
	calculateForm1DailyLedger,
	getScheduleGroup,
	loadMonthSchedule,
	loadDefaultSchedule,
	parseBillingSnapshot,
	resolveScheduleGroup,
	getAllForm2Rates,
	getForm2RateFromMap,
	getForm2Rate,
	calculateForm2Commodity,
	calculateForm2DailySummary,
	calculateForm2DailyLedger,
	calculateMonthlyForm2Summary,
};
