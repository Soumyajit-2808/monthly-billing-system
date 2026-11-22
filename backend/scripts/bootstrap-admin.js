#!/usr/bin/env node
/**
 * Administrative Bootstrap CLI Utility
 * Monthly Billing System — ICDS West Bengal, Centre 236
 *
 * Implements Architecture C initial administrator provisioning.
 * Allows promoting an existing active user to 'ADMIN' ONLY when zero active
 * administrators exist in the database.
 *
 * Requirements (Hardened 8E-3D-2):
 * 1. Requires an explicitly supplied DATABASE_URL in process.env (no .env fallback).
 * 2. Validates and discloses the resolved database name, host, and port without secrets.
 * 3. Enforces typed target database confirmation (exact match required for 'monthly_billing').
 * 4. Target user must exist and be active.
 * 5. Acquires pg_advisory_xact_lock(hashtext('role_mutation_lock'), 0) as Statement 1.
 * 6. Enforces that active administrator count is 0 before promotion.
 * 7. Atomic role update and audit log insertion with actor_attribution_type = 'CLI_BOOTSTRAP'.
 * 8. actor_user_id is set to NULL (honest CLI attribution).
 * 9. Rollback on any error; no bypass or force flag.
 *
 * Usage:
 *   DATABASE_URL="postgresql://user:pass@host:5432/dbname" node backend/scripts/bootstrap-admin.js <userId> [options]
 *   node backend/scripts/bootstrap-admin.js --user-id <userId> [--confirm-target <destination>] [--reason "text"]
 */

const os = require("node:os");
const readline = require("node:readline/promises");
const { parseArgs } = require("node:util");
const { Pool } = require("pg");
const { parse: parsePgConnectionString } = require("pg-connection-string");

const { acquireRoleMutationLock } = require("../src/utils/month-lock");

const CLI_NAME = "bootstrap-admin";
const OPERATION_NAME = "CLI_ADMIN_BOOTSTRAP";
const ATTRIBUTION_TYPE = "CLI_BOOTSTRAP";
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
 * Executes administrator bootstrap within a dedicated database transaction.
 *
 * @param {Object} options
 * @param {number|string} options.userId - Target user ID to promote.
 * @param {string} [options.reason] - Administrative justification reason.
 * @param {string} [options.confirmTarget] - Explicit confirmation of target database name.
 * @param {string} [options.databaseUrl] - Explicit database URL.
 * @param {import('pg').Pool} [options.pool] - Optional database pool (for test isolation).
 * @param {import('pg').PoolClient} [options.client] - Optional active client (for raw transaction tests).
 * @returns {Promise<{ success: boolean, user: Object, auditLogId: number|string }>}
 */
async function bootstrapAdmin({
	userId,
	reason,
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

	const auditReason = typeof reason === "string" && reason.trim().length > 0
		? reason.trim()
		: "Initial administrator bootstrap via CLI";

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

		// Step 2: Enforce sole-admin initial bootstrap precondition (active admin count must be 0)
		const countRes = await client.query(
			"SELECT COUNT(*)::int AS count FROM public.users WHERE role = 'ADMIN' AND is_active = true",
		);
		const activeAdminCount = countRes.rows[0].count;
		if (activeAdminCount > 0) {
			await client.query("ROLLBACK");
			const err = new Error(
				`CANNOT_BOOTSTRAP_ACTIVE_ADMIN_EXISTS: Database already has ${activeAdminCount} active administrator(s). ` +
				"Bootstrap is strictly permitted only for initial provisioning when zero active administrators exist.",
			);
			err.code = "ACTIVE_ADMIN_EXISTS";
			throw err;
		}

		// Step 3: Target user row lock and validation (FOR UPDATE)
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
				`INACTIVE_USER: Cannot bootstrap inactive user ID ${numericUserId}. Target user must be active.`,
			);
			err.code = "INACTIVE_USER";
			throw err;
		}

		// Step 4: Promote target user to ADMIN
		const updateRes = await client.query(
			"UPDATE public.users SET role = 'ADMIN' WHERE id = $1 RETURNING id, name, email, role, is_active",
			[numericUserId],
		);
		const updatedUser = updateRes.rows[0];

		// Step 5: Insert immutable audit log record (actor_user_id = NULL for CLI attribution)
		const oldSnapshot = { role: targetUser.role, is_active: targetUser.is_active };
		const newSnapshot = { role: updatedUser.role, is_active: updatedUser.is_active };
		const metadata = {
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
				auditReason,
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
			// Connection or transaction might already be closed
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
  DATABASE_URL="postgresql://..." node backend/scripts/bootstrap-admin.js <userId> [options]
  node backend/scripts/bootstrap-admin.js --user-id <userId> [options]

Options:
  -u, --user-id <id>            Target user ID to promote to ADMIN (required)
  -r, --reason <text>           Administrative justification (optional)
      --confirm-target <dest>   Confirmation of complete destination (mandatory for 'monthly_billing': e.g. 'monthly_billing@db.example.net:5432')
  -h, --help                    Display this help message

Environment Requirements:
  DATABASE_URL                  Explicit PostgreSQL connection URI (mandatory; .env fallback is disabled)

Operational & Trust Boundary Notice:
  - Under Architecture C, this CLI utility executes using shared database credentials.
  - Audit records are inserted with actor_user_id = NULL and actor_attribution_type = 'CLI_BOOTSTRAP'.
  - This operation is permitted ONLY when the count of active administrators is zero.
  - Confirmation token is an operational safeguard, not cryptographic identity authentication.
`);
}

async function main() {
	let args;
	try {
		args = parseArgs({
			options: {
				"user-id": { type: "string", short: "u" },
				reason: { type: "string", short: "r" },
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

	let targetInfo;
	try {
		targetInfo = resolveDatabaseTarget(process.env.DATABASE_URL);
	} catch (err) {
		console.error(`\n[ABORTED] Configuration Error: ${err.message}`);
		process.exit(1);
	}

	const reason = args.values.reason;
	const confirmTarget = args.values["confirm-target"];
	const isInteractive = Boolean(process.stdin.isTTY);

	console.log("================================================================================");
	console.log("ADMINISTRATOR INITIAL BOOTSTRAP PROCEDURE");
	console.log("================================================================================");
	console.log(`Target User ID   : ${rawUserId}`);
	console.log(`Target Database  : ${targetInfo.databaseName} on ${targetInfo.host}:${targetInfo.port}`);
	console.log(`Expected Confirm : ${targetInfo.expectedConfirmation}`);
	console.log(`Attribution      : ${ATTRIBUTION_TYPE} (Logged to public.admin_audit_log with actor_user_id = NULL)`);
	console.log("================================================================================");

	try {
		await enforceTargetDatabaseConfirmation(targetInfo, confirmTarget, isInteractive);
	} catch (err) {
		console.error(`\n[ABORTED] Target Confirmation Failed: ${err.message}`);
		process.exit(1);
	}

	try {
		const result = await bootstrapAdmin({
			userId: rawUserId,
			reason,
			confirmTarget,
			databaseUrl: targetInfo.connectionString,
		});
		console.log("\n[SUCCESS] Administrator bootstrap completed successfully.");
		console.log(`- Promoted User ID : ${result.user.id}`);
		console.log(`- User Name        : ${result.user.name}`);
		console.log(`- User Email       : ${result.user.email}`);
		console.log(`- New Role         : ${result.user.role}`);
		console.log(`- Active Status    : ${result.user.is_active}`);
		console.log(`- Audit Log Entry  : ID #${result.auditLogId}`);
		process.exit(0);
	} catch (error) {
		console.error(`\n[ABORTED] Bootstrap failed: ${error.message}`);
		if (error.code === "ACTIVE_ADMIN_EXISTS") {
			process.exit(3);
		} else if (error.code === "USER_NOT_FOUND" || error.code === "INACTIVE_USER") {
			process.exit(4);
		} else if (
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
		} else {
			process.exit(2);
		}
	}
}

if (require.main === module) {
	main();
}

module.exports = {
	bootstrapAdmin,
	resolveDatabaseTarget,
	enforceTargetDatabaseConfirmation,
	formatCanonicalDestination,
	formatCanonicalHost,
	OPERATION_NAME,
	ATTRIBUTION_TYPE,
	PROTECTED_PRODUCTION_DB,
	ALLOWED_QUERY_PARAMS,
	FORBIDDEN_COORDINATE_PARAMS,
};
