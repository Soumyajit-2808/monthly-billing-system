#!/usr/bin/env node
/**
 * Local PostgreSQL Backup Utility (Hardened & Atomic)
 * Monthly Billing System (ICDS West Bengal)
 *
 * Implements:
 * - Dedicated stdin passphrase piping (--passphrase-fd 0) with AES-256 symmetric cipher
 * - Secure temporary plaintext dump files with restricted permissions (0600 on POSIX, exclusive creation)
 * - Atomic encrypted archive creation (staged to .tmp_enc_*.dump.gpg, verified, and renamed)
 * - Best-effort signal handlers (SIGINT, SIGTERM, SIGHUP) for cleanup and child process termination
 * - Zero command-line secret leaks (PGPASSWORD and passphrases never exposed in argv or logs)
 */

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { URL } = require("node:url");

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
		// Terminate spawned child process safely if active
		if (activeChildProcess && !activeChildProcess.killed) {
			try {
				activeChildProcess.kill("SIGTERM");
			} catch {
				// Ignore secondary process kill error
			}
		}

		// Best-effort cleanup of temporary files created by this process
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
 * Creates a temporary file path with exclusive creation and owner-only permissions.
 * On POSIX systems, applies 0o600 mode.
 * On Windows, ensures exclusive creation (wx flag) and documents platform ACL limitations.
 */
function createSecureTempFile(directory, prefix, extension) {
	const rand = crypto.randomBytes(8).toString("hex");
	const fileName = `${prefix}_${Date.now()}_${rand}${extension}`;
	const filePath = path.join(directory, fileName);

	// Exclusive creation: fails if file already exists
	const isPosix = process.platform !== "win32";
	const openFlags = "wx";
	const mode = isPosix ? 0o600 : 0o666;

	const fd = fs.openSync(filePath, openFlags, mode);
	fs.closeSync(fd);

	// Ensure POSIX mode is explicitly 0o600 even if umask modified it
	if (isPosix) {
		try {
			fs.chmodSync(filePath, 0o600);
		} catch {
			// Best-effort chmod
		}
	}

	return filePath;
}

/**
 * Resolves PostgreSQL binaries (pg_dump, pg_restore, psql).
 * Checks PG_BIN_DIR, standard Windows PostgreSQL installations, and system PATH.
 */
function findPgBinary(binName) {
	const isWin = process.platform === "win32";
	const exe = isWin ? `${binName}.exe` : binName;

	if (process.env.PG_BIN_DIR) {
		const candidate = path.join(process.env.PG_BIN_DIR, exe);
		if (fs.existsSync(candidate)) return candidate;
	}

	if (isWin) {
		const defaultRoots = [
			"C:\\Program Files\\PostgreSQL",
			"C:\\Program Files (x86)\\PostgreSQL",
		];
		for (const root of defaultRoots) {
			if (fs.existsSync(root)) {
				try {
					const versions = fs.readdirSync(root);
					for (const v of versions) {
						const candidate = path.join(root, v, "bin", exe);
						if (fs.existsSync(candidate)) return candidate;
					}
				} catch {
					// Continue checking next root
				}
			}
		}
	}

	return binName; // Fallback to system PATH
}

/**
 * Resolves GPG binary.
 * Checks GPG_PATH, standard Windows Git / GnuPG installations, and system PATH.
 */
function findGpgBinary() {
	const isWin = process.platform === "win32";
	const exe = isWin ? "gpg.exe" : "gpg";

	if (process.env.GPG_PATH) {
		if (fs.existsSync(process.env.GPG_PATH)) return process.env.GPG_PATH;
	}

	if (isWin) {
		const candidates = [
			"C:\\Program Files\\Git\\usr\\bin\\gpg.exe",
			"C:\\Program Files (x86)\\GnuPG\\bin\\gpg.exe",
			"C:\\Program Files\\GnuPG\\bin\\gpg.exe",
		];
		for (const c of candidates) {
			if (fs.existsSync(c)) return c;
		}
	}

	return exe; // Fallback to system PATH
}

/**
 * Parses PostgreSQL connection configuration.
 * Priority:
 *   1. DIRECT_URL (direct Neon unpooled compute connection for dumps/DDL)
 *   2. DATABASE_URL (application connection URI)
 *   3. Discrete variables: DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD
 */
function parseConnectionConfig(env = process.env) {
	const uri = env.DIRECT_URL || env.DATABASE_URL;

	if (uri) {
		try {
			const parsed = new URL(uri);
			return {
				host: parsed.hostname,
				port: parsed.port || "5432",
				database: parsed.pathname.replace(/^\//, ""),
				user: decodeURIComponent(parsed.username || ""),
				password: decodeURIComponent(parsed.password || ""),
				ssl:
					parsed.searchParams.get("sslmode") === "require" ||
					parsed.searchParams.get("sslmode") === "verify-ca" ||
					parsed.searchParams.get("sslmode") === "verify-full",
				source: env.DIRECT_URL ? "DIRECT_URL" : "DATABASE_URL",
			};
		} catch (err) {
			throw new Error(`Failed to parse database connection URL: ${err.message}`);
		}
	}

	return {
		host: env.DB_HOST || "localhost",
		port: env.DB_PORT ? String(env.DB_PORT) : "5432",
		database: env.DB_NAME || "monthly_billing",
		user: env.DB_USER || "postgres",
		password: env.DB_PASSWORD || "",
		ssl: env.DB_SSL === "true",
		source: "DB_DISCRETE_PARAMS",
	};
}

/**
 * Generates a unique, collision-resistant backup filename.
 */
function generateBackupFilename(dbName) {
	const now = new Date();
	const pad = (n) => String(n).padStart(2, "0");
	const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
	const rand = crypto.randomBytes(4).toString("hex");
	return `backup_${dbName}_${timestamp}_${rand}.dump.gpg`;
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
 * Atomically publishes a verified staging archive to its destination using hard-link
 * creation (fs.linkSync) to guarantee strict no-overwrite semantics.
 *
 * In POSIX (link(2)) and Windows NTFS (CreateHardLink), linking fails atomically with
 * EEXIST if the destination already exists, leaving any existing archive completely untouched.
 *
 * Once the link is established, the staging link (tempEncPath) is unlinked.
 * If the filesystem does not support hard links (e.g. EPERM, ENOSYS, EXDEV, ENOTSUP),
 * fails closed with a fatal error. Never falls back to renameSync.
 *
 * @param {string} tempEncPath - Path to verified temporary staging archive
 * @param {string} destEncryptedFile - Path to final destination archive
 * @param {Object} [fsModule=fs] - Filesystem module dependency for testability
 */
function publishArchiveNoOverwrite(tempEncPath, destEncryptedFile, fsModule = fs) {
	try {
		fsModule.linkSync(tempEncPath, destEncryptedFile);
	} catch (err) {
		if (err.code === "EEXIST") {
			throw new Error(
				`Target backup archive already exists before atomic publication: ${destEncryptedFile}. Existing archive was left unchanged.`,
			);
		}
		if (
			err.code === "EPERM" ||
			err.code === "ENOSYS" ||
			err.code === "EXDEV" ||
			err.code === "ENOTSUP"
		) {
			throw new Error(
				`Atomic publication failed: Filesystem does not permit safe no-overwrite hard-link publication (${err.code}). ` +
					"Failing closed to prevent accidental archive overwrite. Ensure the backup directory is on an NTFS or POSIX filesystem with hard-link permissions.",
			);
		}
		throw new Error(`Atomic publication failed unexpectedly: ${err.message}`);
	}

	// Hard link established: destEncryptedFile now atomically references the data.
	// Clean up the temporary staging path.
	try {
		fsModule.unlinkSync(tempEncPath);
		activeTempFiles.delete(tempEncPath);
	} catch (unlinkErr) {
		console.warn(
			`Warning: Failed to remove temporary archive staging link: ${unlinkErr.message}`,
		);
	}
}

/**
 * Performs a complete encrypted backup with atomic publication.
 *
 * @param {Object} options
 * @param {string} [options.outDir] - Destination directory
 * @param {string} [options.passphrase] - Encryption passphrase (falls back to BACKUP_PASSPHRASE env)
 * @param {Object} [options.env] - Environment override
 */
async function performBackup(options = {}) {
	registerSignalHandlers();
	const startTime = Date.now();
	const env = options.env || process.env;
	const config = parseConnectionConfig(env);

	const passphrase =
		options.passphrase ||
		env.BACKUP_PASSPHRASE ||
		env.BACKUP_ENCRYPTION_KEY;

	if (!passphrase) {
		throw new Error(
			"Encryption passphrase is required. Set BACKUP_PASSPHRASE (or BACKUP_ENCRYPTION_KEY) environment variable.",
		);
	}

	const outDir =
		options.outDir ||
		env.BACKUP_DIR ||
		path.resolve(__dirname, "..", "backups");

	if (!fs.existsSync(outDir)) {
		fs.mkdirSync(outDir, { recursive: true });
	}

	// 1. Generate final archive path and verify collision avoidance
	const finalFileName = options.fileName || generateBackupFilename(config.database);
	const destEncryptedFile = path.join(outDir, finalFileName);

	if (fs.existsSync(destEncryptedFile)) {
		throw new Error(`Target backup file already exists: ${destEncryptedFile}`);
	}

	// 2. Create secure temporary staging paths (exclusive, 0600 on POSIX)
	const tempDumpPath = createSecureTempFile(outDir, ".tmp_dump", ".dump");
	activeTempFiles.add(tempDumpPath);

	const tempEncPath = createSecureTempFile(outDir, ".tmp_enc", ".dump.gpg");
	activeTempFiles.add(tempEncPath);

	const pgDumpBin = findPgBinary("pg_dump");
	const gpgBin = findGpgBinary();

	let backupSuccessful = false;

	try {
		// 3. Run pg_dump into temporary plaintext staging file
		// Pass credentials via environment (PGPASSWORD) to avoid process-list exposure (ps aux)
		const dumpArgs = [
			"-h",
			config.host,
			"-p",
			config.port,
			"-U",
			config.user,
			"-d",
			config.database,
			"--format=custom",
			"--no-owner",
			"--no-privileges",
			"-f",
			tempDumpPath,
		];

		const dumpEnv = {
			...process.env,
			PGPASSWORD: config.password,
		};
		if (config.ssl) {
			dumpEnv.PGSSLMODE = "require";
		}

		const dumpRes = await executeProcess(
			pgDumpBin,
			dumpArgs,
			{
				env: dumpEnv,
				stdio: ["ignore", "pipe", "pipe"],
			},
			null,
		);

		if (dumpRes.code !== 0) {
			throw new Error(
				`pg_dump failed with exit code ${dumpRes.code}: ${dumpRes.stderr.trim()}`,
			);
		}

		if (!fs.existsSync(tempDumpPath) || fs.statSync(tempDumpPath).size === 0) {
			throw new Error("pg_dump completed but generated an empty or missing dump file.");
		}

		const uncompressedSize = fs.statSync(tempDumpPath).size;

		// 4. Encrypt dump using GPG AES-256 into temporary encrypted archive (.tmp_enc_*)
		// Passphrase is piped via stdin (--passphrase-fd 0), NEVER passed as a CLI flag
		const gpgArgs = [
			"--symmetric",
			"--cipher-algo",
			"AES256",
			"--batch",
			"--yes",
			"--pinentry-mode",
			"loopback",
			"--passphrase-fd",
			"0",
			"-o",
			tempEncPath,
			tempDumpPath,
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
				`GPG encryption failed with exit code ${gpgRes.code}: ${gpgRes.stderr.trim()}`,
			);
		}

		// 5. Verify temporary encrypted archive exists and is non-empty
		if (!fs.existsSync(tempEncPath) || fs.statSync(tempEncPath).size === 0) {
			throw new Error("Encrypted backup staging failed: output archive is missing or zero bytes.");
		}

		// 6. Verify encrypted archive integrity with a test trial decryption check
		const nullDev = process.platform === "win32" ? "NUL" : "/dev/null";
		const testVerifyArgs = [
			"--decrypt",
			"--batch",
			"--yes",
			"--pinentry-mode",
			"loopback",
			"--passphrase-fd",
			"0",
			"-o",
			nullDev,
			tempEncPath,
		];

		const verifyRes = await executeProcess(
			gpgBin,
			testVerifyArgs,
			{
				stdio: ["pipe", "pipe", "pipe"],
			},
			`${passphrase}\n`,
		);

		if (verifyRes.code !== 0) {
			throw new Error(
				`GPG integrity verification failed for staging archive: ${verifyRes.stderr.trim()}`,
			);
		}

		// 7. Atomic publication: link staging archive to destination to guarantee no-overwrite
		publishArchiveNoOverwrite(tempEncPath, destEncryptedFile);
		activeTempFiles.delete(tempEncPath);

		const encryptedSize = fs.statSync(destEncryptedFile).size;
		const durationMs = Date.now() - startTime;
		backupSuccessful = true;

		return {
			success: true,
			filePath: destEncryptedFile,
			fileName: finalFileName,
			sizeBytes: encryptedSize,
			uncompressedSizeBytes: uncompressedSize,
			durationMs,
			database: config.database,
			host: config.host,
			connectionSource: config.source,
			timestamp: new Date().toISOString(),
		};
	} finally {
		// Clean up temporary unencrypted plaintext dump file safely
		if (fs.existsSync(tempDumpPath)) {
			try {
				fs.unlinkSync(tempDumpPath);
				activeTempFiles.delete(tempDumpPath);
			} catch (unlinkErr) {
				console.error(
					`Warning: Failed to remove temporary unencrypted dump: ${unlinkErr.message}`,
				);
			}
		}

		// Clean up staging encrypted file if publication was not completed
		if (fs.existsSync(tempEncPath)) {
			try {
				fs.unlinkSync(tempEncPath);
				activeTempFiles.delete(tempEncPath);
			} catch {
				// Ignore secondary cleanup error
			}
		}
	}
}

// CLI entry point
if (require.main === module) {
	(async () => {
		try {
			console.log("[backup] Starting PostgreSQL encrypted backup...");
			const result = await performBackup();
			console.log("\n========================================================");
			console.log(" PostgreSQL Encrypted Backup Succeeded");
			console.log("========================================================");
			console.log(` Status:             SUCCESS`);
			console.log(` Database:           ${result.database}`);
			console.log(` Host:               ${result.host} (${result.connectionSource})`);
			console.log(` Backup Archive:     ${result.fileName}`);
			console.log(` Location:           ${result.filePath}`);
			console.log(
				` Encrypted Size:     ${(result.sizeBytes / 1024).toFixed(2)} KB (${result.sizeBytes} bytes)`,
			);
			console.log(` Duration:           ${result.durationMs} ms`);
			console.log(` Timestamp:          ${result.timestamp}`);
			console.log("========================================================\n");
			process.exit(0);
		} catch (err) {
			console.error("\n[backup] FAILED:", err.message);
			process.exit(1);
		}
	})();
}

module.exports = {
	performBackup,
	parseConnectionConfig,
	generateBackupFilename,
	findPgBinary,
	findGpgBinary,
	createSecureTempFile,
	publishArchiveNoOverwrite,
};
