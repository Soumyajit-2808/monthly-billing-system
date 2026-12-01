"use strict";

/**
 * Documentary Evidence Governance Service (8G-12A)
 *
 * Architecture C & Future 8G-12B Trust Boundary Notes:
 * - Under Architecture C, PostgreSQL DAC revocations (`app_user` SELECT-only)
 *   do not constrain a database-owner connection; CLI scripts must never be
 *   exposed to application workers or external clients.
 * - CLI `operator_identity` and `approver_name` are recorded administrative
 *   attributions/attestations, NOT independently authenticated identities or
 *   proof of government authorization.
 * - Verifying evidence (`UNVERIFIED -> VERIFIED`) records attestation only and
 *   does NOT activate evidence for any schedule.
 * - Future 8G-12B schedule activation MUST transactionally enforce VERIFIED
 *   status, scope compatibility, schedule applicability, and effective-date
 *   validity before updating `schedule_evidence_bindings` or
 *   `schedule_active_governance` (a foreign key alone does not prove status
 *   or scope compatibility).
 */

const crypto = require("node:crypto");

const VALID_EVIDENCE_SCOPES = new Set(["FORM_1_NORMS", "FORM_2_RATES", "COMBINED"]);
const VALID_EVIDENCE_STATUSES = new Set(["UNVERIFIED", "VERIFIED", "REJECTED"]);
const VALID_SCHEDULE_BINDING_SCOPES = new Set(["FORM_1_NORMS", "FORM_2_RATES"]);

function makeError(code, message) {
	const err = new Error(`${code}: ${message}`);
	err.code = code;
	return err;
}

function requireNonEmptyString(val, fieldName) {
	if (typeof val !== "string" || val.trim() === "") {
		throw makeError("INVALID_EVIDENCE_INPUT", `Missing or empty required field '${fieldName}'.`);
	}
	return val.trim();
}

function requirePositiveInt(val, fieldName) {
	const num = Number(val);
	if (!Number.isInteger(num) || num <= 0) {
		throw makeError("INVALID_EVIDENCE_INPUT", `Field '${fieldName}' must be a positive integer.`);
	}
	return num;
}

function requireIsoDate(val, fieldName) {
	const trimmed = requireNonEmptyString(val, fieldName);
	if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
		throw makeError("INVALID_EVIDENCE_INPUT", `Field '${fieldName}' must be an ISO date (YYYY-MM-DD).`);
	}
	const parsed = new Date(`${trimmed}T00:00:00Z`);
	if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
		throw makeError("INVALID_EVIDENCE_INPUT", `Field '${fieldName}' is not a valid calendar date.`);
	}
	return trimmed;
}

function requireIsoTimestamp(val, fieldName) {
	const trimmed = requireNonEmptyString(val, fieldName);
	const parsed = new Date(trimmed);
	if (Number.isNaN(parsed.getTime())) {
		throw makeError("INVALID_EVIDENCE_INPUT", `Field '${fieldName}' must be a valid ISO-8601 timestamp.`);
	}
	return parsed.toISOString();
}

function requireSha256Hex(val, fieldName) {
	const trimmed = requireNonEmptyString(val, fieldName).toLowerCase();
	if (!/^[0-9a-f]{64}$/.test(trimmed)) {
		throw makeError(
			"INVALID_DOCUMENT_SHA256",
			`Field '${fieldName}' must be a 64-character hexadecimal SHA-256 digest.`,
		);
	}
	return trimmed;
}

function validateEvidenceScope(scope, fieldName = "scope") {
	const normalized = requireNonEmptyString(scope, fieldName).toUpperCase();
	if (!VALID_EVIDENCE_SCOPES.has(normalized)) {
		throw makeError(
			"INVALID_EVIDENCE_SCOPE",
			`Unsupported evidence scope '${normalized}'. Allowed: FORM_1_NORMS, FORM_2_RATES, COMBINED.`,
		);
	}
	return normalized;
}

function validateEvidenceScopeCompatibility(evidenceScope, targetScope) {
	const normalizedEvidence = validateEvidenceScope(evidenceScope, "evidence.scope");
	const normalizedTarget = requireNonEmptyString(targetScope, "targetScope").toUpperCase();
	if (!VALID_SCHEDULE_BINDING_SCOPES.has(normalizedTarget)) {
		throw makeError(
			"INVALID_EVIDENCE_SCOPE",
			`Target binding scope must be FORM_1_NORMS or FORM_2_RATES, got '${normalizedTarget}'.`,
		);
	}
	if (normalizedEvidence !== "COMBINED" && normalizedEvidence !== normalizedTarget) {
		throw makeError(
			"EVIDENCE_SCOPE_MISMATCH",
			`Evidence scope '${normalizedEvidence}' cannot authorize '${normalizedTarget}'.`,
		);
	}
	return true;
}

function validateEvidenceTransition(fromStatus, toStatus) {
	if (fromStatus !== "UNVERIFIED" || !["VERIFIED", "REJECTED"].includes(toStatus)) {
		throw makeError(
			"INVALID_EVIDENCE_TRANSITION",
			`Cannot transition documentary evidence from '${fromStatus}' to '${toStatus}'.`,
		);
	}
}

function validateEvidenceRegistrationInput(input) {
	if (!input || typeof input !== "object" || Array.isArray(input)) {
		throw makeError("INVALID_EVIDENCE_INPUT", "Registration input must be an object.");
	}
	const scope = validateEvidenceScope(input.scope, "scope");
	const issuingAuthority = requireNonEmptyString(input.issuing_authority, "issuing_authority");
	const documentRef = requireNonEmptyString(input.document_ref, "document_ref");
	const issueDate = requireIsoDate(input.issue_date, "issue_date");
	const effectiveDate = requireIsoDate(input.effective_date, "effective_date");
	if (effectiveDate < issueDate) {
		throw makeError(
			"INVALID_EFFECTIVE_DATE",
			`effective_date (${effectiveDate}) cannot precede issue_date (${issueDate}).`,
		);
	}
	const documentSha256 = requireSha256Hex(input.document_sha256, "document_sha256");
	const operatorIdentity = requireNonEmptyString(input.operator_identity, "operator_identity");
	const reason = requireNonEmptyString(input.reason, "reason");

	return {
		scope,
		issuing_authority: issuingAuthority,
		document_ref: documentRef,
		issue_date: issueDate,
		effective_date: effectiveDate,
		document_sha256: documentSha256,
		operator_identity: operatorIdentity,
		reason,
	};
}

function validateVerificationInput(input) {
	if (!input || typeof input !== "object" || Array.isArray(input)) {
		throw makeError("INVALID_EVIDENCE_INPUT", "Verification input must be an object.");
	}
	const evidenceId = requirePositiveInt(input.evidence_id, "evidence_id");
	const approverName = requireNonEmptyString(input.approver_name, "approver_name");
	const approverDesignation = requireNonEmptyString(input.approver_designation, "approver_designation");
	const approvalRef = requireNonEmptyString(input.approval_ref, "approval_ref");
	const approvedAt = requireIsoTimestamp(input.approved_at, "approved_at");
	const operatorIdentity = requireNonEmptyString(input.operator_identity, "operator_identity");
	const reason = requireNonEmptyString(input.reason, "reason");

	return {
		evidence_id: evidenceId,
		approver_name: approverName,
		approver_designation: approverDesignation,
		approval_ref: approvalRef,
		approved_at: approvedAt,
		operator_identity: operatorIdentity,
		reason,
	};
}

function validateRejectionInput(input) {
	if (!input || typeof input !== "object" || Array.isArray(input)) {
		throw makeError("INVALID_EVIDENCE_INPUT", "Rejection input must be an object.");
	}
	const evidenceId = requirePositiveInt(input.evidence_id, "evidence_id");
	const operatorIdentity = requireNonEmptyString(input.operator_identity, "operator_identity");
	const reason = requireNonEmptyString(input.reason, "reason");
	return {
		evidence_id: evidenceId,
		operator_identity: operatorIdentity,
		reason,
	};
}

function normalizeBoundedDecimal(raw, fieldName, maxDecimals, maxValue) {
	if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean") {
		throw makeError("INVALID_NORM_VALUE", `Field '${fieldName}' must be a non-negative finite number.`);
	}
	const num = Number(raw);
	if (!Number.isFinite(num) || num < 0 || num > maxValue) {
		throw makeError("INVALID_NORM_VALUE", `Field '${fieldName}' is out of allowed range [0, ${maxValue}].`);
	}
	const factor = 10 ** maxDecimals;
	const scaled = num * factor;
	if (Math.abs(Math.round(scaled) - scaled) > 1e-9) {
		throw makeError("INVALID_NORM_VALUE", `Field '${fieldName}' cannot exceed ${maxDecimals} decimal places.`);
	}
	return Number((Math.round(scaled) / factor).toFixed(maxDecimals));
}

function validateForm1NormValues(norms) {
	if (!norms || typeof norms !== "object" || Array.isArray(norms)) {
		throw makeError("INVALID_NORM_VALUE", "Form 1 norms must be an object.");
	}
	const normalized = {
		rice_mother: normalizeBoundedDecimal(norms.rice_mother, "rice_mother", 3, 9999999.999),
		rice_child: normalizeBoundedDecimal(norms.rice_child, "rice_child", 3, 9999999.999),
		dal_group2_person: normalizeBoundedDecimal(norms.dal_group2_person, "dal_group2_person", 3, 9999999.999),
		oil_person_ml: normalizeBoundedDecimal(norms.oil_person_ml, "oil_person_ml", 2, 99999999.99),
		salt_person: normalizeBoundedDecimal(norms.salt_person, "salt_person", 3, 9999999.999),
	};
	const groups = Array.isArray(norms.dal_applicable_groups)
		? norms.dal_applicable_groups.map((g) => String(g || "").toUpperCase().trim()).filter(Boolean)
		: ["GROUP_2"];
	if (groups.length === 0 || groups.some((g) => !["GROUP_1", "GROUP_2", "SUNDAY"].includes(g))) {
		throw makeError("INVALID_NORM_VALUE", "dal_applicable_groups contains invalid group names.");
	}
	const canonical = {
		...normalized,
		dal_applicable_groups: [...new Set(groups)].sort(),
	};
	const normsSha256 = crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
	return { ...canonical, norms_sha256: normsSha256 };
}

function pad2(n) {
	return String(n).padStart(2, "0");
}

function normalizeCalendarDate(val, fieldName) {
	if (val instanceof Date) {
		if (Number.isNaN(val.getTime())) {
			throw makeError("INVALID_EFFECTIVE_DATE", `Field '${fieldName}' is not a valid Date.`);
		}
		// node-postgres (pg) parses PostgreSQL DATE columns as local-midnight Date objects.
		// Using local components when local time is midnight prevents UTC-offset shifts
		// (e.g. 2026-02-01 00:00:00 IST -> 2026-01-31 UTC). If UTC time is midnight while
		// local time is not (e.g. new Date("2026-02-01")), use UTC components.
		const isLocalMidnight =
			val.getHours() === 0 &&
			val.getMinutes() === 0 &&
			val.getSeconds() === 0 &&
			val.getMilliseconds() === 0;
		const isUtcMidnight =
			val.getUTCHours() === 0 &&
			val.getUTCMinutes() === 0 &&
			val.getUTCSeconds() === 0 &&
			val.getUTCMilliseconds() === 0;
		const useUtc = !isLocalMidnight && isUtcMidnight;
		const year = useUtc ? val.getUTCFullYear() : val.getFullYear();
		const month = (useUtc ? val.getUTCMonth() : val.getMonth()) + 1;
		const day = useUtc ? val.getUTCDate() : val.getDate();
		return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
	}
	if (typeof val === "string") {
		const trimmed = val.trim();
		if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
			throw makeError(
				"INVALID_EFFECTIVE_DATE",
				`Field '${fieldName}' must be an ISO date (YYYY-MM-DD) or valid Date.`,
			);
		}
		const parsed = new Date(`${trimmed}T00:00:00Z`);
		if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
			throw makeError("INVALID_EFFECTIVE_DATE", `Field '${fieldName}' is not a valid calendar date.`);
		}
		return trimmed;
	}
	throw makeError(
		"INVALID_EFFECTIVE_DATE",
		`Field '${fieldName}' must be an ISO date (YYYY-MM-DD) or valid Date.`,
	);
}

/**
 * Deterministic calendar-date normalization (`YYYY-MM-DD`):
 * - ISO `YYYY-MM-DD` strings are validated as strict calendar dates.
 * - `Date` objects: local-midnight `Date`s (how `node-postgres` parses `DATE`
 *   columns) use local calendar components so UTC-offset hosts never shift the
 *   date; UTC-midnight `Date`s (e.g. `new Date("2026-02-01")`) use UTC components.
 * - `validateScheduleApplicability` defaults `referenceDate` to the current UTC
 *   calendar date (`new Date().toISOString().slice(0, 10)`) so default checks do
 *   not vary with the Node.js host's local timezone.
 */
function validateScheduleApplicability({
	evidence,
	schedule,
	targetScope,
	currentActiveEffectiveDate = null,
	referenceDate = new Date().toISOString().slice(0, 10),
	allowBackdatedOverride = false,
}) {
	if (!schedule || schedule.is_active !== true) {
		throw makeError("SCHEDULE_INACTIVE", "Target schedule is missing or inactive.");
	}
	if (!evidence || evidence.evidence_status !== "VERIFIED") {
		throw makeError(
			"UNVERIFIED_EVIDENCE",
			"Documentary evidence must be in VERIFIED state before schedule activation.",
		);
	}
	validateEvidenceScopeCompatibility(evidence.scope, targetScope);

	const effDate = normalizeCalendarDate(evidence.effective_date, "evidence.effective_date");
	const refDate = normalizeCalendarDate(referenceDate, "referenceDate");
	if (effDate > refDate) {
		throw makeError(
			"FUTURE_EFFECTIVE_DATE",
			`Evidence effective_date (${effDate}) is in the future relative to ${refDate}.`,
		);
	}
	if (currentActiveEffectiveDate !== null && currentActiveEffectiveDate !== undefined) {
		const activeEffDate = normalizeCalendarDate(
			currentActiveEffectiveDate,
			"currentActiveEffectiveDate",
		);
		if (!allowBackdatedOverride && effDate < activeEffDate) {
			throw makeError(
				"EFFECTIVE_DATE_CONFLICT",
				`Evidence effective_date (${effDate}) precedes currently active effective_date (${activeEffDate}).`,
			);
		}
	}
	return true;
}

async function registerDocumentaryEvidence({ client, input, dryRun = false }) {
	if (!client || typeof client.query !== "function") {
		throw makeError("INVALID_CLIENT", "A connected PostgreSQL client is required.");
	}
	const validated = validateEvidenceRegistrationInput(input);

	let inTransaction = false;
	try {
		await client.query("BEGIN");
		inTransaction = true;

		const dupRes = await client.query(
			`SELECT id FROM public.documentary_evidence
			 WHERE scope = $1
			   AND LOWER(TRIM(issuing_authority)) = LOWER(TRIM($2))
			   AND LOWER(TRIM(document_ref)) = LOWER(TRIM($3))
			   AND document_sha256 = $4`,
			[
				validated.scope,
				validated.issuing_authority,
				validated.document_ref,
				validated.document_sha256,
			],
		);
		if (dupRes.rows.length > 0) {
			throw makeError(
				"DUPLICATE_DOCUMENTARY_EVIDENCE",
				`Documentary evidence already registered under ID ${dupRes.rows[0].id}.`,
			);
		}

		const insertRes = await client.query(
			`INSERT INTO public.documentary_evidence (
				scope, evidence_status, issuing_authority, document_ref,
				issue_date, effective_date, document_sha256,
				registered_by_operator, registration_reason
			) VALUES ($1, 'UNVERIFIED', $2, $3, $4, $5, $6, $7, $8)
			RETURNING *`,
			[
				validated.scope,
				validated.issuing_authority,
				validated.document_ref,
				validated.issue_date,
				validated.effective_date,
				validated.document_sha256,
				validated.operator_identity,
				validated.reason,
			],
		);
		const evidence = insertRes.rows[0];

		const eventRes = await client.query(
			`INSERT INTO public.documentary_evidence_events (
				evidence_id, from_status, to_status, actor_identity, reason, metadata
			) VALUES ($1, NULL, 'UNVERIFIED', $2, $3, $4::jsonb)
			RETURNING id`,
			[
				evidence.id,
				validated.operator_identity,
				validated.reason,
				JSON.stringify({
					scope: validated.scope,
					document_ref: validated.document_ref,
					document_sha256: validated.document_sha256,
				}),
			],
		);

		const auditRes = await client.query(
			`INSERT INTO public.admin_audit_log (
				actor_user_id, actor_attribution_type, operation, old_data, new_data, reason, metadata
			) VALUES (NULL, 'CLI_RATE_PROVISION', 'CLI_EVIDENCE_REGISTER', NULL, $1::jsonb, $2, $3::jsonb)
			RETURNING id`,
			[
				JSON.stringify({
					evidence_id: evidence.id,
					scope: validated.scope,
					evidence_status: "UNVERIFIED",
					issuing_authority: validated.issuing_authority,
					document_ref: validated.document_ref,
					issue_date: validated.issue_date,
					effective_date: validated.effective_date,
					document_sha256: validated.document_sha256,
				}),
				validated.reason,
				JSON.stringify({
					evidence_id: evidence.id,
					event_id: eventRes.rows[0].id,
					operator_identity: validated.operator_identity,
				}),
			],
		);

		if (dryRun) {
			await client.query("ROLLBACK");
			inTransaction = false;
			return { status: "dry_run_verified", action: "register", evidence: null, auditLogId: null };
		}

		await client.query("COMMIT");
		inTransaction = false;
		return {
			status: "registered",
			action: "register",
			evidence,
			eventId: eventRes.rows[0].id,
			auditLogId: auditRes.rows[0].id,
		};
	} catch (err) {
		if (inTransaction) {
			await client.query("ROLLBACK").catch(() => {});
		}
		if (err && err.code === "23505" && err.constraint === "uq_doc_evidence_identity") {
			throw makeError(
				"DUPLICATE_DOCUMENTARY_EVIDENCE",
				"Documentary evidence with the same scope, issuing_authority, document_ref, and document_sha256 is already registered.",
			);
		}
		throw err;
	}
}

async function verifyDocumentaryEvidence({ client, input, dryRun = false }) {
	if (!client || typeof client.query !== "function") {
		throw makeError("INVALID_CLIENT", "A connected PostgreSQL client is required.");
	}
	const validated = validateVerificationInput(input);

	let inTransaction = false;
	try {
		await client.query("BEGIN");
		inTransaction = true;

		// Lock order for evidence verification: evidence_lock -> documentary_evidence FOR UPDATE
		await client.query("SELECT pg_advisory_xact_lock(hashtext('evidence_lock'), $1)", [
			validated.evidence_id,
		]);

		const existingRes = await client.query(
			"SELECT * FROM public.documentary_evidence WHERE id = $1 FOR UPDATE",
			[validated.evidence_id],
		);
		if (existingRes.rows.length === 0) {
			throw makeError("EVIDENCE_NOT_FOUND", `Documentary evidence ID ${validated.evidence_id} not found.`);
		}
		const existing = existingRes.rows[0];
		validateEvidenceTransition(existing.evidence_status, "VERIFIED");

		const registeredByNormalized = String(existing.registered_by_operator || "").trim().toLowerCase();
		if (!registeredByNormalized) {
			throw makeError(
				"INVALID_EVIDENCE_INPUT",
				"Existing documentary evidence record has a missing or empty registered_by_operator.",
			);
		}
		if (validated.approver_name.toLowerCase() === registeredByNormalized) {
			throw makeError(
				"SEPARATION_OF_DUTIES_VIOLATION",
				"Approver identity must be distinct from the operator who registered the evidence.",
			);
		}
		if (validated.operator_identity.toLowerCase() === registeredByNormalized) {
			throw makeError(
				"SEPARATION_OF_DUTIES_VIOLATION",
				"Verifying operator identity must be distinct from the operator who registered the evidence.",
			);
		}

		const updateRes = await client.query(
			`UPDATE public.documentary_evidence
			 SET evidence_status = 'VERIFIED',
			     approver_name = $2,
			     approver_designation = $3,
			     approval_ref = $4,
			     approved_at = $5,
			     verified_by_operator = $6,
			     status_updated_at = CURRENT_TIMESTAMP
			 WHERE id = $1
			 RETURNING *`,
			[
				validated.evidence_id,
				validated.approver_name,
				validated.approver_designation,
				validated.approval_ref,
				validated.approved_at,
				validated.operator_identity,
			],
		);
		const updated = updateRes.rows[0];

		const eventRes = await client.query(
			`INSERT INTO public.documentary_evidence_events (
				evidence_id, from_status, to_status, actor_identity, reason, metadata
			) VALUES ($1, 'UNVERIFIED', 'VERIFIED', $2, $3, $4::jsonb)
			RETURNING id`,
			[
				validated.evidence_id,
				validated.operator_identity,
				validated.reason,
				JSON.stringify({
					approver_name: validated.approver_name,
					approver_designation: validated.approver_designation,
					approval_ref: validated.approval_ref,
					approved_at: validated.approved_at,
				}),
			],
		);

		const auditRes = await client.query(
			`INSERT INTO public.admin_audit_log (
				actor_user_id, actor_attribution_type, operation, old_data, new_data, reason, metadata
			) VALUES (NULL, 'CLI_RATE_PROVISION', 'CLI_EVIDENCE_VERIFY', $1::jsonb, $2::jsonb, $3, $4::jsonb)
			RETURNING id`,
			[
				JSON.stringify({ evidence_id: existing.id, evidence_status: existing.evidence_status }),
				JSON.stringify({
					evidence_id: updated.id,
					evidence_status: "VERIFIED",
					approver_name: validated.approver_name,
					approver_designation: validated.approver_designation,
					approval_ref: validated.approval_ref,
					approved_at: validated.approved_at,
				}),
				validated.reason,
				JSON.stringify({
					evidence_id: updated.id,
					event_id: eventRes.rows[0].id,
					operator_identity: validated.operator_identity,
				}),
			],
		);

		if (dryRun) {
			await client.query("ROLLBACK");
			inTransaction = false;
			return { status: "dry_run_verified", action: "verify", evidence: null, auditLogId: null };
		}

		await client.query("COMMIT");
		inTransaction = false;
		return {
			status: "verified",
			action: "verify",
			evidence: updated,
			eventId: eventRes.rows[0].id,
			auditLogId: auditRes.rows[0].id,
		};
	} catch (err) {
		if (inTransaction) {
			await client.query("ROLLBACK").catch(() => {});
		}
		throw err;
	}
}

async function rejectDocumentaryEvidence({ client, input, dryRun = false }) {
	if (!client || typeof client.query !== "function") {
		throw makeError("INVALID_CLIENT", "A connected PostgreSQL client is required.");
	}
	const validated = validateRejectionInput(input);

	let inTransaction = false;
	try {
		await client.query("BEGIN");
		inTransaction = true;

		// Lock order for evidence rejection: evidence_lock -> documentary_evidence FOR UPDATE
		await client.query("SELECT pg_advisory_xact_lock(hashtext('evidence_lock'), $1)", [
			validated.evidence_id,
		]);

		const existingRes = await client.query(
			"SELECT * FROM public.documentary_evidence WHERE id = $1 FOR UPDATE",
			[validated.evidence_id],
		);
		if (existingRes.rows.length === 0) {
			throw makeError("EVIDENCE_NOT_FOUND", `Documentary evidence ID ${validated.evidence_id} not found.`);
		}
		const existing = existingRes.rows[0];
		validateEvidenceTransition(existing.evidence_status, "REJECTED");

		const updateRes = await client.query(
			`UPDATE public.documentary_evidence
			 SET evidence_status = 'REJECTED',
			     rejection_reason = $2,
			     rejected_by_operator = $3,
			     rejected_at = CURRENT_TIMESTAMP,
			     status_updated_at = CURRENT_TIMESTAMP
			 WHERE id = $1
			 RETURNING *`,
			[validated.evidence_id, validated.reason, validated.operator_identity],
		);
		const updated = updateRes.rows[0];

		const eventRes = await client.query(
			`INSERT INTO public.documentary_evidence_events (
				evidence_id, from_status, to_status, actor_identity, reason, metadata
			) VALUES ($1, 'UNVERIFIED', 'REJECTED', $2, $3, '{}'::jsonb)
			RETURNING id`,
			[validated.evidence_id, validated.operator_identity, validated.reason],
		);

		const auditRes = await client.query(
			`INSERT INTO public.admin_audit_log (
				actor_user_id, actor_attribution_type, operation, old_data, new_data, reason, metadata
			) VALUES (NULL, 'CLI_RATE_PROVISION', 'CLI_EVIDENCE_REJECT', $1::jsonb, $2::jsonb, $3, $4::jsonb)
			RETURNING id`,
			[
				JSON.stringify({ evidence_id: existing.id, evidence_status: existing.evidence_status }),
				JSON.stringify({
					evidence_id: updated.id,
					evidence_status: "REJECTED",
					rejection_reason: validated.reason,
				}),
				validated.reason,
				JSON.stringify({
					evidence_id: updated.id,
					event_id: eventRes.rows[0].id,
					operator_identity: validated.operator_identity,
				}),
			],
		);

		if (dryRun) {
			await client.query("ROLLBACK");
			inTransaction = false;
			return { status: "dry_run_verified", action: "reject", evidence: null, auditLogId: null };
		}

		await client.query("COMMIT");
		inTransaction = false;
		return {
			status: "rejected",
			action: "reject",
			evidence: updated,
			eventId: eventRes.rows[0].id,
			auditLogId: auditRes.rows[0].id,
		};
	} catch (err) {
		if (inTransaction) {
			await client.query("ROLLBACK").catch(() => {});
		}
		throw err;
	}
}

async function inspectDocumentaryEvidence({ client, evidenceId = null }) {
	if (!client || typeof client.query !== "function") {
		throw makeError("INVALID_CLIENT", "A connected PostgreSQL client is required.");
	}
	if (evidenceId !== null && evidenceId !== undefined) {
		const id = requirePositiveInt(evidenceId, "evidence_id");
		const evRes = await client.query("SELECT * FROM public.documentary_evidence WHERE id = $1", [id]);
		if (evRes.rows.length === 0) {
			throw makeError("EVIDENCE_NOT_FOUND", `Documentary evidence ID ${id} not found.`);
		}
		const eventsRes = await client.query(
			"SELECT * FROM public.documentary_evidence_events WHERE evidence_id = $1 ORDER BY created_at ASC, id ASC",
			[id],
		);
		const bindingsRes = await client.query(
			"SELECT * FROM public.schedule_evidence_bindings WHERE evidence_id = $1 ORDER BY activated_at DESC, id DESC",
			[id],
		);
		return {
			evidence: evRes.rows[0],
			events: eventsRes.rows,
			bindings: bindingsRes.rows,
		};
	}
	const listRes = await client.query(
		"SELECT id, scope, evidence_status, issuing_authority, document_ref, issue_date, effective_date, created_at FROM public.documentary_evidence ORDER BY id ASC",
	);
	return { records: listRes.rows };
}

module.exports = {
	VALID_EVIDENCE_SCOPES,
	VALID_EVIDENCE_STATUSES,
	VALID_SCHEDULE_BINDING_SCOPES,
	requirePositiveInt,
	normalizeCalendarDate,
	validateEvidenceScope,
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
	inspectDocumentaryEvidence,
};
