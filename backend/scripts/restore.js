#!/usr/bin/env node
/**
 * Safe PostgreSQL Restore Utility (Hardened & Host-Restricted)
 * Monthly Billing System (ICDS West Bengal)
 *
 * Implements:
 * - Strict local-only target validation (rejects cloud hosts, Neon, AWS, and remote IPs)
 * - Protected database enforcement (rejects monthly_billing, postgres, neondb, template0, template1, and *prod*)
 * - Full host/port/database identity disclosure in confirmation prompts with credentials redacted
 * - Mandatory destructive confirmation (interactive name matching or --confirm-destructive-restore)
 * - Secure temporary plaintext staging files (0600 permissions on POSIX, exclusive creation)
 * - Best-effort signal handlers (SIGINT, SIGTERM, SIGHUP) for cleanup and child process termination
 * - Strict pg_restore exit-code enforcement (ANY non-zero exit code treated as fatal failure)
 * - Zero automatic migration runs during restore
 */

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const readline = require("node:readline");
const { spawn } = require("node:child_process");
const { Pool } = require("pg");
const {
	findPgBinary,
	findGpgBinary,
	parseConnectionConfig,
	createSecureTempFile,
} = require("./backup");

// Load backend .env if available
const envPath = path.resolve(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
	require("dotenv").config({ path: envPath });
}

// Module-level tracking for best-effort signal cleanup
let activeChildProcess = null;
const activeTempFiles = new Set();
let signalHandlersRegistered = false;

function registerSignalHandlers() {
	if (signalHandlersRegistered) return;
	signalHandlersRegistered = true;

	const cleanupAndExit = (signal) => {
		if (activeChildProcess && !activeChildProcess.killed) {
			try {
				activeChildProcess.kill("SIGTERM");
			} catch {
				// Ignore child kill errors during emergency exit
			}
		}

		for (const filePath of activeTempFiles) {
			if (fs.existsSync(filePath)) {
				try {
					fs.unlinkSync(filePath);
				} catch {
					// Ignore unlink errors during emergency exit
				}
			}
		}

		const exitCode = 128 + (signal === "SIGINT" ? 2 : signal === "SIGTERM" ? 15 : 1);
		process.exit(exitCode);
	};

	process.once("SIGINT", () => cleanupAndExit("SIGINT"));
	process.once("SIGTERM", () => cleanupAndExit("SIGTERM"));
	if (process.platform !== "win32") {
		process.once("SIGHUP", () => cleanupAndExit("SIGHUP"));
	}
}

/**
 * Validates whether a hostname represents a safe local loopback interface.
 * Strictly checks for:
 * - "localhost" (standard loopback name)
 * - "::1" (IPv6 loopback)
 * - Valid IPv4 loopback addresses in the 127.0.0.0/8 range (127.0.0.0 - 127.255.255.255)
 * - Empty / undefined host (representing local Unix domain socket connections in libpq/pg,
 *   which connect via filesystem sockets such as /tmp/.s.PGSQL.5432 without network routing)
 *
 * Explicitly rejects:
 * - "0.0.0.0" (INADDR_ANY meta-address, not a destination loopback interface)
 * - Malformed IP addresses (octets > 255 or with leading zeroes)
 * - Hostnames merely beginning with "127." (e.g. 127.example.com)
 * - All remote, cloud, LAN, and public network hosts
 */
function isLocalHost(host) {
	// In PostgreSQL (libpq and pg), an empty or omitted host specifies local
	// communication via Unix domain socket (/tmp/.s.PGSQL.5432 on POSIX) or local
	// default on Windows, never routing across a network interface.
	if (!host) return true;
	const trimmed = host.trim().toLowerCase();

	if (trimmed === "localhost" || trimmed === "::1") {
		return true;
	}

	// Strictly reject 0.0.0.0 (meta-address / INADDR_ANY, not a client loopback destination)
	if (trimmed === "0.0.0.0") {
		return false;
	}

	// Strict IPv4 loopback validation for 127.0.0.0/8
	const ipv4Match = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(trimmed);
	if (ipv4Match) {
		const b1 = Number(ipv4Match[1]);
		const b2 = Number(ipv4Match[2]);
		const b3 = Number(ipv4Match[3]);

		// Guard against leading zeros (e.g. 127.0.0.01) and out-of-range octets (> 255)
		if (
			ipv4Match[1] === String(b1) && b1 >= 0 && b1 <= 255 &&
			ipv4Match[2] === String(b2) && b2 >= 0 && b2 <= 255 &&
			ipv4Match[3] === String(b3) && b3 >= 0 && b3 <= 255
		) {
			return true;
		}
	}

	return false;
}

/**
 * Validates the safety of the restore target database and host.
 * Strictly blocks remote hosts, production environments, and protected databases.
 */
function validateRestoreTarget(targetConfig, env = process.env) {
	const host = targetConfig.host || "localhost";
	const dbName = targetConfig.database || "";
	const lowerDb = dbName.toLowerCase();

	// 1. Refuse non-local hosts (cloud, Neon, AWS, remote IPs)
	if (!isLocalHost(host)) {
		throw new Error(
			`RESTORE TARGET REJECTION: Host '${host}' is not a local interface. ` +
				"Restoration in this milestone is strictly restricted to local database targets (localhost / 127.0.0.1). " +
				"Remote or cloud database restoration is completely prohibited.",
		);
	}

	// 2. Refuse execution if environment is configured as production
	if (env.NODE_ENV === "production") {
		throw new Error(
			"RESTORE TARGET REJECTION: NODE_ENV is set to 'production'. " +
				"Restoration is prohibited in production environment mode.",
		);
	}

	// 3. Protect critical and active application database names
	const protectedNames = new Set([
		"monthly_billing", // Primary local application development database
		"postgres",        // System administrative database
		"neondb",          // Neon cloud default database
		"template0",       // PostgreSQL system template
		"template1",       // PostgreSQL system template
	]);

	if (protectedNames.has(lowerDb)) {
		throw new Error(
			`RESTORE TARGET REJECTION: Database '${dbName}' is a protected database. ` +
				"Destructive restoration into protected databases is blocked to prevent catastrophic data loss.",
		);
	}

	// 4. Reject any database name with production connotations
	if (lowerDb.includes("prod") || lowerDb.includes("production")) {
		throw new Error(
			`RESTORE TARGET REJECTION: Database '${dbName}' appears to be a production database. ` +
				"Destructive restoration into production databases is blocked.",
		);
	}

	return true;
}

/**
 * Prompts user for interactive confirmation via readline.
 */
function promptUser(question) {
	return new Promise((resolve) => {
		const rl = readline.createInterface({
			input: process.stdin,
			output: process.stdout,
		});
		rl.question(question, (answer) => {
			rl.close();
			resolve(answer.trim());
		});
	});
}

/**
 * Executes a child process with signal tracking and returns exit code + buffered stderr/stdout.
 */
function executeProcess(command, args, options = {}, stdinData = null) {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, options);
		activeChildProcess = child;

		let stdout = "";
		let stderr = "";

		if (child.stdout) {
			child.stdout.on("data", (d) => {
				stdout += d.toString();
			});
		}
		if (child.stderr) {
			child.stderr.on("data", (d) => {
				stderr += d.toString();
			});
		}

		if (stdinData !== null && child.stdin) {
			child.stdin.write(stdinData);
			child.stdin.end();
		}

		child.on("error", (err) => {
			activeChildProcess = null;
			reject(err);
		});

		child.on("close", (code) => {
			activeChildProcess = null;
			resolve({ code, stdout, stderr });
		});
	});
}

/**
 * Verifies schema and representative records in the restored database.
 */
async function verifyRestoredDatabase(targetConfig) {
	const poolConfig = {
		host: targetConfig.host,
		port: parseInt(targetConfig.port, 10),
		database: targetConfig.database,
		user: targetConfig.user,
		password: targetConfig.password,
		ssl: targetConfig.ssl ? { rejectUnauthorized: false } : false,
		connectionTimeoutMillis: 5000,
	};

	const testPool = new Pool(poolConfig);

	try {
		// 1. Check basic connection and database name
		const connRes = await testPool.query(
			"SELECT current_database(), current_user, version();",
		);
		const currentDb = connRes.rows[0].current_database;

		// 2. Query public tables
		const tablesRes = await testPool.query(`
			SELECT table_name
			FROM information_schema.tables
			WHERE table_schema = 'public'
			ORDER BY table_name;
		`);
		const tables = tablesRes.rows.map((r) => r.table_name);

		// 3. Query migration count if schema_migrations exists
		let migrationCount = 0;
		if (tables.includes("schema_migrations")) {
			const migRes = await testPool.query("SELECT COUNT(*) FROM schema_migrations;");
			migrationCount = parseInt(migRes.rows[0].count, 10);
		}

		// 4. Query holidays count if holidays exists
		let holidayCount = 0;
		if (tables.includes("holidays")) {
			const holRes = await testPool.query("SELECT COUNT(*) FROM holidays;");
			holidayCount = parseInt(holRes.rows[0].count, 10);
		}

		return {
			verified: true,
			currentDb,
			tableCount: tables.length,
			tables,
			migrationCount,
			holidayCount,
		};
	} finally {
		await testPool.end();
	}
}

/**
 * Performs safe decryption and restoration of a backup archive into an isolated target database.
 *
 * @param {Object} options
 * @param {string} options.backupFilePath - Path to .dump.gpg archive
 * @param {string} options.targetDb - Name of target database
 * @param {string} [options.passphrase] - Decryption passphrase
 * @param {boolean} [options.confirmDestructiveRestore] - Skip interactive confirmation
 * @param {Object} [options.env] - Environment override
 */
async function performRestore(options = {}) {
	registerSignalHandlers();
	const startTime = Date.now();
	const env = options.env || process.env;
	const baseConfig = parseConnectionConfig(env);

	const backupFilePath = path.resolve(options.backupFilePath);
	if (!fs.existsSync(backupFilePath)) {
		throw new Error(`Backup archive not found at: ${backupFilePath}`);
	}

	const targetDb = options.targetDb || env.RESTORE_TARGET_DB;
	if (!targetDb) {
		throw new Error(
			"Target database must be explicitly specified (via options.targetDb, --target-db, or RESTORE_TARGET_DB).",
		);
	}

	// Target configuration merges base connection with target database
	const targetConfig = {
		...baseConfig,
		database: targetDb,
	};

	// --- Safeguard 1: Validate Target Safety (Rejects Cloud Hosts & Protected DBs) ---
	validateRestoreTarget(targetConfig, env);

	// --- Safeguard 2: Require Explicit Confirmation with Disclosed Target Identity ---
	const isInteractive =
		(options.isInteractive !== undefined ? options.isInteractive : process.stdin.isTTY) &&
		!options.confirmDestructiveRestore;
	if (isInteractive) {
		console.warn("\n========================================================");
		console.warn(" CAUTION: DESTRUCTIVE POSTGRESQL RESTORATION REQUESTED");
		console.warn("========================================================");
		console.warn(` Target Database:    ${targetConfig.database}`);
		console.warn(` Target Host:        ${targetConfig.host}:${targetConfig.port}`);
		console.warn(` Target User:        ${targetConfig.user} (password redacted)`);
		console.warn(` Source Archive:     ${backupFilePath}`);
		console.warn(
			" Any existing schema and records in the target database will be overwritten.",
		);
		console.warn("========================================================\n");

		const typedConfirmation = await promptUser(
			`Type the exact target database name '${targetDb}' to confirm: `,
		);
		if (typedConfirmation !== targetDb) {
			throw new Error("Restoration cancelled: Database name confirmation mismatch.");
		}
	} else if (!options.confirmDestructiveRestore) {
		throw new Error(
			"Non-interactive restoration aborted: --confirm-destructive-restore flag is mandatory for automated runs.",
		);
	}

	// --- Decryption Passphrase Resolution ---
	const passphrase =
		options.passphrase ||
		env.BACKUP_PASSPHRASE ||
		env.BACKUP_ENCRYPTION_KEY;

	if (!passphrase) {
		throw new Error(
			"Decryption passphrase is required. Set BACKUP_PASSPHRASE (or BACKUP_ENCRYPTION_KEY) environment variable.",
		);
	}

	const gpgBin = findGpgBinary();
	const pgRestoreBin = findPgBinary("pg_restore");

	// Secure temporary unencrypted dump file (0600 on POSIX, exclusive creation)
	const tempDir = path.dirname(backupFilePath);
	const tempDumpPath = createSecureTempFile(tempDir, ".tmp_restore", ".dump");
	activeTempFiles.add(tempDumpPath);

	try {
		// 1. Decrypt backup archive
		// Passphrase piped via stdin (--passphrase-fd 0), NEVER exposed in command-line arguments
		const gpgArgs = [
			"--decrypt",
			"--batch",
			"--yes",
			"--pinentry-mode",
			"loopback",
			"--passphrase-fd",
			"0",
			"-o",
			tempDumpPath,
			backupFilePath,
		];

		const gpgRes = await executeProcess(
			gpgBin,
			gpgArgs,
			{
				stdio: ["pipe", "pipe", "pipe"],
			},
			`${passphrase}\n`,
		);

		if (gpgRes.code !== 0) {
			throw new Error(
				`GPG decryption failed with exit code ${gpgRes.code}: ${gpgRes.stderr.trim()}`,
			);
		}

		if (!fs.existsSync(tempDumpPath) || fs.statSync(tempDumpPath).size === 0) {
			throw new Error("Decryption completed but unencrypted dump is missing or zero bytes.");
		}

		// 2. Run pg_restore with safe ownership and privilege handling
		const restoreArgs = [
			"-h",
			targetConfig.host,
			"-p",
			targetConfig.port,
			"-U",
			targetConfig.user,
			"-d",
			targetConfig.database,
			"--no-owner",
			"--no-privileges",
			"--clean",
			"--if-exists",
			tempDumpPath,
		];

		const restoreEnv = {
			...process.env,
			PGPASSWORD: targetConfig.password,
		};
		if (targetConfig.ssl) {
			restoreEnv.PGSSLMODE = "require";
		}

		const restoreRes = await executeProcess(
			pgRestoreBin,
			restoreArgs,
			{
				env: restoreEnv,
				stdio: ["ignore", "pipe", "pipe"],
			},
			null,
		);

		// STRICT ERROR HANDLING: Every non-zero exit code is treated as fatal failure
		if (restoreRes.code !== 0) {
			const sanitizedError = restoreRes.stderr
				? restoreRes.stderr.replace(/password=[^\s]+/gi, "password=***").trim()
				: `pg_restore exited with code ${restoreRes.code}`;
			throw new Error(`pg_restore failed with exit code ${restoreRes.code}: ${sanitizedError}`);
		}

		// 3. Post-Restore Schema & Data Verification
		// Verifies tables and migrations directly; NEVER executes migrate.js automatically
		const verification = await verifyRestoredDatabase(targetConfig);

		const durationMs = Date.now() - startTime;

		return {
			success: true,
			targetDatabase: targetConfig.database,
			host: targetConfig.host,
			port: targetConfig.port,
			backupArchive: path.basename(backupFilePath),
			durationMs,
			verification,
			timestamp: new Date().toISOString(),
		};
	} finally {
		// Clean up temporary unencrypted dump file safely
		if (fs.existsSync(tempDumpPath)) {
			try {
				fs.unlinkSync(tempDumpPath);
				activeTempFiles.delete(tempDumpPath);
			} catch (unlinkErr) {
				console.error(
					`Warning: Failed to remove temporary restore dump: ${unlinkErr.message}`,
				);
			}
		}
	}
}

// CLI entry point
if (require.main === module) {
	(async () => {
		try {
			// Parse CLI arguments
			const args = process.argv.slice(2);
			let backupFile = null;
			let targetDb = null;
			let confirmDestructiveRestore = false;

			for (const arg of args) {
				if (arg.startsWith("--file=")) {
					backupFile = arg.split("=")[1];
				} else if (arg.startsWith("--target-db=")) {
					targetDb = arg.split("=")[1];
				} else if (arg === "--confirm-destructive-restore") {
					confirmDestructiveRestore = true;
				} else if (!arg.startsWith("--") && !backupFile) {
					backupFile = arg;
				}
			}

			if (!backupFile) {
				console.error(
					"Usage: node restore.js <backup_archive.dump.gpg> --target-db=<isolated_target_db> [--confirm-destructive-restore]",
				);
				process.exit(1);
			}

			console.log("[restore] Starting safe PostgreSQL restoration...");
			const result = await performRestore({
				backupFilePath: backupFile,
				targetDb,
				confirmDestructiveRestore,
			});

			console.log("\n========================================================");
			console.log(" PostgreSQL Restoration and Verification Succeeded");
			console.log("========================================================");
			console.log(` Status:             SUCCESS`);
			console.log(` Restored Database:  ${result.targetDatabase}`);
			console.log(` Restored Host:      ${result.host}:${result.port}`);
			console.log(` Restored Archive:   ${result.backupArchive}`);
			console.log(` Tables Restored:    ${result.verification.tableCount}`);
			console.log(` Migrations Seeded:  ${result.verification.migrationCount}`);
			console.log(` Holidays Seeded:    ${result.verification.holidayCount}`);
			console.log(` Duration:           ${result.durationMs} ms`);
			console.log(` Timestamp:          ${result.timestamp}`);
			console.log("========================================================\n");
			process.exit(0);
		} catch (err) {
			console.error("\n[restore] FAILED:", err.message);
			process.exit(1);
		}
	})();
}

module.exports = {
	performRestore,
	verifyRestoredDatabase,
	validateRestoreTarget,
	isLocalHost,
};
