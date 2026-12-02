"use strict";

const crypto = require("node:crypto");

const REQUIRED_RATE_SLOTS = Object.freeze([
	{ rate_status: "CURRENT", menu_group: "GROUP_1", category: "CHATU" },
	{ rate_status: "CURRENT", menu_group: "GROUP_1", category: "EGG" },
	{ rate_status: "CURRENT", menu_group: "GROUP_1", category: "POTATO" },
	{ rate_status: "CURRENT", menu_group: "GROUP_2", category: "VEGETABLE" },
	{ rate_status: "CURRENT", menu_group: "GROUP_2", category: "EGG" },
	{ rate_status: "CURRENT", menu_group: "GROUP_2", category: "POTATO" },
	{ rate_status: "PREVIOUS", menu_group: "GROUP_1", category: "CHATU" },
	{ rate_status: "PREVIOUS", menu_group: "GROUP_1", category: "EGG" },
	{ rate_status: "PREVIOUS", menu_group: "GROUP_1", category: "POTATO" },
	{ rate_status: "PREVIOUS", menu_group: "GROUP_2", category: "VEGETABLE" },
	{ rate_status: "PREVIOUS", menu_group: "GROUP_2", category: "EGG" },
	{ rate_status: "PREVIOUS", menu_group: "GROUP_2", category: "POTATO" },
]);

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
		throw makeError("INVALID_MANIFEST", `Missing or empty required field '${fieldName}'.`);
	}
	return val.trim();
}

function requireIsoDate(val, fieldName) {
	const trimmed = requireNonEmptyString(val, fieldName);
	if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
		throw makeError("INVALID_MANIFEST", `Field '${fieldName}' must be an ISO date (YYYY-MM-DD).`);
	}
	const parsed = new Date(`${trimmed}T00:00:00Z`);
	if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
		throw makeError("INVALID_MANIFEST", `Field '${fieldName}' is not a valid calendar date.`);
	}
	return trimmed;
}

function requireIsoTimestamp(val, fieldName) {
	const trimmed = requireNonEmptyString(val, fieldName);
	const parsed = new Date(trimmed);
	if (Number.isNaN(parsed.getTime())) {
		throw makeError("INVALID_MANIFEST", `Field '${fieldName}' must be a valid ISO-8601 timestamp.`);
	}
	return parsed.toISOString();
}

function requireSha256Hex(val, fieldName) {
	const trimmed = requireNonEmptyString(val, fieldName).toLowerCase();
	if (!/^[0-9a-f]{64}$/.test(trimmed)) {
		throw makeError("INVALID_MANIFEST", `Field '${fieldName}' must be a 64-character lowercase SHA-256 hex digest.`);
	}
	return trimmed;
}

const MAX_NUMERIC_10_2_RATE = 99999999.99;

function normalizeMonetaryRate(raw, fieldName) {
	if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean") {
		throw makeError("INVALID_RATE_VALUE", `Rate field '${fieldName}' must be a non-negative finite number.`);
	}
	const num = Number(raw);
	if (!Number.isFinite(num) || num < 0) {
		throw makeError("INVALID_RATE_VALUE", `Rate field '${fieldName}' must be a non-negative finite number.`);
	}
	if (num > MAX_NUMERIC_10_2_RATE) {
		throw makeError(
			"INVALID_RATE_VALUE",
			`Rate field '${fieldName}' exceeds maximum allowed NUMERIC(10,2) value (${MAX_NUMERIC_10_2_RATE}).`,
		);
	}
	const scaled = num * 100;
	if (Math.abs(Math.round(scaled) - scaled) > 1e-9) {
		throw makeError("INVALID_RATE_VALUE", `Rate field '${fieldName}' cannot have more than 2 decimal places.`);
	}
	return Number((Math.round(scaled) / 100).toFixed(2));
}

function formatRateFixed(num) {
	return Number(num).toFixed(2);
}

function slotKey(row) {
	return `${row.rate_status}|${row.menu_group}|${row.category}`;
}

function sortNormalizedRates(rows) {
	return [...rows].sort((a, b) => slotKey(a).localeCompare(slotKey(b)));
}

function computePayloadSha256(sortedRates) {
	const canonical = sortedRates.map((r) => ({
		rate_status: r.rate_status,
		menu_group: r.menu_group,
		category: r.category,
		mother_rate: formatRateFixed(r.mother_rate),
		child_rate: formatRateFixed(r.child_rate),
	}));
	return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/**
 * Validates an explicit Form 2 rate-provisioning manifest.
 * Never supplies default, inferred, or hardcoded rate values.
 */
function validateRateManifest(manifest, overrides = {}) {
	if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
		throw makeError("INVALID_MANIFEST", "Manifest must be a JSON object.");
	}

	const scheduleCode = requireNonEmptyString(manifest.schedule_code, "schedule_code");

	const rawProv = manifest.provenance;
	if (!rawProv || typeof rawProv !== "object" || Array.isArray(rawProv)) {
		throw makeError("INVALID_MANIFEST", "Missing 'provenance' metadata object.");
	}
	const provenance = {
		circular_ref: requireNonEmptyString(rawProv.circular_ref, "provenance.circular_ref"),
		issued_by: requireNonEmptyString(rawProv.issued_by, "provenance.issued_by"),
		issued_date: requireIsoDate(rawProv.issued_date, "provenance.issued_date"),
		effective_date: requireIsoDate(rawProv.effective_date, "provenance.effective_date"),
		document_sha256: requireSha256Hex(rawProv.document_sha256, "provenance.document_sha256"),
	};

	const rawApproval = manifest.approval;
	if (!rawApproval || typeof rawApproval !== "object" || Array.isArray(rawApproval)) {
		throw makeError("INVALID_MANIFEST", "Missing 'approval' metadata object.");
	}
	const approval = {
		approver_name: requireNonEmptyString(rawApproval.approver_name, "approval.approver_name"),
		approver_designation: requireNonEmptyString(rawApproval.approver_designation, "approval.approver_designation"),
		approval_ref: requireNonEmptyString(rawApproval.approval_ref, "approval.approval_ref"),
		approved_at: requireIsoTimestamp(rawApproval.approved_at, "approval.approved_at"),
	};

	const operatorIdentity = requireNonEmptyString(
		overrides.operatorIdentity ?? manifest.operator_identity,
		"operator_identity",
	);
	const reason = requireNonEmptyString(overrides.reason ?? manifest.reason, "reason");

	if (!Array.isArray(manifest.rates)) {
		throw makeError("INVALID_MANIFEST", "Manifest 'rates' must be an array of exactly 12 entries.");
	}
	if (manifest.rates.length !== REQUIRED_RATE_SLOTS.length) {
		throw makeError(
			"INCOMPLETE_RATE_MANIFEST",
			`Manifest 'rates' must contain exactly ${REQUIRED_RATE_SLOTS.length} entries, found ${manifest.rates.length}.`,
		);
	}

	const seen = new Set();
	const normalizedRates = [];
	for (let i = 0; i < manifest.rates.length; i += 1) {
		const entry = manifest.rates[i];
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
			throw makeError("INVALID_MANIFEST", `rates[${i}] must be an object.`);
		}
		const rateStatus = requireNonEmptyString(entry.rate_status, `rates[${i}].rate_status`).toUpperCase();
		const menuGroup = requireNonEmptyString(entry.menu_group, `rates[${i}].menu_group`).toUpperCase();
		const category = requireNonEmptyString(entry.category, `rates[${i}].category`).toUpperCase();
		const key = `${rateStatus}|${menuGroup}|${category}`;

		if (!REQUIRED_SLOT_KEYS.has(key)) {
			throw makeError(
				"INVALID_RATE_SLOT",
				`rates[${i}] specifies unsupported slot (${rateStatus}, ${menuGroup}, ${category}).`,
			);
		}
		if (seen.has(key)) {
			throw makeError(
				"DUPLICATE_RATE_SLOT",
				`Duplicate rate slot (${rateStatus}, ${menuGroup}, ${category}) in manifest.`,
			);
		}
		seen.add(key);

		const motherRate = normalizeMonetaryRate(entry.mother_rate, `rates[${i}].mother_rate`);
		const childRate = normalizeMonetaryRate(entry.child_rate, `rates[${i}].child_rate`);

		normalizedRates.push({
			rate_status: rateStatus,
			menu_group: menuGroup,
			category,
			mother_rate: motherRate,
			child_rate: childRate,
		});
	}

	if (seen.size !== REQUIRED_RATE_SLOTS.length) {
		throw makeError("INCOMPLETE_RATE_MANIFEST", "Manifest does not cover all 12 required rate slots.");
	}

	const sortedRates = sortNormalizedRates(normalizedRates);
	const payloadSha256 = computePayloadSha256(sortedRates);

	return {
		scheduleCode,
		provenance,
		approval,
		operatorIdentity,
		reason,
		rates: sortedRates,
		payloadSha256,
	};
}

function normalizeExistingDbRows(rows) {
	const seen = new Set();
	const normalized = [];
	for (const row of rows) {
		const rateStatus = String(row.rate_status || "").toUpperCase().trim();
		const menuGroup = String(row.menu_group || "").toUpperCase().trim();
		const category = String(row.category || "").toUpperCase().trim();
		const key = `${rateStatus}|${menuGroup}|${category}`;
		if (!REQUIRED_SLOT_KEYS.has(key) || seen.has(key)) {
			return null;
		}
		seen.add(key);
		normalized.push({
			id: row.id,
			rate_status: rateStatus,
			menu_group: menuGroup,
			category,
			mother_rate: normalizeMonetaryRate(row.mother_rate, `db.${key}.mother_rate`),
			child_rate: normalizeMonetaryRate(row.child_rate, `db.${key}.child_rate`),
		});
	}
	if (seen.size !== REQUIRED_RATE_SLOTS.length) {
		return null;
	}
	return sortNormalizedRates(normalized);
}

function rateSetsMatch(existingSorted, manifestSorted) {
	if (!existingSorted || existingSorted.length !== manifestSorted.length) {
		return false;
	}
	for (let i = 0; i < manifestSorted.length; i += 1) {
		const a = existingSorted[i];
		const b = manifestSorted[i];
		if (
			a.rate_status !== b.rate_status ||
			a.menu_group !== b.menu_group ||
			a.category !== b.category ||
			formatRateFixed(a.mother_rate) !== formatRateFixed(b.mother_rate) ||
			formatRateFixed(a.child_rate) !== formatRateFixed(b.child_rate)
		) {
			return false;
		}
	}
	return true;
}

function stripRowIds(rows) {
	return rows.map((r) => ({
		rate_status: r.rate_status,
		menu_group: r.menu_group,
		category: r.category,
		mother_rate: formatRateFixed(r.mother_rate),
		child_rate: formatRateFixed(r.child_rate),
	}));
}

/**
 * Executes auditable, deadlock-safe Form 2 rate provisioning inside a single transaction.
 * Lock order:
 *   1. Unlocked schedule lookup by code
 *   2. BEGIN
 *   3. pg_advisory_xact_lock(hashtext('snapshot_schedule_' || schedule_id))
 *   4. SELECT ... FROM schedules WHERE id = $1 FOR SHARE
 *   5. SELECT ... FROM form_2_rates WHERE schedule_id = $1 ORDER BY ... FOR UPDATE
 * Never acquires month_lock or locks months.
 */
async function provisionForm2Rates({
	client,
	manifest,
	mode = "initial",
	dryRun = false,
	reasonOverride,
	operatorOverride,
}) {
	if (!client || typeof client.query !== "function") {
		throw makeError("INVALID_CLIENT", "A connected PostgreSQL client is required.");
	}
	if (!["initial", "update", "remediate"].includes(mode)) {
		throw makeError("INVALID_MODE", `Unsupported provisioning mode '${mode}'.`);
	}

	const validated = validateRateManifest(manifest, {
		reason: reasonOverride,
		operatorIdentity: operatorOverride,
	});

	// 1. Unlocked schedule lookup by code
	const schedLookup = await client.query(
		"SELECT id, code, is_active FROM public.schedules WHERE code = $1",
		[validated.scheduleCode],
	);
	if (schedLookup.rows.length === 0) {
		throw makeError("SCHEDULE_NOT_FOUND", `Schedule '${validated.scheduleCode}' does not exist.`);
	}
	const scheduleId = schedLookup.rows[0].id;
	if (schedLookup.rows[0].is_active !== true) {
		throw makeError("SCHEDULE_INACTIVE", `Schedule '${validated.scheduleCode}' is not active.`);
	}

	let inTransaction = false;
	try {
		// 2. Begin transaction
		await client.query("BEGIN");
		inTransaction = true;

		// 3. Acquire schedule/rate advisory transaction lock (cooperates with fn_submit_month)
		await client.query(
			"SELECT pg_advisory_xact_lock(hashtext('snapshot_schedule_' || $1::TEXT))",
			[scheduleId],
		);

		// 4. Lock and verify schedule FOR SHARE under the advisory lock
		const schedLocked = await client.query(
			"SELECT id, code, is_active FROM public.schedules WHERE id = $1 FOR SHARE",
			[scheduleId],
		);
		if (schedLocked.rows.length === 0 || schedLocked.rows[0].is_active !== true) {
			throw makeError("SCHEDULE_INACTIVE", `Schedule '${validated.scheduleCode}' is missing or inactive.`);
		}

		// 5. Lock existing form_2_rates rows FOR UPDATE in deterministic order
		const existingRes = await client.query(
			`SELECT id, category, rate_status, schedule_id, menu_group, mother_rate, child_rate
			 FROM public.form_2_rates
			 WHERE schedule_id = $1
			 ORDER BY rate_status, menu_group, category
			 FOR UPDATE`,
			[scheduleId],
		);

		const existingRows = existingRes.rows;
		const batchRes = await client.query(
			`SELECT id, batch_type, circular_ref, document_sha256, payload_sha256
			 FROM public.form_2_rate_batches
			 WHERE schedule_id = $1
			 ORDER BY created_at DESC, id DESC
			 LIMIT 1`,
			[scheduleId],
		);
		const latestBatch = batchRes.rows[0] || null;

		let batchType = null;
		let auditOperation = null;
		let oldData = null;
		let newData = null;
		let writeMode = null; // 'insert' | 'update' | 'attest_only'

		if (existingRows.length === 0) {
			if (mode === "remediate") {
				throw makeError(
					"NO_RATES_TO_REMEDIATE",
					"Cannot run unaudited-rate remediation when zero form_2_rates rows exist.",
				);
			}
			batchType = "INITIAL";
			auditOperation = "CLI_FORM2_RATE_PROVISION";
			oldData = null;
			newData = { provenance_status: "AUDITED_INITIAL", rates: stripRowIds(validated.rates) };
			writeMode = "insert";
		} else {
			const normalizedExisting = normalizeExistingDbRows(existingRows);
			if (!normalizedExisting) {
				throw makeError(
					"PARTIAL_RATE_SET_DETECTED",
					`Existing form_2_rates for schedule '${validated.scheduleCode}' are partial or invalid (found ${existingRows.length} rows).`,
				);
			}

			const existingPayloadSha256 = computePayloadSha256(normalizedExisting);
			const ratesMatch = rateSetsMatch(normalizedExisting, validated.rates);

			if (!latestBatch) {
				// Complete 12 rows exist, but no provenance batch exists -> fail closed unless remediating
				if (mode !== "remediate") {
					throw makeError(
						"UNAUDITED_EXISTING_RATES",
						"Existing form_2_rates lack an audited provenance batch. Use the explicit remediation workflow.",
					);
				}
				batchType = "REMEDIATION";
				oldData = {
					prior_provenance_status: "UNAUDITED_HISTORICAL",
					prior_payload_sha256: existingPayloadSha256,
					rates: stripRowIds(normalizedExisting),
				};
				if (ratesMatch) {
					auditOperation = "CLI_FORM2_RATE_REMEDIATION_ATTESTED";
					newData = { provenance_status: "REMEDIATED_ATTESTED", rates: stripRowIds(validated.rates) };
					writeMode = "attest_only";
				} else {
					auditOperation = "CLI_FORM2_RATE_REMEDIATION_REPLACED";
					newData = { provenance_status: "REMEDIATED_REPLACED", rates: stripRowIds(validated.rates) };
					writeMode = "update";
				}
			} else {
				const provenanceMatch =
					latestBatch.payload_sha256 === validated.payloadSha256 &&
					latestBatch.document_sha256 === validated.provenance.document_sha256 &&
					latestBatch.circular_ref === validated.provenance.circular_ref;

				if (ratesMatch && provenanceMatch) {
					if (mode === "remediate") {
						throw makeError(
							"ALREADY_AUDITED_USE_UPDATE",
							"Existing rates already have an audited provenance batch; remediation is not applicable.",
						);
					}
					await client.query("ROLLBACK");
					inTransaction = false;
					return {
						status: "idempotent_noop",
						action: "noop",
						scheduleId,
						scheduleCode: validated.scheduleCode,
						payloadSha256: validated.payloadSha256,
						batchId: latestBatch.id,
					};
				}

				if (mode !== "update") {
					if (!ratesMatch) {
						throw makeError(
							"RATE_SET_CONFLICT",
							"Existing audited form_2_rates differ from manifest. Pass --allow-update to perform an audited revision.",
						);
					}
					throw makeError(
						"PROVENANCE_CONFLICT",
						"Existing audited form_2_rates have different documentary provenance. Pass --allow-update to record a revision.",
					);
				}

				batchType = "REVISION";
				auditOperation = "CLI_FORM2_RATE_UPDATE";
				oldData = {
					prior_batch_id: latestBatch.id,
					prior_payload_sha256: existingPayloadSha256,
					rates: stripRowIds(normalizedExisting),
				};
				newData = { provenance_status: "AUDITED_REVISION", rates: stripRowIds(validated.rates) };
				writeMode = "update";
			}
		}

		// 6. Execute atomic writes
		if (writeMode === "insert") {
			for (const r of validated.rates) {
				await client.query(
					`INSERT INTO public.form_2_rates (category, rate_status, schedule_id, menu_group, mother_rate, child_rate)
					 VALUES ($1, $2, $3, $4, $5, $6)`,
					[r.category, r.rate_status, scheduleId, r.menu_group, r.mother_rate, r.child_rate],
				);
			}
		} else if (writeMode === "update") {
			for (const r of validated.rates) {
				await client.query(
					`UPDATE public.form_2_rates
					 SET mother_rate = $1, child_rate = $2
					 WHERE schedule_id = $3 AND category = $4 AND rate_status = $5 AND menu_group = $6`,
					[r.mother_rate, r.child_rate, scheduleId, r.category, r.rate_status, r.menu_group],
				);
			}
		}

		const batchInsertRes = await client.query(
			`INSERT INTO public.form_2_rate_batches (
				schedule_id, batch_type, circular_ref, issued_by, issued_date, effective_date,
				document_sha256, payload_sha256, rates_payload,
				approver_name, approver_designation, approval_ref, approved_at,
				operator_identity, reason
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14, $15)
			RETURNING id`,
			[
				scheduleId,
				batchType,
				validated.provenance.circular_ref,
				validated.provenance.issued_by,
				validated.provenance.issued_date,
				validated.provenance.effective_date,
				validated.provenance.document_sha256,
				validated.payloadSha256,
				JSON.stringify(stripRowIds(validated.rates)),
				validated.approval.approver_name,
				validated.approval.approver_designation,
				validated.approval.approval_ref,
				validated.approval.approved_at,
				validated.operatorIdentity,
				validated.reason,
			],
		);
		const batchId = batchInsertRes.rows[0].id;

		const auditMetadata = {
			schedule_id: scheduleId,
			schedule_code: validated.scheduleCode,
			batch_id: batchId,
			batch_type: batchType,
			payload_sha256: validated.payloadSha256,
			provenance: validated.provenance,
			approval: validated.approval,
			operator_identity: validated.operatorIdentity,
		};

		const auditInsertRes = await client.query(
			`INSERT INTO public.admin_audit_log (
				actor_user_id, actor_attribution_type, operation, old_data, new_data, reason, metadata
			) VALUES (NULL, 'CLI_RATE_PROVISION', $1, $2::jsonb, $3::jsonb, $4, $5::jsonb)
			RETURNING id`,
			[
				auditOperation,
				oldData ? JSON.stringify(oldData) : null,
				JSON.stringify(newData),
				validated.reason,
				JSON.stringify(auditMetadata),
			],
		);
		const auditLogId = auditInsertRes.rows[0].id;

		if (dryRun) {
			await client.query("ROLLBACK");
			inTransaction = false;
			return {
				status: "dry_run_verified",
				action: writeMode,
				batchType,
				auditOperation,
				scheduleId,
				scheduleCode: validated.scheduleCode,
				payloadSha256: validated.payloadSha256,
				batchId: null,
				auditLogId: null,
			};
		}

		await client.query("COMMIT");
		inTransaction = false;
		return {
			status: "provisioned",
			action: writeMode,
			batchType,
			auditOperation,
			scheduleId,
			scheduleCode: validated.scheduleCode,
			payloadSha256: validated.payloadSha256,
			batchId,
			auditLogId,
		};
	} catch (err) {
		if (inTransaction) {
			await client.query("ROLLBACK").catch(() => {});
		}
		throw err;
	}
}

module.exports = {
	REQUIRED_RATE_SLOTS,
	MAX_NUMERIC_10_2_RATE,
	normalizeMonetaryRate,
	validateRateManifest,
	computePayloadSha256,
	provisionForm2Rates,
};
