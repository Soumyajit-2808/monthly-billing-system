"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
	CANONICAL_MIGRATION_SEQUENCE,
	prepareMigrationExecutionSql,
} = require("../src/migrate");
const { CANONICAL_MIGRATIONS } = require("./harness/run_disposable_integration");
const {
	REQUIRED_RATE_SLOTS,
} = require("../src/services/rate-provisioning.service");
const {
	activateForm1NormSet,
	activateForm2RateBatch,
} = require("../src/services/evidence-activation.service");
const {
	parseBillingSnapshot,
	loadDefaultSchedule,
	loadMonthSchedule,
} = require("../src/services/billing.service");
const {
	parseCliArgs,
	buildActionPayload,
} = require("../scripts/evidence-governance");

const MIGRATION_019_PATH = path.resolve(
	__dirname,
	"../migrations/019_transactional_evidence_activation.sql",
);

function make12Rates(offset = 0) {
	return REQUIRED_RATE_SLOTS.map((slot, idx) => ({
		...slot,
		mother_rate: Number((idx + 1 + offset).toFixed(2)),
		child_rate: Number((idx + 0.5 + offset).toFixed(2)),
	}));
}

function makeActivationMockClient({
	scheduleRow = { id: 1, code: "ICDS_WB_CENTRE_236_STD", is_active: true },
	evidenceRow = {
		id: 10,
		scope: "COMBINED",
		evidence_status: "VERIFIED",
		issuing_authority: "Directorate",
		document_ref: "ORD-2026-01",
		issue_date: "2026-01-10",
		effective_date: "2026-02-01",
		document_sha256: "a".repeat(64),
		approver_name: "Approver",
		approver_designation: "Director",
		approval_ref: "APP-01",
		approved_at: "2026-02-01T10:00:00Z",
	},
	activeBindingRow = null,
	existingForm2Rows = [],
	existingBatchRow = null,
	failOnAudit = false,
} = {}) {
	const queries = [];
	let seqId = 100;
	return {
		queries,
		async query(sql, params = []) {
			const normalized = sql.replace(/\s+/g, " ").trim();
			queries.push({ sql: normalized, params });

			if (normalized === "BEGIN" || normalized === "COMMIT" || normalized === "ROLLBACK") {
				return { rows: [], rowCount: 0 };
			}
			if (normalized.startsWith("SELECT pg_advisory_xact_lock")) {
				return { rows: [{ pg_advisory_xact_lock: "" }], rowCount: 1 };
			}
			if (normalized.includes("FROM public.schedules WHERE code =")) {
				return { rows: scheduleRow ? [scheduleRow] : [], rowCount: scheduleRow ? 1 : 0 };
			}
			if (normalized.includes("FROM public.schedules WHERE id =")) {
				return { rows: scheduleRow ? [scheduleRow] : [], rowCount: scheduleRow ? 1 : 0 };
			}
			if (normalized.includes("FROM public.documentary_evidence WHERE id =")) {
				return { rows: evidenceRow ? [evidenceRow] : [], rowCount: evidenceRow ? 1 : 0 };
			}
			if (normalized.includes("FROM public.schedule_active_governance WHERE schedule_id =")) {
				return { rows: [], rowCount: 0 };
			}
			if (normalized.includes("FROM public.schedule_evidence_bindings sb")) {
				return { rows: activeBindingRow ? [activeBindingRow] : [], rowCount: activeBindingRow ? 1 : 0 };
			}
			if (normalized.includes("FROM public.form_2_rate_batches WHERE id =")) {
				return { rows: existingBatchRow ? [existingBatchRow] : [], rowCount: existingBatchRow ? 1 : 0 };
			}
			if (normalized.includes("FROM public.form_2_rates WHERE schedule_id =")) {
				return { rows: existingForm2Rows, rowCount: existingForm2Rows.length };
			}
			if (normalized.startsWith("INSERT INTO public.form_1_norm_sets")) {
				return { rows: [{ id: 50, schedule_id: params[0], evidence_id: params[1] }], rowCount: 1 };
			}
			if (normalized.startsWith("INSERT INTO public.form_2_rates") || normalized.startsWith("UPDATE public.form_2_rates")) {
				return { rows: [], rowCount: 1 };
			}
			if (normalized.startsWith("INSERT INTO public.form_2_rate_batches")) {
				return { rows: [{ id: 70 }], rowCount: 1 };
			}
			if (normalized.startsWith("SELECT nextval")) {
				seqId += 1;
				return { rows: [{ next_id: seqId }], rowCount: 1 };
			}
			if (
				normalized.startsWith("UPDATE public.schedule_evidence_bindings") ||
				normalized.startsWith("INSERT INTO public.schedule_evidence_bindings") ||
				normalized.startsWith("INSERT INTO public.schedule_active_governance")
			) {
				return { rows: [], rowCount: 1 };
			}
			if (normalized.startsWith("INSERT INTO public.admin_audit_log")) {
				if (failOnAudit) {
					throw new Error("Simulated audit failure");
				}
				return { rows: [{ id: 900 }], rowCount: 1 };
			}
			throw new Error(`Unexpected SQL in activation mock: ${normalized}`);
		},
	};
}

test("8G-12B - 1. Migration 019 is registered, wrapper-compliant, and defines triggers & snapshot v3", () => {
	assert.ok(fs.existsSync(MIGRATION_019_PATH), "019_transactional_evidence_activation.sql must exist");
	const idx18 = CANONICAL_MIGRATION_SEQUENCE.indexOf("018_evidence_sod_hardening.sql");
	const idx19 = CANONICAL_MIGRATION_SEQUENCE.indexOf("019_transactional_evidence_activation.sql");
	assert.strictEqual(idx19, idx18 + 1);
	assert.strictEqual(CANONICAL_MIGRATIONS[CANONICAL_MIGRATIONS.length - 1], "019_transactional_evidence_activation.sql");

	const sql = fs.readFileSync(MIGRATION_019_PATH, "utf8");
	assert.strictEqual(prepareMigrationExecutionSql("019_transactional_evidence_activation.sql", sql), sql);
	assert.match(sql, /DEFERRABLE INITIALLY DEFERRED/i);
	assert.match(sql, /fn_enforce_verified_evidence_linkage/i);
	assert.match(sql, /v_snapshot_version := 3/i);
	assert.match(sql, /'governance_provenance'/i);
});

test("8G-12B - 2. Form 1 activation enforces lock order, supersession, dry-run, rollback, and rejects invalid evidence", async () => {
	const validInput = {
		schedule_code: "ICDS_WB_CENTRE_236_STD",
		evidence_id: 10,
		norms: {
			rice_mother: 0.12,
			rice_child: 0.06,
			dal_group2_person: 0.035,
			oil_person_ml: 2.5,
			salt_person: 0.002,
		},
		operator_identity: "admin-op-1",
		reason: "Activate Form 1 norms",
	};

	// Happy path with supersession of prior ACTIVE binding
	const okClient = makeActivationMockClient({
		activeBindingRow: { id: 88, evidence_id: 9, active_effective_date: "2026-01-15" },
	});
	const res = await activateForm1NormSet({
		client: okClient,
		input: validInput,
		referenceDate: "2026-02-10",
	});
	assert.strictEqual(res.status, "activated");
	const sqls = okClient.queries.map((q) => q.sql);
	const idxSchedLock = sqls.findIndex((s) => s.includes("snapshot_schedule_"));
	const idxEvLock = sqls.findIndex((s) => s.includes("evidence_lock"));
	const idxCommit = sqls.indexOf("COMMIT");
	assert.ok(idxSchedLock > 0 && idxSchedLock < idxEvLock && idxEvLock < idxCommit);
	assert.ok(sqls.some((s) => s.startsWith("UPDATE public.schedule_evidence_bindings SET binding_status = 'SUPERSEDED'")));

	// Dry-run rolls back cleanly
	const dryClient = makeActivationMockClient();
	const dryRes = await activateForm1NormSet({
		client: dryClient,
		input: validInput,
		dryRun: true,
		referenceDate: "2026-02-10",
	});
	assert.strictEqual(dryRes.status, "dry_run_verified");
	assert.ok(dryClient.queries.some((q) => q.sql === "ROLLBACK"));
	assert.ok(!dryClient.queries.some((q) => q.sql === "COMMIT"));

	// Audit failure rolls back atomically
	const failClient = makeActivationMockClient({ failOnAudit: true });
	await assert.rejects(
		() => activateForm1NormSet({ client: failClient, input: validInput, referenceDate: "2026-02-10" }),
		/Simulated audit failure/,
	);
	assert.ok(failClient.queries.some((q) => q.sql === "ROLLBACK"));
	assert.ok(!failClient.queries.some((q) => q.sql === "COMMIT"));

	// Reject UNVERIFIED, REJECTED, wrong scope, and future effective date
	for (const badEv of [
		{ evidence_status: "UNVERIFIED", expected: "UNVERIFIED_EVIDENCE" },
		{ evidence_status: "REJECTED", expected: "UNVERIFIED_EVIDENCE" },
		{ scope: "FORM_2_RATES", expected: "EVIDENCE_SCOPE_MISMATCH" },
		{ effective_date: "2026-12-31", expected: "FUTURE_EFFECTIVE_DATE" },
	]) {
		const badClient = makeActivationMockClient({
			evidenceRow: {
				id: 10,
				scope: "COMBINED",
				evidence_status: "VERIFIED",
				effective_date: "2026-02-01",
				...badEv,
			},
		});
		await assert.rejects(
			() => activateForm1NormSet({ client: badClient, input: validInput, referenceDate: "2026-02-10" }),
			(err) => err.code === badEv.expected,
		);
		assert.ok(badClient.queries.some((q) => q.sql === "ROLLBACK"));
	}
});

test("8G-12B - 3. Form 2 activation enforces 12-slot matrix, cross-schedule isolation, and legacy classification", async () => {
	const validForm2Input = {
		schedule_code: "ICDS_WB_CENTRE_236_STD",
		evidence_id: 10,
		rates: make12Rates(0),
		operator_identity: "admin-op-1",
		reason: "Activate Form 2 rates",
	};

	const okClient = makeActivationMockClient();
	const res = await activateForm2RateBatch({
		client: okClient,
		input: validForm2Input,
		referenceDate: "2026-02-10",
	});
	assert.strictEqual(res.status, "activated");
	assert.strictEqual(res.provenanceClassification, "VERIFIED_EVIDENCE");

	// Incomplete 12-slot matrix rejected
	await assert.rejects(
		() =>
			activateForm2RateBatch({
				client: makeActivationMockClient(),
				input: { ...validForm2Input, rates: make12Rates(0).slice(0, 11) },
			}),
		(err) => err.code === "INCOMPLETE_RATE_MATRIX",
	);

	// Cross-schedule batch_id rejected
	const crossClient = makeActivationMockClient({
		existingBatchRow: {
			id: 70,
			schedule_id: 99,
			evidence_id: 10,
			provenance_classification: "VERIFIED_EVIDENCE",
			rates_payload: make12Rates(0),
		},
	});
	await assert.rejects(
		() =>
			activateForm2RateBatch({
				client: crossClient,
				input: {
					schedule_code: "ICDS_WB_CENTRE_236_STD",
					batch_id: 70,
					operator_identity: "admin-op-1",
					reason: "Cross schedule test",
				},
			}),
		(err) => err.code === "CROSS_SCHEDULE_BATCH_MISMATCH",
	);

	// Legacy/unlinked batch cannot be activated as verified evidence when require_verified_evidence is true
	const legacyClient = makeActivationMockClient({
		existingBatchRow: {
			id: 71,
			schedule_id: 1,
			evidence_id: null,
			provenance_classification: "LEGACY_UNVERIFIED",
			rates_payload: make12Rates(0),
		},
	});
	await assert.rejects(
		() =>
			activateForm2RateBatch({
				client: legacyClient,
				input: {
					schedule_code: "ICDS_WB_CENTRE_236_STD",
					batch_id: 71,
					operator_identity: "admin-op-1",
					reason: "Legacy check",
				},
			}),
		(err) => err.code === "UNVERIFIED_EVIDENCE",
	);
});

test("8G-12B - 4. Runtime schedule loading uses active Form 1 norms and snapshot v3 preserves v2 compatibility", async () => {
	const make7Days = (extra = {}) =>
		[0, 1, 2, 3, 4, 5, 6].map((d) => ({
			schedule_id: 1,
			schedule_code: "ICDS_WB_CENTRE_236_STD",
			schedule_name: "Standard",
			schedule_is_active: true,
			weekday: d,
			menu_group: d === 0 ? "SUNDAY" : d % 2 === 1 ? "GROUP_1" : "GROUP_2",
			...extra,
		}));

	// Active Form 1 norm set loaded dynamically
	const activeNormPool = {
		async query() {
			return {
				rows: make7Days({
					active_form1_norm_set_id: 55,
					active_form2_batch_id: 77,
					f1_rice_mother: "0.125",
					f1_rice_child: "0.060",
					f1_dal_group2_person: "0.035",
					f1_oil_person_ml: "2.50",
					f1_salt_person: "0.003",
					f2_batch_id: 77,
				}),
			};
		},
	};
	const defSched = await loadDefaultSchedule(activeNormPool);
	assert.strictEqual(defSched.activeForm1NormSetId, 55);
	assert.strictEqual(defSched.form1Norms.rice_mother, 0.125);
	assert.strictEqual(defSched.form1Norms.oil_person_ml, 2.5);

	// Dangling active_form1_norm_set_id fails closed
	const danglingPool = {
		async query() {
			return {
				rows: make7Days({
					month_id: 10,
					calendar_source: "WB",
					calendar_revision: 1,
					formula_version: 1,
					active_form1_norm_set_id: 999,
					f1_rice_mother: null,
				}),
			};
		},
	};
	await assert.rejects(() => loadMonthSchedule(10, danglingPool), /ACTIVE_FORM1_NORM_SET_MISSING/);

	// Snapshot v3 parsing preserves v2 fields + adds governance_provenance
	const v3Snapshot = {
		snapshot_version: 3,
		captured_at: "2026-02-15T10:00:00Z",
		schedule: {
			schedule_id: 1,
			schedule_code: "ICDS_WB_CENTRE_236_STD",
			weekday_map: { 0: "SUNDAY", 1: "GROUP_1", 2: "GROUP_2", 3: "GROUP_1", 4: "GROUP_2", 5: "GROUP_1", 6: "GROUP_2" },
		},
		rates_by_status: {
			CURRENT: {
				g1_chatu_mother: 1, g1_chatu_child: 1, g1_egg_mother: 2, g1_egg_child: 2, g1_potato_mother: 3, g1_potato_child: 3,
				g2_vegetable_mother: 4, g2_vegetable_child: 4, g2_egg_mother: 5, g2_egg_child: 5, g2_potato_mother: 6, g2_potato_child: 6,
			},
			PREVIOUS: {
				g1_chatu_mother: 1, g1_chatu_child: 1, g1_egg_mother: 2, g1_egg_child: 2, g1_potato_mother: 3, g1_potato_child: 3,
				g2_vegetable_mother: 4, g2_vegetable_child: 4, g2_egg_mother: 5, g2_egg_child: 5, g2_potato_mother: 6, g2_potato_child: 6,
			},
		},
		form_1_norms: { rice_mother: 0.125, rice_child: 0.06, dal_group2_person: 0.035, oil_person_ml: 2.5, salt_person: 0.003 },
		governance_provenance: {
			active_form1_norm_set_id: 55,
			form1_evidence_id: 10,
			form1_effective_date: "2026-02-01",
			active_form2_batch_id: 77,
			form2_evidence_id: 11,
			form2_effective_date: "2026-02-01",
			form2_provenance_classification: "VERIFIED_EVIDENCE",
		},
	};
	const parsedV3 = parseBillingSnapshot(v3Snapshot, "CURRENT");
	assert.strictEqual(parsedV3.snapshotVersion, 3);
	assert.strictEqual(parsedV3.scheduleConfig.form1Norms.rice_mother, 0.125);
	assert.strictEqual(parsedV3.governanceProvenance.active_form1_norm_set_id, 55);
	assert.strictEqual(parsedV3.governanceProvenance.active_form2_batch_id, 77);

	// Unsupported version still fails closed
	assert.throws(() => parseBillingSnapshot({ ...v3Snapshot, snapshot_version: 4 }), /UNSUPPORTED_SNAPSHOT_VERSION/);

	// Monetary rate validation: boundary 99999999.99 accepted; excess precision, > max, negative, non-finite rejected
	const maxRates = make12Rates(0);
	maxRates[0] = { ...maxRates[0], mother_rate: 99999999.99, child_rate: 0 };
	const maxClient = makeActivationMockClient();
	const maxRes = await activateForm2RateBatch({
		client: maxClient,
		input: {
			schedule_code: "ICDS_WB_CENTRE_236_STD",
			evidence_id: 10,
			rates: maxRates,
			operator_identity: "admin-op-1",
			reason: "Boundary 99999999.99 check",
		},
		referenceDate: "2026-02-10",
	});
	assert.strictEqual(maxRes.status, "activated");

	for (const badVal of [1.234, 0.001, 100000000.0, -0.01, NaN, Infinity, true, null, ""]) {
		const badRates = make12Rates(0);
		badRates[0] = { ...badRates[0], mother_rate: badVal };
		await assert.rejects(
			() =>
				activateForm2RateBatch({
					client: makeActivationMockClient(),
					input: {
						schedule_code: "ICDS_WB_CENTRE_236_STD",
						evidence_id: 10,
						rates: badRates,
						operator_identity: "admin-op-1",
						reason: "Invalid rate check",
					},
				}),
			(err) => err.code === "INVALID_RATE_VALUE",
		);
	}

	// CLI action parsing for activate-form1
	const tmpActFile = path.resolve(__dirname, "tmp_8g12b_cli_act.json");
	fs.writeFileSync(
		tmpActFile,
		JSON.stringify({
			schedule_code: "ICDS_WB_CENTRE_236_STD",
			evidence_id: 10,
			norms: { rice_mother: 0.12, rice_child: 0.06, dal_group2_person: 0.03, oil_person_ml: 2, salt_person: 0.002 },
			operator_identity: "op-1",
			reason: "CLI parse test",
		}),
		"utf8",
	);
	try {
		const parsed = parseCliArgs(["--action", "activate-form1", "--file", tmpActFile]);
		assert.strictEqual(buildActionPayload(parsed.values).action, "activate-form1");
	} finally {
		if (fs.existsSync(tmpActFile)) fs.unlinkSync(tmpActFile);
	}
});

test("8G-12B - 5. Lazy getDefaultPool avoids loading db.js/dotenv when explicit dbClient is passed", async () => {
	const dbModulePath = require.resolve("../db");
	const billingModulePath = require.resolve("../src/services/billing.service");
	const prevDbCached = require.cache[dbModulePath];
	const prevBillingCached = require.cache[billingModulePath];

	delete require.cache[dbModulePath];
	delete require.cache[billingModulePath];

	try {
		const isolatedBilling = require("../src/services/billing.service");
		assert.strictEqual(
			require.cache[dbModulePath],
			undefined,
			"Importing billing.service.js must not eagerly load backend/db.js",
		);

		const make7Days = [0, 1, 2, 3, 4, 5, 6].map((d) => ({
			schedule_id: 1,
			schedule_code: "ICDS_WB_CENTRE_236_STD",
			schedule_name: "Standard",
			schedule_is_active: true,
			weekday: d,
			menu_group: d === 0 ? "SUNDAY" : d % 2 === 1 ? "GROUP_1" : "GROUP_2",
			active_form1_norm_set_id: null,
			active_form2_batch_id: null,
		}));
		const explicitClient = {
			async query(sql) {
				if (sql.includes("FROM form_2_rates")) {
					return { rows: make12Rates(0).map((r) => ({ ...r, schedule_id: 1 })) };
				}
				return { rows: make7Days };
			},
		};

		const sched = await isolatedBilling.loadDefaultSchedule(explicitClient);
		assert.strictEqual(sched.scheduleId, 1);
		const rates = await isolatedBilling.getAllForm2Rates(1, explicitClient);
		assert.strictEqual(rates.size, 12);
		assert.strictEqual(
			require.cache[dbModulePath],
			undefined,
			"Calling billing.service with explicit dbClient must not load backend/db.js",
		);

		// Omitting dbClient lazily resolves backend/db.js default pool
		let defaultPoolQueried = false;
		require.cache[dbModulePath] = {
			id: dbModulePath,
			filename: dbModulePath,
			loaded: true,
			exports: {
				async query() {
					defaultPoolQueried = true;
					return { rows: make7Days };
				},
			},
		};
		const defaultSched = await isolatedBilling.loadDefaultSchedule();
		assert.strictEqual(defaultPoolQueried, true);
		assert.strictEqual(defaultSched.scheduleCode, "ICDS_WB_CENTRE_236_STD");
	} finally {
		if (prevDbCached) {
			require.cache[dbModulePath] = prevDbCached;
		} else {
			delete require.cache[dbModulePath];
		}
		if (prevBillingCached) {
			require.cache[billingModulePath] = prevBillingCached;
		} else {
			delete require.cache[billingModulePath];
		}
	}
});
