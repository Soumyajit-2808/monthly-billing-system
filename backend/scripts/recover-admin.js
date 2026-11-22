#!/usr/bin/env node
/**
 * Emergency Administrator Disaster Recovery CLI Utility
 * Monthly Billing System — ICDS West Bengal, Centre 236
 *
 * Implements Architecture C emergency administrator recovery.
 * Allows promoting an existing active user to 'ADMIN' during disaster recovery
 * (e.g., when all active administrators are locked out, deactivated, or lost).
 *
 * Requirements (Hardened 8E-3D-2):
 * 1. Requires an explicitly supplied DATABASE_URL in process.env (no .env fallback).
 * 2. Validates and discloses the resolved database name, host, and port without secrets.
 * 3. Enforces typed target database confirmation (exact match required for 'monthly_billing').
 * 4. Target user must exist and be active.
 * 5. Requires non-empty incident/ticket identifier.
 * 6. Requires meaningful administrative justification.
 * 7. Requires explicit typed confirmation ('EMERGENCY_RECOVER_ADMIN').
 * 8. Acquires pg_advisory_xact_lock(hashtext('role_mutation_lock'), 0) as Statement 1.
 * 9. Atomic role update and audit log insertion with actor_attribution_type = 'CLI_RECOVERY'.
 * 10. actor_user_id is set to NULL (honest CLI attribution).
 * 11. Rollback on any error.
 *
 * Usage:
 *   DATABASE_URL="postgresql://user:pass@host:5432/dbname" node backend/scripts/recover-admin.js <userId> \
 *     --ticket <id> --reason <text> --confirm EMERGENCY_RECOVER_ADMIN [--confirm-target <destination>]
 */

const os = require("node:os");
const readline = require("node:readline/promises");
const { parseArgs } = require("node:util");
const { Pool } = require("pg");
const { parse: parsePgConnectionString } = require("pg-connection-string");

const { acquireRoleMutationLock } = require("../src/utils/month-lock");

const CLI_NAME = "recover-admin";
const OPERATION_NAME = "CLI_ADMIN_EMERGENCY_RECOVERY";
const ATTRIBUTION_TYPE = "CLI_RECOVERY";
const REQUIRED_CONFIRMATION = "EMERGENCY_RECOVER_ADMIN";
const PROTECTED_PRODUCTION_DB = "monthly_billing";

const ALLOWED_QUERY_PARAMS = Object.freeze(
	new Set([
		"sslmode",
		"sslcert",
		"sslkey",
		"sslrootcert",
		"application_name",
		"fallback_application_name",
		"connect_timeout",
		"options",
	]),
);

const FORBIDDEN_COORDINATE_PARAMS = Object.freeze(
	new Set(["host", "port", "database", "dbname", "db", "user", "password"]),
);

/**
 * Canonicalizes hostname formatting, ensuring IPv6 addresses are enclosed in brackets.
 *
 * @param {string} host
 * @returns {string}
 */
function formatCanonicalHost(host) {
	if (typeof host !== "string") return "";
	const trimmed = host.trim();
	if (trimmed.includes(":") && !trimmed.startsWith("[") && !trimmed.endsWith("]")) {
		return `[${trimmed}]`;
	}
	return trimmed;
}

/**
 * Derives the canonical complete destination confirmation string:
 *   <databaseName>@<canonicalHost>:<port>
 * Example: monthly_billing@db.example.net:5432
 *          monthly_billing@[2001:db8::1]:5432
 *
 * @param {string} databaseName
 * @param {string} host
 * @param {number|string} port
 * @returns {string}
 */
function formatCanonicalDestination(databaseName, host, port) {
	const canonicalHost = formatCanonicalHost(host);
	return `${databaseName}@${canonicalHost}:${port}`;
}

/**
 * Resolves and validates database target configuration from a connection string.
 * Administrative CLI scripts require explicit DATABASE_URL and do not load ambient .env.
 *
 * @param {string} [databaseUrl]
 * @returns {{ databaseName: string, host: string, port: number, connectionString: string, poolConfig: Object }}
 */
function resolveDatabaseTarget(databaseUrl) {
	const rawUrl = typeof databaseUrl === "string" ? databaseUrl.trim() : (process.env.DATABASE_URL ? process.env.DATABASE_URL.trim() : "");
	if (!rawUrl) {
		const err = new Error(
			"MISSING_DATABASE_URL: Environment variable DATABASE_URL must be explicitly provided for administrative CLI scripts. Ambient .env fallback is disabled.",
		);
		err.code = "MISSING_DATABASE_URL";
		throw err;
	}

	let parsed;
	try {
		parsed = new URL(rawUrl);
	} catch {
		const err = new Error("MALFORMED_DATABASE_URL: DATABASE_URL is not a valid URI.");
		err.code = "MALFORMED_DATABASE_URL";
		throw err;
	}

	if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
		const err = new Error(`INVALID_DATABASE_PROTOCOL: Expected 'postgresql:' or 'postgres:', got '${parsed.protocol}'`);
		err.code = "MALFORMED_DATABASE_URL";
		throw err;
	}

	if (!parsed.hostname || parsed.hostname.trim().length === 0) {
		const err = new Error("MISSING_DATABASE_HOST: DATABASE_URL must explicitly specify a hostname in the URL authority (e.g. 'localhost' or '127.0.0.1').");
		err.code = "MALFORMED_DATABASE_URL";
		throw err;
	}
	const host = parsed.hostname;

	if (!parsed.port || parsed.port.trim().length === 0) {
		const err = new Error("MISSING_DATABASE_PORT: DATABASE_URL must explicitly specify a port in the URL authority (e.g. ':5432'). Omitting the port is prohibited to prevent ambient PGPORT fallback.");
		err.code = "MALFORMED_DATABASE_PORT";
		throw err;
	}
	const port = parseInt(parsed.port, 10);
	if (!Number.isInteger(port) || port <= 0 || port > 65535) {
		const err = new Error(`INVALID_DATABASE_PORT: Port must be an integer between 1 and 65535, got '${parsed.port}'`);
		err.code = "INVALID_DATABASE_PORT";
		throw err;
	}

	const rawPath = parsed.pathname.startsWith("/") ? parsed.pathname.slice(1) : parsed.pathname;
	if (!rawPath || rawPath.trim().length === 0) {
		const err = new Error("MISSING_DATABASE_NAME: DATABASE_URL does not specify a database name path.");
		err.code = "MALFORMED_DATABASE_URL";
		throw err;
	}

	if (rawPath.includes("/") || /%2f/i.test(rawPath)) {
		const err = new Error("AMBIGUOUS_DATABASE_PATH: Database pathname must not contain slashes or encoded slashes ('%2F').");
		err.code = "AMBIGUOUS_DATABASE_PATH";
		throw err;
	}

	let databaseName;
	try {
		databaseName = decodeURIComponent(rawPath.split("?")[0]);
	} catch {
		const err = new Error("MALFORMED_DATABASE_NAME: Database pathname contains malformed percent-encoding.");
		err.code = "MALFORMED_DATABASE_URL";
		throw err;
	}

	if (!databaseName || databaseName.trim().length === 0) {
		const err = new Error("MISSING_DATABASE_NAME: Decoded database name is empty.");
		err.code = "MALFORMED_DATABASE_URL";
		throw err;
	}

	// Validate query parameters: check for duplicates and disallowed/forbidden parameters
	const seenParams = new Set();
	for (const [key] of parsed.searchParams) {
		const lowerKey = key.toLowerCase();
		if (seenParams.has(lowerKey)) {
			const err = new Error(`DUPLICATE_QUERY_PARAMETER: Duplicate query parameter '${key}' in DATABASE_URL is prohibited.`);
			err.code = "DUPLICATE_QUERY_PARAMETER";
			throw err;
		}
		seenParams.add(lowerKey);

		if (FORBIDDEN_COORDINATE_PARAMS.has(lowerKey)) {
			const err = new Error(
				`PROHIBITED_QUERY_PARAMETER: Query parameter '${key}' is prohibited in DATABASE_URL. Connection coordinates and credentials must be specified exclusively in URL authority and path.`,
			);
			err.code = "PROHIBITED_QUERY_PARAMETER";
			throw err;
		}

		if (!ALLOWED_QUERY_PARAMS.has(lowerKey)) {
			const err = new Error(
				`PROHIBITED_QUERY_PARAMETER: Query parameter '${key}' is not permitted. Only SSL and connection diagnostic parameters (${Array.from(ALLOWED_QUERY_PARAMS).join(", ")}) are allowed.`,
			);
			err.code = "PROHIBITED_QUERY_PARAMETER";
			throw err;
		}
	}

	// Cross-verify with the installed PostgreSQL driver parser
	let pgConfig;
	try {
		pgConfig = parsePgConnectionString(rawUrl);
	} catch (parseErr) {
		const err = new Error(`DRIVER_PARSER_ERROR: PostgreSQL driver failed to parse connection string: ${parseErr.message}`);
		err.code = "MALFORMED_DATABASE_URL";
		throw err;
	}

	if (pgConfig.database !== databaseName) {
		const err = new Error(
			`DRIVER_DESTINATION_MISMATCH: Resolved database name '${databaseName}' does not match PostgreSQL driver database '${pgConfig.database}'.`,
		);
		err.code = "DRIVER_DESTINATION_MISMATCH";
		throw err;
	}

	if (pgConfig.host !== host) {
		const err = new Error(
			`DRIVER_DESTINATION_MISMATCH: Resolved host '${host}' does not match PostgreSQL driver host '${pgConfig.host}'.`,
		);
		err.code = "DRIVER_DESTINATION_MISMATCH";
		throw err;
	}

	if (Number(pgConfig.port) !== port) {
		const err = new Error(
			`DRIVER_DESTINATION_MISMATCH: Resolved port '${port}' does not match PostgreSQL driver port '${pgConfig.port}'.`,
		);
		err.code = "DRIVER_DESTINATION_MISMATCH";
		throw err;
	}

	// Construct explicit immutable poolConfig to prevent any ambient env var fallback
	const poolConfig = {
		host,
		port,
		database: databaseName,
		user: pgConfig.user,
		password: pgConfig.password,
		ssl: pgConfig.ssl,
	};

	if (pgConfig.application_name) {
		poolConfig.application_name = pgConfig.application_name;
	}
	if (pgConfig.fallback_application_name) {
		poolConfig.fallback_application_name = pgConfig.fallback_application_name;
	}
	if (pgConfig.statement_timeout) {
		poolConfig.statement_timeout = pgConfig.statement_timeout;
	}
	if (pgConfig.connect_timeout) {
		poolConfig.connectionTimeoutMillis = parseInt(pgConfig.connect_timeout, 10) * 1000;
	}

	const expectedConfirmation = formatCanonicalDestination(databaseName, host, port);

	return {
		databaseName,
		host,
		port,
		expectedConfirmation,
		connectionString: rawUrl,
		poolConfig,
	};
}

/**
 * Enforces explicit typed complete destination confirmation for protected databases.
 * Protected database 'monthly_billing' strictly requires confirmation matching:
 *   <databaseName>@<canonicalHost>:<port> (e.g. 'monthly_billing@db.example.net:5432').
 *
 * Database-name-only confirmation is strictly rejected for protected databases.
 *
 * @param {Object|string} target - Target info object or destination string.
 * @param {string} [providedConfirmation] - Explicit confirmation value.
 * @param {boolean} [isInteractive=false] - Whether running in an interactive TTY.
 * @returns {Promise<void>}
 */
async function enforceTargetDatabaseConfirmation(target, providedConfirmation, isInteractive = false) {
	let targetDbName;
	let host = "localhost";
	let port = 5432;
	let expectedConfirmation;

	if (typeof target === "object" && target !== null) {
		targetDbName = target.databaseName || "";
		host = target.host || "localhost";
		port = target.port || 5432;
		expectedConfirmation = target.expectedConfirmation || formatCanonicalDestination(targetDbName, host, port);
	} else if (typeof target === "string") {
		const trimmed = target.trim();
		if (trimmed.includes("@") && trimmed.includes(":")) {
			const atIdx = trimmed.indexOf("@");
			const colonIdx = trimmed.lastIndexOf(":");
			targetDbName = trimmed.slice(0, atIdx);
			host = trimmed.slice(atIdx + 1, colonIdx);
			port = trimmed.slice(colonIdx + 1);
			expectedConfirmation = formatCanonicalDestination(targetDbName, host, port);
		} else {
			targetDbName = trimmed;
			expectedConfirmation = formatCanonicalDestination(trimmed, host, port);
		}
	} else {
		const err = new Error("INVALID_TARGET: Target must be a targetInfo object or destination string.");
		err.code = "INVALID_TARGET";
		throw err;
	}

	const isProtected = targetDbName === PROTECTED_PRODUCTION_DB;

	// If explicit confirmation was supplied, validate it
	if (providedConfirmation !== undefined && providedConfirmation !== null && providedConfirmation !== "") {
		const trimmed = String(providedConfirmation).trim();

		if (isProtected) {
			// Protected production database strictly requires complete destination confirmation
			if (trimmed !== expectedConfirmation) {
				const isNameOnly = trimmed === targetDbName;
				const message = isNameOnly
					? `TARGET_CONFIRMATION_MISMATCH: Confirmation '${trimmed}' is database-name-only. Protected database '${PROTECTED_PRODUCTION_DB}' strictly requires complete destination confirmation matching '${expectedConfirmation}'. Execution aborted.`
					: `TARGET_CONFIRMATION_MISMATCH: Confirmation '${trimmed}' does not match expected complete destination '${expectedConfirmation}'. Execution aborted.`;
				const err = new Error(message);
				err.code = "TARGET_CONFIRMATION_MISMATCH";
				throw err;
			}
			return;
		}

		// For non-protected databases, accept either complete destination or database name
		if (trimmed !== expectedConfirmation && trimmed !== targetDbName) {
			const err = new Error(
				`TARGET_CONFIRMATION_MISMATCH: Confirmation '${trimmed}' does not match target database '${targetDbName}'. Execution aborted.`,
			);
			err.code = "TARGET_CONFIRMATION_MISMATCH";
			throw err;
		}
		return;
	}

	// For protected production database, confirmation is strictly mandatory
	if (isProtected) {
		if (!isInteractive) {
			const err = new Error(
				`TARGET_CONFIRMATION_REQUIRED: Execution against protected database '${PROTECTED_PRODUCTION_DB}' in non-interactive environment requires explicit argument --confirm-target ${expectedConfirmation}.`,
			);
			err.code = "TARGET_CONFIRMATION_REQUIRED";
			throw err;
		}

		const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
		const ac = new AbortController();
		rl.on("close", () => {
			if (!ac.signal.aborted) {
				const err = new Error(
					"TARGET_CONFIRMATION_REQUIRED: Input stream closed (EOF) before confirmation was provided. Execution aborted.",
				);
				err.code = "TARGET_CONFIRMATION_REQUIRED";
				ac.abort(err);
			}
		});

		try {
			console.log(`\n[PROTECTED TARGET CONFIRMATION REQUIRED]`);
			console.log(`Target database is '${PROTECTED_PRODUCTION_DB}'. This is the authoritative production database.`);
			console.log(`Required confirmation format : ${expectedConfirmation}`);
			console.log(`Please type the complete destination string above to confirm execution.`);

			let answer;
			try {
				answer = await rl.question(
					`Type the exact destination '${expectedConfirmation}' to confirm execution: `,
					{ signal: ac.signal },
				);
			} catch (readErr) {
				if (ac.signal.aborted) {
					const abortReason = ac.signal.reason;
					const err = abortReason instanceof Error
						? abortReason
						: new Error("TARGET_CONFIRMATION_REQUIRED: Input stream closed (EOF) before confirmation was provided.");
					err.code = "TARGET_CONFIRMATION_REQUIRED";
					throw err;
				}
				throw readErr;
			}

			if (typeof answer !== "string" || answer.trim().length === 0) {
				const err = new Error(
					"TARGET_CONFIRMATION_REQUIRED: Confirmation input cannot be empty. Execution aborted.",
				);
				err.code = "TARGET_CONFIRMATION_REQUIRED";
				throw err;
			}

			if (answer.trim() !== expectedConfirmation) {
				const isNameOnly = answer.trim() === targetDbName;
				const message = isNameOnly
					? `TARGET_CONFIRMATION_MISMATCH: Typed confirmation '${answer.trim()}' is database-name-only. Protected database '${PROTECTED_PRODUCTION_DB}' strictly requires complete destination confirmation matching '${expectedConfirmation}'. Execution aborted.`
					: `TARGET_CONFIRMATION_MISMATCH: Typed confirmation '${answer.trim()}' does not match expected destination '${expectedConfirmation}'. Execution aborted.`;
				const err = new Error(message);
				err.code = "TARGET_CONFIRMATION_MISMATCH";
				throw err;
			}
		} finally {
			rl.close();
		}
	}
}

/**
 * Executes emergency administrator recovery within a dedicated database transaction.
 *
 * @param {Object} options
 * @param {number|string} options.userId - Target user ID to promote to ADMIN.
 * @param {string} options.ticket - Incident, ticket, or reference identifier.
 * @param {string} options.reason - Meaningful administrative justification.
 * @param {string} options.confirm - Explicit confirmation token ('EMERGENCY_RECOVER_ADMIN').
 * @param {string} [options.confirmTarget] - Explicit confirmation of target database name.
 * @param {string} [options.databaseUrl] - Explicit database URL.
 * @param {import('pg').Pool} [options.pool] - Optional database pool (for test isolation).
 * @param {import('pg').PoolClient} [options.client] - Optional active client (for raw transaction tests).
 * @returns {Promise<{ success: boolean, user: Object, auditLogId: number|string }>}
 */
async function recoverAdmin({
	userId,
	ticket,
	reason,
	confirm,
	confirmTarget,
	databaseUrl,
	pool: customPool,
	client: customClient,
} = {}) {
	const numericUserId = Number(userId);
	if (!Number.isInteger(numericUserId) || numericUserId <= 0) {
		const err = new Error(`INVALID_USER_ID: Target user ID must be a positive integer, got '${userId}'`);
		err.code = "INVALID_USER_ID";
		throw err;
	}

	const ticketRef = typeof ticket === "string" ? ticket.trim() : "";
	if (ticketRef.length === 0) {
		const err = new Error("MISSING_TICKET: A non-empty incident or ticket identifier is required (--ticket <id>).");
		err.code = "MISSING_TICKET";
		throw err;
	}

	const justification = typeof reason === "string" ? reason.trim() : "";
	if (justification.length === 0) {
		const err = new Error("MISSING_REASON: A meaningful administrative justification reason is required (--reason <text>).");
		err.code = "MISSING_REASON";
		throw err;
	}

	const confirmationToken = typeof confirm === "string" ? confirm.trim() : "";
	if (confirmationToken !== REQUIRED_CONFIRMATION) {
		const err = new Error(
			`CONFIRMATION_MISMATCH: Explicit confirmation token must match exactly '${REQUIRED_CONFIRMATION}'. ` +
			`Got '${confirmationToken}'. Emergency recovery aborted.`,
		);
		err.code = "CONFIRMATION_MISMATCH";
		throw err;
	}

	let targetInfo;
	if (customPool && customPool.options) {
		const dbName = customPool.options.database || (customPool.options.connectionString ? resolveDatabaseTarget(customPool.options.connectionString).databaseName : "disposable_test");
		const host = customPool.options.host || "localhost";
		const port = customPool.options.port || 5432;
		const expectedConfirmation = formatCanonicalDestination(dbName, host, port);
		targetInfo = { databaseName: dbName, host, port, expectedConfirmation, connectionString: "", poolConfig: customPool.options };
	} else if (customClient) {
		const dbName = "custom_client_db";
		const host = "localhost";
		const port = 5432;
		const expectedConfirmation = formatCanonicalDestination(dbName, host, port);
		targetInfo = { databaseName: dbName, host, port, expectedConfirmation, connectionString: "", poolConfig: null };
	} else {
		targetInfo = resolveDatabaseTarget(databaseUrl);
	}

	// Validate target confirmation
	await enforceTargetDatabaseConfirmation(targetInfo, confirmTarget, false);

	const ownsPool = !customPool && !customClient;
	const pool = customPool || (customClient ? null : new Pool(targetInfo.poolConfig || { connectionString: targetInfo.connectionString }));
	const client = customClient || await pool.connect();
	const ownsClient = !customClient;

	try {
		await client.query("BEGIN");

		// Step 1: Acquire role_mutation_lock as first statement in transaction
		await acquireRoleMutationLock(client);

		// Step 2: Target user row lock and validation (FOR UPDATE)
		const userRes = await client.query(
			"SELECT id, name, email, role, is_active FROM public.users WHERE id = $1 FOR UPDATE",
			[numericUserId],
		);
		if (userRes.rows.length === 0) {
			await client.query("ROLLBACK");
			const err = new Error(`USER_NOT_FOUND: Target user ID ${numericUserId} does not exist.`);
			err.code = "USER_NOT_FOUND";
			throw err;
		}

		const targetUser = userRes.rows[0];
		if (targetUser.is_active !== true) {
			await client.query("ROLLBACK");
			const err = new Error(
				`INACTIVE_USER: Cannot recover inactive user ID ${numericUserId}. Target user must be active.`,
			);
			err.code = "INACTIVE_USER";
			throw err;
		}

		// Step 3: Promote target user to ADMIN
		const updateRes = await client.query(
			"UPDATE public.users SET role = 'ADMIN' WHERE id = $1 RETURNING id, name, email, role, is_active",
			[numericUserId],
		);
		const updatedUser = updateRes.rows[0];

		// Step 4: Insert immutable audit log record (actor_user_id = NULL for CLI attribution)
		const oldSnapshot = { role: targetUser.role, is_active: targetUser.is_active };
		const newSnapshot = { role: updatedUser.role, is_active: updatedUser.is_active };
		const metadata = {
			ticket: ticketRef,
			hostname: os.hostname(),
			pid: process.pid,
			platform: process.platform,
			user: os.userInfo ? os.userInfo().username : "unknown",
			executed_at: new Date().toISOString(),
		};

		const auditRes = await client.query(
			`INSERT INTO public.admin_audit_log (
				actor_user_id, actor_attribution_type, operation,
				target_user_id, old_data, new_data, reason, metadata
			) VALUES (
				NULL, $1, $2,
				$3, $4, $5, $6, $7
			) RETURNING id, created_at`,
			[
				ATTRIBUTION_TYPE,
				OPERATION_NAME,
				numericUserId,
				JSON.stringify(oldSnapshot),
				JSON.stringify(newSnapshot),
				justification,
				JSON.stringify(metadata),
			],
		);

		await client.query("COMMIT");

		return {
			success: true,
			user: updatedUser,
			auditLogId: auditRes.rows[0].id,
			auditCreatedAt: auditRes.rows[0].created_at,
			targetInfo,
		};
	} catch (error) {
		try {
			await client.query("ROLLBACK");
		} catch {
			// Transaction might already be closed or connection aborted
		}
		throw error;
	} finally {
		if (ownsClient) {
			client.release();
		}
		if (ownsPool && pool) {
			await pool.end();
		}
	}
}

function printUsage() {
	console.log(`
Usage:
  DATABASE_URL="postgresql://..." node backend/scripts/recover-admin.js <userId> [options]
  node backend/scripts/recover-admin.js --user-id <userId> [options]

Options:
  -u, --user-id <id>            Target user ID to promote to ADMIN (required)
  -t, --ticket <id>             Incident/ticket identifier (required)
  -i, --incident <id>           Alias for --ticket
  -r, --reason <text>           Administrative justification (required)
  -j, --justification <text>    Alias for --reason
  -c, --confirm <token>         Typed confirmation (must be '${REQUIRED_CONFIRMATION}')
      --confirm-target <dest>   Confirmation of complete destination (mandatory for 'monthly_billing': e.g. 'monthly_billing@db.example.net:5432')
  -h, --help                    Display this help message

Environment Requirements:
  DATABASE_URL                  Explicit PostgreSQL connection URI (mandatory; .env fallback is disabled)

Operational & Trust Boundary Notice:
  - Under Architecture C, this CLI utility executes using shared database credentials.
  - Audit records are inserted with actor_user_id = NULL and actor_attribution_type = 'CLI_RECOVERY'.
  - Confirmation token and target confirmation are operational safeguards, not cryptographic authentication.
`);
}

async function main() {
	let args;
	try {
		args = parseArgs({
			options: {
				"user-id": { type: "string", short: "u" },
				ticket: { type: "string", short: "t" },
				incident: { type: "string", short: "i" },
				reason: { type: "string", short: "r" },
				justification: { type: "string", short: "j" },
				confirm: { type: "string", short: "c" },
				"confirm-target": { type: "string" },
				help: { type: "boolean", short: "h" },
			},
			allowPositionals: true,
		});
	} catch (err) {
		console.error(`Error parsing arguments: ${err.message}`);
		printUsage();
		process.exit(1);
	}

	if (args.values.help) {
		printUsage();
		process.exit(0);
	}

	const rawUserId = args.values["user-id"] || args.positionals[0];
	if (!rawUserId) {
		console.error("Error: Target user ID is required.");
		printUsage();
		process.exit(1);
	}

	const ticket = args.values.ticket || args.values.incident;
	if (!ticket || ticket.trim().length === 0) {
		console.error("Error: Incident or ticket identifier is required (--ticket <id>).");
		printUsage();
		process.exit(1);
	}

	const reason = args.values.reason || args.values.justification;
	if (!reason || reason.trim().length === 0) {
		console.error("Error: Administrative justification reason is required (--reason <text>).");
		printUsage();
		process.exit(1);
	}

	let targetInfo;
	try {
		targetInfo = resolveDatabaseTarget(process.env.DATABASE_URL);
	} catch (err) {
		console.error(`\n[ABORTED] Configuration Error: ${err.message}`);
		process.exit(1);
	}

	let confirmation = args.values.confirm;
	const confirmTarget = args.values["confirm-target"];
	const isInteractive = Boolean(process.stdin.isTTY);

	console.log("================================================================================");
	console.log("EMERGENCY ADMINISTRATOR RECOVERY PROCEDURE");
	console.log("================================================================================");
	console.log("WARNING: This command performs an emergency promotion of a user to ADMIN.");
	console.log("It must only be used under authorized disaster recovery procedures.");
	console.log(`Target User ID   : ${rawUserId}`);
	console.log(`Target Database  : ${targetInfo.databaseName} on ${targetInfo.host}:${targetInfo.port}`);
	console.log(`Expected Confirm : ${targetInfo.expectedConfirmation}`);
	console.log(`Ticket/Incident  : ${ticket.trim()}`);
	console.log(`Justification    : ${reason.trim()}`);
	console.log(`Attribution      : ${ATTRIBUTION_TYPE} (Logged to public.admin_audit_log with actor_user_id = NULL)`);
	console.log("================================================================================");

	// Guard 1: Target database confirmation
	try {
		await enforceTargetDatabaseConfirmation(targetInfo, confirmTarget, isInteractive);
	} catch (err) {
		console.error(`\n[ABORTED] Target Confirmation Failed: ${err.message}`);
		process.exit(1);
	}

	// Guard 2: Emergency recovery typed confirmation
	if (!confirmation) {
		if (isInteractive) {
			const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
			try {
				confirmation = await rl.question(
					`\nTo confirm emergency recovery, type '${REQUIRED_CONFIRMATION}': `,
				);
			} finally {
				rl.close();
			}
		} else {
			console.error(
				`\nError: Explicit confirmation required in non-interactive environment. Pass --confirm ${REQUIRED_CONFIRMATION}.`,
			);
			process.exit(1);
		}
	}

	try {
		const result = await recoverAdmin({
			userId: rawUserId,
			ticket,
			reason,
			confirm: confirmation,
			confirmTarget,
			databaseUrl: targetInfo.connectionString,
		});
		console.log("\n[SUCCESS] Emergency administrator recovery completed successfully.");
		console.log(`- Recovered User ID: ${result.user.id}`);
		console.log(`- User Name        : ${result.user.name}`);
		console.log(`- User Email       : ${result.user.email}`);
		console.log(`- New Role         : ${result.user.role}`);
		console.log(`- Active Status    : ${result.user.is_active}`);
		console.log(`- Audit Log Entry  : ID #${result.auditLogId}`);
		process.exit(0);
	} catch (error) {
		console.error(`\n[ABORTED] Emergency recovery failed: ${error.message}`);
		if (
			error.code === "CONFIRMATION_MISMATCH" ||
			error.code === "MISSING_TICKET" ||
			error.code === "MISSING_REASON" ||
			error.code === "INVALID_USER_ID" ||
			error.code === "TARGET_CONFIRMATION_MISMATCH" ||
			error.code === "TARGET_CONFIRMATION_REQUIRED" ||
			error.code === "MISSING_DATABASE_URL" ||
			error.code === "MALFORMED_DATABASE_URL" ||
			error.code === "MALFORMED_DATABASE_PORT" ||
			error.code === "INVALID_DATABASE_PORT" ||
			error.code === "AMBIGUOUS_DATABASE_PATH" ||
			error.code === "PROHIBITED_QUERY_PARAMETER" ||
			error.code === "DUPLICATE_QUERY_PARAMETER" ||
			error.code === "DRIVER_DESTINATION_MISMATCH"
		) {
			process.exit(1);
		} else if (error.code === "USER_NOT_FOUND" || error.code === "INACTIVE_USER") {
			process.exit(4);
		} else {
			process.exit(2);
		}
	}
}

if (require.main === module) {
	main();
}

module.exports = {
	recoverAdmin,
	resolveDatabaseTarget,
	enforceTargetDatabaseConfirmation,
	formatCanonicalDestination,
	formatCanonicalHost,
	OPERATION_NAME,
	ATTRIBUTION_TYPE,
	REQUIRED_CONFIRMATION,
	PROTECTED_PRODUCTION_DB,
	ALLOWED_QUERY_PARAMS,
	FORBIDDEN_COORDINATE_PARAMS,
};
