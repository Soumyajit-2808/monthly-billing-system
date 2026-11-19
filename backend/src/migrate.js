const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const pool = require("../db");

/**
 * Computes SHA-256 checksum of normalized file contents.
 */
function computeFileChecksum(content) {
	return crypto.createHash("sha256").update(content.trim()).digest("hex");
}

/**
 * Expected 2026 West Bengal holiday dataset seeded by migration 006.
 * Contains the authoritative expected metadata for all 26 official holidays.
 */
const EXPECTED_WB_2026_HOLIDAYS = [
	{ holiday_date: "2026-01-23", name: "Netaji Subhas Chandra Bose Birthday", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-01-26", name: "Republic Day", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-01-28", name: "Saraswati Puja (Sri Panchami)", category: "state_gov", source_notification: "WB Finance Dept State Holiday Notification", is_awc_holiday: true },
	{ holiday_date: "2026-03-03", name: "Doljatra (Holi)", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-03-21", name: "Id-ul-Fitr", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-04-01", name: "Mahavir Jayanti", category: "sectional", source_notification: "WB Finance Dept Sectional Holiday Notification", is_awc_holiday: false },
	{ holiday_date: "2026-04-03", name: "Good Friday", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-04-14", name: "Dr. B.R. Ambedkar Birthday", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-04-15", name: "Bengali New Year Day (Nababarsha)", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-05-01", name: "May Day (Labour Day)", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-05-09", name: "Rabindranath Tagore Birthday", category: "state_gov", source_notification: "WB Finance Dept State Holiday Notification", is_awc_holiday: true },
	{ holiday_date: "2026-05-28", name: "Id-uz-Zoha (Bakrid)", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-06-26", name: "Muharram", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-08-15", name: "Independence Day", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-09-04", name: "Janmashtami", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-10-02", name: "Mahatma Gandhi Birthday", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-10-18", name: "Durga Puja (Maha Saptami)", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-10-19", name: "Durga Puja (Maha Ashtami)", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-10-20", name: "Durga Puja (Maha Nabami)", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-10-21", name: "Vijaya Dashami", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-10-25", name: "Lakshmi Puja", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-11-08", name: "Kali Puja / Diwali", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-11-10", name: "Bhatridwitiya", category: "state_gov", source_notification: "WB Finance Dept State Holiday Notification", is_awc_holiday: true },
	{ holiday_date: "2026-11-15", name: "Chhath Puja", category: "sectional", source_notification: "WB Finance Dept Sectional Holiday Notification", is_awc_holiday: false },
	{ holiday_date: "2026-11-24", name: "Guru Nanak Birthday", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
	{ holiday_date: "2026-12-25", name: "Christmas Day", category: "public", source_notification: "WB Finance Dept Notification under N.I. Act", is_awc_holiday: true },
];

/**
 * Verifies whether all material schema objects and data changes of an existing migration are present in the DB.
 * Inspects tables, columns, indexes, constraints, and data seeds to guarantee no partial migration is marked completed.
 */
async function verifyMigrationEffects(client, version) {
	switch (version) {
		case "001_create_user_profiles.sql": {
			// 1. Table user_profiles must exist
			const tableRes = await client.query(
				"SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'user_profiles')",
			);
			if (!tableRes.rows[0].exists) return false;

			// 2. Core administrative columns created in migration 001 must exist
			const expectedCols = [
				"user_id",
				"centre_name",
				"centre_no",
				"awc_code",
				"worker_name",
				"project_name",
				"gram_panchayat",
				"block",
				"district",
			];
			const colsRes = await client.query(
				"SELECT column_name FROM information_schema.columns WHERE table_name = 'user_profiles' AND column_name = ANY($1)",
				[expectedCols],
			);
			if (colsRes.rows.length !== expectedCols.length) return false;

			// 3. User foreign key index idx_user_profiles_user_id must exist
			const idxRes = await client.query(
				"SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'user_profiles' AND indexname = 'idx_user_profiles_user_id')",
			);
			return idxRes.rows[0].exists;
		}

		case "002_update_months_table.sql": {
			// 1. Column created_at must exist in months table
			const colRes = await client.query(
				"SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'months' AND column_name = 'created_at')",
			);
			if (!colRes.rows[0].exists) return false;

			// 2. Obsolete constraint months_month_year_key dropped by migration 002 must NOT exist
			const constraintRes = await client.query(
				"SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'months_month_year_key')",
			);
			return !constraintRes.rows[0].exists;
		}

		case "003_add_localization_preferences.sql": {
			// Both language_preference and digit_preference columns must exist in user_profiles
			const expectedCols = ["language_preference", "digit_preference"];
			const colsRes = await client.query(
				"SELECT column_name FROM information_schema.columns WHERE table_name = 'user_profiles' AND column_name = ANY($1)",
				[expectedCols],
			);
			return colsRes.rows.length === expectedCols.length;
		}

		case "004_add_otp_cooldown.sql": {
			// Column verification_otp_sent_at must exist in users table
			const res = await client.query(
				"SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'verification_otp_sent_at')",
			);
			return res.rows[0].exists;
		}

		case "005_case_insensitive_email.sql": {
			// Functional unique index idx_users_email_lower on LOWER(email) must exist
			const res = await client.query(
				"SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_users_email_lower')",
			);
			return res.rows[0].exists;
		}

		case "006_holiday_categories_and_seed_wb_2026.sql": {
			// 1. All three metadata columns (category, source_notification, is_awc_holiday) must exist
			const expectedCols = ["category", "source_notification", "is_awc_holiday"];
			const colsRes = await client.query(
				"SELECT column_name FROM information_schema.columns WHERE table_name = 'holidays' AND column_name = ANY($1)",
				[expectedCols],
			);
			if (colsRes.rows.length !== expectedCols.length) return false;

			// 2. Both indexes idx_holidays_date and idx_holidays_awc must exist
			const idxDateRes = await client.query(
				"SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'holidays' AND indexname = 'idx_holidays_date')",
			);
			const idxAwcRes = await client.query(
				"SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'holidays' AND indexname = 'idx_holidays_awc')",
			);
			if (!idxDateRes.rows[0].exists || !idxAwcRes.rows[0].exists) return false;

			// 3. Query all 2026 holidays from the database
			const rowsRes = await client.query(
				`SELECT holiday_date::text AS holiday_date, name, category, source_notification, is_awc_holiday
				 FROM holidays
				 WHERE holiday_date >= '2026-01-01' AND holiday_date <= '2026-12-31'
				 ORDER BY holiday_date ASC`,
			);

			// Count must match exactly 26 (catches missing, extra, or duplicated 2026 holidays)
			if (rowsRes.rows.length !== EXPECTED_WB_2026_HOLIDAYS.length) return false;

			// 4. Exact 1-to-1 comparison of every single holiday and its complete metadata
			const actualByDate = new Map(rowsRes.rows.map((r) => [r.holiday_date, r]));
			for (const expected of EXPECTED_WB_2026_HOLIDAYS) {
				const actual = actualByDate.get(expected.holiday_date);
				if (!actual) return false;
				if (actual.name !== expected.name) return false;
				if (actual.category !== expected.category) return false;
				if (actual.source_notification !== expected.source_notification) return false;
				if (actual.is_awc_holiday !== expected.is_awc_holiday) return false;
			}

			return true;
		}

		case "007_remove_bank_details.sql": {
			// Dropped bank columns must NOT exist in user_profiles
			const droppedCols = [
				"bank_account_number",
				"bank_name",
				"branch_name",
				"ifsc_code",
			];
			const colsRes = await client.query(
				"SELECT column_name FROM information_schema.columns WHERE table_name = 'user_profiles' AND column_name = ANY($1)",
				[droppedCols],
			);
			return colsRes.rows.length === 0;
		}

		default:
			return false;
	}
}

/**
 * Runs pending database migrations with tracking in schema_migrations.
 */
async function runMigrations(dbPool = pool, options = { closeOnComplete: true }) {
	const client = await dbPool.connect();
	const applied = [];
	const skipped = [];

	try {
		// 1. Ensure schema_migrations table exists with checksum tracking
		await client.query(`
			CREATE TABLE IF NOT EXISTS schema_migrations (
				version VARCHAR(255) PRIMARY KEY,
				applied_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
				checksum VARCHAR(64)
			)
		`);
		await client.query("ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum VARCHAR(64)");

		// 2. Fetch already recorded migrations with checksums
		const recordedRes = await client.query("SELECT version, checksum FROM schema_migrations");
		const recordedMap = new Map(recordedRes.rows.map((r) => [r.version, r.checksum]));

		// 3. Inspect existing database state for prior unrecorded migrations (001 - 005)
		const legacyMigrations = [
			"001_create_user_profiles.sql",
			"002_update_months_table.sql",
			"003_add_localization_preferences.sql",
			"004_add_otp_cooldown.sql",
			"005_case_insensitive_email.sql",
		];

		const migrationsDir = path.resolve(__dirname, "../migrations");
		if (!fs.existsSync(migrationsDir)) {
			console.log("No migrations directory found.");
			return { success: true, applied: [], skipped: [] };
		}

		for (const leg of legacyMigrations) {
			if (!recordedMap.has(leg)) {
				const isAlreadyEffective = await verifyMigrationEffects(client, leg);
				if (isAlreadyEffective) {
					console.log(`Verified pre-existing effects for: ${leg}. Recording in schema_migrations.`);
					const legSql = fs.readFileSync(path.join(migrationsDir, leg), "utf8");
					const legChecksum = computeFileChecksum(legSql);
					await client.query(
						`INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)
						 ON CONFLICT (version) DO UPDATE SET checksum = EXCLUDED.checksum WHERE schema_migrations.checksum IS NULL`,
						[leg, legChecksum],
					);
					recordedMap.set(leg, legChecksum);
				}
			}
		}

		// 4. Find all migration files in sorted order
		const PROTECTED_DATABASES = [
			"monthly_billing",
			"postgres",
			"auth_db",
			"taskflow_db",
			"taskflow_test_db",
			"todo_db"
		];

		const dbRes = await client.query("SELECT current_database()");
		const currentDb = dbRes.rows[0]?.current_database;
		const isProtectedDb = PROTECTED_DATABASES.includes(currentDb);

		if (isProtectedDb && options.includeCandidates) {
			throw new Error(
				`CRITICAL SECURITY ABORT: Candidate migrations cannot be executed against protected database '${currentDb}'!`,
			);
		}

		const allSqlFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql"));

		// Production migrations strictly follow: NNN_description.sql format
		const sequencedFiles = allSqlFiles
			.filter((f) => /^\d{3}_[a-zA-Z0-9_-]+\.sql$/.test(f))
			.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

		// Candidate migrations are non-sequenced development/milestone files
		const candidateFiles = allSqlFiles
			.filter((f) => !/^\d{3}_[a-zA-Z0-9_-]+\.sql$/.test(f))
			.sort();

		let filesToRun = [...sequencedFiles];
		if (options.includeCandidates === true) {
			filesToRun = [...sequencedFiles, ...candidateFiles];
		}

		// In test mode or when rejectProtected is specified, prevent unapplied migrations from modifying protected databases
		if (isProtectedDb && (process.env.NODE_ENV === "test" || options.rejectProtected === true)) {
			const pendingProtected = filesToRun.filter((f) => !recordedMap.has(f));
			if (pendingProtected.length > 0) {
				throw new Error(
					`CRITICAL SECURITY ABORT: Cannot apply pending migrations (${pendingProtected.join(", ")}) to protected database '${currentDb}' in test mode!`,
				);
			}
		}

		for (const file of filesToRun) {
			const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
			const currentChecksum = computeFileChecksum(sql);

			if (recordedMap.has(file)) {
				const storedChecksum = recordedMap.get(file);
				// Stop with clear error if stored checksum does not match current migration file checksum
				if (storedChecksum && storedChecksum !== currentChecksum) {
					throw new Error(
						`Migration checksum mismatch for '${file}': database has stored checksum '${storedChecksum}', but migration file on disk has '${currentChecksum}'. Migration execution halted to prevent data corruption.`,
					);
				}
				// If recorded prior to checksum tracking, backfill checksum safely
				if (!storedChecksum) {
					await client.query(
						"UPDATE schema_migrations SET checksum = $1 WHERE version = $2",
						[currentChecksum, file],
					);
					recordedMap.set(file, currentChecksum);
				}
				skipped.push(file);
				continue;
			}

			console.log(`Executing pending migration: ${file}`);
			await client.query("BEGIN");
			try {
				await client.query(sql);
				await client.query(
					"INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)",
					[file, currentChecksum],
				);
				await client.query("COMMIT");
				console.log(`Successfully applied and recorded: ${file}`);
				applied.push(file);
				recordedMap.set(file, currentChecksum);
			} catch (err) {
				await client.query("ROLLBACK");
				console.error(`Migration ${file} failed. Transaction rolled back:`, err.message);
				throw err;
			}
		}

		console.log(`Migration run complete: ${applied.length} applied, ${skipped.length} skipped.`);
		return {
			success: true,
			applied,
			skipped,
		};
	} finally {
		client.release();
		if (options.closeOnComplete && dbPool.end) {
			await dbPool.end();
		}
	}
}

// Allow direct CLI invocation
if (require.main === module) {
	runMigrations()
		.then(() => process.exit(0))
		.catch((err) => {
			console.error("Fatal migration error:", err);
			process.exit(1);
		});
}

module.exports = {
	runMigrations,
	verifyMigrationEffects,
	computeFileChecksum,
	EXPECTED_WB_2026_HOLIDAYS,
};
