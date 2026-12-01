#!/usr/bin/env node
/**
 * Baseline Schema Bootstrap Runner (Layer 1 DDL Only)
 * Monthly Billing System — ICDS West Bengal, Centre 236
 *
 * Implements a fail-closed, single-transaction DDL bootstrap runner for
 * backend/schema/baseline_schema.sql.
 *
 * Security & Integrity Protections:
 * 1. Target Protection (AUD-8G4E-02, AUD-8G4G-02):
 *    - Requires explicitly supplied DATABASE_URL in process.env (ambient .env fallback disabled).
 *    - Defaults to local-only targets (loopback IPv4 127.0.0.0/8, ::1, [::1], localhost, or unix socket).
 *    - Rejects remote targets unless BOTH --allow-remote AND --confirm-target <destination> are provided.
 *    - Rejects PostgreSQL administrative and template databases (postgres, template0, template1) (AUD-8G4G-04).
 *    - Verifies socket IP address post-handshake to defend against DNS rebinding (AUD-8G4G-03).
 *    - Redacts all credentials and secrets from logs and diagnostic output.
 * 2. In-Doubt Commit Gap Protection (AUD-8G4E-01):
 *    - Transaction state machine: PRE_TRANSACTION -> IN_TRANSACTION -> AWAITING_COMMIT -> COMMITTED.
 *    - If error occurs while awaiting COMMIT response, exits with code 3 (FATAL_IN_DOUBT_COMMIT).
 *    - Never falsely claims database was rolled back or is empty when commit outcome is indeterminate.
 * 3. Pre-Installed Extension & Composite Type Emptiness Filter (AUD-8G4E-03, AUD-8G4G-01):
 *    - Verifies public schema exists.
 *    - Verifies zero relations (tables, views, sequences, indexes) exist in public schema (pg_class).
 *    - Verifies zero non-extension functions or types exist in public schema (pg_proc, pg_type via pg_depend).
 *    - Accurately detects standalone user-created composite types while distinguishing them from table row types.
 * 4. Concurrency Safety via Transactional Advisory Lock (AUD-8G4G-07):
 *    - Acquires pg_advisory_xact_lock(hashtext('baseline_bootstrap_lock')) inside the transaction.
 *    - Re-verifies catalog emptiness under the advisory lock to eliminate TOCTOU race conditions.
 * 5. Modular Script Scope & Path Pinning (AUD-8G4E-04, AUD-8G4G-06):
 *    - Layer 1 baseline DDL only.
 *    - Pinned exclusively to backend/schema/baseline_schema.sql; CLI override is prohibited.
 *    - Strictly zero invocation of canonical migrations or reference-data provisioning.
 * 6. Connection Options Search Path Protection (AUD-8G4E-06):
 *    - Rejects connection strings specifying search_path in options query parameter.
 *    - Enforces SET LOCAL search_path = public; inside bootstrap transaction.
 * 7. Graceful Connection Teardown (AUD-8G4G-05):
 *    - Ensures client.end() always runs in finally cleanup before process termination.
 *
 * Usage:
 *   DATABASE_URL="postgresql://user:pass@localhost:5432/monthly_billing_dev" node backend/scripts/bootstrap-schema.js [options]
 *
 * Options:
 *   --dry-run                 Validate connection, catalog emptiness, and DDL file without executing changes
 *   --allow-remote            Permit connecting to a non-local host
 *   --confirm-target <dest>   Mandatory when targeting remote host: <dbName>@<host>:<port>
 *   --help, -h                Show usage instructions
 */

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { Client } = require("pg");
const { parse: parsePgConnectionString } = require("pg-connection-string");

const CLI_NAME = "bootstrap-schema";
const OPERATION_NAME = "BASELINE_SCHEMA_BOOTSTRAP";
const DEFAULT_SQL_PATH = path.resolve(__dirname, "..", "schema", "baseline_schema.sql");

const TransactionState = Object.freeze({
	PRE_TRANSACTION: "PRE_TRANSACTION",
	IN_TRANSACTION: "IN_TRANSACTION",
	AWAITING_COMMIT: "AWAITING_COMMIT",
	COMMITTED: "COMMITTED",
	ROLLED_BACK: "ROLLED_BACK",
	FAILED: "FAILED",
});

const ExitCode = Object.freeze({
	SUCCESS: 0,
	GENERAL_ERROR: 1,
	TARGET_VALIDATION_ERROR: 2,
	FATAL_IN_DOUBT_COMMIT: 3,
});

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

const PROTECTED_SYSTEM_DATABASES = Object.freeze(
	new Set(["postgres", "template0", "template1"]),
);

/**
 * Validates whether a hostname represents a safe local loopback interface.
 * Normalizes bracketed IPv6 hostnames (AUD-8G4G-02) and IPv4-mapped IPv6 loopbacks (AUD-8G4I-01).
 *
 * Strictly checks for:
 * - "localhost"
 * - "::1" (and bracketed "[::1]")
 * - Valid IPv4 loopback in 127.0.0.0/8 (no leading zeroes, octets 0..255)
 * - IPv4-mapped IPv6 loopback (::ffff:127.0.0.0/104 in dotted-decimal or hex notation)
 * - Empty / null / undefined (Unix domain socket)
 * Rejects:
 * - "0.0.0.0", "::ffff:0.0.0.0", and bracketed variants
 * - Arbitrary private (RFC 1918) or link-local (fe80::) addresses
 * - Remote / LAN / cloud hostnames
 *
 * @param {string|null|undefined} host
 * @returns {boolean}
 */
function isLocalHost(host) {
	if (!host) return true;
	let trimmed = host.trim().toLowerCase();

	if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
		trimmed = trimmed.slice(1, -1).trim();
	}

	if (trimmed === "localhost" || trimmed === "::1") {
		return true;
	}

	if (trimmed === "0.0.0.0" || trimmed === "::ffff:0.0.0.0") {
		return false;
	}

	// Extract candidate for IPv4 loopback check (handles dotted-decimal ::ffff:127.x.x.x)
	const ipv4Candidate = trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;

	const ipv4Match = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ipv4Candidate);
	if (ipv4Match) {
		const b1 = Number(ipv4Match[1]);
		const b2 = Number(ipv4Match[2]);
		const b3 = Number(ipv4Match[3]);

		if (
			ipv4Match[1] === String(b1) && b1 >= 0 && b1 <= 255 &&
			ipv4Match[2] === String(b2) && b2 >= 0 && b2 <= 255 &&
			ipv4Match[3] === String(b3) && b3 >= 0 && b3 <= 255
		) {
			return true;
		}
	}

	// Hexadecimal IPv4-mapped IPv6 loopback (e.g. ::ffff:7f00:1 normalized by WHATWG URL)
	if (trimmed.startsWith("::ffff:") && /^7f[0-9a-f]{2}:[0-9a-f]{1,4}$/i.test(trimmed.slice(7))) {
		return true;
	}

	return false;
}

/**
 * Canonicalizes hostname formatting, enclosing IPv6 addresses in brackets.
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
 * Derives canonical complete destination confirmation string:
 *   <databaseName>@<canonicalHost>:<port>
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
 * Resolves, parses, and validates the target database configuration from DATABASE_URL.
 * Enforces local-only execution unless --allow-remote and --confirm-target are provided.
 * Rejects PostgreSQL system and template databases (AUD-8G4G-04).
 *
 * @param {string} [databaseUrl]
 * @param {{ allowRemote?: boolean, confirmTarget?: string }} [options]
 * @returns {{
 *   databaseName: string,
 *   host: string,
 *   port: number,
 *   isLocal: boolean,
 *   expectedConfirmation: string,
 *   poolConfig: Object
 * }}
 */
function resolveDatabaseTarget(databaseUrl, { allowRemote = false, confirmTarget = "" } = {}) {
	const rawUrl = typeof databaseUrl === "string" ? databaseUrl.trim() : (process.env.DATABASE_URL ? process.env.DATABASE_URL.trim() : "");
	if (!rawUrl) {
		const err = new Error(
			"MISSING_DATABASE_URL: Environment variable DATABASE_URL must be explicitly provided. Ambient .env fallback is disabled.",
		);
		err.code = "MISSING_DATABASE_URL";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	let parsed;
	try {
		parsed = new URL(rawUrl);
	} catch {
		const err = new Error("MALFORMED_DATABASE_URL: DATABASE_URL is not a valid URI.");
		err.code = "MALFORMED_DATABASE_URL";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
		const err = new Error(`INVALID_DATABASE_PROTOCOL: Expected 'postgresql:' or 'postgres:', got '${parsed.protocol}'`);
		err.code = "MALFORMED_DATABASE_URL";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	if (!parsed.hostname || parsed.hostname.trim().length === 0) {
		const err = new Error("MISSING_DATABASE_HOST: DATABASE_URL must explicitly specify a hostname in authority (e.g. 'localhost').");
		err.code = "MALFORMED_DATABASE_URL";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}
	const host = parsed.hostname;

	if (!parsed.port || parsed.port.trim().length === 0) {
		const err = new Error("MISSING_DATABASE_PORT: DATABASE_URL must explicitly specify a port in authority (e.g. ':5432').");
		err.code = "MALFORMED_DATABASE_PORT";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}
	const port = parseInt(parsed.port, 10);
	if (!Number.isInteger(port) || port <= 0 || port > 65535) {
		const err = new Error(`INVALID_DATABASE_PORT: Port must be an integer between 1 and 65535, got '${parsed.port}'`);
		err.code = "INVALID_DATABASE_PORT";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	const rawPath = parsed.pathname.startsWith("/") ? parsed.pathname.slice(1) : parsed.pathname;
	if (!rawPath || rawPath.trim().length === 0) {
		const err = new Error("MISSING_DATABASE_NAME: DATABASE_URL does not specify a database name path.");
		err.code = "MALFORMED_DATABASE_URL";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	if (rawPath.includes("/") || /%2f/i.test(rawPath)) {
		const err = new Error("AMBIGUOUS_DATABASE_PATH: Database pathname must not contain slashes or encoded slashes ('%2F').");
		err.code = "AMBIGUOUS_DATABASE_PATH";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	let databaseName;
	try {
		databaseName = decodeURIComponent(rawPath.split("?")[0]);
	} catch {
		const err = new Error("MALFORMED_DATABASE_NAME: Database pathname contains malformed percent-encoding.");
		err.code = "MALFORMED_DATABASE_URL";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	if (!databaseName || databaseName.trim().length === 0) {
		const err = new Error("MISSING_DATABASE_NAME: Decoded database name is empty.");
		err.code = "MALFORMED_DATABASE_URL";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	// AUD-8G4G-04: Reject PostgreSQL system and template databases
	if (PROTECTED_SYSTEM_DATABASES.has(databaseName.toLowerCase())) {
		const err = new Error(
			`SYSTEM_DATABASE_REJECTED: Targeting PostgreSQL system database '${databaseName}' is prohibited. Baseline bootstrap must not be executed against administrative or template databases.`,
		);
		err.code = "SYSTEM_DATABASE_REJECTED";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	// Validate query parameters
	const seenParams = new Set();
	for (const [key, value] of parsed.searchParams) {
		const lowerKey = key.toLowerCase();
		if (seenParams.has(lowerKey)) {
			const err = new Error(`DUPLICATE_QUERY_PARAMETER: Duplicate query parameter '${key}' in DATABASE_URL is prohibited.`);
			err.code = "DUPLICATE_QUERY_PARAMETER";
			err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
			throw err;
		}
		seenParams.add(lowerKey);

		if (FORBIDDEN_COORDINATE_PARAMS.has(lowerKey)) {
			const err = new Error(
				`PROHIBITED_QUERY_PARAMETER: Query parameter '${key}' is prohibited in DATABASE_URL. Coordinates must be in URL authority and path.`,
			);
			err.code = "PROHIBITED_QUERY_PARAMETER";
			err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
			throw err;
		}

		if (!ALLOWED_QUERY_PARAMS.has(lowerKey)) {
			const err = new Error(
				`PROHIBITED_QUERY_PARAMETER: Query parameter '${key}' is not permitted. Only SSL and connection diagnostic parameters (${Array.from(ALLOWED_QUERY_PARAMS).join(", ")}) are allowed.`,
			);
			err.code = "PROHIBITED_QUERY_PARAMETER";
			err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
			throw err;
		}

		// AUD-8G4E-06: Reject search_path in connection options query parameter
		if (lowerKey === "options" && /search_path/i.test(value)) {
			const err = new Error(
				"PROHIBITED_SEARCH_PATH: Specifying 'search_path' in connection 'options' query parameter is prohibited.",
			);
			err.code = "PROHIBITED_SEARCH_PATH";
			err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
			throw err;
		}
	}

	// Cross-verify with PostgreSQL driver parser
	let pgConfig;
	try {
		pgConfig = parsePgConnectionString(rawUrl);
	} catch (parseErr) {
		const err = new Error(`DRIVER_PARSER_ERROR: PostgreSQL driver failed to parse connection string: ${parseErr.message}`);
		err.code = "MALFORMED_DATABASE_URL";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	if (pgConfig.database !== databaseName) {
		const err = new Error(
			`DRIVER_DESTINATION_MISMATCH: Resolved database name '${databaseName}' does not match PostgreSQL driver database '${pgConfig.database}'.`,
		);
		err.code = "DRIVER_DESTINATION_MISMATCH";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	if (pgConfig.host !== host) {
		const err = new Error(
			`DRIVER_DESTINATION_MISMATCH: Resolved host '${host}' does not match PostgreSQL driver host '${pgConfig.host}'.`,
		);
		err.code = "DRIVER_DESTINATION_MISMATCH";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	if (Number(pgConfig.port) !== port) {
		const err = new Error(
			`DRIVER_DESTINATION_MISMATCH: Resolved port '${port}' does not match PostgreSQL driver port '${pgConfig.port}'.`,
		);
		err.code = "DRIVER_DESTINATION_MISMATCH";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	const isLocal = isLocalHost(host);
	const expectedConfirmation = formatCanonicalDestination(databaseName, host, port);

	// AUD-8G4E-02: Localhost guard
	if (!isLocal) {
		if (!allowRemote) {
			const err = new Error(
				`REMOTE_TARGET_REJECTED: Target host '${host}' is not a local loopback interface. Baseline bootstrap operates locally by default. To target a remote host, you must explicitly pass --allow-remote AND --confirm-target "${expectedConfirmation}".`,
			);
			err.code = "REMOTE_TARGET_REJECTED";
			err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
			throw err;
		}

		if (confirmTarget !== expectedConfirmation) {
			const err = new Error(
				`TARGET_CONFIRMATION_MISMATCH: When targeting remote host, --confirm-target must match exact canonical destination "${expectedConfirmation}", got "${confirmTarget || ""}".`,
			);
			err.code = "TARGET_CONFIRMATION_MISMATCH";
			err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
			throw err;
		}
	}

	// Immutable connection configuration without credential disclosure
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

	return {
		databaseName,
		host,
		port,
		isLocal,
		expectedConfirmation,
		poolConfig,
	};
}

/**
 * Verifies that the connected socket points to a local loopback interface or a positively
 * identified Unix-domain socket when isLocal is true (AUD-8G4G-03, AUD-8G4I-02, AUD-8G4K-01).
 * Rejects connections exhibiting TCP characteristics without a valid loopback remote address.
 * Protects against DNS rebinding, unverified connections, and contradictory socket metadata in local-only mode.
 *
 * @param {Object} client - Connected PostgreSQL client
 * @param {boolean} isLocal - Whether target is expected to be local loopback
 */
function verifySocketLoopback(client, isLocal) {
	if (!isLocal) return;

	if (!client || typeof client !== "object") {
		const err = new Error(
			"SOCKET_SECURITY_ERROR: Invalid client instance provided for socket verification.",
		);
		err.code = "SOCKET_SECURITY_ERROR";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	const stream = client.connection?.stream;
	if (!stream || typeof stream !== "object") {
		const err = new Error(
			"SOCKET_SECURITY_ERROR: Missing connection stream metadata. Cannot verify target socket interface.",
		);
		err.code = "SOCKET_SECURITY_ERROR";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	const remoteIp = stream.remoteAddress;

	if (remoteIp !== undefined && remoteIp !== null && remoteIp !== "") {
		if (!isLocalHost(remoteIp)) {
			const err = new Error(
				`SOCKET_SECURITY_ERROR: Resolved socket remote address '${remoteIp}' is not a local loopback interface. Connection aborted to prevent remote execution.`,
			);
			err.code = "SOCKET_SECURITY_ERROR";
			err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
			throw err;
		}
		return;
	}

	// remoteAddress is missing or empty.
	// Step 1: Detect TCP characteristics on the stream (AUD-8G4K-01).
	// A genuine Unix-domain socket / IPC stream does not possess remotePort, remoteFamily, localPort, or localAddress.
	let streamAddressHasPort = false;
	try {
		if (typeof stream.address === "function") {
			const addr = stream.address();
			if (addr && typeof addr === "object" && addr.port !== undefined && addr.port !== null && addr.port !== 0) {
				streamAddressHasPort = true;
			}
		}
	} catch {
		// Ignore errors reading stream.address()
	}

	const hasTcpCharacteristics = Boolean(
		(stream.remotePort !== undefined && stream.remotePort !== null) ||
		(stream.remoteFamily !== undefined && stream.remoteFamily !== null && stream.remoteFamily !== "") ||
		(stream.localPort !== undefined && stream.localPort !== null) ||
		(stream.localAddress !== undefined && stream.localAddress !== null && stream.localAddress !== "") ||
		streamAddressHasPort
	);

	if (hasTcpCharacteristics) {
		const err = new Error(
			"SOCKET_SECURITY_ERROR: Connection stream exhibits TCP transport characteristics (such as remotePort or remoteFamily) but lacks a valid loopback remote address. Contradictory connection metadata rejected.",
		);
		err.code = "SOCKET_SECURITY_ERROR";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}

	// Step 2: Confirm Unix-domain socket configuration (AUD-8G4I-02, AUD-8G4K-01).
	// Configuration must positively indicate a domain socket (e.g. isDomainSocket or path-based host).
	const isConfirmedUnixSocket = Boolean(
		client.connectionParameters?.isDomainSocket === true ||
		client.isDomainSocket === true ||
		(typeof client.connectionParameters?.host === "string" && client.connectionParameters.host.startsWith("/")) ||
		(typeof client.host === "string" && client.host.startsWith("/"))
	);

	if (!isConfirmedUnixSocket) {
		const err = new Error(
			"SOCKET_SECURITY_ERROR: Connection stream lacks remote address and is not positively identified as a Unix-domain socket.",
		);
		err.code = "SOCKET_SECURITY_ERROR";
		err.exitCode = ExitCode.TARGET_VALIDATION_ERROR;
		throw err;
	}
}

/**
 * Inspects target database catalog emptiness (AUD-8G4E-03, AUD-8G4G-01).
 * Verifies that:
 * 1. The public schema exists.
 * 2. Zero relations (tables, views, sequences, indexes, etc.) exist in public.
 * 3. Zero functions or types (including standalone composite types) not owned by an extension exist in public.
 *
 * @param {Object} client - Connected PostgreSQL client
 * @returns {Promise<{ empty: boolean }>}
 */
async function inspectCatalogEmptiness(client) {
	// 1. Verify schema public exists
	const schemaRes = await client.query(
		"SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'public') AS exists;",
	);
	if (!schemaRes.rows[0]?.exists) {
		const err = new Error("MISSING_PUBLIC_SCHEMA: Target database does not contain a 'public' schema.");
		err.code = "MISSING_PUBLIC_SCHEMA";
		err.exitCode = ExitCode.GENERAL_ERROR;
		throw err;
	}

	// 2. Query relations in public (tables, partitions, views, matviews, sequences, foreign tables, indexes)
	const relQuery = `
		SELECT c.relname, c.relkind
		FROM pg_class c
		JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = 'public'
		  AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f', 'i', 'I');
	`;
	const relRes = await client.query(relQuery);
	if (relRes.rows.length > 0) {
		const items = relRes.rows.map((r) => `${r.relname} (${r.relkind})`).join(", ");
		const err = new Error(
			`NON_EMPTY_CATALOG: Schema 'public' contains pre-existing relations: [${items}]. Baseline bootstrap requires a clean, empty schema.`,
		);
		err.code = "NON_EMPTY_CATALOG";
		err.exitCode = ExitCode.GENERAL_ERROR;
		err.objects = relRes.rows;
		throw err;
	}

	// 3. Query user-defined functions and types in public, excluding extension-owned objects (AUD-8G4G-01)
	const objQuery = `
		SELECT p.proname AS name, 'function' AS object_type
		FROM pg_proc p
		JOIN pg_namespace n ON n.oid = p.pronamespace
		WHERE n.nspname = 'public'
		  AND NOT EXISTS (
		    SELECT 1 FROM pg_depend d
		    WHERE d.classid = 'pg_proc'::regclass
		      AND d.objid = p.oid
		      AND d.deptype = 'e'
		  )
		UNION ALL
		SELECT t.typname AS name, 'type' AS object_type
		FROM pg_type t
		JOIN pg_namespace n ON n.oid = t.typnamespace
		WHERE n.nspname = 'public'
		  AND (
		    t.typtype != 'c'
		    OR (
		      EXISTS (
		        SELECT 1 FROM pg_class c
		        WHERE c.oid = t.typrelid
		          AND c.relkind = 'c'
		      )
		    )
		  )
		  AND NOT EXISTS (
		    SELECT 1 FROM pg_depend d
		    WHERE (d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
		       OR (d.classid = 'pg_class'::regclass AND d.objid = t.typrelid AND d.deptype = 'e')
		  );
	`;
	const objRes = await client.query(objQuery);
	if (objRes.rows.length > 0) {
		const items = objRes.rows.map((r) => `${r.name} (${r.object_type})`).join(", ");
		const err = new Error(
			`NON_EMPTY_CATALOG: Schema 'public' contains pre-existing user functions/types: [${items}]. Baseline bootstrap requires a clean, empty schema.`,
		);
		err.code = "NON_EMPTY_CATALOG";
		err.exitCode = ExitCode.GENERAL_ERROR;
		err.objects = objRes.rows;
		throw err;
	}

	return { empty: true };
}

/**
 * Executes the baseline schema bootstrap in a single transaction with strict state management.
 * Addresses AUD-8G4E-01 (In-Doubt Commit Gap), AUD-8G4E-04 (Modular Layer 1 Scope),
 * AUD-8G4E-06 (search_path), and AUD-8G4G-07 (Advisory Lock Concurrency Serialization).
 *
 * @param {{
 *   client: Object,
 *   targetConfig: Object,
 *   sqlFilePath?: string,
 *   dryRun?: boolean,
 *   logger?: Object
 * }} params
 * @returns {Promise<{ success: boolean, dryRun: boolean, state: string }>}
 */
async function executeBaselineBootstrap({
	client,
	targetConfig,
	sqlFilePath = DEFAULT_SQL_PATH,
	dryRun = false,
	logger = console,
}) {
	// 1. Verify SQL file existence and readability before touching transaction
	if (!fs.existsSync(sqlFilePath)) {
		const err = new Error(`BASELINE_SQL_NOT_FOUND: Baseline schema SQL file not found at: ${sqlFilePath}`);
		err.code = "BASELINE_SQL_NOT_FOUND";
		err.exitCode = ExitCode.GENERAL_ERROR;
		throw err;
	}

	let baselineSql;
	try {
		baselineSql = fs.readFileSync(sqlFilePath, "utf8");
	} catch (readErr) {
		const err = new Error(`BASELINE_SQL_READ_ERROR: Failed to read baseline SQL file: ${readErr.message}`);
		err.code = "BASELINE_SQL_READ_ERROR";
		err.exitCode = ExitCode.GENERAL_ERROR;
		throw err;
	}

	if (!baselineSql.trim()) {
		const err = new Error("BASELINE_SQL_EMPTY: Baseline schema SQL file is empty.");
		err.code = "BASELINE_SQL_EMPTY";
		err.exitCode = ExitCode.GENERAL_ERROR;
		throw err;
	}

	// 2. Dry-run verification (no writes or locks acquired)
	if (dryRun) {
		await inspectCatalogEmptiness(client);
		logger.log(`[DRY-RUN] Target verification successful for ${targetConfig.expectedConfirmation}.`);
		logger.log(`[DRY-RUN] Schema 'public' is empty and ready. DDL artifact (${path.basename(sqlFilePath)}) verified.`);
		return {
			success: true,
			dryRun: true,
			state: TransactionState.PRE_TRANSACTION,
		};
	}

	// 3. Transaction execution with explicit state tracking (AUD-8G4E-01) & advisory lock (AUD-8G4G-07)
	let state = TransactionState.PRE_TRANSACTION;

	try {
		state = TransactionState.IN_TRANSACTION;
		await client.query("BEGIN;");

		// Concurrency safety (AUD-8G4G-07): Acquire transaction-level advisory lock before catalog re-check
		await client.query("SELECT pg_advisory_xact_lock(hashtext('baseline_bootstrap_lock'));");

		// AUD-8G4E-06: Explicit search_path binding
		await client.query("SET LOCAL search_path = public;");

		// Re-verify catalog emptiness under the advisory lock to eliminate TOCTOU race conditions
		await inspectCatalogEmptiness(client);

		// Execute baseline foundation DDL
		await client.query(baselineSql);

		state = TransactionState.AWAITING_COMMIT;
		await client.query("COMMIT;");
		state = TransactionState.COMMITTED;

		logger.log(`[SUCCESS] Baseline schema provisioned successfully (Layer 1) on ${targetConfig.expectedConfirmation}.`);
		logger.log("[NEXT STEP] Run canonical migrations (Layer 2) using: npm run migrate");

		return {
			success: true,
			dryRun: false,
			state: TransactionState.COMMITTED,
		};
	} catch (err) {
		if (state === TransactionState.AWAITING_COMMIT) {
			state = TransactionState.FAILED;
			logger.error("================================================================================");
			logger.error("CRITICAL FATAL ERROR: IN-DOUBT COMMIT (AUD-8G4E-01)");
			logger.error("An error occurred while awaiting COMMIT response from the PostgreSQL server.");
			logger.error(`Underlying Error: ${err.message}`);
			logger.error("The commit outcome is INDETERMINATE (changes may have been committed or aborted).");
			logger.error("DO NOT assume the database was rolled back or that the baseline DDL failed.");
			logger.error(`Target database (${targetConfig.expectedConfirmation}) must be manually inspected before running any further operations.`);
			logger.error("================================================================================");

			err.code = "FATAL_IN_DOUBT_COMMIT";
			err.exitCode = ExitCode.FATAL_IN_DOUBT_COMMIT;
			err.inDoubtCommit = true;
			err.transactionState = state;
			throw err;
		}

		if (state === TransactionState.IN_TRANSACTION) {
			try {
				await client.query("ROLLBACK;");
				state = TransactionState.ROLLED_BACK;
				logger.warn(`[ROLLBACK] Transaction rolled back safely after error: ${err.message}`);
			} catch (rollbackErr) {
				state = TransactionState.FAILED;
				logger.error(`[ROLLBACK_FAILED] Failed to rollback transaction after error: ${rollbackErr.message}`);
			}
		}

		err.exitCode = ExitCode.GENERAL_ERROR;
		err.transactionState = state;
		throw err;
	}
}

/**
 * CLI Entrypoint
 */
async function main() {
	let args;
	try {
		args = parseArgs({
			options: {
				"allow-remote": { type: "boolean", default: false },
				"confirm-target": { type: "string" },
				"dry-run": { type: "boolean", default: false },
				help: { type: "boolean", short: "h", default: false },
			},
			allowPositionals: false,
		});
	} catch (parseArgsErr) {
		console.error(`CLI_ARGUMENT_ERROR: ${parseArgsErr.message}`);
		process.exit(ExitCode.TARGET_VALIDATION_ERROR);
	}

	if (args.values.help) {
		console.log(`
Baseline Schema Bootstrap Runner (Layer 1 DDL Only)
ICDS West Bengal — Monthly Billing System

Usage:
  DATABASE_URL="postgresql://user:pass@host:5432/dbname" node backend/scripts/bootstrap-schema.js [options]

Options:
  --dry-run                 Verify target, catalog emptiness, and SQL file without writing changes
  --allow-remote            Permit bootstrap against a non-loopback host (requires --confirm-target)
  --confirm-target <dest>   Exact canonical destination confirmation (<dbName>@<host>:<port>)
  --help, -h                Show this help screen

Exit Codes:
  0: Success (or dry-run verified)
  1: General error / non-empty catalog / rolled-back transaction failure
  2: Target validation error / missing credentials / rejected remote target
  3: FATAL_IN_DOUBT_COMMIT: Indeterminate commit outcome (manual inspection required)
`);
		process.exit(ExitCode.SUCCESS);
	}

	let targetConfig;
	try {
		targetConfig = resolveDatabaseTarget(process.env.DATABASE_URL, {
			allowRemote: args.values["allow-remote"],
			confirmTarget: args.values["confirm-target"],
		});
	} catch (targetErr) {
		console.error(`TARGET_ERROR: ${targetErr.message}`);
		process.exit(targetErr.exitCode || ExitCode.TARGET_VALIDATION_ERROR);
	}

	const client = new Client(targetConfig.poolConfig);

	try {
		await client.connect();
		// AUD-8G4G-03: Post-handshake socket IP verification
		verifySocketLoopback(client, targetConfig.isLocal);
	} catch (connErr) {
		console.error(`CONNECTION_ERROR: Failed to connect to database ${targetConfig.expectedConfirmation}: ${connErr.message}`);
		await client.end().catch(() => {});
		process.exit(connErr.exitCode || ExitCode.GENERAL_ERROR);
	}

	let exitCode = ExitCode.SUCCESS;
	try {
		await executeBaselineBootstrap({
			client,
			targetConfig,
			sqlFilePath: DEFAULT_SQL_PATH,
			dryRun: args.values["dry-run"],
			logger: console,
		});
	} catch (bootstrapErr) {
		exitCode = bootstrapErr.exitCode || ExitCode.GENERAL_ERROR;
	} finally {
		try {
			// AUD-8G4G-05: Ensure client.end() executes before process termination
			await client.end();
		} catch {
			// Ignore client termination errors during exit to preserve original error
		}
	}

	process.exit(exitCode);
}

if (require.main === module) {
	main().catch((fatalErr) => {
		console.error(`FATAL_UNHANDLED_ERROR: ${fatalErr.message}`);
		process.exit(ExitCode.GENERAL_ERROR);
	});
}

module.exports = {
	CLI_NAME,
	OPERATION_NAME,
	DEFAULT_SQL_PATH,
	PROTECTED_SYSTEM_DATABASES,
	TransactionState,
	ExitCode,
	isLocalHost,
	formatCanonicalHost,
	formatCanonicalDestination,
	resolveDatabaseTarget,
	verifySocketLoopback,
	inspectCatalogEmptiness,
	executeBaselineBootstrap,
};
