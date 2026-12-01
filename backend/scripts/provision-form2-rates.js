#!/usr/bin/env node
/**
 * Auditable Form 2 Rate-Provisioning CLI
 * Monthly Billing System — ICDS West Bengal, Centre 236
 *
 * Provisions the 12 required Form 2 rate rows (6 CURRENT + 6 PREVIOUS) for an active
 * schedule from an explicitly supplied, documented JSON manifest.
 *
 * Security & Governance Guarantees:
 * - Never hardcodes, infers, or invents rate values.
 * - Requires explicit DATABASE_URL (ambient .env fallback disabled).
 * - Requires --allow-remote AND --confirm-target "<dbName>@<host>:<port>" for non-local hosts.
 * - Never logs credentials or full connection strings.
 * - Note: Under Architecture C, DB-owner connections can bypass database grants;
 *   this CLI does not independently verify source document authenticity or human approval.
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
	validateRateManifest,
	provisionForm2Rates,
} = require("../src/services/rate-provisioning.service");

function printUsage() {
	console.log(`
Form 2 Rate-Provisioning CLI
ICDS West Bengal — Monthly Billing System

Usage:
  DATABASE_URL="postgresql://user:pass@host:5432/dbname" node backend/scripts/provision-form2-rates.js --file <manifest.json> [options]

Options:
  --file, -f <path>         Path to approved JSON rate manifest (required)
  --dry-run                 Validate manifest, target, locks, and DB state without committing
  --allow-remote            Permit targeting a non-loopback host (requires --confirm-target)
  --confirm-target <dest>   Exact canonical destination (<dbName>@<host>:<port>)
  --allow-update            Permit audited revision of existing audited rates
  --remediate-unaudited     Remediate existing 12 rows that lack a provenance batch
  --confirm-remediation     Explicit confirmation required with --remediate-unaudited
  --reason <text>           Override/supply administrative justification
  --operator <text>         Override/supply operator identity
  --help, -h                Show this help screen
`);
}

function parseCliArgs(argv) {
	return parseArgs({
		args: argv,
		options: {
			file: { type: "string", short: "f" },
			"dry-run": { type: "boolean", default: false },
			"allow-remote": { type: "boolean", default: false },
			"confirm-target": { type: "string" },
			"allow-update": { type: "boolean", default: false },
			"remediate-unaudited": { type: "boolean", default: false },
			"confirm-remediation": { type: "boolean", default: false },
			reason: { type: "string" },
			operator: { type: "string" },
			help: { type: "boolean", short: "h", default: false },
		},
		allowPositionals: false,
	});
}

function resolveMode(values) {
	if (values["allow-update"] && values["remediate-unaudited"]) {
		const err = new Error("CONFLICTING_FLAGS: Cannot combine --allow-update and --remediate-unaudited.");
		err.code = "CONFLICTING_FLAGS";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}
	if (values["remediate-unaudited"]) {
		if (!values["confirm-remediation"]) {
			const err = new Error(
				"REMEDIATION_CONFIRMATION_REQUIRED: --remediate-unaudited requires explicit --confirm-remediation.",
			);
			err.code = "REMEDIATION_CONFIRMATION_REQUIRED";
			err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
			throw err;
		}
		return "remediate";
	}
	if (values["allow-update"]) {
		return "update";
	}
	return "initial";
}

function loadAndValidateManifestFile(filePath, overrides = {}) {
	if (!filePath || typeof filePath !== "string" || filePath.trim() === "") {
		const err = new Error("MISSING_MANIFEST_FILE: --file <manifest.json> is required.");
		err.code = "MISSING_MANIFEST_FILE";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	const resolvedPath = path.resolve(filePath.trim());
	if (!fs.existsSync(resolvedPath)) {
		const err = new Error("MANIFEST_FILE_NOT_FOUND: Specified manifest file does not exist.");
		err.code = "MANIFEST_FILE_NOT_FOUND";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	let parsed;
	try {
		parsed = JSON.parse(fs.readFileSync(resolvedPath, "utf8"));
	} catch {
		const err = new Error("MALFORMED_MANIFEST_JSON: Manifest file is not valid JSON.");
		err.code = "MALFORMED_MANIFEST_JSON";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	const validated = validateRateManifest(parsed, overrides);
	return { rawManifest: parsed, validated };
}

async function main() {
	let parsedArgs;
	try {
		parsedArgs = parseCliArgs(process.argv.slice(2));
	} catch (err) {
		console.error(`CLI_ARGUMENT_ERROR: ${err.message}`);
		process.exit(ExitCode.TARGET_VALIDATION_ERROR);
	}

	const values = parsedArgs.values;
	if (values.help) {
		printUsage();
		process.exit(ExitCode.SUCCESS);
	}

	let mode;
	let loadedManifest;
	let targetConfig;
	try {
		mode = resolveMode(values);
		loadedManifest = loadAndValidateManifestFile(values.file, {
			reason: values.reason,
			operatorIdentity: values.operator,
		});
		targetConfig = resolveDatabaseTarget(process.env.DATABASE_URL, {
			allowRemote: values["allow-remote"],
			confirmTarget: values["confirm-target"],
		});
	} catch (err) {
		console.error(`VALIDATION_ERROR: ${err.message}`);
		process.exit(err.exitCode || ExitCode.TARGET_VALIDATION_ERROR);
	}

	console.log(`Target Database : ${targetConfig.expectedConfirmation}`);
	console.log(`Schedule Code   : ${loadedManifest.validated.scheduleCode}`);
	console.log(`Payload SHA-256 : ${loadedManifest.validated.payloadSha256}`);
	console.log(`Mode            : ${mode}${values["dry-run"] ? " (dry-run)" : ""}`);

	const client = new Client(targetConfig.poolConfig);
	try {
		await client.connect();
		verifySocketLoopback(client, targetConfig.isLocal);
	} catch (connErr) {
		console.error(`CONNECTION_ERROR: Failed to connect to ${targetConfig.expectedConfirmation}: ${connErr.message}`);
		await client.end().catch(() => {});
		process.exit(connErr.exitCode || ExitCode.GENERAL_ERROR);
	}

	try {
		const result = await provisionForm2Rates({
			client,
			manifest: loadedManifest.rawManifest,
			mode,
			dryRun: Boolean(values["dry-run"]),
			reasonOverride: values.reason,
			operatorOverride: values.operator,
		});
		console.log(`Result          : ${result.status} (${result.action})`);
		if (result.batchId) {
			console.log(`Batch ID        : ${result.batchId}`);
		}
		if (result.auditLogId) {
			console.log(`Audit Log ID    : ${result.auditLogId}`);
		}
		process.exit(ExitCode.SUCCESS);
	} catch (provErr) {
		console.error(`PROVISIONING_ERROR: ${provErr.message}`);
		process.exit(provErr.exitCode || ExitCode.GENERAL_ERROR);
	} finally {
		await client.end().catch(() => {});
	}
}

if (require.main === module) {
	main().catch((fatalErr) => {
		console.error(`FATAL_UNHANDLED_ERROR: ${fatalErr.message}`);
		process.exit(ExitCode.GENERAL_ERROR);
	});
}

module.exports = {
	parseCliArgs,
	resolveMode,
	loadAndValidateManifestFile,
};
