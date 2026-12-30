const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const pool = require("../db");

/**
 * Computes SHA-256 checksum of normalized file contents.
 * Trims leading/trailing whitespace while strictly preserving internal line endings and whitespace.
 */
function computeFileChecksum(content) {
	return crypto.createHash("sha256").update(content.trim()).digest("hex");
}

/**
 * Authoritative, ordered sequence of database migrations.
 * milestone7a_lifecycle_and_inventory.sql is formally registered between 007 and 008.
 * Strict closed-world policy: any .sql file in migrationsDir not in this whitelist is rejected.
 */
const CANONICAL_MIGRATION_SEQUENCE = Object.freeze([
	"001_create_user_profiles.sql",
	"002_update_months_table.sql",
	"003_add_localization_preferences.sql",
	"004_add_otp_cooldown.sql",
	"005_case_insensitive_email.sql",
	"006_holiday_categories_and_seed_wb_2026.sql",
	"007_remove_bank_details.sql",
	"milestone7a_lifecycle_and_inventory.sql",
	"008_schedule_and_confirmation_architecture.sql",
	"009_restore_submission_validation_invariants.sql",
	"010_fix_daily_issue_confirmation_schema_drift.sql",
	"011_harden_daily_issue_confirmation_defensive_lookup.sql",
	"012_admin_maintenance.sql",
	"013_account_lifecycle.sql",
	"014_form2_rates_menu_group.sql",
	"015_immutable_billing_rate_snapshot.sql",
	"016_form2_rate_provenance.sql",
	"017_documentary_provenance_governance.sql",
	"018_evidence_sod_hardening.sql",
	"019_transactional_evidence_activation.sql",
	"020_persistent_rates_weights_config.sql",
	"021_billing_func_owner_governance_select.sql",
	"022_billing_func_owner_form2_rates_seq.sql",
	"023_group2_rice_norms_config.sql",
	"024_months_opening_stock_non_negative.sql",
	"025_user_quick_fill_defaults.sql",
	"026_fix_rate_config_history_timestamp.sql",
]);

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
 * Expected 15 Milestone 7A routines (functions) in schema public.
 * Exactly 8 are privileged functions (SECURITY DEFINER = true, PUBLIC EXECUTE revoked).
 * The remaining 7 are 5 trigger functions and 2 deterministic helpers.
 */
const EXPECTED_M7A_ROUTINES = Object.freeze([
	{
		name: "enforce_audit_logs_immutability",
		kind: "f",
		identity_args: "",
		return_type: "trigger",
		prosecdef: false,
		is_privileged: false,
	},
	{
		name: "enforce_child_record_lifecycle",
		kind: "f",
		identity_args: "",
		return_type: "trigger",
		prosecdef: false,
		is_privileged: false,
	},
	{
		name: "enforce_daily_record_issue_freshness",
		kind: "f",
		identity_args: "",
		return_type: "trigger",
		prosecdef: false,
		is_privileged: false,
	},
	{
		name: "enforce_inventory_events_append_only",
		kind: "f",
		identity_args: "",
		return_type: "trigger",
		prosecdef: false,
		is_privileged: false,
	},
	{
		name: "enforce_parent_month_lifecycle",
		kind: "f",
		identity_args: "",
		return_type: "trigger",
		prosecdef: false,
		is_privileged: false,
	},
	{
		name: "fn_compute_issue_fingerprint",
		kind: "f",
		identity_args: "p_date date, p_status character varying, p_pregnant integer, p_lactating integer, p_b1 integer, p_g1 integer, p_b2 integer, p_g2 integer",
		return_type: "character varying",
		prosecdef: false,
		is_privileged: false,
	},
	{
		name: "fn_finalize_month",
		kind: "f",
		identity_args: "p_month_id integer, p_actor_id integer",
		return_type: "void",
		prosecdef: true,
		is_privileged: true,
	},
	{
		name: "fn_record_borrowed_inflow",
		kind: "f",
		identity_args: "p_month_id integer, p_event_date date, p_commodity character varying, p_quantity numeric, p_unit character varying, p_lender character varying, p_notes text, p_actor_id integer",
		return_type: "integer",
		prosecdef: true,
		is_privileged: true,
	},
	{
		name: "fn_record_borrowed_repayment",
		kind: "f",
		identity_args: "p_repayment_month_id integer, p_event_date date, p_borrowing_event_id integer, p_quantity numeric, p_recipient character varying, p_notes text, p_actor_id integer",
		return_type: "integer",
		prosecdef: true,
		is_privileged: true,
	},
	{
		name: "fn_record_physical_adjustment",
		kind: "f",
		identity_args: "p_month_id integer, p_event_date date, p_commodity character varying, p_quantity numeric, p_unit character varying, p_incident_type character varying, p_reason text, p_actor_id integer",
		return_type: "integer",
		prosecdef: true,
		is_privileged: true,
	},
	{
		name: "fn_record_repayment_reversal",
		kind: "f",
		identity_args: "p_reversal_month_id integer, p_event_date date, p_target_repayment_id integer, p_quantity numeric, p_notes text, p_actor_id integer",
		return_type: "integer",
		prosecdef: true,
		is_privileged: true,
	},
	{
		name: "fn_retract_month",
		kind: "f",
		identity_args: "p_month_id integer, p_actor_id integer, p_reason text",
		return_type: "void",
		prosecdef: true,
		is_privileged: true,
	},
	{
		name: "fn_submit_month",
		kind: "f",
		identity_args: "p_month_id integer, p_actor_id integer",
		return_type: "void",
		prosecdef: true,
		is_privileged: true,
	},
	{
		name: "fn_validate_month_for_submission",
		kind: "f",
		identity_args: "p_month_id integer",
		return_type: "void",
		prosecdef: true,
		is_privileged: true,
	},
	{
		name: "fn_validate_rate_snapshot",
		kind: "f",
		identity_args: "p_snapshot jsonb",
		return_type: "boolean",
		prosecdef: false,
		is_privileged: false,
	},
]);

/**
 * Expected 8 Milestone 7A user-defined triggers across the 5 target tables.
 */
const EXPECTED_M7A_TRIGGERS = Object.freeze([
	{
		name: "trg_audit_logs_no_truncate",
		table: "audit_logs",
		function: "enforce_audit_logs_immutability",
		timing: "BEFORE",
		level: "STATEMENT",
		tgtype: 34,
	},
	{
		name: "trg_audit_logs_no_update_delete",
		table: "audit_logs",
		function: "enforce_audit_logs_immutability",
		timing: "BEFORE",
		level: "ROW",
		tgtype: 27,
	},
	{
		name: "trg_daily_records_freshness",
		table: "daily_records",
		function: "enforce_daily_record_issue_freshness",
		timing: "BEFORE",
		level: "ROW",
		tgtype: 19,
	},
	{
		name: "trg_daily_records_lifecycle",
		table: "daily_records",
		function: "enforce_child_record_lifecycle",
		timing: "BEFORE",
		level: "ROW",
		tgtype: 31,
	},
	{
		name: "trg_inventory_events_append_only",
		table: "inventory_events",
		function: "enforce_inventory_events_append_only",
		timing: "BEFORE",
		level: "ROW",
		tgtype: 27,
	},
	{
		name: "trg_inventory_events_lifecycle",
		table: "inventory_events",
		function: "enforce_child_record_lifecycle",
		timing: "BEFORE",
		level: "ROW",
		tgtype: 31,
	},
	{
		name: "trg_months_lifecycle",
		table: "months",
		function: "enforce_parent_month_lifecycle",
		timing: "BEFORE",
		level: "ROW",
		tgtype: 27,
	},
	{
		name: "trg_operational_incidents_lifecycle",
		table: "operational_incidents",
		function: "enforce_child_record_lifecycle",
		timing: "BEFORE",
		level: "ROW",
		tgtype: 31,
	},
]);

/**
 * SQL-Aware Lexical Scanner FSM.
 * Parses SQL text into top-level statements, tracking line comments, nested block comments,
 * standard single quotes, PostgreSQL E'...' escape strings, double quotes, and dollar-quoted blocks ($tag$...$tag$).
 * Fails closed on any unterminated construct at EOF.
 */
function scanSqlStatements(sql) {
	const statements = [];
	let state = "STANDARD";
	let stmtStart = 0;
	let dollarTag = "";
	let commentDepth = 0;

	let i = 0;
	const len = sql.length;
	while (i < len) {
		const ch = sql[i];
		const next = i + 1 < len ? sql[i + 1] : "";

		if (state === "STANDARD") {
			// Line comment
			if (ch === "-" && next === "-") {
				state = "LINE_COMMENT";
				i += 2;
				continue;
			}
			// Block comment (tracks nesting depth)
			if (ch === "/" && next === "*") {
				state = "BLOCK_COMMENT";
				commentDepth = 1;
				i += 2;
				continue;
			}
			// E-string (PostgreSQL escape string E'...' or e'...')
			if ((ch === "E" || ch === "e") && next === "'") {
				state = "E_STRING";
				i += 2;
				continue;
			}
			// Standard Single quoted string
			if (ch === "'") {
				state = "SINGLE_QUOTE";
				i += 1;
				continue;
			}
			// Double quoted identifier
			if (ch === '"') {
				state = "DOUBLE_QUOTE";
				i += 1;
				continue;
			}
			// Dollar quoted block ($tag$...$tag$)
			if (ch === "$") {
				const sub = sql.slice(i);
				const match = sub.match(/^(\$[a-zA-Z0-9_]*\$)/);
				if (match) {
					dollarTag = match[1];
					state = "DOLLAR_QUOTE";
					i += dollarTag.length;
					continue;
				}
			}

			// Semicolon marks end of top-level statement in STANDARD state
			if (ch === ";") {
				const stmtText = sql.slice(stmtStart, i + 1);
				const trimmed = stmtText.trim();
				if (trimmed.length > 0) {
					statements.push({
						text: stmtText,
						trimmed,
						start: stmtStart,
						end: i + 1,
					});
				}
				i += 1;
				stmtStart = i;
				continue;
			}

			i += 1;
		} else if (state === "LINE_COMMENT") {
			if (ch === "\n") {
				state = "STANDARD";
			}
			i += 1;
		} else if (state === "BLOCK_COMMENT") {
			if (ch === "/" && next === "*") {
				commentDepth += 1;
				i += 2;
			} else if (ch === "*" && next === "/") {
				commentDepth -= 1;
				i += 2;
				if (commentDepth === 0) {
					state = "STANDARD";
				}
			} else {
				i += 1;
			}
		} else if (state === "SINGLE_QUOTE") {
			if (ch === "'" && next === "'") {
				i += 2; // Escaped quote ''
			} else if (ch === "'") {
				state = "STANDARD";
				i += 1;
			} else {
				i += 1;
			}
		} else if (state === "E_STRING") {
			if (ch === "\\" && i + 1 < len) {
				i += 2; // Backslash-escaped character
			} else if (ch === "'" && next === "'") {
				i += 2; // Escaped quote ''
			} else if (ch === "'") {
				state = "STANDARD";
				i += 1;
			} else {
				i += 1;
			}
		} else if (state === "DOUBLE_QUOTE") {
			if (ch === '"' && next === '"') {
				i += 2; // Escaped quote ""
			} else if (ch === '"') {
				state = "STANDARD";
				i += 1;
			} else {
				i += 1;
			}
		} else if (state === "DOLLAR_QUOTE") {
			if (ch === "$" && sql.startsWith(dollarTag, i)) {
				i += dollarTag.length;
				state = "STANDARD";
			} else {
				i += 1;
			}
		}
	}

	// Fail-closed checks on EOF for unterminated constructs
	if (state === "BLOCK_COMMENT" || commentDepth > 0) {
		throw new Error("SYNTAX_ERROR: Unterminated block comment at EOF");
	}
	if (state === "SINGLE_QUOTE" || state === "E_STRING") {
		throw new Error("SYNTAX_ERROR: Unterminated string literal at EOF");
	}
	if (state === "DOUBLE_QUOTE") {
		throw new Error("SYNTAX_ERROR: Unterminated quoted identifier at EOF");
	}
	if (state === "DOLLAR_QUOTE") {
		throw new Error(`SYNTAX_ERROR: Unterminated dollar-quoted block (${dollarTag}) at EOF`);
	}

	const remaining = sql.slice(stmtStart).trim();
	if (remaining.length > 0) {
		statements.push({
			text: sql.slice(stmtStart),
			trimmed: remaining,
			start: stmtStart,
			end: len,
		});
	}

	return statements;
}

/**
 * Helper to strip line and block comments from a statement string.
 */
function stripComments(sqlText) {
	return sqlText
		.replace(/--.*$/mg, "")
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.trim();
}

/**
 * Prepares raw migration SQL for execution in the database driver.
 * Verifies outer transaction wrappers on milestone7a and strips them so the runner's single atomic
 * transaction governs both DDL and schema_migrations insert.
 * Rejects unapproved top-level transaction statements (ROLLBACK, SAVEPOINT, mid-file COMMIT).
 */
function prepareMigrationExecutionSql(filename, rawSql) {
	const allStatements = scanSqlStatements(rawSql);
	const sqlStatements = allStatements.filter((s) => stripComments(s.trimmed).length > 0);

	if (filename === "milestone7a_lifecycle_and_inventory.sql") {
		if (sqlStatements.length < 2) {
			throw new Error(`CORRUPTED_TRANSACTION_WRAPPER: Migration '${filename}' has too few SQL statements`);
		}

		const firstStmt = sqlStatements[0];
		const lastStmt = sqlStatements[sqlStatements.length - 1];

		const cleanFirst = stripComments(firstStmt.trimmed);
		const cleanLast = stripComments(lastStmt.trimmed);

		if (cleanFirst !== "BEGIN;") {
			throw new Error(
				`CORRUPTED_TRANSACTION_WRAPPER: Migration '${filename}' first statement must be 'BEGIN;', got: '${cleanFirst}'`,
			);
		}
		if (cleanLast !== "COMMIT;") {
			throw new Error(
				`CORRUPTED_TRANSACTION_WRAPPER: Migration '${filename}' last statement must be 'COMMIT;', got: '${cleanLast}'`,
			);
		}

		// Verify that intermediate statements contain zero top-level transaction control statements
		for (let idx = 1; idx < sqlStatements.length - 1; idx++) {
			const stmt = sqlStatements[idx];
			const clean = stripComments(stmt.trimmed);
			if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)\b/i.test(clean)) {
				throw new Error(
					`ILLEGAL_TRANSACTION_CONTROL: Migration '${filename}' contains unapproved inner transaction control statement: '${clean}'`,
				);
			}
		}

		// Replace only the verified outer BEGIN; and outer COMMIT; with comments
		let normalized = "";
		normalized += rawSql.slice(0, firstStmt.start);
		normalized += "-- [runner outer transaction wrapper: BEGIN]";
		normalized += rawSql.slice(firstStmt.end, lastStmt.start);
		normalized += "-- [runner outer transaction wrapper: COMMIT]";
		normalized += rawSql.slice(lastStmt.end);

		return normalized;
	}

	// For all other migrations: assert zero top-level transaction control statements
	for (const stmt of sqlStatements) {
		const clean = stripComments(stmt.trimmed);
		if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)\b/i.test(clean)) {
			throw new Error(
				`UNEXPECTED_TRANSACTION_CONTROL: Sequenced migration '${filename}' must not contain top-level transaction control statement: '${clean}'`,
			);
		}
	}

	return rawSql;
}

/**
 * Preflight validation gate executed immediately before migration 008.
 * Exhaustively verifies that milestone7a is properly recorded and that all catalog objects,
 * columns, constraints, triggers, routines, and privileges exist and strictly match their contracts.
 * Fails closed with FATAL_PREFLIGHT_ABORT.
 */
async function verifyMilestone7aPrerequisites(client, recordedMap, migrationsDir = path.resolve(__dirname, "../migrations")) {
	// 1. Verify registry record exists
	if (!recordedMap.has("milestone7a_lifecycle_and_inventory.sql")) {
		throw new Error(
			"FATAL_PREFLIGHT_ABORT: Migration 008 cannot execute because 'milestone7a_lifecycle_and_inventory.sql' is not recorded in schema_migrations!",
		);
	}

	// 2. Verify registry checksum matches disk file checksum
	const m7aPath = path.join(migrationsDir, "milestone7a_lifecycle_and_inventory.sql");
	if (!fs.existsSync(m7aPath)) {
		throw new Error(
			"FATAL_PREFLIGHT_ABORT: File 'milestone7a_lifecycle_and_inventory.sql' is missing from migrations directory!",
		);
	}
	const expectedChecksum = computeFileChecksum(fs.readFileSync(m7aPath, "utf8"));
	const storedChecksum = recordedMap.get("milestone7a_lifecycle_and_inventory.sql");
	if (storedChecksum !== expectedChecksum) {
		throw new Error(
			`FATAL_PREFLIGHT_ABORT: Checksum mismatch for 'milestone7a_lifecycle_and_inventory.sql' in schema_migrations. Stored: '${storedChecksum}', Expected: '${expectedChecksum}'`,
		);
	}

	// 3. Verify Roles & Security Boundaries
	const roleRes = await client.query(
		"SELECT rolname, rolcanlogin, rolinherit, rolsuper FROM pg_roles WHERE rolname = 'billing_func_owner'",
	);
	if (roleRes.rows.length !== 1 || roleRes.rows[0].rolcanlogin || roleRes.rows[0].rolinherit) {
		throw new Error(
			"FATAL_PREFLIGHT_ABORT: Role 'billing_func_owner' must exist as a NOLOGIN, NOINHERIT role!",
		);
	}

	const transRes = await client.query(`
		WITH RECURSIVE role_tree AS (
			SELECT member, roleid, 1 AS depth
			FROM pg_auth_members
			WHERE member = (SELECT oid FROM pg_roles WHERE rolname = 'app_user')
			UNION
			SELECT m.member, m.roleid, rt.depth + 1
			FROM pg_auth_members m
			JOIN role_tree rt ON m.member = rt.roleid
		)
		SELECT EXISTS (
			SELECT 1 FROM role_tree WHERE roleid = (SELECT oid FROM pg_roles WHERE rolname = 'billing_func_owner')
		) AS has_transitive_path;
	`);
	if (transRes.rows[0].has_transitive_path) {
		throw new Error(
			"FATAL_PREFLIGHT_ABORT: Role 'app_user' has direct or transitive membership in 'billing_func_owner'!",
		);
	}

	// Catalog ACL check via aclexplode on schema public: assert PUBLIC (grantee = 0) has NO CREATE privilege
	const aclRes = await client.query(`
		SELECT EXISTS (
			SELECT 1 FROM pg_namespace n,
			     aclexplode(COALESCE(n.nspacl, acldefault('n'::"char", n.nspowner))) a
			WHERE n.nspname = 'public' AND a.grantee = 0 AND a.privilege_type = 'CREATE'
		) AS public_has_create,
		has_schema_privilege('app_user', 'public', 'CREATE') AS app_user_has_create,
		has_schema_privilege('billing_func_owner', 'public', 'USAGE') AS owner_has_usage;
	`);
	if (aclRes.rows[0].public_has_create || aclRes.rows[0].app_user_has_create || !aclRes.rows[0].owner_has_usage) {
		throw new Error(
			"FATAL_PREFLIGHT_ABORT: Schema 'public' privilege violation: PUBLIC/app_user has CREATE or owner lacks USAGE!",
		);
	}

	// 4. Verify Tables
	const expectedTables = ["operational_incidents", "inventory_events", "borrowed_stock_liabilities", "audit_logs"];
	const tablesRes = await client.query(
		"SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ANY($1)",
		[expectedTables],
	);
	if (tablesRes.rows.length !== expectedTables.length) {
		throw new Error(
			`FATAL_PREFLIGHT_ABORT: Expected tables missing! Found: ${tablesRes.rows.map((r) => r.table_name).join(", ")}`,
		);
	}

	// 5. Verify Columns in months and daily_records
	const mCols = ["status", "rate_snapshot", "submitted_at", "retracted_at", "locked_at", "deleted_at"];
	const mColsRes = await client.query(
		"SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'months' AND column_name = ANY($1)",
		[mCols],
	);
	if (mColsRes.rows.length !== mCols.length) {
		throw new Error(
			`FATAL_PREFLIGHT_ABORT: Columns in 'months' missing! Found: ${mColsRes.rows.map((r) => r.column_name).join(", ")}`,
		);
	}

	const dCols = [
		"rice_issued",
		"dal_issued",
		"oil_issued",
		"salt_issued",
		"is_standard_issue_confirmed",
		"issue_confirmation_hash",
		"is_custom_issue",
		"is_meal_omitted",
		"variance_needs_review",
	];
	const dColsRes = await client.query(
		"SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'daily_records' AND column_name = ANY($1)",
		[dCols],
	);
	if (dColsRes.rows.length !== dCols.length) {
		throw new Error(
			`FATAL_PREFLIGHT_ABORT: Columns in 'daily_records' missing! Found: ${dColsRes.rows.map((r) => r.column_name).join(", ")}`,
		);
	}

	// 6. Verify Constraints
	const expectedConstraints = [
		"chk_months_status",
		"chk_daily_records_issues_non_negative",
		"chk_daily_records_attendance_non_negative",
		"uq_daily_records_month_date",
	];
	const conRes = await client.query(
		"SELECT conname FROM pg_constraint WHERE conrelid = ANY(ARRAY['months'::regclass, 'daily_records'::regclass]) AND conname = ANY($1)",
		[expectedConstraints],
	);
	if (conRes.rows.length !== expectedConstraints.length) {
		throw new Error(
			`FATAL_PREFLIGHT_ABORT: Constraints missing! Found: ${conRes.rows.map((r) => r.conname).join(", ")}`,
		);
	}

	// 7. Closed-World Trigger Verification (Exactly 8 triggers on target tables)
	const trigRes = await client.query(`
		SELECT 
			t.tgname,
			c.relname AS table_name,
			p.proname AS function_name,
			t.tgtype,
			t.tgenabled,
			t.tgisinternal
		FROM pg_trigger t
		JOIN pg_class c ON t.tgrelid = c.oid
		JOIN pg_proc p ON t.tgfoid = p.oid
		JOIN pg_namespace n ON c.relnamespace = n.oid
		WHERE n.nspname = 'public'
		  AND c.relname = ANY(ARRAY['audit_logs', 'daily_records', 'inventory_events', 'months', 'operational_incidents'])
		  AND t.tgisinternal = false
		ORDER BY c.relname, t.tgname;
	`);

	if (trigRes.rows.length !== EXPECTED_M7A_TRIGGERS.length) {
		throw new Error(
			`FATAL_PREFLIGHT_ABORT: Trigger count mismatch on target tables! Expected: ${EXPECTED_M7A_TRIGGERS.length}, Found: ${trigRes.rows.length}`,
		);
	}

	const trigByTableAndName = new Map(trigRes.rows.map((r) => [`${r.table_name}:${r.tgname}`, r]));
	for (const exp of EXPECTED_M7A_TRIGGERS) {
		const key = `${exp.table}:${exp.name}`;
		const act = trigByTableAndName.get(key);
		if (!act) {
			throw new Error(`FATAL_PREFLIGHT_ABORT: Expected trigger '${key}' is missing!`);
		}
		if (act.function_name !== exp.function) {
			throw new Error(`FATAL_PREFLIGHT_ABORT: Trigger '${key}' bound to wrong function '${act.function_name}'!`);
		}
		if (act.tgtype !== exp.tgtype) {
			throw new Error(`FATAL_PREFLIGHT_ABORT: Trigger '${key}' bitmask mismatch. Expected: ${exp.tgtype}, Found: ${act.tgtype}`);
		}
		if (act.tgenabled !== "O") {
			throw new Error(`FATAL_PREFLIGHT_ABORT: Trigger '${key}' is disabled (tgenabled='${act.tgenabled}')!`);
		}
		if (act.tgisinternal) {
			throw new Error(`FATAL_PREFLIGHT_ABORT: Trigger '${key}' cannot be marked internal!`);
		}
	}

	// 8. Closed-World Routine Verification (Exactly 15 routines matching fn_% or enforce_%)
	const routRes = await client.query(`
		SELECT 
			p.proname,
			p.prokind,
			pg_get_function_identity_arguments(p.oid) AS identity_args,
			p.prorettype::regtype::text AS return_type,
			r.rolname AS owner,
			p.prosecdef,
			p.proconfig,
			EXISTS (
				SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f'::"char", p.proowner))) a
				WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
			) AS public_has_execute,
			has_function_privilege('app_user', p.oid, 'EXECUTE') AS app_user_has_execute
		FROM pg_proc p
		JOIN pg_roles r ON p.proowner = r.oid
		JOIN pg_namespace n ON p.pronamespace = n.oid
		WHERE n.nspname = 'public'
		  AND (p.proname LIKE 'fn_%' OR p.proname LIKE 'enforce_%')
		ORDER BY p.proname;
	`);

	if (routRes.rows.length !== EXPECTED_M7A_ROUTINES.length) {
		throw new Error(
			`FATAL_PREFLIGHT_ABORT: Routine count mismatch in schema public! Expected: ${EXPECTED_M7A_ROUTINES.length}, Found: ${routRes.rows.length}`,
		);
	}

	const routByName = new Map(routRes.rows.map((r) => [r.proname, r]));
	for (const exp of EXPECTED_M7A_ROUTINES) {
		const act = routByName.get(exp.name);
		if (!act) {
			throw new Error(`FATAL_PREFLIGHT_ABORT: Expected routine '${exp.name}' is missing!`);
		}
		if (act.prokind !== exp.kind) {
			throw new Error(`FATAL_PREFLIGHT_ABORT: Routine '${exp.name}' kind mismatch: '${act.prokind}' !== '${exp.kind}'`);
		}
		if (act.identity_args !== exp.identity_args) {
			throw new Error(`FATAL_PREFLIGHT_ABORT: Routine '${exp.name}' identity args mismatch! Expected: '${exp.identity_args}', Found: '${act.identity_args}'`);
		}
		if (act.return_type !== exp.return_type) {
			throw new Error(`FATAL_PREFLIGHT_ABORT: Routine '${exp.name}' return type mismatch! Expected: '${exp.return_type}', Found: '${act.return_type}'`);
		}
		if (act.owner !== "billing_func_owner") {
			throw new Error(`FATAL_PREFLIGHT_ABORT: Routine '${exp.name}' owner mismatch: '${act.owner}' !== 'billing_func_owner'`);
		}
		if (act.prosecdef !== exp.prosecdef) {
			throw new Error(`FATAL_PREFLIGHT_ABORT: Routine '${exp.name}' prosecdef mismatch: '${act.prosecdef}' !== '${exp.prosecdef}'`);
		}
		if (!act.proconfig || !act.proconfig.includes("search_path=pg_catalog, public, pg_temp")) {
			throw new Error(`FATAL_PREFLIGHT_ABORT: Routine '${exp.name}' search_path is not fixed to pg_catalog, public, pg_temp!`);
		}
		if (!act.app_user_has_execute) {
			throw new Error(`FATAL_PREFLIGHT_ABORT: Routine '${exp.name}' lacks EXECUTE privilege for app_user!`);
		}
		if (exp.is_privileged && act.public_has_execute) {
			throw new Error(`FATAL_PREFLIGHT_ABORT: Privileged routine '${exp.name}' has EXECUTE granted to PUBLIC!`);
		}
	}

	// 9. Verify View
	const viewRes = await client.query(
		"SELECT table_name FROM information_schema.views WHERE table_schema = 'public' AND table_name = 'v_borrowed_liability_reconciliation'",
	);
	if (viewRes.rows.length !== 1) {
		throw new Error("FATAL_PREFLIGHT_ABORT: View 'v_borrowed_liability_reconciliation' is missing!");
	}

	return true;
}

/**
 * Verifies whether all material schema objects and data changes of an existing migration are present in the DB.
 * Inspects tables, columns, data types, nullability, defaults, constraints, and indexes explicitly scoped to schema 'public'.
 * Fails closed on any partially applied, mismatched, or cross-schema ambiguous state by throwing AMBIGUOUS_LEGACY_MIGRATION_STATE.
 * Returns true if genuinely completed, false if cleanly unapplied.
 */
async function verifyMigrationEffects(client, version) {
	switch (version) {
		case "001_create_user_profiles.sql": {
			// 1. Check table presence in schema public
			const tableRes = await client.query(
				"SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'user_profiles')",
			);
			const tableExistsInPublic = tableRes.rows[0].exists;

			// Cross-schema check: table exists in non-public schema
			const otherSchemaRes = await client.query(
				"SELECT table_schema FROM information_schema.tables WHERE table_name = 'user_profiles' AND table_schema NOT IN ('public', 'pg_catalog', 'information_schema')",
			);
			if (!tableExistsInPublic && otherSchemaRes.rows.length > 0) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' exists in schema '${otherSchemaRes.rows[0].table_schema}', but not in 'public'!`,
				);
			}

			// Check orphaned index in public when table is missing
			if (!tableExistsInPublic) {
				const orphanedIdxRes = await client.query(
					"SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_user_profiles_user_id')",
				);
				if (orphanedIdxRes.rows[0].exists) {
					throw new Error(
						"AMBIGUOUS_LEGACY_MIGRATION_STATE: Orphaned index 'idx_user_profiles_user_id' exists in schema 'public' without table 'user_profiles'!",
					);
				}
				return false; // Cleanly unapplied
			}

			// 2. Complete column verification in public.user_profiles
			const colsRes = await client.query(`
				SELECT column_name, data_type, character_maximum_length, is_nullable
				FROM information_schema.columns
				WHERE table_schema = 'public' AND table_name = 'user_profiles'
			`);
			const colsByName = new Map(colsRes.rows.map((r) => [r.column_name, r]));

			// Core columns created by 001 that must always exist
			const expectedCoreCols = [
				{ name: "id", type: "integer", nullable: "NO" },
				{ name: "user_id", type: "integer", nullable: "NO" },
				{ name: "centre_name", type: "character varying", length: 255, nullable: "YES" },
				{ name: "centre_no", type: "character varying", length: 50, nullable: "YES" },
				{ name: "awc_code", type: "character varying", length: 50, nullable: "YES" },
				{ name: "worker_name", type: "character varying", length: 255, nullable: "YES" },
				{ name: "project_name", type: "character varying", length: 255, nullable: "YES" },
				{ name: "gram_panchayat", type: "character varying", length: 255, nullable: "YES" },
				{ name: "block", type: "character varying", length: 255, nullable: "YES" },
				{ name: "district", type: "character varying", length: 255, nullable: "YES" },
				{ name: "created_at", type: "timestamp without time zone", nullable: "YES" },
				{ name: "updated_at", type: "timestamp without time zone", nullable: "YES" },
			];

			for (const exp of expectedCoreCols) {
				const act = colsByName.get(exp.name);
				if (!act) {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' in schema 'public' is partially applied: missing expected column '${exp.name}'!`,
					);
				}
				if (act.data_type !== exp.type) {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' column '${exp.name}' has incompatible data type: expected '${exp.type}', got '${act.data_type}'!`,
					);
				}
				if (exp.length && act.character_maximum_length !== exp.length) {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' column '${exp.name}' has incompatible length: expected ${exp.length}, got ${act.character_maximum_length}!`,
					);
				}
				if (act.is_nullable !== exp.nullable) {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' column '${exp.name}' has incompatible nullability: expected '${exp.nullable}', got '${act.is_nullable}'!`,
					);
				}
			}

			// Bank columns: 001 creates 4 bank columns, but 007 drops them.
			// The four columns must exist in exactly one of two states:
			// - All 4 present with expected types and lengths
			// - All 4 absent
			// If 1, 2, or 3 exist, abort with AMBIGUOUS_LEGACY_MIGRATION_STATE.
			const bankCols = [
				{ name: "bank_account_number", type: "character varying", length: 100 },
				{ name: "bank_name", type: "character varying", length: 255 },
				{ name: "branch_name", type: "character varying", length: 255 },
				{ name: "ifsc_code", type: "character varying", length: 50 },
			];
			const presentBankCols = bankCols.filter((b) => colsByName.has(b.name));
			if (presentBankCols.length > 0 && presentBankCols.length < bankCols.length) {
				const presentNames = presentBankCols.map((b) => b.name).join(", ");
				const missingNames = bankCols.filter((b) => !colsByName.has(b.name)).map((b) => b.name).join(", ");
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' has partial bank columns (present: [${presentNames}], missing: [${missingNames}])! Expected either all 4 or none.`,
				);
			}
			if (presentBankCols.length === bankCols.length) {
				for (const b of bankCols) {
					const act = colsByName.get(b.name);
					if (act.data_type !== b.type) {
						throw new Error(
							`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' bank column '${b.name}' has incompatible data type: expected '${b.type}', got '${act.data_type}'!`,
						);
					}
					if (b.length && act.character_maximum_length !== b.length) {
						throw new Error(
							`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' bank column '${b.name}' has incompatible length: expected ${b.length}, got ${act.character_maximum_length}!`,
						);
					}
				}
			}

			// 3. Constraints verification
			const conRes = await client.query(`
				SELECT c.conname, c.contype,
				       pg_get_constraintdef(c.oid) AS condef
				FROM pg_constraint c
				JOIN pg_class t ON c.conrelid = t.oid
				JOIN pg_namespace n ON t.relnamespace = n.oid
				WHERE n.nspname = 'public' AND t.relname = 'user_profiles'
			`);
			const hasPk = conRes.rows.some((r) => r.contype === "p");
			if (!hasPk) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' in schema 'public' is missing PRIMARY KEY constraint!",
				);
			}

			const hasUserIdUnique = conRes.rows.some(
				(r) => r.contype === "u" && r.condef.includes("(user_id)"),
			);
			if (!hasUserIdUnique) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' in schema 'public' is missing UNIQUE constraint on 'user_id'!",
				);
			}

			// Foreign key exactness verification
			const fkRes = await client.query(`
				SELECT c.conname, c.contype, c.confdeltype,
				       conf_ns.nspname AS ref_schema,
				       conf.relname AS ref_table,
				       array_to_json(ARRAY(
				           SELECT a.attname::text
				           FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
				           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
				           ORDER BY k.ord
				       )) AS referencing_cols,
				       array_to_json(ARRAY(
				           SELECT a.attname::text
				           FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, ord)
				           JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum
				           ORDER BY k.ord
				       )) AS referenced_cols
				FROM pg_constraint c
				JOIN pg_class t ON c.conrelid = t.oid
				JOIN pg_namespace n ON t.relnamespace = n.oid
				LEFT JOIN pg_class conf ON c.confrelid = conf.oid
				LEFT JOIN pg_namespace conf_ns ON conf.relnamespace = conf_ns.oid
				WHERE n.nspname = 'public'
				  AND t.relname = 'user_profiles'
				  AND c.contype = 'f'
			`);

			if (fkRes.rows.length === 0) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' in schema 'public' is missing FOREIGN KEY constraint on 'user_id' referencing 'public.users(id)'!",
				);
			}
			if (fkRes.rows.length > 1) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' in schema 'public' has ${fkRes.rows.length} foreign keys (expected exactly 1)!`,
				);
			}

			const fk = fkRes.rows[0];
			if (fk.ref_schema !== "public" || fk.ref_table !== "users") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: FOREIGN KEY constraint on 'user_profiles' references '${fk.ref_schema}.${fk.ref_table}' (expected 'public.users')!`,
				);
			}
			if (!Array.isArray(fk.referencing_cols) || fk.referencing_cols.length !== 1 || fk.referencing_cols[0] !== "user_id") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: FOREIGN KEY constraint on 'user_profiles' references columns [${(fk.referencing_cols || []).join(", ")}] (expected ['user_id'])!`,
				);
			}
			if (!Array.isArray(fk.referenced_cols) || fk.referenced_cols.length !== 1 || fk.referenced_cols[0] !== "id") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: FOREIGN KEY constraint on 'user_profiles' targets referenced columns [${(fk.referenced_cols || []).join(", ")}] (expected ['id'])!`,
				);
			}
			if (fk.confdeltype !== "c") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: FOREIGN KEY constraint on 'user_profiles.user_id' has referential delete action '${fk.confdeltype}' (expected 'c' for ON DELETE CASCADE)!`,
				);
			}

			// 4. Index verification (idx_user_profiles_user_id)
			const idxRes = await client.query(`
				SELECT i.relname AS index_name,
				       am.amname AS access_method,
				       ix.indisunique AS is_unique,
				       ix.indisvalid AS is_valid,
				       ix.indisready AS is_ready,
				       (ix.indpred IS NOT NULL) AS is_partial,
				       (ix.indexprs IS NOT NULL) AS is_expression,
				       ix.indnatts AS total_atts,
				       ix.indnkeyatts AS key_atts,
				       ix.indkey::int2[] AS indkey,
				       ix.indoption::int2[] AS indoption,
				       array_to_json(ARRAY(
				           SELECT a.attname::text
				           FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
				           JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
				           ORDER BY k.ord
				       )) AS indexed_cols
				FROM pg_index ix
				JOIN pg_class i ON ix.indexrelid = i.oid
				JOIN pg_am am ON i.relam = am.oid
				JOIN pg_class t ON ix.indrelid = t.oid
				JOIN pg_namespace n ON t.relnamespace = n.oid
				WHERE n.nspname = 'public' AND t.relname = 'user_profiles' AND i.relname = 'idx_user_profiles_user_id'
			`);
			if (idxRes.rows.length === 0) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' in schema 'public' is missing required index 'idx_user_profiles_user_id'!",
				);
			}
			const actIdx = idxRes.rows[0];
			if (actIdx.access_method !== "btree") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_user_profiles_user_id' on 'user_profiles' has unexpected access method '${actIdx.access_method}' (expected 'btree')!`,
				);
			}
			if (actIdx.is_unique) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_user_profiles_user_id' on 'user_profiles' is UNIQUE (expected non-unique index from migration 001)!",
				);
			}
			if (!actIdx.is_valid || !actIdx.is_ready) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_user_profiles_user_id' is not valid or ready!",
				);
			}
			if (actIdx.is_partial) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_user_profiles_user_id' is a partial index!",
				);
			}
			if (actIdx.is_expression) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_user_profiles_user_id' on 'user_profiles' is an expression index (expected simple column index on 'user_id')!",
				);
			}
			if (actIdx.key_atts !== 1 || actIdx.total_atts !== 1) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_user_profiles_user_id' on 'user_profiles' has unexpected attribute count (total: ${actIdx.total_atts}, key: ${actIdx.key_atts}, expected 1)!`,
				);
			}
			if (!Array.isArray(actIdx.indexed_cols) || actIdx.indexed_cols.length !== 1 || actIdx.indexed_cols[0] !== "user_id") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_user_profiles_user_id' on 'user_profiles' indexes [${(actIdx.indexed_cols || []).join(", ")}] (expected ['user_id'])!`,
				);
			}
			if (Array.isArray(actIdx.indoption) && actIdx.indoption.length === 1 && actIdx.indoption[0] !== 0) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_user_profiles_user_id' on 'user_profiles' has non-standard ordering options (expected default ASC)!",
				);
			}

			return true;
		}

		case "002_update_months_table.sql": {
			// Check table presence in schema public
			const tableRes = await client.query(
				"SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'months')",
			);
			if (!tableRes.rows[0].exists) {
				const otherSchemaRes = await client.query(
					"SELECT table_schema FROM information_schema.tables WHERE table_name = 'months' AND table_schema NOT IN ('public', 'pg_catalog', 'information_schema')",
				);
				if (otherSchemaRes.rows.length > 0) {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'months' exists in schema '${otherSchemaRes.rows[0].table_schema}', but not in 'public'!`,
					);
				}
				return false; // Cleanly unapplied
			}

			// Check created_at column on public.months
			const colRes = await client.query(`
				SELECT c.column_name, c.data_type, c.is_nullable, c.column_default,
				       pg_get_expr(ad.adbin, ad.adrelid) AS expr_default
				FROM information_schema.columns c
				LEFT JOIN pg_class t ON t.relname = c.table_name
				LEFT JOIN pg_namespace n ON n.oid = t.relnamespace AND n.nspname = c.table_schema
				LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attname = c.column_name
				LEFT JOIN pg_attrdef ad ON ad.adrelid = t.oid AND ad.adnum = a.attnum
				WHERE c.table_schema = 'public' AND c.table_name = 'months' AND c.column_name = 'created_at'
			`);
			const createdAtExists = colRes.rows.length > 0;

			// Check obsolete constraint months_month_year_key on public.months
			const constraintRes = await client.query(`
				SELECT c.conname
				FROM pg_constraint c
				JOIN pg_class t ON c.conrelid = t.oid
				JOIN pg_namespace n ON t.relnamespace = n.oid
				WHERE n.nspname = 'public' AND t.relname = 'months' AND c.conname = 'months_month_year_key'
			`);
			const obsoleteConstraintExists = constraintRes.rows.length > 0;

			// Check if obsolete constraint exists on a table in another schema
			const otherConstraintRes = await client.query(`
				SELECT n.nspname, t.relname
				FROM pg_constraint c
				JOIN pg_class t ON c.conrelid = t.oid
				JOIN pg_namespace n ON t.relnamespace = n.oid
				WHERE c.conname = 'months_month_year_key' AND (n.nspname != 'public' OR t.relname != 'months')
			`);
			if (otherConstraintRes.rows.length > 0) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Constraint 'months_month_year_key' detected in wrong schema/table: '${otherConstraintRes.rows[0].nspname}.${otherConstraintRes.rows[0].relname}'!`,
				);
			}

			// Partially applied: column exists, but obsolete constraint was never dropped
			if (createdAtExists && obsoleteConstraintExists) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Migration 002 is partially applied: column 'months.created_at' exists, but obsolete constraint 'months_month_year_key' was never dropped!",
				);
			}

			// Cleanly unapplied
			if (!createdAtExists) {
				return false;
			}

			// Genuinely completed: verify data type, nullability and default
			const actType = colRes.rows[0].data_type;
			if (!actType.startsWith("timestamp")) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'months.created_at' has incompatible data type: expected TIMESTAMP, got '${actType}'!`,
				);
			}

			if (colRes.rows[0].is_nullable !== "YES") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'months.created_at' in schema 'public' has incompatible nullability: expected 'YES', got '${colRes.rows[0].is_nullable}'!`,
				);
			}

			const defaultExpr = (colRes.rows[0].expr_default || colRes.rows[0].column_default || "").trim().toLowerCase();
			if (!defaultExpr) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'months.created_at' in schema 'public' is missing expected default (CURRENT_TIMESTAMP)!",
				);
			}
			if (defaultExpr !== "current_timestamp" && defaultExpr !== "now()") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'months.created_at' in schema 'public' has incompatible default: expected CURRENT_TIMESTAMP or now(), got '${colRes.rows[0].expr_default || colRes.rows[0].column_default}'!`,
				);
			}

			return true;
		}

		case "003_add_localization_preferences.sql": {
			const tableRes = await client.query(
				"SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'user_profiles')",
			);
			if (!tableRes.rows[0].exists) {
				const otherSchemaRes = await client.query(
					"SELECT table_schema FROM information_schema.tables WHERE table_name = 'user_profiles' AND table_schema NOT IN ('public', 'pg_catalog', 'information_schema')",
				);
				if (otherSchemaRes.rows.length > 0) {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'user_profiles' exists in schema '${otherSchemaRes.rows[0].table_schema}', but not in 'public'!`,
					);
				}
				return false; // Cleanly unapplied
			}

			const colsRes = await client.query(`
				SELECT c.column_name, c.data_type, c.character_maximum_length, c.column_default, c.is_nullable,
				       pg_get_expr(ad.adbin, ad.adrelid) AS expr_default
				FROM information_schema.columns c
				LEFT JOIN pg_class t ON t.relname = c.table_name
				LEFT JOIN pg_namespace n ON n.oid = t.relnamespace AND n.nspname = c.table_schema
				LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attname = c.column_name
				LEFT JOIN pg_attrdef ad ON ad.adrelid = t.oid AND ad.adnum = a.attnum
				WHERE c.table_schema = 'public' AND c.table_name = 'user_profiles'
				  AND c.column_name IN ('language_preference', 'digit_preference')
			`);
			const colsByName = new Map(colsRes.rows.map((r) => [r.column_name, r]));

			const hasLang = colsByName.has("language_preference");
			const hasDigit = colsByName.has("digit_preference");

			// Partially applied
			if (hasLang !== hasDigit) {
				const presentCol = hasLang ? "language_preference" : "digit_preference";
				const missingCol = hasLang ? "digit_preference" : "language_preference";
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Migration 003 is partially applied: '${presentCol}' exists on 'user_profiles', but '${missingCol}' is missing!`,
				);
			}

			// Cleanly unapplied
			if (!hasLang && !hasDigit) {
				return false;
			}

			// Both exist: verify types, nullability and defaults
			const langCol = colsByName.get("language_preference");
			const digitCol = colsByName.get("digit_preference");

			if (langCol.data_type !== "character varying" || langCol.character_maximum_length !== 10) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'user_profiles.language_preference' has incompatible type: expected VARCHAR(10), got ${langCol.data_type}(${langCol.character_maximum_length})!`,
				);
			}
			if (digitCol.data_type !== "character varying" || digitCol.character_maximum_length !== 10) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'user_profiles.digit_preference' has incompatible type: expected VARCHAR(10), got ${digitCol.data_type}(${digitCol.character_maximum_length})!`,
				);
			}
			if (langCol.is_nullable !== "YES") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'user_profiles.language_preference' in schema 'public' has incompatible nullability: expected 'YES', got '${langCol.is_nullable}'!`,
				);
			}
			if (digitCol.is_nullable !== "YES") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'user_profiles.digit_preference' in schema 'public' has incompatible nullability: expected 'YES', got '${digitCol.is_nullable}'!`,
				);
			}
			const langDefault = (langCol.expr_default || langCol.column_default || "").trim();
			const digitDefault = (digitCol.expr_default || digitCol.column_default || "").trim();

			const langRegex = /^'bn'(::(character varying(\(\d+\))?|text))?$/i;
			const digitRegex = /^'en'(::(character varying(\(\d+\))?|text))?$/i;

			if (!langRegex.test(langDefault)) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'user_profiles.language_preference' has incompatible default: expected 'bn', got '${langCol.expr_default || langCol.column_default}'!`,
				);
			}
			if (!digitRegex.test(digitDefault)) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'user_profiles.digit_preference' has incompatible default: expected 'en', got '${digitCol.expr_default || digitCol.column_default}'!`,
				);
			}

			return true;
		}

		case "004_add_otp_cooldown.sql": {
			const tableRes = await client.query(
				"SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'users')",
			);
			if (!tableRes.rows[0].exists) {
				const otherSchemaRes = await client.query(
					"SELECT table_schema FROM information_schema.tables WHERE table_name = 'users' AND table_schema NOT IN ('public', 'pg_catalog', 'information_schema')",
				);
				if (otherSchemaRes.rows.length > 0) {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'users' exists in schema '${otherSchemaRes.rows[0].table_schema}', but not in 'public'!`,
					);
				}
				return false; // Cleanly unapplied
			}

			const colRes = await client.query(`
				SELECT column_name, data_type, is_nullable
				FROM information_schema.columns
				WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'verification_otp_sent_at'
			`);

			// Cleanly unapplied
			if (colRes.rows.length === 0) {
				return false;
			}

			const act = colRes.rows[0];
			if (act.data_type !== "timestamp without time zone") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'users.verification_otp_sent_at' has incompatible type: expected 'timestamp without time zone', got '${act.data_type}'!`,
				);
			}
			if (act.is_nullable !== "YES") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'users.verification_otp_sent_at' has incompatible nullability: expected 'YES', got '${act.is_nullable}'!`,
				);
			}

			return true;
		}

		case "005_case_insensitive_email.sql": {
			const tableRes = await client.query(
				"SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'users')",
			);
			if (!tableRes.rows[0].exists) {
				const otherSchemaRes = await client.query(
					"SELECT table_schema FROM information_schema.tables WHERE table_name = 'users' AND table_schema NOT IN ('public', 'pg_catalog', 'information_schema')",
				);
				if (otherSchemaRes.rows.length > 0) {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'users' exists in schema '${otherSchemaRes.rows[0].table_schema}', but not in 'public'!`,
					);
				}
				return false; // Cleanly unapplied
			}

			// Check if index exists on public.users
			const idxRes = await client.query(`
				SELECT i.relname AS index_name,
				       ix.indisunique AS is_unique,
				       ix.indisvalid AS is_valid,
				       ix.indisready AS is_ready,
				       (ix.indpred IS NOT NULL) AS is_partial,
				       ix.indnatts AS total_atts,
				       ix.indnkeyatts AS key_atts,
				       pg_get_expr(ix.indexprs, ix.indrelid) AS index_expr,
				       pg_get_indexdef(ix.indexrelid) AS index_def
				FROM pg_index ix
				JOIN pg_class i ON ix.indexrelid = i.oid
				JOIN pg_class t ON ix.indrelid = t.oid
				JOIN pg_namespace n ON t.relnamespace = n.oid
				WHERE n.nspname = 'public' AND t.relname = 'users' AND i.relname = 'idx_users_email_lower'
			`);

			// Check if same-named index exists in wrong schema or wrong table
			const otherIdxRes = await client.query(`
				SELECT n.nspname, t.relname, pg_get_indexdef(ix.indexrelid) AS index_def
				FROM pg_index ix
				JOIN pg_class i ON ix.indexrelid = i.oid
				JOIN pg_class t ON ix.indrelid = t.oid
				JOIN pg_namespace n ON t.relnamespace = n.oid
				WHERE i.relname = 'idx_users_email_lower' AND (n.nspname != 'public' OR t.relname != 'users')
			`);
			if (otherIdxRes.rows.length > 0) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_users_email_lower' detected in wrong schema/table: '${otherIdxRes.rows[0].nspname}.${otherIdxRes.rows[0].relname}'!`,
				);
			}

			// Cleanly unapplied
			if (idxRes.rows.length === 0) {
				return false;
			}

			const act = idxRes.rows[0];
			if (!act.is_unique) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_users_email_lower' on 'public.users' is not UNIQUE!",
				);
			}
			if (!act.is_valid || !act.is_ready) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_users_email_lower' on 'public.users' is not valid or ready!",
				);
			}
			if (act.is_partial) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_users_email_lower' on 'public.users' is a partial index!",
				);
			}
			if (act.key_atts !== 1 || act.total_atts !== 1) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_users_email_lower' on 'public.users' has unexpected attribute count (key: ${act.key_atts}, total: ${act.total_atts}, expected 1)!`,
				);
			}

			const cleanExpr = (act.index_expr || "").replace(/\s+/g, "").toLowerCase();
			if (cleanExpr !== "lower((email)::text)" && cleanExpr !== "lower(email)") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_users_email_lower' on 'public.users' has incompatible expression: '${act.index_expr}' (expected LOWER(email))!`,
				);
			}

			return true;
		}

		case "006_holiday_categories_and_seed_wb_2026.sql": {
			const expectedCols = ["category", "source_notification", "is_awc_holiday"];
			const colsRes = await client.query(
				"SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'holidays' AND column_name = ANY($1)",
				[expectedCols],
			);
			if (colsRes.rows.length !== expectedCols.length) return false;

			const idxDateRes = await client.query(
				"SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'holidays' AND indexname = 'idx_holidays_date')",
			);
			const idxAwcRes = await client.query(
				"SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'holidays' AND indexname = 'idx_holidays_awc')",
			);
			if (!idxDateRes.rows[0].exists || !idxAwcRes.rows[0].exists) return false;

			const rowsRes = await client.query(
				`SELECT holiday_date::text AS holiday_date, name, category, source_notification, is_awc_holiday
				 FROM public.holidays
				 WHERE holiday_date >= '2026-01-01' AND holiday_date <= '2026-12-31'
				 ORDER BY holiday_date ASC`,
			);

			if (rowsRes.rows.length !== EXPECTED_WB_2026_HOLIDAYS.length) return false;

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
			const droppedCols = [
				"bank_account_number",
				"bank_name",
				"branch_name",
				"ifsc_code",
			];
			const colsRes = await client.query(
				"SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_profiles' AND column_name = ANY($1)",
				[droppedCols],
			);
			return colsRes.rows.length === 0;
		}

		case "milestone7a_lifecycle_and_inventory.sql": {
			try {
				const recRes = await client.query("SELECT version, checksum FROM schema_migrations");
				const map = new Map(recRes.rows.map((r) => [r.version, r.checksum]));
				await verifyMilestone7aPrerequisites(client, map);
				return true;
			} catch {
				return false;
			}
		}

		case "012_admin_maintenance.sql": {
			// 1. Check public.users columns (role, is_active)
			const userColsRes = await client.query(`
				SELECT column_name, data_type, column_default, is_nullable
				FROM information_schema.columns
				WHERE table_schema = 'public' AND table_name = 'users' AND column_name IN ('role', 'is_active')
			`);
			const userCols = new Map(userColsRes.rows.map((r) => [r.column_name, r]));

			// 2. Check public.admin_audit_log table presence
			const auditTableRes = await client.query(`
				SELECT EXISTS (
					SELECT 1 FROM information_schema.tables 
					WHERE table_schema = 'public' AND table_name = 'admin_audit_log'
				)
			`);
			const auditTableExistsInPublic = auditTableRes.rows[0].exists;

			// Cross-schema check for admin_audit_log
			const otherSchemaRes = await client.query(`
				SELECT table_schema FROM information_schema.tables 
				WHERE table_name = 'admin_audit_log' AND table_schema NOT IN ('public', 'pg_catalog', 'information_schema')
			`);
			if (!auditTableExistsInPublic && otherSchemaRes.rows.length > 0) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'admin_audit_log' exists in schema '${otherSchemaRes.rows[0].table_schema}', but not in 'public'!`,
				);
			}

			const hasRole = userCols.has("role");
			const hasIsActive = userCols.has("is_active");

			// Cleanly unapplied state: none of the objects exist
			if (!hasRole && !hasIsActive && !auditTableExistsInPublic) {
				return false;
			}

			// Partially applied state: some exist, some missing
			if (!hasRole || !hasIsActive || !auditTableExistsInPublic) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Migration '012_admin_maintenance.sql' is partially applied: users.role=${hasRole}, users.is_active=${hasIsActive}, admin_audit_log=${auditTableExistsInPublic}!`,
				);
			}

			// Validate users.role column specification and default
			const roleCol = userCols.get("role");
			if (roleCol.data_type !== "character varying") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'users.role' has incompatible type: expected 'character varying', got '${roleCol.data_type}'!`,
				);
			}
			if (roleCol.is_nullable !== "NO") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'users.role' has incompatible nullability: expected 'NO', got '${roleCol.is_nullable}'!`,
				);
			}
			if (!roleCol.column_default || !roleCol.column_default.includes("'WORKER'")) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'users.role' has unexpected default: '${roleCol.column_default}' (expected 'WORKER')!`,
				);
			}

			// Validate users.is_active column specification and default
			const activeCol = userCols.get("is_active");
			if (activeCol.data_type !== "boolean") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'users.is_active' has incompatible type: expected 'boolean', got '${activeCol.data_type}'!`,
				);
			}
			if (activeCol.is_nullable !== "NO") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'users.is_active' has incompatible nullability: expected 'NO', got '${activeCol.is_nullable}'!`,
				);
			}
			if (!activeCol.column_default || !activeCol.column_default.includes("true")) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'users.is_active' has unexpected default: '${activeCol.column_default}' (expected true)!`,
				);
			}

			// Validate chk_users_role_valid constraint on users
			const chkRoleRes = await client.query(`
				SELECT pg_get_constraintdef(c.oid) as def
				FROM pg_constraint c
				JOIN pg_class t ON c.conrelid = t.oid
				JOIN pg_namespace n ON t.relnamespace = n.oid
				WHERE n.nspname = 'public' AND t.relname = 'users' AND c.conname = 'chk_users_role_valid'
			`);
			if (chkRoleRes.rows.length === 0) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Missing required constraint 'chk_users_role_valid' on table 'users'!",
				);
			}
			const roleDef = chkRoleRes.rows[0].def;
			if (
				!roleDef.includes("'WORKER'") ||
				!roleDef.includes("'ADMIN'") ||
				roleDef.includes("'SUPERVISOR'")
			) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Constraint 'chk_users_role_valid' has unexpected definition: '${roleDef}'!`,
				);
			}

			// Validate idx_users_role_active partial index on users
			const userIdxRes = await client.query(`
				SELECT i.relname AS index_name,
				       am.amname AS access_method,
				       ix.indisunique AS is_unique,
				       ix.indisvalid AS is_valid,
				       ix.indisready AS is_ready,
				       pg_get_expr(ix.indpred, ix.indrelid) AS predicate,
				       pg_get_indexdef(ix.indexrelid) AS index_def
				FROM pg_index ix
				JOIN pg_class i ON ix.indexrelid = i.oid
				JOIN pg_am am ON i.relam = am.oid
				JOIN pg_class t ON ix.indrelid = t.oid
				JOIN pg_namespace n ON t.relnamespace = n.oid
				WHERE n.nspname = 'public' AND t.relname = 'users' AND i.relname = 'idx_users_role_active'
			`);
			if (userIdxRes.rows.length === 0) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Missing required index 'idx_users_role_active' on table 'users'!",
				);
			}
			const userIdx = userIdxRes.rows[0];
			if (userIdx.access_method !== "btree") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_users_role_active' has incompatible access method: '${userIdx.access_method}' (expected 'btree')!`,
				);
			}
			if (userIdx.is_unique) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_users_role_active' is UNIQUE (expected non-unique)!",
				);
			}
			if (!userIdx.is_valid || !userIdx.is_ready) {
				throw new Error(
					"AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_users_role_active' is invalid or not ready!",
				);
			}
			if (!userIdx.predicate || !userIdx.predicate.includes("is_active = true")) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_users_role_active' has unexpected predicate: '${userIdx.predicate}' (expected 'is_active = true')!`,
				);
			}
			if (!userIdx.index_def.includes("(role, is_active)")) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Index 'idx_users_role_active' definition missing '(role, is_active)': '${userIdx.index_def}'!`,
				);
			}

			// Validate admin_audit_log columns, nullabilities, and defaults
			const auditColsRes = await client.query(`
				SELECT column_name, data_type, is_nullable, column_default
				FROM information_schema.columns
				WHERE table_schema = 'public' AND table_name = 'admin_audit_log'
			`);
			const auditCols = new Map(auditColsRes.rows.map((r) => [r.column_name, r]));
			const expectedAuditCols = [
				{ name: "id", type: "bigint", nullable: "NO", defaultKeyword: "nextval" },
				{ name: "actor_user_id", type: "integer", nullable: "YES" },
				{ name: "actor_attribution_type", type: "character varying", nullable: "NO" },
				{ name: "db_session_user", type: "character varying", nullable: "NO", defaultKeyword: "session_user" },
				{ name: "operation", type: "character varying", nullable: "NO" },
				{ name: "target_user_id", type: "integer", nullable: "YES" },
				{ name: "month_id", type: "integer", nullable: "YES" },
				{ name: "daily_record_id", type: "integer", nullable: "YES" },
				{ name: "old_data", type: "jsonb", nullable: "YES" },
				{ name: "new_data", type: "jsonb", nullable: "YES" },
				{ name: "reason", type: "text", nullable: "NO" },
				{ name: "created_at", type: "timestamp with time zone", nullable: "NO", defaultKeyword: "now" },
				{ name: "metadata", type: "jsonb", nullable: "NO", defaultKeyword: "'{}'" },
			];
			for (const exp of expectedAuditCols) {
				const act = auditCols.get(exp.name);
				if (!act) {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'admin_audit_log' is missing expected column '${exp.name}'!`,
					);
				}
				if (act.data_type !== exp.type) {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'admin_audit_log' column '${exp.name}' has incompatible type: expected '${exp.type}', got '${act.data_type}'!`,
					);
				}
				if (act.is_nullable !== exp.nullable) {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'admin_audit_log' column '${exp.name}' has incompatible nullability: expected '${exp.nullable}', got '${act.is_nullable}'!`,
					);
				}
				if (exp.defaultKeyword) {
					const defLower = (act.column_default || "").toLowerCase();
					const kwLower = exp.defaultKeyword.toLowerCase();
					if (!defLower.includes(kwLower) && !(kwLower === "now" && defLower.includes("current_timestamp"))) {
						throw new Error(
							`AMBIGUOUS_LEGACY_MIGRATION_STATE: Table 'admin_audit_log' column '${exp.name}' has unexpected default: '${act.column_default}'!`,
						);
					}
				}
			}

			// Validate check constraints on admin_audit_log
			const auditChksRes = await client.query(`
				SELECT c.conname,
				       pg_get_constraintdef(c.oid) AS def
				FROM pg_constraint c
				JOIN pg_class t ON c.conrelid = t.oid
				JOIN pg_namespace n ON t.relnamespace = n.oid
				WHERE n.nspname = 'public' AND t.relname = 'admin_audit_log' AND c.contype = 'c'
			`);
			const auditChks = new Map(auditChksRes.rows.map((r) => [r.conname, r.def]));

			const expectedAuditChks = [
				{
					name: "chk_admin_audit_attribution_type",
					keywords: ["actor_attribution_type", "'APPLICATION'", "'CLI_BOOTSTRAP'", "'CLI_RECOVERY'"],
				},
				{
					name: "chk_admin_audit_actor_attribution",
					keywords: [
						"actor_attribution_type",
						"'APPLICATION'",
						"actor_user_id IS NOT NULL",
						"'CLI_BOOTSTRAP'",
						"'CLI_RECOVERY'",
						"actor_user_id IS NULL",
					],
				},
				{
					name: "chk_admin_audit_operation_valid",
					keywords: ["operation", ">= 3"],
				},
				{
					name: "chk_admin_audit_reason_not_empty",
					keywords: ["reason", "> 0"],
				},
			];

			for (const expChk of expectedAuditChks) {
				const def = auditChks.get(expChk.name);
				if (!def) {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Missing required check constraint '${expChk.name}' on 'admin_audit_log'!`,
					);
				}
				for (const kw of expChk.keywords) {
					if (!def.includes(kw)) {
						throw new Error(
							`AMBIGUOUS_LEGACY_MIGRATION_STATE: Constraint '${expChk.name}' missing expected clause '${kw}': '${def}'!`,
						);
					}
				}
			}

			// Validate foreign keys on admin_audit_log
			const auditFksRes = await client.query(`
				SELECT c.conname,
				       ft.relname AS foreign_table_name,
				       fn.nspname AS foreign_table_schema,
				       pg_get_constraintdef(c.oid) AS def
				FROM pg_constraint c
				JOIN pg_class t ON c.conrelid = t.oid
				JOIN pg_namespace n ON t.relnamespace = n.oid
				JOIN pg_class ft ON c.confrelid = ft.oid
				JOIN pg_namespace fn ON ft.relnamespace = fn.oid
				WHERE n.nspname = 'public' AND t.relname = 'admin_audit_log' AND c.contype = 'f'
			`);
			const auditFks = auditFksRes.rows;

			const expectedFks = [
				{
					column: "actor_user_id",
					foreignTable: "users",
					sub: "FOREIGN KEY (actor_user_id) REFERENCES users(id)",
				},
				{
					column: "target_user_id",
					foreignTable: "users",
					sub: "FOREIGN KEY (target_user_id) REFERENCES users(id)",
				},
				{
					column: "month_id",
					foreignTable: "months",
					sub: "FOREIGN KEY (month_id) REFERENCES months(id)",
				},
			];

			for (const expFk of expectedFks) {
				const matched = auditFks.find(
					(fk) =>
						fk.foreign_table_schema === "public" &&
						fk.foreign_table_name === expFk.foreignTable &&
						fk.def.includes(expFk.sub),
				);
				if (!matched) {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Missing required foreign key for '${expFk.column}' referencing '${expFk.foreignTable}(id)' on 'admin_audit_log'!`,
					);
				}
			}

			// Validate indexes on admin_audit_log
			const auditIdxRes = await client.query(`
				SELECT i.relname AS index_name,
				       am.amname AS access_method,
				       ix.indisunique AS is_unique,
				       ix.indisvalid AS is_valid,
				       ix.indisready AS is_ready,
				       pg_get_expr(ix.indpred, ix.indrelid) AS predicate,
				       pg_get_indexdef(ix.indexrelid) AS index_def
				FROM pg_index ix
				JOIN pg_class i ON ix.indexrelid = i.oid
				JOIN pg_am am ON i.relam = am.oid
				JOIN pg_class t ON ix.indrelid = t.oid
				JOIN pg_namespace n ON t.relnamespace = n.oid
				WHERE n.nspname = 'public' AND t.relname = 'admin_audit_log'
			`);
			const auditIdxs = new Map(auditIdxRes.rows.map((r) => [r.index_name, r]));

			const expectedAuditIdxs = [
				{
					name: "idx_admin_audit_log_created_at",
					defSub: "(created_at DESC)",
					predicate: null,
				},
				{
					name: "idx_admin_audit_log_actor_user_id",
					defSub: "(actor_user_id)",
					predicate: null,
				},
				{
					name: "idx_admin_audit_log_target_user_id",
					defSub: "(target_user_id)",
					predicate: "target_user_id IS NOT NULL",
				},
				{
					name: "idx_admin_audit_log_month_id",
					defSub: "(month_id)",
					predicate: "month_id IS NOT NULL",
				},
				{
					name: "idx_admin_audit_log_daily_record_id",
					defSub: "(daily_record_id)",
					predicate: "daily_record_id IS NOT NULL",
				},
				{
					name: "idx_admin_audit_log_operation",
					defSub: "(operation)",
					predicate: null,
				},
			];

			for (const expIdx of expectedAuditIdxs) {
				const act = auditIdxs.get(expIdx.name);
				if (!act) {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Missing required index '${expIdx.name}' on 'admin_audit_log'!`,
					);
				}
				if (act.access_method !== "btree") {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Index '${expIdx.name}' has incompatible access method: '${act.access_method}' (expected 'btree')!`,
					);
				}
				if (act.is_unique) {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Index '${expIdx.name}' is UNIQUE (expected non-unique)!`,
					);
				}
				if (!act.is_valid || !act.is_ready) {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Index '${expIdx.name}' is invalid or not ready!`,
					);
				}
				if (!act.index_def.includes(expIdx.defSub)) {
					throw new Error(
						`AMBIGUOUS_LEGACY_MIGRATION_STATE: Index '${expIdx.name}' definition missing '${expIdx.defSub}': '${act.index_def}'!`,
					);
				}
				if (expIdx.predicate) {
					if (!act.predicate || !act.predicate.includes(expIdx.predicate)) {
						throw new Error(
							`AMBIGUOUS_LEGACY_MIGRATION_STATE: Index '${expIdx.name}' has unexpected predicate: '${act.predicate}' (expected '${expIdx.predicate}')!`,
						);
					}
				} else {
					if (act.predicate) {
						throw new Error(
							`AMBIGUOUS_LEGACY_MIGRATION_STATE: Index '${expIdx.name}' has unexpected partial predicate: '${act.predicate}'!`,
						);
					}
				}
			}

			return true;
		}

		case "013_account_lifecycle.sql": {
			// Check public.users columns for account lifecycle
			const userColsRes = await client.query(`
				SELECT column_name, data_type, column_default, is_nullable
				FROM information_schema.columns
				WHERE table_schema = 'public' AND table_name = 'users' 
				  AND column_name IN ('token_version', 'password_changed_at', 'password_reset_token_hash', 'password_reset_expires_at')
			`);
			const userCols = new Map(userColsRes.rows.map((r) => [r.column_name, r]));

			const hasTokenVersion = userCols.has("token_version");
			const hasPasswordChangedAt = userCols.has("password_changed_at");
			const hasResetHash = userCols.has("password_reset_token_hash");
			const hasResetExpires = userCols.has("password_reset_expires_at");

			if (!hasTokenVersion && !hasPasswordChangedAt && !hasResetHash && !hasResetExpires) {
				return false;
			}

			if (!hasTokenVersion || !hasPasswordChangedAt || !hasResetHash || !hasResetExpires) {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Migration '013_account_lifecycle.sql' is partially applied: users.token_version=${hasTokenVersion}, users.password_changed_at=${hasPasswordChangedAt}, users.password_reset_token_hash=${hasResetHash}, users.password_reset_expires_at=${hasResetExpires}!`,
				);
			}

			const tvCol = userCols.get("token_version");
			if (tvCol.data_type !== "integer") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'users.token_version' has incompatible type: expected 'integer', got '${tvCol.data_type}'!`,
				);
			}
			if (tvCol.is_nullable !== "NO") {
				throw new Error(
					`AMBIGUOUS_LEGACY_MIGRATION_STATE: Column 'users.token_version' has incompatible nullability: expected 'NO', got '${tvCol.is_nullable}'!`,
				);
			}

			return true;
		}

		default:
			return false;
	}
}

/**
 * Runs pending database migrations with tracking in schema_migrations.
 */
async function runMigrations(dbPool = pool, options = {}) {
	const opts = Object.assign({ closeOnComplete: true }, options);
	const migrationsDir = opts.migrationsDir || path.resolve(__dirname, "../migrations");

	// 0. Closed-World Migration Discovery
	if (!fs.existsSync(migrationsDir)) {
		console.log("No migrations directory found.");
		return { success: true, applied: [], skipped: [] };
	}

	const allSqlFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql"));

	// Enforce strict closed-world check: reject any unapproved .sql file in migrations directory
	for (const f of allSqlFiles) {
		if (!CANONICAL_MIGRATION_SEQUENCE.includes(f)) {
			throw new Error(
				`UNAPPROVED_MIGRATION_FILE: Found '${f}' in migrations directory, but it is not registered in CANONICAL_MIGRATION_SEQUENCE. All migrations must be explicitly registered to guarantee deterministic ordering.`,
			);
		}
	}

	// Filter canonical sequence to files physically present on disk
	const filesToRun = CANONICAL_MIGRATION_SEQUENCE.filter((f) => allSqlFiles.includes(f));

	// Check for sequence continuity gaps
	if (filesToRun.length > 0) {
		const maxIdx = Math.max(...filesToRun.map((f) => CANONICAL_MIGRATION_SEQUENCE.indexOf(f)));
		for (let idx = 0; idx <= maxIdx; idx++) {
			const expectedFile = CANONICAL_MIGRATION_SEQUENCE[idx];
			if (!filesToRun.includes(expectedFile)) {
				throw new Error(
					`MIGRATION_SEQUENCE_GAP: Canonical migration '${expectedFile}' is missing from disk.`,
				);
			}
		}
	}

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

		// 2. Scan schema_migrations for corrupted duplicate version entries
		const dupRes = await client.query(
			"SELECT version, COUNT(*) FROM schema_migrations GROUP BY version HAVING COUNT(*) > 1",
		);
		if (dupRes.rows.length > 0) {
			throw new Error(
				`CORRUPTED_MIGRATION_REGISTRY: Duplicate version entries detected in schema_migrations: ${dupRes.rows.map((r) => r.version).join(", ")}`,
			);
		}

		// 3. Fetch already recorded migrations with checksums
		const recordedRes = await client.query("SELECT version, checksum FROM schema_migrations");
		const recordedMap = new Map(recordedRes.rows.map((r) => [r.version, r.checksum]));

		// 4. Inspect existing database state for prior unrecorded legacy migrations (001 - 005)
		const legacyMigrations = [
			"001_create_user_profiles.sql",
			"002_update_months_table.sql",
			"003_add_localization_preferences.sql",
			"004_add_otp_cooldown.sql",
			"005_case_insensitive_email.sql",
		];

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

		// 5. Protected database safety checks
		const PROTECTED_DATABASES = [
			"monthly_billing",
			"postgres",
			"auth_db",
			"taskflow_db",
			"taskflow_test_db",
			"todo_db",
		];

		const dbRes = await client.query("SELECT current_database()");
		const currentDb = dbRes.rows[0]?.current_database;
		const isProtectedDb = PROTECTED_DATABASES.includes(currentDb);

		if (isProtectedDb && opts.includeCandidates) {
			throw new Error(
				`CRITICAL SECURITY ABORT: Candidate migrations cannot be executed against protected database '${currentDb}'!`,
			);
		}

		// In test mode or when rejectProtected is specified, prevent unapplied migrations from modifying protected databases
		if (isProtectedDb && (process.env.NODE_ENV === "test" || opts.rejectProtected === true)) {
			const pendingProtected = filesToRun.filter((f) => !recordedMap.has(f));
			if (pendingProtected.length > 0) {
				throw new Error(
					`CRITICAL SECURITY ABORT: Cannot apply pending migrations (${pendingProtected.join(", ")}) to protected database '${currentDb}' in test mode!`,
				);
			}
		}

		for (const file of filesToRun) {
			const rawSql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
			const currentChecksum = computeFileChecksum(rawSql);

			if (recordedMap.has(file)) {
				const storedChecksum = recordedMap.get(file);
				if (storedChecksum && storedChecksum !== currentChecksum) {
					throw new Error(
						`Migration checksum mismatch for '${file}': database has stored checksum '${storedChecksum}', but migration file on disk has '${currentChecksum}'. Migration execution halted to prevent data corruption.`,
					);
				}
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

			// Preflight Dependency Guard before migration 008 executes
			if (file === "008_schedule_and_confirmation_architecture.sql") {
				console.log("Executing preflight dependency gate for Milestone 7A prerequisites...");
				await verifyMilestone7aPrerequisites(client, recordedMap, migrationsDir);
				console.log("Milestone 7A prerequisites verified successfully.");
			}

			// Normalize execution SQL (strips verified outer BEGIN/COMMIT for 7A, rejects rogue transaction statements)
			const executionSql = prepareMigrationExecutionSql(file, rawSql);

			console.log(`Executing pending migration: ${file}`);
			await client.query("BEGIN");
			try {
				await client.query(executionSql);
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
		if (opts.closeOnComplete && dbPool.end) {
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
	scanSqlStatements,
	prepareMigrationExecutionSql,
	verifyMilestone7aPrerequisites,
	CANONICAL_MIGRATION_SEQUENCE,
	EXPECTED_WB_2026_HOLIDAYS,
	EXPECTED_M7A_ROUTINES,
	EXPECTED_M7A_TRIGGERS,
};
