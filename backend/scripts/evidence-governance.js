#!/usr/bin/env node
/**
 * Documentary Evidence Governance CLI (8G-12A)
 * Monthly Billing System — ICDS West Bengal, Centre 236
 *
 * Supports:
 * - register : Register unverified documentary evidence metadata & SHA-256
 * - verify   : Record CLI approval attestation (UNVERIFIED -> VERIFIED) with SoD enforcement
 * - reject   : Reject unverified documentary evidence (UNVERIFIED -> REJECTED)
 * - inspect  : Inspect registered evidence, lifecycle events, and schedule bindings
 *
 * Security & Trust Boundary (Architecture C):
 * - Requires explicit DATABASE_URL (ambient .env fallback disabled).
 * - Requires --allow-remote AND --confirm-target "<dbName>@<host>:<port>" for non-local hosts.
 * - Never prints credentials or full connection strings.
 * - Note: CLI-supplied approver metadata is recorded attestation only; it does not
 *   independently prove government authorization, and DB-owner connections under
 *   Architecture C can bypass PostgreSQL DAC revocations.
 */

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { Client } = require("pg");

const {
	ExitCode,
	resolveDatabaseTarget,
	verifySocketLoopback,
} = require("./bootstrap-schema");
const {
	requirePositiveInt,
	validateEvidenceRegistrationInput,
	validateVerificationInput,
	validateRejectionInput,
	registerDocumentaryEvidence,
	verifyDocumentaryEvidence,
	rejectDocumentaryEvidence,
	inspectDocumentaryEvidence,
} = require("../src/services/evidence-governance.service");
const {
	validateForm1ActivationInput,
	validateForm2ActivationInput,
	activateForm1NormSet,
	activateForm2RateBatch,
} = require("../src/services/evidence-activation.service");

function printUsage() {
	console.log(`
Documentary Evidence Governance CLI (8G-12A)
ICDS West Bengal — Monthly Billing System

Usage:
  DATABASE_URL="postgresql://user:pass@host:5432/dbname" node backend/scripts/evidence-governance.js --action <register|verify|reject|inspect> [options]

Actions:
  register                  Register UNVERIFIED documentary evidence (--file <manifest.json> or flags)
  verify                    Verify UNVERIFIED evidence -> VERIFIED (requires approver & SoD)
  reject                    Reject UNVERIFIED evidence -> REJECTED
  inspect                   Inspect evidence records (--evidence-id <id> optional)
  activate-form1            Transactionally activate a Form 1 norm set for a schedule
  activate-form2            Transactionally activate a Form 2 rate batch for a schedule

Options:
  --action, -a <name>       Operation: register | verify | reject | inspect | activate-form1 | activate-form2 (required)
  --file, -f <path>         JSON file for register/verify/reject/activate payload
  --schedule-code <code>    Target schedule code (activate-form1, activate-form2)
  --batch-id <id>           Existing Form 2 rate batch ID (activate-form2)
  --allow-backdated-override  Allow activation with earlier effective_date than active binding
  --evidence-id <id>        Target documentary_evidence ID (verify, reject, inspect)
  --operator <text>         Operator identity executing the CLI action
  --reason <text>           Administrative justification / rejection reason
  --approver-name <text>    Approver full name (verify)
  --approver-designation <text>  Approver designation (verify)
  --approval-ref <text>     Approval reference / ticket (verify)
  --approved-at <iso>       ISO-8601 approval timestamp (verify)
  --dry-run                 Validate and execute inside rolled-back transaction
  --allow-remote            Permit non-loopback host (requires --confirm-target)
  --confirm-target <dest>   Exact canonical destination (<dbName>@<host>:<port>)
  --help, -h                Show this help screen
`);
}

function parseCliArgs(argv) {
	return parseArgs({
		args: argv,
		options: {
			action: { type: "string", short: "a" },
			file: { type: "string", short: "f" },
			"evidence-id": { type: "string" },
			"schedule-code": { type: "string" },
			"batch-id": { type: "string" },
			"allow-backdated-override": { type: "boolean", default: false },
			operator: { type: "string" },
			reason: { type: "string" },
			"approver-name": { type: "string" },
			"approver-designation": { type: "string" },
			"approval-ref": { type: "string" },
			"approved-at": { type: "string" },
			"dry-run": { type: "boolean", default: false },
			"allow-remote": { type: "boolean", default: false },
			"confirm-target": { type: "string" },
			help: { type: "boolean", short: "h", default: false },
		},
		allowPositionals: false,
	});
}

function loadOptionalJsonFile(filePath) {
	if (!filePath) return {};
	const resolved = path.resolve(String(filePath).trim());
	if (!fs.existsSync(resolved)) {
		const err = new Error("MANIFEST_FILE_NOT_FOUND: Specified JSON file does not exist.");
		err.code = "MANIFEST_FILE_NOT_FOUND";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}
	try {
		return JSON.parse(fs.readFileSync(resolved, "utf8"));
	} catch {
		const err = new Error("MALFORMED_MANIFEST_JSON: Specified file is not valid JSON.");
		err.code = "MALFORMED_MANIFEST_JSON";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}
}

function buildActionPayload(values) {
	const action = String(values.action || "").trim().toLowerCase();
	if (!["register", "verify", "reject", "inspect", "activate-form1", "activate-form2"].includes(action)) {
		const err = new Error(
			"INVALID_ACTION: --action must be register, verify, reject, inspect, activate-form1, or activate-form2.",
		);
		err.code = "INVALID_ACTION";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}
	const fileData = loadOptionalJsonFile(values.file);
	const merged = { ...fileData };
	if (values["evidence-id"] !== undefined) merged.evidence_id = values["evidence-id"];
	if (values["schedule-code"] !== undefined) merged.schedule_code = values["schedule-code"];
	if (values["batch-id"] !== undefined) merged.batch_id = values["batch-id"];
	if (values["allow-backdated-override"]) merged.allow_backdated_override = true;
	if (values.operator !== undefined) merged.operator_identity = values.operator;
	if (values.reason !== undefined) merged.reason = values.reason;
	if (values["approver-name"] !== undefined) merged.approver_name = values["approver-name"];
	if (values["approver-designation"] !== undefined) merged.approver_designation = values["approver-designation"];
	if (values["approval-ref"] !== undefined) merged.approval_ref = values["approval-ref"];
	if (values["approved-at"] !== undefined) merged.approved_at = values["approved-at"];

	if (action === "register") validateEvidenceRegistrationInput(merged);
	if (action === "verify") validateVerificationInput(merged);
	if (action === "reject") validateRejectionInput(merged);
	if (action === "activate-form1") validateForm1ActivationInput(merged);
	if (action === "activate-form2") validateForm2ActivationInput(merged);
	if (action === "inspect" && merged.evidence_id !== undefined && merged.evidence_id !== null) {
		merged.evidence_id = requirePositiveInt(merged.evidence_id, "evidence_id");
	}
	return { action, payload: merged };
}

async function runCli(argv, deps = {}) {
	const env = deps.env || process.env;
	const createClient = deps.createClient || ((poolConfig) => new Client(poolConfig));
	const verifyLoopback = deps.verifyLoopback || verifySocketLoopback;
	const log = deps.log || console.log;
	const errorLog = deps.errorLog || console.error;

	let parsed;
	try {
		parsed = parseCliArgs(argv);
	} catch (err) {
		errorLog(`CLI_ARGUMENT_ERROR: ${err.message}`);
		return ExitCode.TARGET_VALIDATION_ERROR;
	}
	const values = parsed.values;
	if (values.help) {
		printUsage();
		return ExitCode.SUCCESS;
	}

	let actionSpec;
	let targetConfig;
	try {
		actionSpec = buildActionPayload(values);
		targetConfig = resolveDatabaseTarget(env.DATABASE_URL, {
			allowRemote: values["allow-remote"],
			confirmTarget: values["confirm-target"],
		});
	} catch (err) {
		errorLog(`VALIDATION_ERROR: ${err.message}`);
		return err.exitCode || ExitCode.TARGET_VALIDATION_ERROR;
	}

	log(`Target Database : ${targetConfig.expectedConfirmation}`);
	log(`Action          : ${actionSpec.action}${values["dry-run"] ? " (dry-run)" : ""}`);

	const client = createClient(targetConfig.poolConfig);
	let connected = false;
	try {
		await client.connect();
		connected = true;
		verifyLoopback(client, targetConfig.isLocal);

		const dryRun = Boolean(values["dry-run"]);
		if (actionSpec.action === "register") {
			const res = await registerDocumentaryEvidence({ client, input: actionSpec.payload, dryRun });
			log(JSON.stringify(res, null, 2));
		} else if (actionSpec.action === "verify") {
			const res = await verifyDocumentaryEvidence({ client, input: actionSpec.payload, dryRun });
			log(JSON.stringify(res, null, 2));
		} else if (actionSpec.action === "reject") {
			const res = await rejectDocumentaryEvidence({ client, input: actionSpec.payload, dryRun });
			log(JSON.stringify(res, null, 2));
		} else if (actionSpec.action === "activate-form1") {
			const res = await activateForm1NormSet({ client, input: actionSpec.payload, dryRun });
			log(JSON.stringify(res, null, 2));
		} else if (actionSpec.action === "activate-form2") {
			const res = await activateForm2RateBatch({ client, input: actionSpec.payload, dryRun });
			log(JSON.stringify(res, null, 2));
		} else {
			const res = await inspectDocumentaryEvidence({
				client,
				evidenceId: actionSpec.payload.evidence_id ?? null,
			});
			log(JSON.stringify(res, null, 2));
		}
		return ExitCode.SUCCESS;
	} catch (err) {
		if (!connected) {
			errorLog(
				`CONNECTION_ERROR: Failed to connect to ${targetConfig.expectedConfirmation}: ${err.message}`,
			);
			return err.exitCode || ExitCode.GENERAL_ERROR;
		}
		errorLog(`GOVERNANCE_ERROR: ${err.message}`);
		return err.exitCode || ExitCode.GENERAL_ERROR;
	} finally {
		await client.end().catch(() => {});
	}
}

async function main() {
	const exitCode = await runCli(process.argv.slice(2));
	process.exit(exitCode);
}

if (require.main === module) {
	main().catch((fatalErr) => {
		console.error(`FATAL_UNHANDLED_ERROR: ${fatalErr.message}`);
		process.exit(ExitCode.GENERAL_ERROR);
	});
}

module.exports = {
	parseCliArgs,
	buildActionPayload,
	runCli,
};
