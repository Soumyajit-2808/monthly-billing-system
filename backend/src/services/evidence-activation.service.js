"use strict";

/**
 * Transactional Evidence Activation Service (8G-12B)
 *
 * Implements deadlock-safe, atomic activation of:
 * - Form 1 norm sets (`form_1_norm_sets` + `schedule_evidence_bindings` + `schedule_active_governance`)
 * - Form 2 rate batches (`form_2_rates` + `form_2_rate_batches` + `schedule_evidence_bindings` + `schedule_active_governance`)
 *
 * Deterministic Lock Order (compatible with fn_submit_month & provisionForm2Rates):
 *   1. Unlocked schedule lookup by code
 *   2. BEGIN
 *   3. pg_advisory_xact_lock(hashtext('snapshot_schedule_' || schedule_id::TEXT))
 *   4. pg_advisory_xact_lock(hashtext('evidence_lock'), evidence_id)  [when evidence_id != null]
 *   5. SELECT ... FROM schedules WHERE id = $1 FOR SHARE
 *   6. SELECT ... FROM documentary_evidence WHERE id = $1 FOR SHARE
 *   7. SELECT ... FROM schedule_active_governance / schedule_evidence_bindings FOR UPDATE
 *   8. SELECT ... FROM form_2_rates WHERE schedule_id = $1 ORDER BY ... FOR UPDATE  [Form 2]
 *
 * Never acquires month_lock or locks months.
 * Never converts LEGACY_UNVERIFIED or UNLINKED_PROVISIONING batches into VERIFIED_EVIDENCE.
 */

const {
	requirePositiveInt,
	validateForm1NormValues,
	validateScheduleApplicability,
	normalizeCalendarDate,
} = require("./evidence-governance.service");
const {
	REQUIRED_RATE_SLOTS,
	normalizeMonetaryRate,
	validateRateManifest,
	computePayloadSha256,
} = require("./rate-provisioning.service");

const REQUIRED_SLOT_KEYS = new Set(
	REQUIRED_RATE_SLOTS.map((s) => `${s.rate_status}|${s.menu_group}|${s.category}`),
);

function makeError(code, message) {
	const err = new Error(`${code}: ${message}`);
	err.code = code;
	return err;
}

function requireNonEmptyString(val, fieldName) {
	if (typeof val !== "string" || val.trim() === "") {
		throw makeError("INVALID_ACTIVATION_INPUT", `Missing or empty required field '${fieldName}'.`);
	}
	return val.trim();
}

function validateForm1ActivationInput(input) {
	if (!input || typeof input !== "object" || Array.isArray(input)) {
		throw makeError("INVALID_ACTIVATION_INPUT", "Form 1 activation input must be an object.");
	}
	const scheduleCode = requireNonEmptyString(input.schedule_code, "schedule_code");
	const evidenceId = requirePositiveInt(input.evidence_id, "evidence_id");
	const norms = validateForm1NormValues(input.norms);
	const operatorIdentity = requireNonEmptyString(input.operator_identity, "operator_identity");
	const reason = requireNonEmptyString(input.reason, "reason");
	const allowBackdatedOverride = Boolean(input.allow_backdated_override);

	return {
		schedule_code: scheduleCode,
		evidence_id: evidenceId,
		norms,
		operator_identity: operatorIdentity,
		reason,
		allow_backdated_override: allowBackdatedOverride,
	};
}

function validateComplete12SlotMatrix(rawRates) {
	if (!Array.isArray(rawRates) || rawRates.length !== REQUIRED_RATE_SLOTS.length) {
		throw makeError(
			"INCOMPLETE_RATE_MATRIX",
			`Form 2 activation requires exactly ${REQUIRED_RATE_SLOTS.length} rate slots.`,
		);
	}
	const seen = new Set();
	const normalized = [];
	for (let i = 0; i < rawRates.length; i += 1) {
		const row = rawRates[i];
		if (!row || typeof row !== "object") {
			throw makeError("INCOMPLETE_RATE_MATRIX", `Rate row ${i} must be an object.`);
		}
		const rateStatus = String(row.rate_status || "").trim().toUpperCase();
		const menuGroup = String(row.menu_group || "").trim().toUpperCase();
		const category = String(row.category || "").trim().toUpperCase();
		const key = `${rateStatus}|${menuGroup}|${category}`;
		if (!REQUIRED_SLOT_KEYS.has(key)) {
			throw makeError("INVALID_RATE_SLOT", `Unsupported rate slot '${key}' at index ${i}.`);
		}
		if (seen.has(key)) {
			throw makeError("DUPLICATE_RATE_SLOT", `Duplicate rate slot '${key}' at index ${i}.`);
		}
		seen.add(key);

		const motherRate = normalizeMonetaryRate(row.mother_rate, `${key}.mother_rate`);
		const childRate = normalizeMonetaryRate(row.child_rate, `${key}.child_rate`);
		normalized.push({
			rate_status: rateStatus,
			menu_group: menuGroup,
			category,
			mother_rate: motherRate,
			child_rate: childRate,
		});
	}
	if (seen.size !== REQUIRED_RATE_SLOTS.length) {
		throw makeError("INCOMPLETE_RATE_MATRIX", "Form 2 rate matrix does not cover all 12 required slots.");
	}
	return normalized.sort((a, b) =>
		`${a.rate_status}|${a.menu_group}|${a.category}`.localeCompare(
			`${b.rate_status}|${b.menu_group}|${b.category}`,
		),
	);
}

function validateForm2ActivationInput(input) {
	if (!input || typeof input !== "object" || Array.isArray(input)) {
		throw makeError("INVALID_ACTIVATION_INPUT", "Form 2 activation input must be an object.");
	}
	const scheduleCode = requireNonEmptyString(input.schedule_code, "schedule_code");
	const operatorIdentity = requireNonEmptyString(input.operator_identity, "operator_identity");
	const reason = requireNonEmptyString(input.reason, "reason");
	const allowBackdatedOverride = Boolean(input.allow_backdated_override);

	if (input.batch_id !== undefined && input.batch_id !== null) {
		const batchId = requirePositiveInt(input.batch_id, "batch_id");
		return {
			mode: "existing_batch",
			schedule_code: scheduleCode,
			batch_id: batchId,
			require_verified_evidence: input.require_verified_evidence !== false,
			operator_identity: operatorIdentity,
			reason,
			allow_backdated_override: allowBackdatedOverride,
		};
	}

	const evidenceId = requirePositiveInt(input.evidence_id, "evidence_id");
	const normalizedRates = validateComplete12SlotMatrix(input.rates);
	const payloadSha256 = computePayloadSha256(normalizedRates);
	return {
		mode: "new_evidence_batch",
		schedule_code: scheduleCode,
		evidence_id: evidenceId,
		rates: normalizedRates,
		payload_sha256: payloadSha256,
		operator_identity: operatorIdentity,
		reason,
		allow_backdated_override: allowBackdatedOverride,
	};
}

async function supersedeAndInsertBinding({
	client,
	scheduleId,
	scopeType,
	evidenceId,
	operatorIdentity,
	reason,
	activeBinding,
}) {
	const seqRes = await client.query(
		"SELECT nextval(pg_get_serial_sequence('public.schedule_evidence_bindings', 'id')) AS next_id",
	);
	const newBindingId = seqRes.rows[0].next_id;

	if (activeBinding) {
		await client.query(
			`UPDATE public.schedule_evidence_bindings
			 SET binding_status = 'SUPERSEDED',
			     superseded_by_binding_id = $1,
			     superseded_at = CURRENT_TIMESTAMP
			 WHERE id = $2`,
			[newBindingId, activeBinding.id],
		);
	}

	await client.query(
		`INSERT INTO public.schedule_evidence_bindings (
			id, schedule_id, scope_type, evidence_id, binding_status,
			activated_by_operator, activation_reason
		) VALUES ($1, $2, $3, $4, 'ACTIVE', $5, $6)`,
		[newBindingId, scheduleId, scopeType, evidenceId, operatorIdentity, reason],
	);

	return newBindingId;
}

async function activateForm1NormSet({
	client,
	input,
	dryRun = false,
	referenceDate = new Date().toISOString().slice(0, 10),
}) {
	if (!client || typeof client.query !== "function") {
		throw makeError("INVALID_CLIENT", "A connected PostgreSQL client is required.");
	}
	const validated = validateForm1ActivationInput(input);

	// 1. Unlocked schedule lookup
	const schedLookup = await client.query(
		"SELECT id, code, is_active FROM public.schedules WHERE code = $1",
		[validated.schedule_code],
	);
	if (schedLookup.rows.length === 0) {
		throw makeError("SCHEDULE_NOT_FOUND", `Schedule '${validated.schedule_code}' does not exist.`);
	}
	const scheduleId = schedLookup.rows[0].id;
	if (schedLookup.rows[0].is_active !== true) {
		throw makeError("SCHEDULE_INACTIVE", `Schedule '${validated.schedule_code}' is not active.`);
	}

	let inTransaction = false;
	try {
		// 2. Begin transaction
		await client.query("BEGIN");
		inTransaction = true;

		// 3. Deterministic lock order: snapshot_schedule_<id> -> evidence_lock
		await client.query(
			"SELECT pg_advisory_xact_lock(hashtext('snapshot_schedule_' || $1::TEXT))",
			[scheduleId],
		);
		await client.query(
			"SELECT pg_advisory_xact_lock(hashtext('evidence_lock'), $1)",
			[validated.evidence_id],
		);

		// 4. Lock schedule FOR SHARE and evidence FOR SHARE
		const schedRes = await client.query(
			"SELECT id, code, is_active FROM public.schedules WHERE id = $1 FOR SHARE",
			[scheduleId],
		);
		const schedule = schedRes.rows[0] || null;

		const evRes = await client.query(
			"SELECT * FROM public.documentary_evidence WHERE id = $1 FOR SHARE",
			[validated.evidence_id],
		);
		if (evRes.rows.length === 0) {
			throw makeError("EVIDENCE_NOT_FOUND", `Documentary evidence ID ${validated.evidence_id} not found.`);
		}
		const evidence = evRes.rows[0];

		// 5. Lock governance & active binding FOR UPDATE
		const govRes = await client.query(
			"SELECT * FROM public.schedule_active_governance WHERE schedule_id = $1 FOR UPDATE",
			[scheduleId],
		);
		const prevGov = govRes.rows[0] || null;

		const bindingRes = await client.query(
			`SELECT sb.*, ev.effective_date AS active_effective_date
			 FROM public.schedule_evidence_bindings sb
			 JOIN public.documentary_evidence ev ON ev.id = sb.evidence_id
			 WHERE sb.schedule_id = $1
			   AND sb.scope_type = 'FORM_1_NORMS'
			   AND sb.binding_status = 'ACTIVE'
			 FOR UPDATE OF sb`,
			[scheduleId],
		);
		const activeBinding = bindingRes.rows[0] || null;

		// 6. Recheck evidence status, scope, schedule, and effective date under locks
		validateScheduleApplicability({
			evidence,
			schedule,
			targetScope: "FORM_1_NORMS",
			currentActiveEffectiveDate: activeBinding ? activeBinding.active_effective_date : null,
			referenceDate,
			allowBackdatedOverride: validated.allow_backdated_override,
		});

		// 7. Insert immutable Form 1 norm set
		const normRes = await client.query(
			`INSERT INTO public.form_1_norm_sets (
				schedule_id, evidence_id, rice_mother, rice_child, dal_group2_person,
				oil_person_ml, salt_person, dal_applicable_groups, norms_sha256, created_by_operator
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)
			RETURNING *`,
			[
				scheduleId,
				validated.evidence_id,
				validated.norms.rice_mother,
				validated.norms.rice_child,
				validated.norms.dal_group2_person,
				validated.norms.oil_person_ml,
				validated.norms.salt_person,
				JSON.stringify(validated.norms.dal_applicable_groups),
				validated.norms.norms_sha256,
				validated.operator_identity,
			],
		);
		const normSet = normRes.rows[0];

		// 8. Supersede prior ACTIVE binding (if any) and insert new ACTIVE binding
		const newBindingId = await supersedeAndInsertBinding({
			client,
			scheduleId,
			scopeType: "FORM_1_NORMS",
			evidenceId: validated.evidence_id,
			operatorIdentity: validated.operator_identity,
			reason: validated.reason,
			activeBinding,
		});

		// 9. Atomically update schedule_active_governance
		await client.query(
			`INSERT INTO public.schedule_active_governance (
				schedule_id, active_form1_norm_set_id, updated_by_operator, updated_at
			) VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
			ON CONFLICT (schedule_id) DO UPDATE
			SET active_form1_norm_set_id = EXCLUDED.active_form1_norm_set_id,
			    updated_by_operator = EXCLUDED.updated_by_operator,
			    updated_at = CURRENT_TIMESTAMP`,
			[scheduleId, normSet.id, validated.operator_identity],
		);

		// 10. Record audit log
		const auditRes = await client.query(
			`INSERT INTO public.admin_audit_log (
				actor_user_id, actor_attribution_type, operation, old_data, new_data, reason, metadata
			) VALUES (NULL, 'CLI_RATE_PROVISION', 'CLI_FORM1_NORM_ACTIVATE', $1::jsonb, $2::jsonb, $3, $4::jsonb)
			RETURNING id`,
			[
				JSON.stringify({
					schedule_id: scheduleId,
					previous_form1_norm_set_id: prevGov ? prevGov.active_form1_norm_set_id : null,
					previous_binding_id: activeBinding ? activeBinding.id : null,
				}),
				JSON.stringify({
					schedule_id: scheduleId,
					active_form1_norm_set_id: normSet.id,
					evidence_id: validated.evidence_id,
					norms_sha256: validated.norms.norms_sha256,
					binding_id: newBindingId,
				}),
				validated.reason,
				JSON.stringify({
					schedule_code: validated.schedule_code,
					operator_identity: validated.operator_identity,
				}),
			],
		);

		if (dryRun) {
			await client.query("ROLLBACK");
			inTransaction = false;
			return {
				status: "dry_run_verified",
				action: "activate_form1",
				scheduleId,
				scheduleCode: validated.schedule_code,
				normSet: null,
				bindingId: null,
				auditLogId: null,
			};
		}

		await client.query("COMMIT");
		inTransaction = false;
		return {
			status: "activated",
			action: "activate_form1",
			scheduleId,
			scheduleCode: validated.schedule_code,
			normSet,
			bindingId: newBindingId,
			auditLogId: auditRes.rows[0].id,
		};
	} catch (err) {
		if (inTransaction) {
			await client.query("ROLLBACK").catch(() => {});
		}
		throw err;
	}
}

async function upsertForm2RatesForSchedule(client, scheduleId, sortedRates) {
	const existingRes = await client.query(
		`SELECT id, category, rate_status, schedule_id, menu_group, mother_rate, child_rate
		 FROM public.form_2_rates
		 WHERE schedule_id = $1
		 ORDER BY rate_status, menu_group, category
		 FOR UPDATE`,
		[scheduleId],
	);

	if (existingRes.rows.length === 0) {
		for (const r of sortedRates) {
			await client.query(
				`INSERT INTO public.form_2_rates (category, rate_status, schedule_id, menu_group, mother_rate, child_rate)
				 VALUES ($1, $2, $3, $4, $5, $6)`,
				[r.category, r.rate_status, scheduleId, r.menu_group, r.mother_rate, r.child_rate],
			);
		}
		return "INITIAL";
	}

	if (existingRes.rows.length !== REQUIRED_RATE_SLOTS.length) {
		throw makeError(
			"PARTIAL_RATE_SET_DETECTED",
			`Existing form_2_rates for schedule ${scheduleId} are incomplete (${existingRes.rows.length} rows).`,
		);
	}

	const existingByKey = new Map();
	for (const row of existingRes.rows) {
		existingByKey.set(`${row.rate_status}|${row.menu_group}|${row.category}`, row);
	}
	for (const r of sortedRates) {
		const match = existingByKey.get(`${r.rate_status}|${r.menu_group}|${r.category}`);
		if (!match) {
			throw makeError(
				"PARTIAL_RATE_SET_DETECTED",
				`Missing existing slot ${r.rate_status}|${r.menu_group}|${r.category} for schedule ${scheduleId}.`,
			);
		}
		await client.query(
			`UPDATE public.form_2_rates
			 SET mother_rate = $1, child_rate = $2
			 WHERE id = $3`,
			[r.mother_rate, r.child_rate, match.id],
		);
	}
	return "REVISION";
}

async function activateForm2RateBatch({
	client,
	input,
	dryRun = false,
	referenceDate = new Date().toISOString().slice(0, 10),
}) {
	if (!client || typeof client.query !== "function") {
		throw makeError("INVALID_CLIENT", "A connected PostgreSQL client is required.");
	}
	const validated = validateForm2ActivationInput(input);

	// 1. Unlocked schedule lookup
	const schedLookup = await client.query(
		"SELECT id, code, is_active FROM public.schedules WHERE code = $1",
		[validated.schedule_code],
	);
	if (schedLookup.rows.length === 0) {
		throw makeError("SCHEDULE_NOT_FOUND", `Schedule '${validated.schedule_code}' does not exist.`);
	}
	const scheduleId = schedLookup.rows[0].id;
	if (schedLookup.rows[0].is_active !== true) {
		throw makeError("SCHEDULE_INACTIVE", `Schedule '${validated.schedule_code}' is not active.`);
	}

	let inTransaction = false;
	try {
		// 2. Begin transaction
		await client.query("BEGIN");
		inTransaction = true;

		// 3. Acquire schedule lock first
		await client.query(
			"SELECT pg_advisory_xact_lock(hashtext('snapshot_schedule_' || $1::TEXT))",
			[scheduleId],
		);

		let targetEvidenceId = validated.mode === "new_evidence_batch" ? validated.evidence_id : null;
		let existingBatch = null;

		if (validated.mode === "existing_batch") {
			const batchRes = await client.query(
				"SELECT * FROM public.form_2_rate_batches WHERE id = $1 FOR SHARE",
				[validated.batch_id],
			);
			if (batchRes.rows.length === 0) {
				throw makeError("RATE_BATCH_NOT_FOUND", `Form 2 rate batch ID ${validated.batch_id} not found.`);
			}
			existingBatch = batchRes.rows[0];
			if (Number(existingBatch.schedule_id) !== Number(scheduleId)) {
				throw makeError(
					"CROSS_SCHEDULE_BATCH_MISMATCH",
					`Rate batch ${validated.batch_id} belongs to schedule ${existingBatch.schedule_id}, not ${scheduleId}.`,
				);
			}
			targetEvidenceId = existingBatch.evidence_id || null;
			if (validated.require_verified_evidence && !targetEvidenceId) {
				throw makeError(
					"UNVERIFIED_EVIDENCE",
					`Rate batch ${validated.batch_id} (${existingBatch.provenance_classification}) has no verified documentary evidence link.`,
				);
			}
		}

		// 4. Acquire evidence lock (if evidence_id present) AFTER snapshot_schedule_<id>
		let evidence = null;
		if (targetEvidenceId !== null) {
			await client.query(
				"SELECT pg_advisory_xact_lock(hashtext('evidence_lock'), $1)",
				[targetEvidenceId],
			);
			const evRes = await client.query(
				"SELECT * FROM public.documentary_evidence WHERE id = $1 FOR SHARE",
				[targetEvidenceId],
			);
			if (evRes.rows.length === 0) {
				throw makeError("EVIDENCE_NOT_FOUND", `Documentary evidence ID ${targetEvidenceId} not found.`);
			}
			evidence = evRes.rows[0];
		}

		// 5. Lock schedule FOR SHARE & governance/binding FOR UPDATE
		const schedRes = await client.query(
			"SELECT id, code, is_active FROM public.schedules WHERE id = $1 FOR SHARE",
			[scheduleId],
		);
		const schedule = schedRes.rows[0] || null;
		if (!schedule || schedule.is_active !== true) {
			throw makeError("SCHEDULE_INACTIVE", `Schedule '${validated.schedule_code}' is missing or inactive.`);
		}

		const govRes = await client.query(
			"SELECT * FROM public.schedule_active_governance WHERE schedule_id = $1 FOR UPDATE",
			[scheduleId],
		);
		const prevGov = govRes.rows[0] || null;

		const bindingRes = await client.query(
			`SELECT sb.*, ev.effective_date AS active_effective_date
			 FROM public.schedule_evidence_bindings sb
			 JOIN public.documentary_evidence ev ON ev.id = sb.evidence_id
			 WHERE sb.schedule_id = $1
			   AND sb.scope_type = 'FORM_2_RATES'
			   AND sb.binding_status = 'ACTIVE'
			 FOR UPDATE OF sb`,
			[scheduleId],
		);
		const activeBinding = bindingRes.rows[0] || null;

		if (evidence) {
			validateScheduleApplicability({
				evidence,
				schedule,
				targetScope: "FORM_2_RATES",
				currentActiveEffectiveDate: activeBinding ? activeBinding.active_effective_date : null,
				referenceDate,
				allowBackdatedOverride: validated.allow_backdated_override,
			});
		}

		// 6. Validate and apply 12-slot Form 2 rates & batch
		let activeBatchId;
		let provenanceClassification;
		let payloadSha256;

		if (validated.mode === "new_evidence_batch") {
			const batchType = await upsertForm2RatesForSchedule(client, scheduleId, validated.rates);
			payloadSha256 = validated.payload_sha256;
			provenanceClassification = "VERIFIED_EVIDENCE";

			const batchIns = await client.query(
				`INSERT INTO public.form_2_rate_batches (
					schedule_id, batch_type, circular_ref, issued_by, issued_date, effective_date,
					document_sha256, payload_sha256, rates_payload,
					approver_name, approver_designation, approval_ref, approved_at,
					operator_identity, reason, evidence_id, provenance_classification
				) VALUES (
					$1, $2, $3, $4, $5, $6,
					$7, $8, $9::jsonb,
					$10, $11, $12, $13,
					$14, $15, $16, 'VERIFIED_EVIDENCE'
				) RETURNING id`,
				[
					scheduleId,
					batchType,
					evidence.document_ref,
					evidence.issuing_authority,
					normalizeCalendarDate(evidence.issue_date, "evidence.issue_date"),
					normalizeCalendarDate(evidence.effective_date, "evidence.effective_date"),
					evidence.document_sha256,
					payloadSha256,
					JSON.stringify(validated.rates),
					evidence.approver_name,
					evidence.approver_designation,
					evidence.approval_ref,
					evidence.approved_at,
					validated.operator_identity,
					validated.reason,
					evidence.id,
				],
			);
			activeBatchId = batchIns.rows[0].id;
		} else {
			const normalizedBatchRates = validateComplete12SlotMatrix(existingBatch.rates_payload);
			await upsertForm2RatesForSchedule(client, scheduleId, normalizedBatchRates);
			activeBatchId = existingBatch.id;
			provenanceClassification = existingBatch.provenance_classification;
			payloadSha256 = existingBatch.payload_sha256;
		}

		// 7. Supersede/insert binding when evidence is linked (never create verified binding for unlinked/legacy)
		let newBindingId = null;
		if (evidence) {
			newBindingId = await supersedeAndInsertBinding({
				client,
				scheduleId,
				scopeType: "FORM_2_RATES",
				evidenceId: evidence.id,
				operatorIdentity: validated.operator_identity,
				reason: validated.reason,
				activeBinding,
			});
		}

		// 8. Atomically update schedule_active_governance
		await client.query(
			`INSERT INTO public.schedule_active_governance (
				schedule_id, active_form2_batch_id, updated_by_operator, updated_at
			) VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
			ON CONFLICT (schedule_id) DO UPDATE
			SET active_form2_batch_id = EXCLUDED.active_form2_batch_id,
			    updated_by_operator = EXCLUDED.updated_by_operator,
			    updated_at = CURRENT_TIMESTAMP`,
			[scheduleId, activeBatchId, validated.operator_identity],
		);

		// 9. Record audit log
		const auditRes = await client.query(
			`INSERT INTO public.admin_audit_log (
				actor_user_id, actor_attribution_type, operation, old_data, new_data, reason, metadata
			) VALUES (NULL, 'CLI_RATE_PROVISION', 'CLI_FORM2_RATE_ACTIVATE', $1::jsonb, $2::jsonb, $3, $4::jsonb)
			RETURNING id`,
			[
				JSON.stringify({
					schedule_id: scheduleId,
					previous_form2_batch_id: prevGov ? prevGov.active_form2_batch_id : null,
					previous_binding_id: activeBinding ? activeBinding.id : null,
				}),
				JSON.stringify({
					schedule_id: scheduleId,
					active_form2_batch_id: activeBatchId,
					evidence_id: targetEvidenceId,
					provenance_classification: provenanceClassification,
					payload_sha256: payloadSha256,
					binding_id: newBindingId,
				}),
				validated.reason,
				JSON.stringify({
					schedule_code: validated.schedule_code,
					operator_identity: validated.operator_identity,
				}),
			],
		);

		if (dryRun) {
			await client.query("ROLLBACK");
			inTransaction = false;
			return {
				status: "dry_run_verified",
				action: "activate_form2",
				scheduleId,
				scheduleCode: validated.schedule_code,
				batchId: null,
				bindingId: null,
				auditLogId: null,
			};
		}

		await client.query("COMMIT");
		inTransaction = false;
		return {
			status: "activated",
			action: "activate_form2",
			scheduleId,
			scheduleCode: validated.schedule_code,
			batchId: activeBatchId,
			provenanceClassification,
			bindingId: newBindingId,
			auditLogId: auditRes.rows[0].id,
		};
	} catch (err) {
		if (inTransaction) {
			await client.query("ROLLBACK").catch(() => {});
		}
		throw err;
	}
}

module.exports = {
	validateForm1ActivationInput,
	validateForm2ActivationInput,
	validateComplete12SlotMatrix,
	activateForm1NormSet,
	activateForm2RateBatch,
};
