"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
	CANONICAL_MIGRATION_SEQUENCE,
	prepareMigrationExecutionSql,
} = require("../src/migrate");
const {
	CANONICAL_MIGRATIONS,
	ALL_EXPECTED_TABLES,
} = require("./harness/run_disposable_integration");
const {
	normalizeCalendarDate,
	validateEvidenceScopeCompatibility,
	validateEvidenceTransition,
	validateEvidenceRegistrationInput,
	validateVerificationInput,
	validateRejectionInput,
	validateForm1NormValues,
	validateScheduleApplicability,
	registerDocumentaryEvidence,
	verifyDocumentaryEvidence,
	rejectDocumentaryEvidence,
} = require("../src/services/evidence-governance.service");
const {
	parseCliArgs,
	buildActionPayload,
	runCli,
} = require("../scripts/evidence-governance");

const MIGRATION_017_PATH = path.resolve(
	__dirname,
	"../migrations/017_documentary_provenance_governance.sql",
);
const MIGRATION_018_PATH = path.resolve(
	__dirname,
	"../migrations/018_evidence_sod_hardening.sql",
);

function buildValidRegistration(overrides = {}) {
	return {
		scope: "COMBINED",
		issuing_authority: "Test Directorate",
		document_ref: "TEST-ORDER-2026-01",
		issue_date: "2026-01-10",
		effective_date: "2026-02-01",
		document_sha256: "a".repeat(64),
		operator_identity: "operator-alpha",
		reason: "Unit test evidence registration",
		...overrides,
	};
}

function createGovernanceMockClient({
	duplicateId = null,
	existingEvidence = null,
	failOnEventInsert = false,
	failOnInsert23505 = false,
	failOnInsert23505Constraint = "uq_doc_evidence_identity",
} = {}) {
	const queries = [];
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
			if (normalized.startsWith("SELECT id FROM public.documentary_evidence")) {
				return { rows: duplicateId ? [{ id: duplicateId }] : [], rowCount: duplicateId ? 1 : 0 };
			}
			if (normalized.startsWith("SELECT * FROM public.documentary_evidence WHERE id =")) {
				return { rows: existingEvidence ? [existingEvidence] : [], rowCount: existingEvidence ? 1 : 0 };
			}
			if (normalized.startsWith("INSERT INTO public.documentary_evidence (")) {
				if (failOnInsert23505) {
					const err = new Error("duplicate key value violates unique constraint");
					err.code = "23505";
					if (failOnInsert23505Constraint) {
						err.constraint = failOnInsert23505Constraint;
					}
					throw err;
				}
				return {
					rows: [{
						id: 10,
						scope: params[0],
						evidence_status: "UNVERIFIED",
						issuing_authority: params[1],
						document_ref: params[2],
						issue_date: params[3],
						effective_date: params[4],
						document_sha256: params[5],
						registered_by_operator: params[6],
					}],
					rowCount: 1,
				};
			}
			if (normalized.startsWith("UPDATE public.documentary_evidence")) {
				return {
					rows: [{
						...existingEvidence,
						evidence_status: normalized.includes("'VERIFIED'") ? "VERIFIED" : "REJECTED",
					}],
					rowCount: 1,
				};
			}
			if (normalized.startsWith("INSERT INTO public.documentary_evidence_events")) {
				if (failOnEventInsert) {
					throw new Error("Simulated event insert failure");
				}
				return { rows: [{ id: 20 }], rowCount: 1 };
			}
			if (normalized.startsWith("INSERT INTO public.admin_audit_log")) {
				return { rows: [{ id: 30 }], rowCount: 1 };
			}
			throw new Error(`Unexpected SQL in governance mock client: ${normalized}`);
		},
	};
}

test("8G-12A - 1. Migration 017 is registered, wrapper-compliant, and enforces SELECT-only app_user grants", () => {
	assert.ok(fs.existsSync(MIGRATION_017_PATH), "017_documentary_provenance_governance.sql must exist");

	const idx16 = CANONICAL_MIGRATION_SEQUENCE.indexOf("016_form2_rate_provenance.sql");
	const idx17 = CANONICAL_MIGRATION_SEQUENCE.indexOf("017_documentary_provenance_governance.sql");
	const idx18 = CANONICAL_MIGRATION_SEQUENCE.indexOf("018_evidence_sod_hardening.sql");
	assert.strictEqual(idx17, idx16 + 1);
	assert.strictEqual(idx18, idx17 + 1);
	assert.strictEqual(CANONICAL_MIGRATIONS[CANONICAL_MIGRATIONS.length - 1], "018_evidence_sod_hardening.sql");
	assert.ok(fs.existsSync(MIGRATION_018_PATH), "018_evidence_sod_hardening.sql must exist");
	const sql018 = fs.readFileSync(MIGRATION_018_PATH, "utf8");
	assert.strictEqual(prepareMigrationExecutionSql("018_evidence_sod_hardening.sql", sql018), sql018);
	assert.match(sql018, /chk_doc_evidence_verified_operator_sod/i);
	assert.match(sql018, /LOWER\(TRIM\(verified_by_operator\)\)\s*<>\s*LOWER\(TRIM\(registered_by_operator\)\)/i);

	for (const tbl of [
		"documentary_evidence",
		"documentary_evidence_events",
		"form_1_norm_sets",
		"schedule_evidence_bindings",
		"schedule_active_governance",
	]) {
		assert.ok(ALL_EXPECTED_TABLES.includes(tbl), `Missing ${tbl} in ALL_EXPECTED_TABLES`);
	}

	const sql = fs.readFileSync(MIGRATION_017_PATH, "utf8");
	assert.strictEqual(prepareMigrationExecutionSql("017_documentary_provenance_governance.sql", sql), sql);
	assert.match(sql, /'LEGACY_UNVERIFIED'/);
	assert.match(sql, /'UNLINKED_PROVISIONING'/);
	assert.match(sql, /'VERIFIED_EVIDENCE'/);
	assert.doesNotMatch(sql, /WHERE\s+created_at\s*</i, "Must not classify legacy batches by created_at");

	for (const tbl of [
		"documentary_evidence",
		"documentary_evidence_events",
		"form_1_norm_sets",
		"schedule_evidence_bindings",
		"schedule_active_governance",
	]) {
		assert.match(sql, new RegExp(`GRANT SELECT ON public\\.${tbl} TO app_user`, "i"));
		assert.match(sql, new RegExp(`REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public\\.${tbl} FROM app_user`, "i"));
		assert.doesNotMatch(sql, new RegExp(`GRANT[^;]*\\bINSERT\\b[^;]*\\b${tbl}\\b[^;]*\\bapp_user\\b`, "i"));
	}
});

test("8G-12A - 2. Metadata, SHA-256, effective-date, and scope validators reject invalid inputs", () => {
	const valid = validateEvidenceRegistrationInput(buildValidRegistration());
	assert.strictEqual(valid.scope, "COMBINED");

	assert.throws(
		() => validateEvidenceRegistrationInput(buildValidRegistration({ issuing_authority: "   " })),
		(err) => err.code === "INVALID_EVIDENCE_INPUT",
	);
	assert.throws(
		() => validateEvidenceRegistrationInput(buildValidRegistration({ document_sha256: "bad-hash" })),
		(err) => err.code === "INVALID_DOCUMENT_SHA256",
	);
	assert.throws(
		() =>
			validateEvidenceRegistrationInput(
				buildValidRegistration({ issue_date: "2026-03-01", effective_date: "2026-02-01" }),
			),
		(err) => err.code === "INVALID_EFFECTIVE_DATE",
	);
	assert.throws(
		() => validateEvidenceRegistrationInput(buildValidRegistration({ scope: "UNKNOWN" })),
		(err) => err.code === "INVALID_EVIDENCE_SCOPE",
	);

	// Scope compatibility checks
	assert.strictEqual(validateEvidenceScopeCompatibility("FORM_1_NORMS", "FORM_1_NORMS"), true);
	assert.strictEqual(validateEvidenceScopeCompatibility("COMBINED", "FORM_2_RATES"), true);
	assert.throws(
		() => validateEvidenceScopeCompatibility("FORM_1_NORMS", "FORM_2_RATES"),
		(err) => err.code === "EVIDENCE_SCOPE_MISMATCH",
	);
	assert.throws(
		() => validateEvidenceScopeCompatibility("FORM_2_RATES", "FORM_1_NORMS"),
		(err) => err.code === "EVIDENCE_SCOPE_MISMATCH",
	);
});

test("8G-12A - 3. Lifecycle transitions, duplicate registration, separation of duties, and rollback", async () => {
	// Duplicate registration fails closed
	const dupClient = createGovernanceMockClient({ duplicateId: 99 });
	await assert.rejects(
		() => registerDocumentaryEvidence({ client: dupClient, input: buildValidRegistration() }),
		(err) => err.code === "DUPLICATE_DOCUMENTARY_EVIDENCE",
	);
	assert.ok(dupClient.queries.some((q) => q.sql === "ROLLBACK"));

	// Partial failure rolls back cleanly
	const failClient = createGovernanceMockClient({ failOnEventInsert: true });
	await assert.rejects(
		() => registerDocumentaryEvidence({ client: failClient, input: buildValidRegistration() }),
		/Simulated event insert failure/,
	);
	assert.ok(failClient.queries.some((q) => q.sql === "ROLLBACK"));
	assert.ok(!failClient.queries.some((q) => q.sql === "COMMIT"));

	// Valid registration commits atomically
	const okRegClient = createGovernanceMockClient();
	const regRes = await registerDocumentaryEvidence({ client: okRegClient, input: buildValidRegistration() });
	assert.strictEqual(regRes.status, "registered");
	assert.ok(okRegClient.queries.some((q) => q.sql === "COMMIT"));

	// Separation of duties rejects approver == registered_by_operator
	const unverifiedRow = {
		id: 10,
		scope: "COMBINED",
		evidence_status: "UNVERIFIED",
		registered_by_operator: "Operator-Alpha",
	};
	const sodClient = createGovernanceMockClient({ existingEvidence: unverifiedRow });
	await assert.rejects(
		() =>
			verifyDocumentaryEvidence({
				client: sodClient,
				input: {
					evidence_id: 10,
					approver_name: "  operator-alpha ",
					approver_designation: "Director",
					approval_ref: "APP-01",
					approved_at: "2026-02-01T10:00:00Z",
					operator_identity: "verifier-beta",
					reason: "SoD test",
				},
			}),
		(err) => err.code === "SEPARATION_OF_DUTIES_VIOLATION",
	);
	assert.ok(sodClient.queries.some((q) => q.sql === "ROLLBACK"));

	// Valid verification acquires evidence_lock before FOR UPDATE
	const verClient = createGovernanceMockClient({ existingEvidence: unverifiedRow });
	const verRes = await verifyDocumentaryEvidence({
		client: verClient,
		input: {
			evidence_id: 10,
			approver_name: "Approver Gamma",
			approver_designation: "Deputy Director",
			approval_ref: "APP-02",
			approved_at: "2026-02-01T10:00:00Z",
			operator_identity: "verifier-beta",
			reason: "Verified against archived circular",
		},
	});
	assert.strictEqual(verRes.status, "verified");
	const sqls = verClient.queries.map((q) => q.sql);
	const idxLock = sqls.findIndex((s) => s.startsWith("SELECT pg_advisory_xact_lock(hashtext('evidence_lock'"));
	const idxForUpd = sqls.findIndex((s) => s.includes("FROM public.documentary_evidence WHERE id =") && s.includes("FOR UPDATE"));
	assert.ok(idxLock > 0 && idxLock < idxForUpd);

	// Invalid transitions (VERIFIED -> REJECTED, REJECTED -> VERIFIED)
	assert.throws(() => validateEvidenceTransition("VERIFIED", "REJECTED"), (err) => err.code === "INVALID_EVIDENCE_TRANSITION");
	assert.throws(() => validateEvidenceTransition("REJECTED", "VERIFIED"), (err) => err.code === "INVALID_EVIDENCE_TRANSITION");

	const rejClient = createGovernanceMockClient({ existingEvidence: unverifiedRow });
	const rejRes = await rejectDocumentaryEvidence({
		client: rejClient,
		input: {
			evidence_id: 10,
			operator_identity: "verifier-beta",
			reason: "Unreadable scan",
		},
	});
	assert.strictEqual(rejRes.status, "rejected");
});

test("8G-12A - 4. Schedule applicability, effective-date conflicts, Form 1 bounds, and CLI validation", () => {
	const verifiedEvidence = {
		id: 10,
		scope: "COMBINED",
		evidence_status: "VERIFIED",
		effective_date: "2026-02-01",
	};
	const activeSchedule = { id: 1, code: "ICDS_WB_CENTRE_236_STD", is_active: true };

	assert.strictEqual(
		validateScheduleApplicability({
			evidence: verifiedEvidence,
			schedule: activeSchedule,
			targetScope: "FORM_1_NORMS",
			referenceDate: "2026-02-15",
		}),
		true,
	);

	// Future effective date rejected
	assert.throws(
		() =>
			validateScheduleApplicability({
				evidence: { ...verifiedEvidence, effective_date: "2026-05-01" },
				schedule: activeSchedule,
				targetScope: "FORM_2_RATES",
				referenceDate: "2026-02-15",
			}),
		(err) => err.code === "FUTURE_EFFECTIVE_DATE",
	);

	// Backdated effective date relative to current active rejected
	assert.throws(
		() =>
			validateScheduleApplicability({
				evidence: { ...verifiedEvidence, effective_date: "2026-01-15" },
				schedule: activeSchedule,
				targetScope: "FORM_1_NORMS",
				currentActiveEffectiveDate: "2026-02-01",
				referenceDate: "2026-02-15",
			}),
		(err) => err.code === "EFFECTIVE_DATE_CONFLICT",
	);

	// Form 1 synthetic norm bounds (non-official test values)
	const normSet = validateForm1NormValues({
		rice_mother: 1.0,
		rice_child: 0.5,
		dal_group2_person: 0.25,
		oil_person_ml: 5,
		salt_person: 0.01,
		dal_applicable_groups: ["GROUP_2"],
	});
	assert.match(normSet.norms_sha256, /^[0-9a-f]{64}$/);
	assert.throws(
		() => validateForm1NormValues({ rice_mother: -1, rice_child: 0, dal_group2_person: 0, oil_person_ml: 0, salt_person: 0 }),
		(err) => err.code === "INVALID_NORM_VALUE",
	);

	// CLI parsing validation
	const parsed = parseCliArgs(["--action", "inspect", "--evidence-id", "5"]);
	assert.strictEqual(buildActionPayload(parsed.values).action, "inspect");
	assert.throws(
		() => buildActionPayload(parseCliArgs(["--action", "unknown"]).values),
		(err) => err.code === "INVALID_ACTION",
	);
});

test("8G-12A - 5. DATE normalization handles pg Date objects, ISO strings, timezone boundaries, and invalid dates", () => {
	const activeSchedule = { id: 1, code: "ICDS_WB_CENTRE_236_STD", is_active: true };
	const baseEvidence = { id: 10, scope: "COMBINED", evidence_status: "VERIFIED" };

	// Local-midnight Date (how node-postgres parses DATE columns) & UTC-midnight Date
	const pgLocalDate = new Date(2026, 1, 1); // 2026-02-01 00:00:00 local
	const utcMidnightDate = new Date("2026-02-01"); // 2026-02-01T00:00:00.000Z
	assert.strictEqual(normalizeCalendarDate(pgLocalDate, "d"), "2026-02-01");
	assert.strictEqual(normalizeCalendarDate(utcMidnightDate, "d"), "2026-02-01");
	assert.strictEqual(normalizeCalendarDate("2026-02-01", "d"), "2026-02-01");

	// Timezone-boundary Date/string combinations (equal dates must succeed, not shift to Jan 31)
	assert.strictEqual(
		validateScheduleApplicability({
			evidence: { ...baseEvidence, effective_date: pgLocalDate },
			schedule: activeSchedule,
			targetScope: "FORM_1_NORMS",
			currentActiveEffectiveDate: "2026-02-01",
			referenceDate: new Date(2026, 1, 1),
		}),
		true,
	);
	assert.strictEqual(
		validateScheduleApplicability({
			evidence: { ...baseEvidence, effective_date: "2026-02-01" },
			schedule: activeSchedule,
			targetScope: "FORM_2_RATES",
			currentActiveEffectiveDate: pgLocalDate,
			referenceDate: "2026-02-01",
		}),
		true,
	);

	// Future and backdated Date objects
	assert.throws(
		() =>
			validateScheduleApplicability({
				evidence: { ...baseEvidence, effective_date: new Date(2026, 4, 1) },
				schedule: activeSchedule,
				targetScope: "FORM_1_NORMS",
				referenceDate: "2026-02-15",
			}),
		(err) => err.code === "FUTURE_EFFECTIVE_DATE",
	);
	assert.throws(
		() =>
			validateScheduleApplicability({
				evidence: { ...baseEvidence, effective_date: new Date(2026, 0, 15) },
				schedule: activeSchedule,
				targetScope: "FORM_1_NORMS",
				currentActiveEffectiveDate: "2026-02-01",
				referenceDate: "2026-02-15",
			}),
		(err) => err.code === "EFFECTIVE_DATE_CONFLICT",
	);

	// Deterministic default referenceDate uses canonical UTC date (YYYY-MM-DD)
	const utcToday = new Date().toISOString().slice(0, 10);
	const utcTomorrowDate = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
	assert.strictEqual(
		validateScheduleApplicability({
			evidence: { ...baseEvidence, effective_date: utcToday },
			schedule: activeSchedule,
			targetScope: "FORM_1_NORMS",
		}),
		true,
	);
	assert.throws(
		() =>
			validateScheduleApplicability({
				evidence: { ...baseEvidence, effective_date: utcTomorrowDate },
				schedule: activeSchedule,
				targetScope: "FORM_1_NORMS",
			}),
		(err) => err.code === "FUTURE_EFFECTIVE_DATE",
	);

	// Invalid date values fail explicitly
	for (const badDate of ["2026-02-30", "not-a-date", new Date("invalid"), 12345, ""]) {
		assert.throws(
			() =>
				validateScheduleApplicability({
					evidence: { ...baseEvidence, effective_date: badDate },
					schedule: activeSchedule,
					targetScope: "FORM_1_NORMS",
					referenceDate: "2026-02-15",
				}),
			(err) => err.code === "INVALID_EFFECTIVE_DATE",
		);
	}
});

test("8G-12A - 6. SoD rejects same verifying operator (exact, case, whitespace) & concurrent 23505 maps cleanly", async () => {
	const unverifiedRow = {
		id: 10,
		scope: "COMBINED",
		evidence_status: "UNVERIFIED",
		registered_by_operator: "Operator-Alpha",
	};

	// Exact, case-insensitive, and whitespace-normalized verified_by_operator === registered_by_operator
	for (const sameOp of ["Operator-Alpha", "OPERATOR-ALPHA", "  operator-alpha  "]) {
		const sodOpClient = createGovernanceMockClient({ existingEvidence: unverifiedRow });
		await assert.rejects(
			() =>
				verifyDocumentaryEvidence({
					client: sodOpClient,
					input: {
						evidence_id: 10,
						approver_name: "Distinct Approver",
						approver_designation: "Director",
						approval_ref: "APP-01",
						approved_at: "2026-02-01T10:00:00Z",
						operator_identity: sameOp,
						reason: "Operator SoD check",
					},
				}),
			(err) => err.code === "SEPARATION_OF_DUTIES_VIOLATION",
		);
		assert.ok(sodOpClient.queries.some((q) => q.sql === "ROLLBACK"));
	}

	// Empty/malformed operator_identity fails closed
	await assert.rejects(
		() =>
			verifyDocumentaryEvidence({
				client: createGovernanceMockClient({ existingEvidence: unverifiedRow }),
				input: {
					evidence_id: 10,
					approver_name: "Distinct Approver",
					approver_designation: "Director",
					approval_ref: "APP-01",
					approved_at: "2026-02-01T10:00:00Z",
					operator_identity: "   ",
					reason: "Malformed operator",
				},
			}),
		(err) => err.code === "INVALID_EVIDENCE_INPUT",
	);

	// Concurrent 23505 on uq_doc_evidence_identity rolls back first, then maps to DUPLICATE_DOCUMENTARY_EVIDENCE
	let rollbackCompletedBeforeReturn = false;
	const raceClient = createGovernanceMockClient({
		failOnInsert23505: true,
		failOnInsert23505Constraint: "uq_doc_evidence_identity",
	});
	const origQuery = raceClient.query.bind(raceClient);
	raceClient.query = async (sql, params) => {
		const res = await origQuery(sql, params);
		if (sql.trim() === "ROLLBACK") {
			rollbackCompletedBeforeReturn = true;
		}
		return res;
	};
	await assert.rejects(
		() => registerDocumentaryEvidence({ client: raceClient, input: buildValidRegistration() }),
		(err) => {
			assert.strictEqual(rollbackCompletedBeforeReturn, true);
			return err.code === "DUPLICATE_DOCUMENTARY_EVIDENCE";
		},
	);
	assert.ok(!raceClient.queries.some((q) => q.sql === "COMMIT"));

	// Unrelated 23505 constraint is preserved (not misclassified as duplicate evidence)
	const unrelated23505Client = createGovernanceMockClient({
		failOnInsert23505: true,
		failOnInsert23505Constraint: "documentary_evidence_pkey",
	});
	await assert.rejects(
		() => registerDocumentaryEvidence({ client: unrelated23505Client, input: buildValidRegistration() }),
		(err) => err.code === "23505" && err.constraint === "documentary_evidence_pkey",
	);
	assert.ok(unrelated23505Client.queries.some((q) => q.sql === "ROLLBACK"));

	// Missing constraint metadata on 23505 is preserved (not misclassified)
	const missingConstraintClient = createGovernanceMockClient({
		failOnInsert23505: true,
		failOnInsert23505Constraint: null,
	});
	await assert.rejects(
		() => registerDocumentaryEvidence({ client: missingConstraintClient, input: buildValidRegistration() }),
		(err) => err.code === "23505" && err.constraint === undefined,
	);
	assert.ok(missingConstraintClient.queries.some((q) => q.sql === "ROLLBACK"));
});

test("8G-12A - 7. CLI validates inspect ID before connecting, closes client on success/error, and preserves dry-run", async () => {
	// Malformed inspect --evidence-id fails before client creation
	for (const badId of ["abc", "0", "-5", ""]) {
		let clientCreated = false;
		const code = await runCli(["--action", "inspect", "--evidence-id", badId], {
			env: { DATABASE_URL: "postgresql://user:pass@localhost:5432/testdb" },
			createClient: () => {
				clientCreated = true;
				throw new Error("Should not create client");
			},
			log: () => {},
			errorLog: () => {},
		});
		assert.notStrictEqual(code, 0);
		assert.strictEqual(clientCreated, false);
	}

	// Cleanup awaited on success (dry-run register)
	let endedOnDryRun = false;
	const dryRunClient = createGovernanceMockClient();
	dryRunClient.connect = async () => {};
	dryRunClient.end = async () => {
		await new Promise((r) => setTimeout(r, 10));
		endedOnDryRun = true;
	};
	const tmpManifest = path.resolve(__dirname, "tmp_8g12a_cli_manifest.json");
	fs.writeFileSync(tmpManifest, JSON.stringify(buildValidRegistration()), "utf8");
	try {
		const okCode = await runCli(
			["--action", "register", "--file", tmpManifest, "--dry-run"],
			{
				env: { DATABASE_URL: "postgresql://user:pass@localhost:5432/testdb" },
				createClient: () => dryRunClient,
				verifyLoopback: () => {},
				log: () => {},
				errorLog: () => {},
			},
		);
		assert.strictEqual(okCode, 0);
		assert.strictEqual(endedOnDryRun, true);
		assert.ok(dryRunClient.queries.some((q) => q.sql === "ROLLBACK"));
		assert.ok(!dryRunClient.queries.some((q) => q.sql === "COMMIT"));
	} finally {
		if (fs.existsSync(tmpManifest)) fs.unlinkSync(tmpManifest);
	}

	// Cleanup awaited on error
	let endedOnError = false;
	const errClient = createGovernanceMockClient({ existingEvidence: null });
	errClient.connect = async () => {};
	errClient.end = async () => {
		await new Promise((r) => setTimeout(r, 10));
		endedOnError = true;
	};
	const errCode = await runCli(
		["--action", "reject", "--evidence-id", "999", "--operator", "op-2", "--reason", "Missing"],
		{
			env: { DATABASE_URL: "postgresql://user:pass@localhost:5432/testdb" },
			createClient: () => errClient,
			verifyLoopback: () => {},
			log: () => {},
			errorLog: () => {},
		},
	);
	assert.notStrictEqual(errCode, 0);
	assert.strictEqual(endedOnError, true);
});
