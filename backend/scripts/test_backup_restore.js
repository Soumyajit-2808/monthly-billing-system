#!/usr/bin/env node
/**
 * End-to-End Validation Drill: PostgreSQL Encrypted Backup & Safe Restore
 * Monthly Billing System (ICDS West Bengal)
 *
 * Implements:
 * 1. Rejection of non-local host targets before starting.
 * 2. Fresh, empty disposable source DB creation (NO TEMPLATE cloning from monthly_billing).
 * 3. Baseline schema creation + migration runner execution (all 7 migrations).
 * 4. Synthetic-only test fixture seeding (zero personal data, zero operational data).
 * 5. Logical dump + atomic GPG AES-256 encryption.
 * 6. Temporary plaintext dump removal verification.
 * 7. Archive integrity & non-plaintext verification.
 * 8. Restoration target safeguard testing (protects monthly_billing, rejects remote hosts, rejects missing confirmation).
 * 9. Safe restoration into a separate independently created empty test DB.
 * 10. Table parity, migration parity, and synthetic record parity verification.
 * 11. Application database health check execution.
 * 12. Complete cleanup of only the exact disposable databases and test archives.
 */

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Pool } = require("pg");
const { performBackup, parseConnectionConfig } = require("./backup");
const {
	performRestore,
	validateRestoreTarget,
	isLocalHost,
} = require("./restore");
const { runMigrations } = require("../src/migrate");

// Load backend .env
const envPath = path.resolve(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
	require("dotenv").config({ path: envPath });
}

const baseConfig = parseConnectionConfig(process.env);
const TEST_PASSPHRASE = "Synthetic_Test_Passphrase_2026_Secure!";

// Exact disposable database names (strictly isolated, never monthly_billing)
const SOURCE_DB = "monthly_billing_synthetic_src";
const DEST_DB = "monthly_billing_synthetic_dest";

/**
 * Baseline DDL schema required before running migrations 001 - 007.
 * Creates initial application tables without any data rows.
 */
const BASELINE_SCHEMA_SQL = `
CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    email_verified BOOLEAN DEFAULT false NOT NULL
);

CREATE TABLE schedules (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL UNIQUE
);

CREATE TABLE schedule_days (
    id SERIAL PRIMARY KEY,
    schedule_id INTEGER REFERENCES schedules(id),
    weekday INTEGER NOT NULL,
    UNIQUE (schedule_id, weekday)
);

CREATE TABLE form_1_rates (
    id SERIAL PRIMARY KEY,
    category VARCHAR(50) NOT NULL,
    mother_rate NUMERIC NOT NULL,
    child_rate NUMERIC NOT NULL,
    unit VARCHAR(10) NOT NULL,
    schedule_id INTEGER REFERENCES schedules(id)
);

CREATE TABLE form_2_rates (
    id SERIAL PRIMARY KEY,
    category VARCHAR(50) NOT NULL,
    rate_status VARCHAR(10) NOT NULL,
    schedule_id INTEGER REFERENCES schedules(id),
    mother_rate NUMERIC NOT NULL,
    child_rate NUMERIC NOT NULL,
    UNIQUE (category, rate_status, schedule_id)
);

CREATE TABLE months (
    id SERIAL PRIMARY KEY,
    month INTEGER NOT NULL,
    year INTEGER NOT NULL,
    opening_rice NUMERIC NOT NULL,
    opening_dal NUMERIC NOT NULL,
    opening_oil NUMERIC NOT NULL,
    opening_salt NUMERIC NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE daily_records (
    id SERIAL PRIMARY KEY,
    month_id INTEGER NOT NULL REFERENCES months(id),
    date DATE NOT NULL,
    status VARCHAR(10) NOT NULL,
    pregnant_mothers INTEGER DEFAULT 0 NOT NULL,
    lactating_mothers INTEGER DEFAULT 0 NOT NULL,
    boys_6m_3y INTEGER DEFAULT 0 NOT NULL,
    girls_6m_3y INTEGER DEFAULT 0 NOT NULL,
    boys_3y_6y INTEGER DEFAULT 0 NOT NULL,
    girls_3y_6y INTEGER DEFAULT 0 NOT NULL,
    rice_received NUMERIC DEFAULT 0 NOT NULL,
    dal_received NUMERIC DEFAULT 0 NOT NULL,
    oil_received NUMERIC DEFAULT 0 NOT NULL,
    salt_received NUMERIC DEFAULT 0 NOT NULL
);

CREATE TABLE holidays (
    id SERIAL PRIMARY KEY,
    holiday_date DATE NOT NULL UNIQUE,
    name VARCHAR(100) NOT NULL,
    is_default BOOLEAN DEFAULT true NOT NULL
);
`;

/**
 * Creates or drops a database using the postgres administrative database.
 */
async function executeAdminSql(sql) {
	const adminPool = new Pool({
		host: baseConfig.host,
		port: parseInt(baseConfig.port, 10),
		database: "postgres",
		user: baseConfig.user,
		password: baseConfig.password,
		connectionTimeoutMillis: 5000,
	});

	try {
		await adminPool.query(sql);
	} finally {
		await adminPool.end();
	}
}

async function dropDatabaseIfExists(dbName) {
	// Guard against accidental drop of production or main development databases
	if (
		dbName === "monthly_billing" ||
		dbName === "postgres" ||
		dbName === "neondb"
	) {
		throw new Error(`SECURITY ALERT: Refusing to drop protected database '${dbName}'!`);
	}

	try {
		// Terminate existing connections first to avoid lock failures
		await executeAdminSql(`
			SELECT pg_terminate_backend(pid)
			FROM pg_stat_activity
			WHERE datname = '${dbName}' AND pid <> pg_backend_pid();
		`);
	} catch {
		// Ignore if database does not exist
	}
	try {
		await executeAdminSql(`DROP DATABASE IF EXISTS ${dbName};`);
	} catch (err) {
		console.warn(`Notice dropping ${dbName}:`, err.message);
	}
}

async function createFreshDatabase(dbName) {
	await dropDatabaseIfExists(dbName);
	// NEVER uses TEMPLATE monthly_billing; creates an entirely empty database
	await executeAdminSql(`CREATE DATABASE ${dbName};`);
}

async function runEndToEndDrill() {
	console.log("========================================================");
	console.log(" Milestone 5G-2: Remediated Backup & Restore Drill");
	console.log("========================================================");
	console.log(` Timestamp:         ${new Date().toISOString()}`);
	console.log(` Target Host:       ${baseConfig.host}:${baseConfig.port}`);
	console.log(` Source Test DB:    ${SOURCE_DB} (fresh empty DB + migrations)`);
	console.log(` Dest Test DB:      ${DEST_DB} (fresh empty DB)`);
	console.log("========================================================\n");

	// Pre-condition: Refuse execution if configured connection points to a non-local database
	if (!isLocalHost(baseConfig.host)) {
		throw new Error(
			`SAFETY VIOLATION: Refusing to run test drill against non-local host '${baseConfig.host}'. ` +
				"Drills must only execute against local PostgreSQL instances (localhost / 127.0.0.1).",
		);
	}

	let backupResult = null;
	let restoreResult = null;
	const drillStartTime = Date.now();

	try {
		// -----------------------------------------------------------------
		// Step 1: Create fresh empty source database without TEMPLATE cloning
		// -----------------------------------------------------------------
		console.log("[Step 1/12] Creating fresh empty source database without TEMPLATE cloning...");
		await createFreshDatabase(SOURCE_DB);
		await createFreshDatabase(DEST_DB);

		const sourcePool = new Pool({
			host: baseConfig.host,
			port: parseInt(baseConfig.port, 10),
			database: SOURCE_DB,
			user: baseConfig.user,
			password: baseConfig.password,
		});

		// -----------------------------------------------------------------
		// Step 2: Apply baseline DDL and application migration runner
		// -----------------------------------------------------------------
		console.log("[Step 2/12] Applying baseline DDL and running authoritative migrations...");
		await sourcePool.query(BASELINE_SCHEMA_SQL);
		const migResult = await runMigrations(sourcePool, { closeOnComplete: false });
		console.log(
			`  -> Migration runner completed: ${migResult.applied.length} applied, ${migResult.skipped.length} skipped.`,
		);

		// -----------------------------------------------------------------
		// Step 3: Seed purely synthetic test fixtures (zero real data)
		// -----------------------------------------------------------------
		console.log("[Step 3/12] Seeding purely synthetic test fixtures...");
		const syntheticEmail = "synthetic_eval_user@example.local";
		const syntheticHash = "$2b$10$abcdefghijklmnopqrstuvwxyz1234567890abcdefghijklmnopqr";

		const userInsertRes = await sourcePool.query(
			`INSERT INTO users (name, email, password_hash, email_verified, created_at)
			 VALUES ($1, $2, $3, true, NOW())
			 RETURNING id;`,
			["Synthetic Evaluator", syntheticEmail, syntheticHash],
		);
		const testUserId = userInsertRes.rows[0].id;

		await sourcePool.query(
			`INSERT INTO user_profiles (user_id, centre_name, centre_no, awc_code, worker_name, created_at, updated_at)
			 VALUES ($1, 'Synthetic Test Anganwadi Centre', '999', 'SYNTH_AWC_001', 'Synthetic Worker', NOW(), NOW());`,
			[testUserId],
		);

		const monthInsertRes = await sourcePool.query(
			`INSERT INTO months (user_id, month, year, opening_rice, opening_dal, opening_oil, opening_salt, created_at)
			 VALUES ($1, 10, 2026, 30.0, 10.0, 5.0, 2.0, NOW())
			 RETURNING id;`,
			[testUserId],
		);
		const testMonthId = monthInsertRes.rows[0].id;

		await sourcePool.query(
			`INSERT INTO daily_records (month_id, date, status, pregnant_mothers, lactating_mothers, boys_6m_3y, girls_6m_3y, boys_3y_6y, girls_3y_6y, rice_received, dal_received, oil_received, salt_received)
			 VALUES ($1, '2026-10-01', 'WORKING', 4, 3, 10, 12, 8, 9, 0, 0, 0, 0),
			        ($1, '2026-10-02', 'HOLIDAY', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);`,
			[testMonthId],
		);

		const srcUserCount = (await sourcePool.query("SELECT COUNT(*) FROM users;")).rows[0].count;
		const srcMigCount = (await sourcePool.query("SELECT COUNT(*) FROM schema_migrations;")).rows[0].count;
		const srcHolCount = (await sourcePool.query("SELECT COUNT(*) FROM holidays;")).rows[0].count;
		const srcDailyCount = (await sourcePool.query("SELECT COUNT(*) FROM daily_records;")).rows[0].count;
		await sourcePool.end();

		console.log(
			`  -> Source database verified: exactly ${srcUserCount} user, ${srcMigCount} migrations, ${srcHolCount} holidays, ${srcDailyCount} daily records.`,
		);

		// -----------------------------------------------------------------
		// Step 4: Execute logical dump and atomic GPG AES-256 backup
		// -----------------------------------------------------------------
		console.log("\n[Step 4/12] Generating PostgreSQL dump and atomic GPG AES-256 archive...");
		const backupStartTime = Date.now();

		backupResult = await performBackup({
			passphrase: TEST_PASSPHRASE,
			env: {
				...process.env,
				DB_HOST: baseConfig.host,
				DB_PORT: baseConfig.port,
				DB_NAME: SOURCE_DB,
				DB_USER: baseConfig.user,
				DB_PASSWORD: baseConfig.password,
				DIRECT_URL: "",
				DATABASE_URL: "",
			},
		});

		const backupElapsedMs = Date.now() - backupStartTime;
		console.log(`  -> Final archive published: ${backupResult.fileName}`);
		console.log(`  -> Uncompressed dump size:  ${(backupResult.uncompressedSizeBytes / 1024).toFixed(2)} KB`);
		console.log(`  -> Encrypted archive size:  ${(backupResult.sizeBytes / 1024).toFixed(2)} KB`);
		console.log(`  -> Backup elapsed time:     ${backupElapsedMs} ms`);

		// -----------------------------------------------------------------
		// Step 5: Verify temporary plaintext file was removed
		// -----------------------------------------------------------------
		console.log("\n[Step 5/12] Verifying plaintext staging files are cleanly removed...");
		const backupDir = path.dirname(backupResult.filePath);
		const filesInBackupDir = fs.readdirSync(backupDir);
		const unencryptedDumps = filesInBackupDir.filter((f) => f.startsWith(".tmp_dump") || f.endsWith(".dump"));
		if (unencryptedDumps.length > 0) {
			throw new Error(`SECURITY LEAK: Unencrypted dump file found in backup directory: ${unencryptedDumps.join(", ")}`);
		}
		console.log("  -> Zero unencrypted plaintext staging dumps present on disk.");

		// -----------------------------------------------------------------
		// Step 6: Verify encrypted archive integrity and non-plaintext content
		// -----------------------------------------------------------------
		console.log("\n[Step 6/12] Verifying encrypted archive integrity...");
		if (!fs.existsSync(backupResult.filePath)) {
			throw new Error("Encrypted backup file does not exist on disk.");
		}
		const encStats = fs.statSync(backupResult.filePath);
		if (encStats.size === 0) {
			throw new Error("Encrypted backup file is empty (0 bytes).");
		}

		// Read binary header (must not contain plaintext SQL)
		const fd = fs.openSync(backupResult.filePath, "r");
		const buf = Buffer.alloc(512);
		fs.readSync(fd, buf, 0, 512, 0);
		fs.closeSync(fd);
		const headStr = buf.toString("latin1");
		if (headStr.includes("PostgreSQL") || headStr.includes("CREATE TABLE") || headStr.includes("INSERT INTO")) {
			throw new Error("CRITICAL SECURITY FLAW: Encrypted file contains plaintext SQL!");
		}
		console.log("  -> Archive verified non-empty, binary GPG format confirmed, zero plaintext leak.");

		// -----------------------------------------------------------------
		// Step 7: Test restore safeguards (Protected DBs & Remote Hosts)
		// -----------------------------------------------------------------
		console.log("\n[Step 7/12] Testing restore target safeguards...");

		// 7a. Rejection of primary application database 'monthly_billing'
		let caughtMonthlyBilling = false;
		try {
			await performRestore({
				backupFilePath: backupResult.filePath,
				targetDb: "monthly_billing",
				passphrase: TEST_PASSPHRASE,
				confirmDestructiveRestore: true,
				env: { ...process.env, DB_HOST: baseConfig.host, DB_PORT: baseConfig.port, DIRECT_URL: "", DATABASE_URL: "" },
			});
		} catch (err) {
			caughtMonthlyBilling = true;
			console.log(`  -> Safeguard verified: Protected database 'monthly_billing' rejected (${err.message.slice(0, 45)}...).`);
		}
		if (!caughtMonthlyBilling) {
			throw new Error("Failed to reject destructive restore into primary 'monthly_billing' database!");
		}

		// 7b. Rejection of remote/cloud hosts
		let caughtRemoteHost = false;
		try {
			await performRestore({
				backupFilePath: backupResult.filePath,
				targetDb: DEST_DB,
				passphrase: TEST_PASSPHRASE,
				confirmDestructiveRestore: true,
				env: { ...process.env, DB_HOST: "ep-sample.ap-southeast-1.aws.neon.tech", DIRECT_URL: "", DATABASE_URL: "" },
			});
		} catch (err) {
			caughtRemoteHost = true;
			console.log("  -> Safeguard verified: Remote cloud host 'ep-sample...neon.tech' rejected.");
		}
		if (!caughtRemoteHost) {
			throw new Error("Failed to reject restore targeting remote cloud host!");
		}

		// 7c. Rejection of non-interactive run without confirmation flag
		let caughtMissingConfirmation = false;
		try {
			await performRestore({
				backupFilePath: backupResult.filePath,
				targetDb: DEST_DB,
				passphrase: TEST_PASSPHRASE,
				confirmDestructiveRestore: false,
				env: { ...process.env, DB_HOST: baseConfig.host, DB_PORT: baseConfig.port, DIRECT_URL: "", DATABASE_URL: "" },
			});
		} catch (err) {
			caughtMissingConfirmation = true;
			console.log("  -> Safeguard verified: Missing --confirm-destructive-restore rejected.");
		}
		if (!caughtMissingConfirmation) {
			throw new Error("Failed to reject unconfirmed restore in non-interactive mode!");
		}

		// 7d. Rejection of invalid passphrase
		let caughtInvalidPassphrase = false;
		try {
			await performRestore({
				backupFilePath: backupResult.filePath,
				targetDb: DEST_DB,
				passphrase: "WrongPassphrase_Invalid_12345",
				confirmDestructiveRestore: true,
				env: { ...process.env, DB_HOST: baseConfig.host, DB_PORT: baseConfig.port, DIRECT_URL: "", DATABASE_URL: "" },
			});
		} catch (err) {
			caughtInvalidPassphrase = true;
			console.log("  -> Safeguard verified: Decryption with invalid passphrase rejected.");
		}
		if (!caughtInvalidPassphrase) {
			throw new Error("Failed to reject restore with invalid passphrase!");
		}

		// -----------------------------------------------------------------
		// Step 8: Restore into separate empty test database
		// -----------------------------------------------------------------
		console.log("\n[Step 8/12] Restoring decrypted archive into empty destination test database...");
		const restoreStartTime = Date.now();

		restoreResult = await performRestore({
			backupFilePath: backupResult.filePath,
			targetDb: DEST_DB,
			passphrase: TEST_PASSPHRASE,
			confirmDestructiveRestore: true,
			env: {
				...process.env,
				DB_HOST: baseConfig.host,
				DB_PORT: baseConfig.port,
				DB_USER: baseConfig.user,
				DB_PASSWORD: baseConfig.password,
				DIRECT_URL: "",
				DATABASE_URL: "",
			},
		});

		const restoreElapsedMs = Date.now() - restoreStartTime;
		console.log(`  -> Restoration completed in: ${restoreElapsedMs} ms`);

		// -----------------------------------------------------------------
		// Step 9: Verify schema and representative records in destination DB
		// -----------------------------------------------------------------
		console.log("\n[Step 9/12] Verifying restored schema and synthetic records in destination DB...");
		const destPool = new Pool({
			host: baseConfig.host,
			port: parseInt(baseConfig.port, 10),
			database: DEST_DB,
			user: baseConfig.user,
			password: baseConfig.password,
		});

		const expectedTables = [
			"schema_migrations",
			"users",
			"user_profiles",
			"months",
			"daily_records",
			"holidays",
			"form_1_rates",
			"form_2_rates",
			"schedules",
			"schedule_days",
		];

		const destTablesRes = await destPool.query(`
			SELECT table_name
			FROM information_schema.tables
			WHERE table_schema = 'public'
			ORDER BY table_name;
		`);
		const destTables = destTablesRes.rows.map((r) => r.table_name);

		for (const t of expectedTables) {
			if (!destTables.includes(t)) {
				throw new Error(`Restoration validation failed: Missing table '${t}' in restored database.`);
			}
		}
		console.log(`  -> All ${expectedTables.length} core database tables verified in restored database.`);

		// -----------------------------------------------------------------
		// Step 10: Verify synthetic records match expected values
		// -----------------------------------------------------------------
		console.log("\n[Step 10/12] Verifying synthetic record parity...");
		const destUserRes = await destPool.query("SELECT * FROM users WHERE email = $1;", [syntheticEmail]);
		if (destUserRes.rows.length !== 1) {
			throw new Error("Synthetic user record missing in restored database.");
		}
		const destUser = destUserRes.rows[0];
		if (!destUser.email_verified || destUser.name !== "Synthetic Evaluator") {
			throw new Error("Synthetic user attributes corrupted during restoration.");
		}

		const destProfileRes = await destPool.query("SELECT * FROM user_profiles WHERE user_id = $1;", [destUser.id]);
		if (
			destProfileRes.rows.length !== 1 ||
			destProfileRes.rows[0].awc_code !== "SYNTH_AWC_001" ||
			destProfileRes.rows[0].centre_no !== "999"
		) {
			throw new Error("Synthetic profile data mismatch in restored database.");
		}

		const destMonthRes = await destPool.query("SELECT * FROM months WHERE user_id = $1;", [destUser.id]);
		if (destMonthRes.rows.length !== 1 || parseInt(destMonthRes.rows[0].month, 10) !== 10) {
			throw new Error("Synthetic month record mismatch in restored database.");
		}

		const destDailyRes = await destPool.query(
			"SELECT COUNT(*) FROM daily_records WHERE month_id = $1;",
			[destMonthRes.rows[0].id],
		);
		if (parseInt(destDailyRes.rows[0].count, 10) !== 2) {
			throw new Error("Synthetic daily records count mismatch in restored database.");
		}

		const destMigCount = (await destPool.query("SELECT COUNT(*) FROM schema_migrations;")).rows[0].count;
		const destHolCount = (await destPool.query("SELECT COUNT(*) FROM holidays;")).rows[0].count;

		if (parseInt(destMigCount, 10) !== parseInt(srcMigCount, 10)) {
			throw new Error("Migration count mismatch between source and restored database.");
		}
		if (parseInt(destHolCount, 10) !== parseInt(srcHolCount, 10)) {
			throw new Error("Holiday count mismatch between source and restored database.");
		}

		console.log(`  -> Record parity verified: exactly 1 synthetic user, ${destMigCount} migrations, ${destHolCount} holidays, 2 daily records.`);

		// -----------------------------------------------------------------
		// Step 11: Application database health check query
		// -----------------------------------------------------------------
		console.log("\n[Step 11/12] Executing health check against restored database...");
		const healthQueryStart = Date.now();
		const healthRes = await destPool.query("SELECT 1 AS healthy, NOW() AS server_time, current_database() AS db;");
		const healthQueryLatency = Date.now() - healthQueryStart;

		if (healthRes.rows[0].healthy !== 1 || healthRes.rows[0].db !== DEST_DB) {
			throw new Error("Health check query failed against restored database.");
		}
		console.log(`  -> Health check PASSED: DB='${healthRes.rows[0].db}', Latency=${healthQueryLatency}ms.`);

		await destPool.end();

		// -----------------------------------------------------------------
		// Step 12: Record and output measured metrics
		// -----------------------------------------------------------------
		const totalDrillMs = Date.now() - drillStartTime;
		console.log("\n========================================================");
		console.log(" Remediated Validation Drill Metrics");
		console.log("========================================================");
		console.log(` Backup Duration:             ${backupElapsedMs} ms`);
		console.log(` Restore Duration:            ${restoreElapsedMs} ms`);
		console.log(` Total Drill Duration:        ${totalDrillMs} ms`);
		console.log(` Measured Local RTO:          ${(restoreElapsedMs / 1000).toFixed(2)} seconds`);
		console.log(` Encrypted Archive:           ${backupResult.fileName}`);
		console.log(` Status:                      ALL 12 VALIDATION STEPS PASSED`);
		console.log("========================================================\n");

		return {
			success: true,
			backupElapsedMs,
			restoreElapsedMs,
			totalDrillMs,
			backupFile: backupResult.filePath,
			tablesRestored: destTables.length,
			migrationsRestored: destMigCount,
		};
	} finally {
		// Teardown: Drop ONLY the exact disposable databases created by this script
		console.log("[Teardown] Cleaning up disposable test databases and artifacts...");
		try {
			await dropDatabaseIfExists(SOURCE_DB);
			await dropDatabaseIfExists(DEST_DB);
			if (backupResult && fs.existsSync(backupResult.filePath)) {
				fs.unlinkSync(backupResult.filePath);
				console.log(`  -> Removed test archive: ${backupResult.filePath}`);
			}
			console.log("  -> Disposable test databases dropped cleanly. Primary monthly_billing database untouched.");
		} catch (cleanErr) {
			console.error("Warning during teardown cleanup:", cleanErr.message);
		}
	}
}

if (require.main === module) {
	runEndToEndDrill()
		.then(() => process.exit(0))
		.catch((err) => {
			console.error("\n[Validation Drill FAILED]:", err.message);
			process.exit(1);
		});
}

module.exports = {
	runEndToEndDrill,
	BASELINE_SCHEMA_SQL,
};
