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
	REQUIRED_RATE_SLOTS,
	validateRateManifest,
	computePayloadSha256,
	provisionForm2Rates,
} = require("../src/services/rate-provisioning.service");
const {
	parseCliArgs,
	resolveMode,
	loadAndValidateManifestFile,
} = require("../scripts/provision-form2-rates");

const MIGRATION_016_PATH = path.resolve(
	__dirname,
	"../migrations/016_form2_rate_provenance.sql",
);

function buildSyntheticManifest(overrides = {}) {
	// Synthetic non-production test figures (0.00 / 1.00 / 2.00) strictly for unit tests
	const baseRates = REQUIRED_RATE_SLOTS.map((slot, idx) => ({
		rate_status: slot.rate_status,
		menu_group: slot.menu_group,
		category: slot.category,
		mother_rate: Number((idx + 1).toFixed(2)),
		child_rate: Number((idx + 0.5).toFixed(2)),
	}));

	return {
		schedule_code: "ICDS_WB_CENTRE_236_STD",
		provenance: {
			circular_ref: "TEST-CIRCULAR-2026-001",
			issued_by: "Test Issuing Authority",
			issued_date: "2026-01-15",
			effective_date: "2026-02-01",
			document_sha256: "a".repeat(64),
		},
		approval: {
			approver_name: "Test Approver",
			approver_designation: "Test Officer",
			approval_ref: "TICKET-TEST-100",
			approved_at: "2026-02-01T10:00:00Z",
		},
		operator_identity: "test-operator",
		reason: "Unit test synthetic manifest",
		rates: baseRates,
		...overrides,
	};
}

function createMockClient({
	scheduleRow = { id: 1, code: "ICDS_WB_CENTRE_236_STD", is_active: true },
	existingRates = [],
	latestBatch = null,
} = {}) {
	const queries = [];
	const client = {
		queries,
		async query(sql, params = []) {
			const normalizedSql = sql.replace(/\s+/g, " ").trim();
			queries.push({ sql: normalizedSql, params });

			if (normalizedSql === "BEGIN" || normalizedSql === "COMMIT" || normalizedSql === "ROLLBACK") {
				return { rows: [], rowCount: 0 };
			}
			if (normalizedSql.startsWith("SELECT id, code, is_active FROM public.schedules WHERE code =")) {
				return { rows: scheduleRow ? [scheduleRow] : [], rowCount: scheduleRow ? 1 : 0 };
			}
			if (normalizedSql.startsWith("SELECT pg_advisory_xact_lock")) {
				return { rows: [{ pg_advisory_xact_lock: "" }], rowCount: 1 };
			}
			if (normalizedSql.startsWith("SELECT id, code, is_active FROM public.schedules WHERE id =")) {
				return { rows: scheduleRow ? [scheduleRow] : [], rowCount: scheduleRow ? 1 : 0 };
			}
			if (normalizedSql.includes("FROM public.form_2_rates") && normalizedSql.includes("FOR UPDATE")) {
				return { rows: existingRates, rowCount: existingRates.length };
			}
			if (normalizedSql.includes("FROM public.form_2_rate_batches")) {
				return { rows: latestBatch ? [latestBatch] : [], rowCount: latestBatch ? 1 : 0 };
			}
			if (normalizedSql.startsWith("INSERT INTO public.form_2_rates")) {
				return { rows: [], rowCount: 1 };
			}
			if (normalizedSql.startsWith("UPDATE public.form_2_rates")) {
				return { rows: [], rowCount: 1 };
			}
			if (normalizedSql.startsWith("INSERT INTO public.form_2_rate_batches")) {
				return { rows: [{ id: 101 }], rowCount: 1 };
			}
			if (normalizedSql.startsWith("INSERT INTO public.admin_audit_log")) {
				return { rows: [{ id: 202 }], rowCount: 1 };
			}
			throw new Error(`Unexpected SQL in mock client: ${normalizedSql}`);
		},
	};
	return client;
}

test("8G-11-6 - 1. Migration 016 is registered, wrapper-compliant, and enforces SELECT-only app_user grants", () => {
	assert.ok(fs.existsSync(MIGRATION_016_PATH), "016_form2_rate_provenance.sql must exist");

	const idx15 = CANONICAL_MIGRATION_SEQUENCE.indexOf("015_immutable_billing_rate_snapshot.sql");
	const idx16 = CANONICAL_MIGRATION_SEQUENCE.indexOf("016_form2_rate_provenance.sql");
	assert.strictEqual(idx16, idx15 + 1);
	const idxHarness15 = CANONICAL_MIGRATIONS.indexOf("015_immutable_billing_rate_snapshot.sql");
	const idxHarness16 = CANONICAL_MIGRATIONS.indexOf("016_form2_rate_provenance.sql");
	assert.strictEqual(idxHarness16, idxHarness15 + 1);
	assert.ok(ALL_EXPECTED_TABLES.includes("form_2_rate_batches"));

	const sql = fs.readFileSync(MIGRATION_016_PATH, "utf8");
	assert.strictEqual(prepareMigrationExecutionSql("016_form2_rate_provenance.sql", sql), sql);
	assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.form_2_rate_batches/i);
	assert.match(sql, /'CLI_RATE_PROVISION'/);
	assert.match(sql, /GRANT SELECT ON public\.form_2_rate_batches TO app_user/i);
	assert.match(sql, /REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public\.form_2_rate_batches FROM app_user/i);
	assert.match(sql, /GRANT SELECT ON public\.form_2_rates TO app_user/i);
	assert.match(sql, /REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public\.form_2_rates FROM app_user/i);
	assert.doesNotMatch(sql, /GRANT[^;]*\bINSERT\b[^;]*\bform_2_rate_batches\b[^;]*\bapp_user\b/i);
});

test("8G-11-6 - 2. validateRateManifest enforces exact 12-row matrix, numeric bounds, and provenance/approval metadata", () => {
	const valid = validateRateManifest(buildSyntheticManifest());
	assert.strictEqual(valid.rates.length, 12);
	assert.match(valid.payloadSha256, /^[0-9a-f]{64}$/);

	// Incomplete (<12)
	const missingOne = buildSyntheticManifest();
	missingOne.rates.pop();
	assert.throws(() => validateRateManifest(missingOne), (err) => err.code === "INCOMPLETE_RATE_MANIFEST");

	// Duplicate slot (still length 12)
	const duplicateSlot = buildSyntheticManifest();
	duplicateSlot.rates[11] = { ...duplicateSlot.rates[0] };
	assert.throws(() => validateRateManifest(duplicateSlot), (err) => err.code === "DUPLICATE_RATE_SLOT");

	// Unsupported slot
	const badSlot = buildSyntheticManifest();
	badSlot.rates[0] = { ...badSlot.rates[0], category: "SUGAR" };
	assert.throws(() => validateRateManifest(badSlot), (err) => err.code === "INVALID_RATE_SLOT");

	// Max NUMERIC(10,2) boundary: 99999999.99 accepted; 100000000 rejected
	const maxBoundManifest = buildSyntheticManifest();
	maxBoundManifest.rates[0] = {
		...maxBoundManifest.rates[0],
		mother_rate: 99999999.99,
		child_rate: 99999999.99,
	};
	const maxBoundValid = validateRateManifest(maxBoundManifest);
	assert.strictEqual(maxBoundValid.rates[0].mother_rate, 99999999.99);

	// Negative / >2 decimals / >NUMERIC(10,2) / non-finite
	for (const badVal of [-0.01, 1.234, 100000000, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, "abc", null]) {
		const badRate = buildSyntheticManifest();
		badRate.rates[0] = { ...badRate.rates[0], mother_rate: badVal };
		assert.throws(() => validateRateManifest(badRate), (err) => err.code === "INVALID_RATE_VALUE");
	}

	// Missing provenance / invalid sha256 / missing approval / missing reason
	const badDocHash = buildSyntheticManifest();
	badDocHash.provenance.document_sha256 = "not-a-sha256";
	assert.throws(() => validateRateManifest(badDocHash), (err) => err.code === "INVALID_MANIFEST");

	const missingReason = buildSyntheticManifest({ reason: "   " });
	assert.throws(() => validateRateManifest(missingReason), (err) => err.code === "INVALID_MANIFEST");
});

test("8G-11-6 - 3. Fresh provisioning follows exact lock order, never touches months, and commits atomically", async () => {
	const manifest = buildSyntheticManifest();
	const client = createMockClient({ existingRates: [], latestBatch: null });

	const result = await provisionForm2Rates({ client, manifest, mode: "initial", dryRun: false });
	assert.strictEqual(result.status, "provisioned");
	assert.strictEqual(result.action, "insert");
	assert.strictEqual(result.batchType, "INITIAL");
	assert.strictEqual(result.auditOperation, "CLI_FORM2_RATE_PROVISION");
	assert.strictEqual(result.batchId, 101);
	assert.strictEqual(result.auditLogId, 202);

	const sqls = client.queries.map((q) => q.sql);
	const idxBegin = sqls.indexOf("BEGIN");
	const idxAdvLock = sqls.findIndex((s) => s.startsWith("SELECT pg_advisory_xact_lock(hashtext('snapshot_schedule_'"));
	const idxSchedShare = sqls.findIndex((s) => s.includes("FROM public.schedules WHERE id =") && s.includes("FOR SHARE"));
	const idxRatesUpd = sqls.findIndex((s) => s.includes("FROM public.form_2_rates") && s.includes("FOR UPDATE"));
	const idxCommit = sqls.indexOf("COMMIT");

	assert.ok(idxBegin > 0, "Unlocked schedule lookup must happen before BEGIN");
	assert.ok(idxBegin < idxAdvLock, "Advisory lock must follow BEGIN");
	assert.ok(idxAdvLock < idxSchedShare, "Advisory lock must precede schedules FOR SHARE");
	assert.ok(idxSchedShare < idxRatesUpd, "schedules FOR SHARE must precede form_2_rates FOR UPDATE");
	assert.ok(idxRatesUpd < idxCommit);

	// Never acquire month_lock or touch months
	assert.ok(!sqls.some((s) => s.includes("month_lock") || s.includes("FROM months") || s.includes("UPDATE months")));

	const rateInserts = client.queries.filter((q) => q.sql.startsWith("INSERT INTO public.form_2_rates"));
	assert.strictEqual(rateInserts.length, 12);
});

test("8G-11-6 - 4. Dry-run executes validation and locks then rolls back without committing", async () => {
	const manifest = buildSyntheticManifest();
	const client = createMockClient({ existingRates: [], latestBatch: null });

	const result = await provisionForm2Rates({ client, manifest, mode: "initial", dryRun: true });
	assert.strictEqual(result.status, "dry_run_verified");
	assert.strictEqual(result.batchId, null);
	assert.ok(client.queries.some((q) => q.sql === "ROLLBACK"));
	assert.ok(!client.queries.some((q) => q.sql === "COMMIT"));
});

test("8G-11-6 - 5. Idempotency, conflict, partial-set, and unaudited-remediation decision matrix", async () => {
	const manifest = buildSyntheticManifest();
	const validated = validateRateManifest(manifest);
	const matchingDbRows = validated.rates.map((r, i) => ({ id: i + 1, schedule_id: 1, ...r }));
	const matchingBatch = {
		id: 55,
		batch_type: "INITIAL",
		circular_ref: manifest.provenance.circular_ref,
		document_sha256: manifest.provenance.document_sha256,
		payload_sha256: validated.payloadSha256,
	};

	// Exact repeat -> idempotent no-op
	const noopClient = createMockClient({ existingRates: matchingDbRows, latestBatch: matchingBatch });
	const noopRes = await provisionForm2Rates({ client: noopClient, manifest, mode: "initial" });
	assert.strictEqual(noopRes.status, "idempotent_noop");
	assert.ok(!noopClient.queries.some((q) => q.sql.startsWith("INSERT") || q.sql.startsWith("UPDATE")));

	// Conflicting provenance in default mode -> fail closed
	const diffProvBatch = { ...matchingBatch, circular_ref: "OTHER-CIRCULAR" };
	const provConflictClient = createMockClient({ existingRates: matchingDbRows, latestBatch: diffProvBatch });
	await assert.rejects(
		() => provisionForm2Rates({ client: provConflictClient, manifest, mode: "initial" }),
		(err) => err.code === "PROVENANCE_CONFLICT",
	);

	// Conflicting rates in default mode -> fail closed; in update mode -> REVISION
	const changedManifest = buildSyntheticManifest();
	changedManifest.rates[0].mother_rate = 99.0;
	const conflictClient = createMockClient({ existingRates: matchingDbRows, latestBatch: matchingBatch });
	await assert.rejects(
		() => provisionForm2Rates({ client: conflictClient, manifest: changedManifest, mode: "initial" }),
		(err) => err.code === "RATE_SET_CONFLICT",
	);

	const updateClient = createMockClient({ existingRates: matchingDbRows, latestBatch: matchingBatch });
	const updateRes = await provisionForm2Rates({ client: updateClient, manifest: changedManifest, mode: "update" });
	assert.strictEqual(updateRes.status, "provisioned");
	assert.strictEqual(updateRes.batchType, "REVISION");
	assert.strictEqual(updateRes.auditOperation, "CLI_FORM2_RATE_UPDATE");

	// Partial rows -> fail closed in all modes
	for (const mode of ["initial", "update", "remediate"]) {
		const partialClient = createMockClient({ existingRates: matchingDbRows.slice(0, 11), latestBatch: null });
		await assert.rejects(
			() => provisionForm2Rates({ client: partialClient, manifest, mode }),
			(err) => err.code === "PARTIAL_RATE_SET_DETECTED",
		);
	}

	// Complete unaudited rows -> fail closed in initial & update; remediate succeeds
	for (const mode of ["initial", "update"]) {
		const unauditedClient = createMockClient({ existingRates: matchingDbRows, latestBatch: null });
		await assert.rejects(
			() => provisionForm2Rates({ client: unauditedClient, manifest, mode }),
			(err) => err.code === "UNAUDITED_EXISTING_RATES",
		);
	}
	const remediateClient = createMockClient({ existingRates: matchingDbRows, latestBatch: null });
	const remRes = await provisionForm2Rates({ client: remediateClient, manifest, mode: "remediate" });
	assert.strictEqual(remRes.status, "provisioned");
	assert.strictEqual(remRes.batchType, "REMEDIATION");
	assert.strictEqual(remRes.auditOperation, "CLI_FORM2_RATE_REMEDIATION_ATTESTED");
});

test("8G-11-6 - 6. CLI argument and mode validation rejects conflicting or unconfirmed flags", () => {
	const both = parseCliArgs(["--file", "m.json", "--allow-update", "--remediate-unaudited"]);
	assert.throws(() => resolveMode(both.values), (err) => err.code === "CONFLICTING_FLAGS");

	const unconfirmed = parseCliArgs(["--file", "m.json", "--remediate-unaudited"]);
	assert.throws(() => resolveMode(unconfirmed.values), (err) => err.code === "REMEDIATION_CONFIRMATION_REQUIRED");

	const confirmed = parseCliArgs(["--file", "m.json", "--remediate-unaudited", "--confirm-remediation"]);
	assert.strictEqual(resolveMode(confirmed.values), "remediate");

	assert.throws(() => loadAndValidateManifestFile(""), (err) => err.code === "MISSING_MANIFEST_FILE");
	assert.throws(
		() => loadAndValidateManifestFile("./does-not-exist-manifest.json"),
		(err) => err.code === "MANIFEST_FILE_NOT_FOUND",
	);
});
