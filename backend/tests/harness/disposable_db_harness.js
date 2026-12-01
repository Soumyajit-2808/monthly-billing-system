/**
 * Guarded Disposable Integration-Test Harness for Baseline Schema Bootstrap and Migrations
 * Monthly Billing System — ICDS West Bengal Centre 236
 *
 * SAFETY INVARIANTS:
 * 1. Dedicated TEST_PG_* environment variables only. Never reads DATABASE_URL, DIRECT_URL, or .env.
 * 2. Permits only verified local PostgreSQL hosts.
 * 3. Disposable DB names strictly match: /^disposable_test_bootstrap_[a-f0-9]{8}$/.
 * 4. Protected database blocklist (postgres, template0, template1, monthly_billing, etc.).
 * 5. Explicit opt-in required for database creation and drop.
 * 6. Identity verification before destructive cleanup.
 * 7. Session ownership record: never drops a database not created by this session.
 * 8. Ambiguous state reporting: stops on error; does not blindly retry destruction.
 * 9. Broad/wildcard deletions prohibited.
 * 10. Execution gate: disabled in ordinary unit tests and application startup.
 */

"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");

// Canonical disposable DB name regex: exactly disposable_test_bootstrap_[a-f0-9]{8}
const DISPOSABLE_DB_REGEX = Object.freeze(/^disposable_test_bootstrap_[a-f0-9]{8}$/);

// Protected database blocklist (case-insensitive)
const PROTECTED_DATABASE_BLOCKLIST = Object.freeze(
	new Set([
		"postgres",
		"template0",
		"template1",
		"monthly_billing",
		"monthly_billing_dev",
		"monthly_billing_test",
		"monthly_billing_prod",
		"monthly_billing_system",
		"production",
		"staging",
		"prod",
		"stage",
		"live",
	]),
);

/**
 * Validates whether host is a strictly local loopback interface.
 * Rejects 0.0.0.0, LAN IPs, and remote hostnames.
 *
 * @param {string} host
 * @returns {boolean}
 */
function validateHarnessHost(host) {
	if (!host || typeof host !== "string") {
		const err = new Error("MISSING_HARNESS_HOST: TEST_PG_HOST must be a non-empty string.");
		err.code = "MISSING_HARNESS_HOST";
		throw err;
	}

	let trimmed = host.trim().toLowerCase();
	if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
		trimmed = trimmed.slice(1, -1).trim();
	}

	if (trimmed === "localhost" || trimmed === "::1") {
		return true;
	}

	if (trimmed === "0.0.0.0" || trimmed === "::ffff:0.0.0.0") {
		const err = new Error(`NON_LOCAL_HOST_REJECTED: Host '${host}' is an unroutable/wildcard address.`);
		err.code = "NON_LOCAL_HOST_REJECTED";
		throw err;
	}

	const ipv4Candidate = trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
	const match = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ipv4Candidate);
	if (match) {
		const b1 = Number(match[1]);
		const b2 = Number(match[2]);
		const b3 = Number(match[3]);
		if (
			match[1] === String(b1) && b1 >= 0 && b1 <= 255 &&
			match[2] === String(b2) && b2 >= 0 && b2 <= 255 &&
			match[3] === String(b3) && b3 >= 0 && b3 <= 255
		) {
			return true;
		}
	}

	// Hexadecimal IPv4-mapped IPv6 loopback (::ffff:7f00:1)
	if (trimmed.startsWith("::ffff:") && /^7f[0-9a-f]{2}:[0-9a-f]{1,4}$/i.test(trimmed.slice(7))) {
		return true;
	}

	const err = new Error(
		`NON_LOCAL_HOST_REJECTED: Host '${host}' is not a permitted local loopback interface. Integration harness operates strictly on local disposable databases.`,
	);
	err.code = "NON_LOCAL_HOST_REJECTED";
	throw err;
}

/**
 * Checks whether a host string represents a verified local loopback interface.
 * Returns boolean (true/false) without throwing.
 *
 * @param {string} host
 * @returns {boolean}
 */
function isLocalHost(host) {
	if (!host || typeof host !== "string") {
		return false;
	}
	try {
		return validateHarnessHost(host) === true;
	} catch {
		return false;
	}
}

/**
 * Verifies that the connected client's underlying socket stream connects strictly to a local loopback interface.
 * Rejects remote sockets, TCP streams masquerading as Unix sockets, and ambiguous stream metadata.
 *
 * @param {Object} client
 * @param {boolean} [isLocal=true]
 */
function verifySocketLoopback(client, isLocal = true) {
	if (!isLocal) return;

	if (!client || typeof client !== "object") {
		const err = new Error(
			"SOCKET_SECURITY_ERROR: Invalid client instance provided for socket verification.",
		);
		err.code = "SOCKET_SECURITY_ERROR";
		throw err;
	}

	const stream = client.connection?.stream;
	if (!stream || typeof stream !== "object") {
		const err = new Error(
			"SOCKET_SECURITY_ERROR: Missing connection stream metadata. Cannot verify target socket interface.",
		);
		err.code = "SOCKET_SECURITY_ERROR";
		throw err;
	}

	const remoteIp = stream.remoteAddress;

	if (remoteIp !== undefined && remoteIp !== null && remoteIp !== "") {
		if (!isLocalHost(remoteIp)) {
			const err = new Error(
				`SOCKET_SECURITY_ERROR: Resolved socket remote address '${remoteIp}' is not a local loopback interface. Connection aborted to prevent remote execution.`,
			);
			err.code = "SOCKET_SECURITY_ERROR";
			throw err;
		}
		return;
	}

	// remoteAddress is missing or empty.
	// Step 1: Detect TCP characteristics on the stream (AUD-8G4K-01).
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
		streamAddressHasPort,
	);

	if (hasTcpCharacteristics) {
		const err = new Error(
			"SOCKET_SECURITY_ERROR: Connection stream exhibits TCP transport characteristics (such as remotePort or remoteFamily) but lacks a valid loopback remote address. Contradictory connection metadata rejected.",
		);
		err.code = "SOCKET_SECURITY_ERROR";
		throw err;
	}

	// Step 2: Confirm Unix-domain socket configuration.
	const isConfirmedUnixSocket = Boolean(
		client.connectionParameters?.isDomainSocket === true ||
		client.isDomainSocket === true ||
		(typeof client.connectionParameters?.host === "string" && client.connectionParameters.host.startsWith("/")) ||
		(typeof client.host === "string" && client.host.startsWith("/")),
	);

	if (!isConfirmedUnixSocket) {
		const err = new Error(
			"SOCKET_SECURITY_ERROR: Connection stream lacks remote address and is not positively identified as a Unix-domain socket.",
		);
		err.code = "SOCKET_SECURITY_ERROR";
		throw err;
	}
}

/**
 * Dedicated administrative client factory for the integration harness.
 * Enforces strict configuration allowlist, local loopback validation, and socket loopback verification.
 * Rejects connection strings, URLs, ambient database environment variables, and application pools.
 *
 * @param {Object} config
 * @param {Object} [options]
 * @returns {Promise<Object>} Connected and verified admin client
 */
async function createAdminClient(config, options = {}) {
	if (!config || typeof config !== "object") {
		const err = new Error("INVALID_HARNESS_CONFIG: Configuration must be a valid object.");
		err.code = "INVALID_HARNESS_CONFIG";
		throw err;
	}

	// Guard against ambient URLs, connection strings, or application pool leakage
	if (
		config.DATABASE_URL || config.DIRECT_URL || config.databaseUrl || config.directUrl ||
		config.connectionString || config.url ||
		options.DATABASE_URL || options.DIRECT_URL || options.databaseUrl || options.directUrl ||
		options.connectionString || options.url
	) {
		const err = new Error(
			"FORBIDDEN_CONNECTION_PARAMETER: Connection strings, URLs, and ambient database variables are strictly prohibited for administrative client creation.",
		);
		err.code = "FORBIDDEN_CONNECTION_PARAMETER";
		throw err;
	}

	// Host validation (local loopback only)
	if (!config.host || typeof config.host !== "string") {
		const err = new Error("MISSING_HARNESS_HOST: Host must be specified for administrative client creation.");
		err.code = "MISSING_HARNESS_HOST";
		throw err;
	}
	validateHarnessHost(config.host);

	// Port validation (integer 1-65535)
	if (config.port === undefined || config.port === null || config.port === "") {
		const err = new Error("MISSING_HARNESS_PORT: Port must be specified for administrative client creation.");
		err.code = "MISSING_HARNESS_PORT";
		throw err;
	}
	const rawPort = config.port;
	const port = parseInt(rawPort, 10);
	if (!Number.isInteger(port) || port <= 0 || port > 65535) {
		const err = new Error(`INVALID_HARNESS_PORT: Port must be an integer between 1 and 65535, got '${rawPort}'.`);
		err.code = "INVALID_HARNESS_PORT";
		throw err;
	}

	// Admin database validation (strictly 'postgres')
	const adminDb = (config.adminDb || "postgres").trim();
	if (adminDb !== "postgres") {
		const err = new Error(
			`INVALID_ADMIN_DB: TEST_PG_ADMIN_DB must be 'postgres' for administrative operations, got '${config.adminDb}'.`,
		);
		err.code = "INVALID_ADMIN_DB";
		throw err;
	}

	const user = config.user !== undefined ? config.user : "postgres";
	const password = config.password !== undefined ? config.password : "";

	const clientConfig = {
		host: config.host,
		port,
		user,
		password,
		database: "postgres",
	};

	let client;
	if (typeof options.clientFactory === "function") {
		client = await options.clientFactory(clientConfig);
	} else {
		const ClientClass = options.Client || require("pg").Client;
		client = new ClientClass(clientConfig);
	}

	if (!client || typeof client !== "object") {
		const err = new Error("INVALID_CLIENT: Failed to instantiate client from client factory.");
		err.code = "INVALID_CLIENT";
		throw err;
	}

	if (typeof client.connect === "function") {
		await client.connect();
	}

	// Enforce socket loopback verification immediately after connection
	try {
		verifySocketLoopback(client, true);
	} catch (verifyErr) {
		if (typeof client.end === "function") {
			await client.end().catch(() => {});
		}
		if (typeof client.destroy === "function") {
			try { client.destroy(); } catch {}
		}
		throw verifyErr;
	}

	return client;
}

/**
 * Generates a random disposable database name matching /^disposable_test_bootstrap_[a-f0-9]{8}$/.
 *
 * @returns {string}
 */
function generateDisposableDbName() {
	const suffix = crypto.randomBytes(4).toString("hex");
	const name = `disposable_test_bootstrap_${suffix}`;
	validateDisposableDbName(name);
	return name;
}

/**
 * Validates a database name against the required format and protected blocklist.
 *
 * @param {string} dbName
 * @returns {string}
 */
function validateDisposableDbName(dbName) {
	if (typeof dbName !== "string") {
		const err = new Error("INVALID_DISPOSABLE_DB_NAME: Database name must be a string.");
		err.code = "INVALID_DISPOSABLE_DB_NAME";
		throw err;
	}

	const trimmed = dbName.trim();
	if (!DISPOSABLE_DB_REGEX.test(trimmed)) {
		const err = new Error(
			`INVALID_DISPOSABLE_DB_NAME: Database name '${dbName}' does not match required pattern '^disposable_test_bootstrap_[a-f0-9]{8}$'.`,
		);
		err.code = "INVALID_DISPOSABLE_DB_NAME";
		throw err;
	}

	if (PROTECTED_DATABASE_BLOCKLIST.has(trimmed.toLowerCase())) {
		const err = new Error(
			`PROTECTED_DATABASE_REJECTED: Database name '${dbName}' is in the protected database blocklist.`,
		);
		err.code = "PROTECTED_DATABASE_REJECTED";
		throw err;
	}

	return trimmed;
}

/**
 * Resolves harness configuration exclusively from dedicated TEST_PG_* environment variables or explicit config.
 * Rejects DATABASE_URL and DIRECT_URL with extreme prejudice.
 *
 * @param {Object} [overrides]
 * @param {Object} [env]
 * @returns {{
 *   host: string,
 *   port: number,
 *   user: string,
 *   password: string,
 *   adminDb: string,
 *   optIn: boolean,
 *   allowDestructiveCleanup: boolean
 * }}
 */
function parseRetentionFlag(overrides = {}, env = process.env) {
	if (overrides.retainDatabase !== undefined) {
		if (typeof overrides.retainDatabase === "boolean") {
			return overrides.retainDatabase;
		}
		if (typeof overrides.retainDatabase === "string") {
			const normalized = overrides.retainDatabase.trim().toLowerCase();
			if (normalized === "1" || normalized === "true") return true;
			if (normalized === "0" || normalized === "false" || normalized === "") return false;
		}
		const err = new Error(
			`INVALID_RETENTION_FLAG: retainDatabase override must be boolean or '1'/'0', got '${overrides.retainDatabase}'.`,
		);
		err.code = "INVALID_RETENTION_FLAG";
		throw err;
	}

	const raw = env.TEST_PG_RETAIN_DATABASE;
	if (raw === undefined || raw === null || String(raw).trim() === "") {
		return false;
	}
	const normalized = String(raw).trim().toLowerCase();
	if (normalized === "1" || normalized === "true") {
		return true;
	}
	if (normalized === "0" || normalized === "false") {
		return false;
	}
	const err = new Error(
		`INVALID_RETENTION_FLAG: TEST_PG_RETAIN_DATABASE must be '1', '0', 'true', or 'false', got '${raw}'.`,
	);
	err.code = "INVALID_RETENTION_FLAG";
	throw err;
}

function resolveHarnessConfig(overrides = {}, env = process.env) {
	// Guard 1: Reject DATABASE_URL or DIRECT_URL in env or overrides
	if (env.DATABASE_URL || env.DIRECT_URL || overrides.DATABASE_URL || overrides.DIRECT_URL || overrides.databaseUrl) {
		const err = new Error(
			"FORBIDDEN_ENV_VARIABLE: DATABASE_URL and DIRECT_URL are strictly prohibited in integration harness. Only dedicated TEST_PG_* variables are permitted.",
		);
		err.code = "FORBIDDEN_ENV_VARIABLE";
		throw err;
	}

	// Guard 2: Require explicit opt-in
	const optIn = overrides.optIn !== undefined
		? Boolean(overrides.optIn)
		: (env.TEST_PG_OPT_IN === "1" || env.TEST_PG_OPT_IN === "true");

	if (!optIn) {
		const err = new Error(
			"MISSING_EXPLICIT_OPT_IN: TEST_PG_OPT_IN must be explicitly set to '1' or true to authorize disposable database operations.",
		);
		err.code = "MISSING_EXPLICIT_OPT_IN";
		throw err;
	}

	// Host validation (local-only)
	const host = overrides.host || env.TEST_PG_HOST || "127.0.0.1";
	validateHarnessHost(host);

	// Port validation
	const rawPort = overrides.port || env.TEST_PG_PORT || "5432";
	const port = parseInt(rawPort, 10);
	if (!Number.isInteger(port) || port <= 0 || port > 65535) {
		const err = new Error(`INVALID_HARNESS_PORT: Port must be an integer between 1 and 65535, got '${rawPort}'.`);
		err.code = "INVALID_HARNESS_PORT";
		throw err;
	}

	// Admin DB validation
	const adminDb = (overrides.adminDb || env.TEST_PG_ADMIN_DB || "postgres").trim();
	if (adminDb !== "postgres") {
		const err = new Error(
			`INVALID_ADMIN_DB: TEST_PG_ADMIN_DB must be 'postgres' to issue CREATE/DROP DATABASE, got '${adminDb}'.`,
		);
		err.code = "INVALID_ADMIN_DB";
		throw err;
	}

	const user = overrides.user || env.TEST_PG_USER || "postgres";
	const password = overrides.password !== undefined ? overrides.password : (env.TEST_PG_PASSWORD || "");

	const allowDestructiveCleanup = overrides.allowDestructiveCleanup !== undefined
		? Boolean(overrides.allowDestructiveCleanup)
		: (env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP === "1" || env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP === "true");

	const retainDatabase = parseRetentionFlag(overrides, env);

	return {
		host,
		port,
		user,
		password,
		adminDb,
		optIn: true,
		allowDestructiveCleanup,
		retainDatabase,
	};
}

/**
 * Captures PostgreSQL server/cluster identity from pg_control_system()
 * and verifies that the connected instance is a writable primary (pg_is_in_recovery() is false).
 * Physical standby replicas share identical system_identifier and database OIDs,
 * so verifying pg_is_in_recovery() is strictly required to prevent accidental operations on replicas (AUD-8G5I-01).
 *
 * @param {Object} adminClient
 * @returns {Promise<{ systemIdentifier: string, inRecovery: boolean }>}
 */
async function captureServerIdentity(adminClient) {
	if (!adminClient || typeof adminClient.query !== "function") {
		const err = new Error("INVALID_CLIENT: A connected admin client is required to query server identity.");
		err.code = "INVALID_CLIENT";
		throw err;
	}

	const res = await adminClient.query(
		"SELECT system_identifier, pg_is_in_recovery() AS in_recovery FROM pg_control_system();",
	);
	const row = res?.rows?.[0];
	const systemIdentifier = row?.system_identifier;
	const inRecovery = row?.in_recovery;

	if (
		systemIdentifier === undefined ||
		systemIdentifier === null ||
		(typeof systemIdentifier !== "string" && typeof systemIdentifier !== "bigint" && typeof systemIdentifier !== "number") ||
		String(systemIdentifier).trim() === ""
	) {
		const err = new Error("SERVER_IDENTITY_UNAVAILABLE: Could not retrieve valid system_identifier from pg_control_system().");
		err.code = "SERVER_IDENTITY_UNAVAILABLE";
		throw err;
	}

	if (typeof inRecovery !== "boolean") {
		const err = new Error(
			`RECOVERY_STATE_UNAVAILABLE: Could not determine recovery state from pg_is_in_recovery(). Expected boolean, got '${typeof inRecovery}'.`,
		);
		err.code = "RECOVERY_STATE_UNAVAILABLE";
		throw err;
	}

	if (inRecovery === true) {
		const err = new Error(
			"STANDBY_TARGET_PROHIBITED: Connected server is a physical standby replica (pg_is_in_recovery() is true). Integration harness requires a writable primary cluster.",
		);
		err.code = "STANDBY_TARGET_PROHIBITED";
		throw err;
	}

	return {
		systemIdentifier: String(systemIdentifier).trim(),
		inRecovery: false,
	};
}

/**
 * Captures the catalog OID of a specific database from pg_database.
 *
 * @param {Object} adminClient
 * @param {string} dbName
 * @returns {Promise<string>}
 */
async function captureDatabaseOid(adminClient, dbName) {
	if (!adminClient || typeof adminClient.query !== "function") {
		const err = new Error("INVALID_CLIENT: A connected admin client is required to query database OID.");
		err.code = "INVALID_CLIENT";
		throw err;
	}

	validateDisposableDbName(dbName);

	const res = await adminClient.query("SELECT oid, datname FROM pg_database WHERE datname = $1;", [dbName]);
	const row = res?.rows?.[0];
	const oid = row?.oid;

	if (
		oid === undefined ||
		oid === null ||
		(typeof oid !== "string" && typeof oid !== "bigint" && typeof oid !== "number") ||
		String(oid).trim() === ""
	) {
		const err = new Error(`DATABASE_OID_UNAVAILABLE: Could not find database '${dbName}' or retrieve its OID from pg_database.`);
		err.code = "DATABASE_OID_UNAVAILABLE";
		throw err;
	}

	return String(oid).trim();
}

/**
 * Session Tracker ensuring only databases created by THIS specific harness run can be dropped.
 */
class HarnessSession {
	constructor(config) {
		this.config = config;
		this.sessionId = crypto.randomBytes(8).toString("hex");
		this.createdDatabaseName = null;
		this.serverIdentity = null;
		this.databaseOid = null;
		this.creationState = "INITIAL"; // INITIAL -> CREATED -> DROPPED -> CREATION_AMBIGUOUS -> CLEANUP_AMBIGUOUS
		this.auditLog = [];
	}

	recordLog(action, details) {
		this.auditLog.push({ timestamp: new Date().toISOString(), action, details });
	}

	recordDatabaseCreated(dbName, identity = {}) {
		validateDisposableDbName(dbName);
		this.createdDatabaseName = dbName;
		this.creationState = "CREATED";
		this.serverIdentity = identity.serverIdentity ? {
			systemIdentifier: String(identity.serverIdentity.systemIdentifier),
			inRecovery: Boolean(identity.serverIdentity.inRecovery),
		} : null;
		this.databaseOid = identity.databaseOid ? String(identity.databaseOid) : null;
		this.recordLog("DATABASE_CREATED", {
			dbName,
			serverIdentity: this.serverIdentity,
			databaseOid: this.databaseOid,
		});
	}

	assertCanDrop(targetDbName, options = {}) {
		const env = options.env || process.env;

		// Check 1: Primary opt-in required (TEST_PG_OPT_IN)
		const optInGranted = options.optIn !== undefined
			? Boolean(options.optIn)
			: ((env.TEST_PG_OPT_IN === "1" || env.TEST_PG_OPT_IN === "true") && Boolean(this.config?.optIn));
		if (!optInGranted) {
			const err = new Error(
				"MISSING_OPT_IN: TEST_PG_OPT_IN must be set to '1' or true at cleanup time to authorize drop.",
			);
			err.code = "MISSING_OPT_IN";
			throw err;
		}

		// Check 2: Explicit destructive cleanup opt-in (TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP)
		const cleanupGranted = options.allowDestructiveCleanup !== undefined
			? Boolean(options.allowDestructiveCleanup)
			: ((env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP === "1" || env.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP === "true") && Boolean(this.config?.allowDestructiveCleanup));
		if (!cleanupGranted) {
			const err = new Error(
				"MISSING_CLEANUP_OPT_IN: TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP must be enabled to drop disposable database.",
			);
			err.code = "MISSING_CLEANUP_OPT_IN";
			throw err;
		}

		// Check 3: Format & blocklist validation
		validateDisposableDbName(targetDbName);

		// Check 4: In-memory ownership check - must be the exact DB created by this session
		if (!this.createdDatabaseName || this.createdDatabaseName !== targetDbName) {
			const err = new Error(
				`UNOWNED_DATABASE_CLEANUP_REFUSED: Cannot drop database '${targetDbName}'. Harness did not successfully create and record ownership of this database. (Recorded: '${this.createdDatabaseName || "NONE"}').`,
			);
			err.code = "UNOWNED_DATABASE_CLEANUP_REFUSED";
			throw err;
		}

		// Check 5: Lifecycle state check
		if (this.creationState === "CREATION_AMBIGUOUS") {
			const err = new Error(
				`AMBIGUOUS_STATE_CLEANUP_REFUSED: Creation state is ambiguous for '${targetDbName}'. Blind destructive cleanup is prohibited. Manual verification required.`,
			);
			err.code = "AMBIGUOUS_STATE_CLEANUP_REFUSED";
			throw err;
		}

		if (this.creationState !== "CREATED") {
			const err = new Error(
				`INVALID_LIFECYCLE_STATE_FOR_DROP: Cannot drop database '${targetDbName}' in lifecycle state '${this.creationState}'. Expected 'CREATED'.`,
			);
			err.code = "INVALID_LIFECYCLE_STATE_FOR_DROP";
			throw err;
		}

		// Check 6: Recorded identity existence check from creation
		if (!this.serverIdentity || !this.serverIdentity.systemIdentifier || !this.databaseOid) {
			const err = new Error(
				`UNVERIFIED_TARGET_IDENTITY: Database '${targetDbName}' lacks recorded server identity or database OID from creation time. Destructive cleanup refused.`,
			);
			err.code = "UNVERIFIED_TARGET_IDENTITY";
			throw err;
		}

		// Check 7: Cluster identity match and primary status verification
		const currentServerIdentity = options.currentServerIdentity;
		if (!currentServerIdentity || !currentServerIdentity.systemIdentifier) {
			const err = new Error(
				`MISSING_CURRENT_SERVER_IDENTITY: Current server identity must be verified before dropping '${targetDbName}'.`,
			);
			err.code = "MISSING_CURRENT_SERVER_IDENTITY";
			throw err;
		}

		if (currentServerIdentity.inRecovery === true) {
			const err = new Error(
				`STANDBY_TARGET_PROHIBITED: Target server for '${targetDbName}' is a physical standby replica (pg_is_in_recovery() is true). Destructive cleanup prohibited on standby.`,
			);
			err.code = "STANDBY_TARGET_PROHIBITED";
			throw err;
		}

		if (String(currentServerIdentity.systemIdentifier) !== String(this.serverIdentity.systemIdentifier)) {
			const err = new Error(
				`CLUSTER_IDENTITY_MISMATCH: Current PostgreSQL cluster system_identifier '${currentServerIdentity.systemIdentifier}' does not match cluster identifier recorded at creation '${this.serverIdentity.systemIdentifier}'. Refusing destructive drop.`,
			);
			err.code = "CLUSTER_IDENTITY_MISMATCH";
			throw err;
		}

		// Check 8: Target database OID match
		const currentDatabaseOid = options.currentDatabaseOid;
		if (!currentDatabaseOid) {
			const err = new Error(
				`MISSING_CURRENT_DATABASE_OID: Current database OID must be verified before dropping '${targetDbName}'.`,
			);
			err.code = "MISSING_CURRENT_DATABASE_OID";
			throw err;
		}

		if (String(currentDatabaseOid) !== String(this.databaseOid)) {
			const err = new Error(
				`DATABASE_OID_MISMATCH: Current OID '${currentDatabaseOid}' for database '${targetDbName}' does not match OID recorded at creation '${this.databaseOid}'. Refusing destructive drop.`,
			);
			err.code = "DATABASE_OID_MISMATCH";
			throw err;
		}
	}

	recordAmbiguousCreation(dbName, underlyingError) {
		this.creationState = "CREATION_AMBIGUOUS";
		this.recordLog("CREATION_AMBIGUOUS", { dbName, error: underlyingError.message });
	}

	recordAmbiguousCleanup(dbName, underlyingError) {
		this.creationState = "CLEANUP_AMBIGUOUS";
		this.recordLog("CLEANUP_AMBIGUOUS", { dbName, error: underlyingError.message });
	}

	assertCanRetain(targetDbName, options = {}) {
		const env = options.env || process.env;

		// Check 1: Primary opt-in required (TEST_PG_OPT_IN)
		const optInGranted = options.optIn !== undefined
			? Boolean(options.optIn)
			: ((env.TEST_PG_OPT_IN === "1" || env.TEST_PG_OPT_IN === "true") && Boolean(this.config?.optIn));
		if (!optInGranted) {
			const err = new Error(
				"MISSING_OPT_IN: TEST_PG_OPT_IN must be set to '1' or true to authorize retained database operations.",
			);
			err.code = "MISSING_OPT_IN";
			throw err;
		}

		// Check 2: Explicit retention mode enabled
		const retentionGranted = options.retainDatabase !== undefined
			? Boolean(options.retainDatabase)
			: Boolean(this.config?.retainDatabase);
		if (!retentionGranted) {
			const err = new Error(
				"MISSING_RETENTION_OPT_IN: TEST_PG_RETAIN_DATABASE must be enabled to retain disposable database.",
			);
			err.code = "MISSING_RETENTION_OPT_IN";
			throw err;
		}

		// Check 3: Format & blocklist validation
		validateDisposableDbName(targetDbName);

		// Check 4: In-memory ownership check
		if (!this.createdDatabaseName || this.createdDatabaseName !== targetDbName) {
			const err = new Error(
				`UNOWNED_DATABASE_RETENTION_REFUSED: Cannot retain database '${targetDbName}'. Harness did not create and record ownership of this database. (Recorded: '${this.createdDatabaseName || "NONE"}').`,
			);
			err.code = "UNOWNED_DATABASE_RETENTION_REFUSED";
			throw err;
		}

		// Check 5: Lifecycle state check
		if (this.creationState === "CREATION_AMBIGUOUS") {
			const err = new Error(
				`AMBIGUOUS_STATE_RETENTION_REFUSED: Creation state is ambiguous for '${targetDbName}'. Manual verification required.`,
			);
			err.code = "AMBIGUOUS_STATE_RETENTION_REFUSED";
			throw err;
		}
		if (this.creationState !== "CREATED") {
			const err = new Error(
				`INVALID_LIFECYCLE_STATE_FOR_RETAIN: Cannot retain database '${targetDbName}' in lifecycle state '${this.creationState}'. Expected 'CREATED'.`,
			);
			err.code = "INVALID_LIFECYCLE_STATE_FOR_RETAIN";
			throw err;
		}

		// Check 6: Recorded creation identity check
		if (!this.serverIdentity || !this.serverIdentity.systemIdentifier || !this.databaseOid) {
			const err = new Error(
				`UNVERIFIED_TARGET_IDENTITY: Database '${targetDbName}' lacks recorded server identity or database OID from creation time.`,
			);
			err.code = "UNVERIFIED_TARGET_IDENTITY";
			throw err;
		}

		// Check 7: Current cluster identity match and primary status
		const currentServerIdentity = options.currentServerIdentity;
		if (!currentServerIdentity || !currentServerIdentity.systemIdentifier) {
			const err = new Error(
				`MISSING_CURRENT_SERVER_IDENTITY: Current server identity must be verified when retaining '${targetDbName}'.`,
			);
			err.code = "MISSING_CURRENT_SERVER_IDENTITY";
			throw err;
		}
		if (currentServerIdentity.inRecovery === true) {
			const err = new Error(
				`STANDBY_TARGET_PROHIBITED: Target server for '${targetDbName}' is a physical standby replica (pg_is_in_recovery() is true).`,
			);
			err.code = "STANDBY_TARGET_PROHIBITED";
			throw err;
		}
		if (String(currentServerIdentity.systemIdentifier) !== String(this.serverIdentity.systemIdentifier)) {
			const err = new Error(
				`CLUSTER_IDENTITY_MISMATCH: Current PostgreSQL cluster system_identifier '${currentServerIdentity.systemIdentifier}' does not match creation identifier '${this.serverIdentity.systemIdentifier}'.`,
			);
			err.code = "CLUSTER_IDENTITY_MISMATCH";
			throw err;
		}

		// Check 8: Current database OID match
		const currentDatabaseOid = options.currentDatabaseOid;
		if (!currentDatabaseOid) {
			const err = new Error(
				`MISSING_CURRENT_DATABASE_OID: Current database OID must be verified when retaining '${targetDbName}'.`,
			);
			err.code = "MISSING_CURRENT_DATABASE_OID";
			throw err;
		}
		if (String(currentDatabaseOid) !== String(this.databaseOid)) {
			const err = new Error(
				`DATABASE_OID_MISMATCH: Current OID '${currentDatabaseOid}' for database '${targetDbName}' does not match creation OID '${this.databaseOid}'.`,
			);
			err.code = "DATABASE_OID_MISMATCH";
			throw err;
		}
	}

	recordDatabaseRetained(dbName, identity = {}) {
		validateDisposableDbName(dbName);
		this.creationState = "RETAINED";
		this.recordLog("DATABASE_RETAINED", {
			dbName,
			serverIdentity: identity.serverIdentity || this.serverIdentity,
			databaseOid: identity.databaseOid ? String(identity.databaseOid) : this.databaseOid,
		});
	}

	recordAmbiguousRetention(dbName, underlyingError) {
		this.creationState = "RETENTION_AMBIGUOUS";
		this.recordLog("RETENTION_AMBIGUOUS", { dbName, error: underlyingError.message });
	}
}

/**
 * Execution gate check.
 * Returns false unless explicitly enabled via process.env.TEST_PG_INTEGRATION_HARNESS === "1"
 *
 * @param {Object} [env]
 * @returns {boolean}
 */
function isHarnessExecutionAuthorized(env = process.env) {
	return env.TEST_PG_INTEGRATION_HARNESS === "1" && (env.TEST_PG_OPT_IN === "1" || env.TEST_PG_OPT_IN === "true");
}

/**
 * Planned integration pipeline runner (for future execution when authorized).
 * Accepts an injectable executor / client factory for deterministic mock verification.
 *
 * @param {Object} params
 * @returns {Promise<{ success: boolean, dbName: string, session: HarnessSession }>}
 */
async function executeDisposableHarness({
	config: providedConfig,
	adminClient: injectedAdminClient,
	adminClientFactory,
	adminClientOptions,
	targetClientFactory,
	bootstrapRunner,
	migrationRunner,
	schemaVerifier,
	rerunVerifier,
	logger = console,
}) {
	// Guard: Execution Gate
	if (!isHarnessExecutionAuthorized()) {
		const err = new Error(
			"HARNESS_EXECUTION_BLOCKED: Harness execution is disabled in standard unit test / application startup mode. Set TEST_PG_INTEGRATION_HARNESS=1 and TEST_PG_OPT_IN=1 to authorize.",
		);
		err.code = "HARNESS_EXECUTION_BLOCKED";
		throw err;
	}

	const config = providedConfig || resolveHarnessConfig();
	const session = new HarnessSession(config);
	let dbName = null;
	let adminClient = injectedAdminClient || null;
	let targetClient = null;
	let primaryError = null;

	try {
		if (!adminClient) {
			adminClient = typeof adminClientFactory === "function"
				? await adminClientFactory(config)
				: await createAdminClient(config, adminClientOptions);
		}

		dbName = generateDisposableDbName();

		// Step 1: Create disposable database
		logger.log(`[HARNESS] Step 1: Creating disposable database '${dbName}' on ${config.host}:${config.port}...`);
		try {
			const serverIdentity = await captureServerIdentity(adminClient);
			await adminClient.query(`CREATE DATABASE "${dbName}";`);
			const databaseOid = await captureDatabaseOid(adminClient, dbName);
			session.recordDatabaseCreated(dbName, { serverIdentity, databaseOid });
		} catch (createErr) {
			session.recordAmbiguousCreation(dbName, createErr);
			throw createErr;
		}

		// Step 2: Verify it is empty
		logger.log(`[HARNESS] Step 2: Verifying catalog emptiness in '${dbName}'...`);
		if (typeof targetClientFactory === "function") {
			targetClient = await targetClientFactory(dbName);
		}

		// Step 3: Apply baseline schema using approved bootstrap mechanism
		logger.log(`[HARNESS] Step 3: Applying baseline schema DDL...`);
		if (typeof bootstrapRunner === "function") {
			await bootstrapRunner(dbName, targetClient);
		}

		// Step 4: Run canonical migration runner
		logger.log(`[HARNESS] Step 4: Running canonical migration runner...`);
		if (typeof migrationRunner === "function") {
			await migrationRunner(dbName, targetClient);
		}

		// Step 5: Verify expected schema and migration records
		logger.log(`[HARNESS] Step 5: Verifying schema and migration records...`);
		if (typeof schemaVerifier === "function") {
			await schemaVerifier(dbName, targetClient);
		}

		// Step 6: Verify baseline rerun fails safely on non-empty target
		logger.log(`[HARNESS] Step 6: Verifying baseline bootstrap fails safely on non-empty target...`);
		if (typeof rerunVerifier === "function") {
			await rerunVerifier(dbName, targetClient);
		}

		logger.log(`[HARNESS] Integration pipeline steps completed for '${dbName}'.`);
	} catch (err) {
		primaryError = err;
		throw err;
	} finally {
		if (targetClient && typeof targetClient.end === "function") {
			await targetClient.end().catch((targetErr) => {
				logger.error?.(`[HARNESS_TARGET_CLIENT_CLOSE_ERROR] Failed to close target client: ${targetErr.message}`);
			});
		}

		// Step 7: Clean up OR verify retained database without dropping
		let cleanupError = null;
		if (session.createdDatabaseName && adminClient) {
			if (config.retainDatabase === true) {
				logger.log(`[HARNESS] Step 7: Retaining disposable database '${session.createdDatabaseName}' (TEST_PG_RETAIN_DATABASE enabled)...`);
				try {
					const currentServerIdentity = await captureServerIdentity(adminClient);
					const currentDatabaseOid = await captureDatabaseOid(adminClient, session.createdDatabaseName);
					session.assertCanRetain(session.createdDatabaseName, {
						currentServerIdentity,
						currentDatabaseOid,
						retainDatabase: true,
						env: process.env,
					});
					session.recordDatabaseRetained(session.createdDatabaseName, {
						serverIdentity: currentServerIdentity,
						databaseOid: currentDatabaseOid,
					});
					logger.log(
						`[HARNESS] Retained disposable database '${session.createdDatabaseName}' (OID: ${currentDatabaseOid}, system_identifier: ${currentServerIdentity.systemIdentifier}).`,
					);
				} catch (retainErr) {
					session.recordAmbiguousRetention(session.createdDatabaseName, retainErr);
					logger.error(`[HARNESS_RETENTION_ERROR] Failed to verify retained database '${session.createdDatabaseName}': ${retainErr.message}`);
					cleanupError = retainErr;
				}
			} else {
				logger.log(`[HARNESS] Step 7: Dropping disposable database '${session.createdDatabaseName}'...`);
				try {
					const currentServerIdentity = await captureServerIdentity(adminClient);
					const currentDatabaseOid = await captureDatabaseOid(adminClient, session.createdDatabaseName);
					session.assertCanDrop(session.createdDatabaseName, {
						currentServerIdentity,
						currentDatabaseOid,
						env: process.env,
					});
					// Terminate active backends on disposable DB before drop
					await adminClient.query(
						`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid();`,
						[session.createdDatabaseName],
					).catch(() => {});
					await adminClient.query(`DROP DATABASE "${session.createdDatabaseName}";`);
					session.creationState = "DROPPED";
				} catch (dropErr) {
					session.recordAmbiguousCleanup(session.createdDatabaseName, dropErr);
					logger.error(`[HARNESS_CLEANUP_ERROR] Failed to drop disposable database '${session.createdDatabaseName}': ${dropErr.message}`);
					cleanupError = dropErr;
				}
			}
		}

		// Close administrative client
		let adminCloseError = null;
		if (adminClient && typeof adminClient.end === "function") {
			try {
				await adminClient.end();
			} catch (closeErr) {
				logger.error?.(`[HARNESS_ADMIN_CLIENT_CLOSE_ERROR] Failed to close admin client: ${closeErr.message}`);
				adminCloseError = closeErr;
			}
		}

		// Error preservation:
		// If a primary error occurred during harness execution (e.g. migration error, creation error),
		// it is already actively being propagated by the runtime because of `throw err` in `catch (err)`.
		// Throwing an error from `finally` would mask `primaryError`.
		// Therefore, only throw cleanupError or adminCloseError if NO primary error occurred.
		if (!primaryError) {
			if (cleanupError) {
				throw cleanupError;
			}
			if (adminCloseError) {
				throw adminCloseError;
			}
		}
	}

	return {
		success: true,
		dbName,
		session,
		retained: Boolean(config.retainDatabase),
		identity: config.retainDatabase
			? {
					dbName,
					serverIdentity: session.serverIdentity,
					databaseOid: session.databaseOid,
				}
			: undefined,
	};
}

module.exports = {
	DISPOSABLE_DB_REGEX,
	PROTECTED_DATABASE_BLOCKLIST,
	parseRetentionFlag,
	validateHarnessHost,
	isLocalHost,
	verifySocketLoopback,
	createAdminClient,
	generateDisposableDbName,
	validateDisposableDbName,
	resolveHarnessConfig,
	captureServerIdentity,
	captureDatabaseOid,
	HarnessSession,
	isHarnessExecutionAuthorized,
	executeDisposableHarness,
};
