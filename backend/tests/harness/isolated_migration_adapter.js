/**
 * Isolated Migration Runner Adapter for Disposable PostgreSQL Integration Harness
 * Milestone 8G-5D: AUD-8G5C-02 Remediation
 *
 * SAFETY INVARIANTS:
 * 1. Dedicated disposable PostgreSQL pool only. Never imports or uses backend/db.js.
 * 2. Pre-populates require.cache with a poisoned sentinel to prevent backend/db.js from loading.
 * 3. Never loads .env or reads ambient DATABASE_URL / DIRECT_URL.
 * 4. Strictly passes dedicated pool explicitly to runMigrations(); fallback to default pool is impossible.
 * 5. Rejects missing, malformed, non-local, or protected database targets.
 * 6. Shuts down dedicated pool reliably in finally on both success and error.
 * 7. Constructs allowlist-only environment for any child processes, stripping all application secrets.
 * 8. Zero changes to canonical migration behavior or SQL.
 */

"use strict";

const path = require("node:path");
const {
	validateHarnessHost,
	validateDisposableDbName,
} = require("./disposable_db_harness");

const DB_MODULE_PATH = path.resolve(__dirname, "../../db.js");
const MIGRATE_MODULE_PATH = path.resolve(__dirname, "../../src/migrate.js");

/**
 * Poisoned sentinel pool installed into require.cache.
 * If runMigrations ever attempts to access the default pool, it fails immediately.
 */
const POISONED_APPLICATION_POOL = Object.freeze({
	connect: () => {
		const err = new Error(
			"CRITICAL_SECURITY_VIOLATION: Attempted to connect to default application pool in isolated harness!",
		);
		err.code = "APPLICATION_POOL_ACCESS_PROHIBITED";
		throw err;
	},
	query: () => {
		const err = new Error(
			"CRITICAL_SECURITY_VIOLATION: Attempted to query default application pool in isolated harness!",
		);
		err.code = "APPLICATION_POOL_ACCESS_PROHIBITED";
		throw err;
	},
	end: () => Promise.resolve(),
	on: () => {},
	__isPoisonedSentinel: true,
});

/**
 * Resolves the canonical file path for backend/db.js.
 *
 * @returns {string}
 */
function getResolvedDbPath() {
	try {
		return require.resolve(DB_MODULE_PATH);
	} catch {
		return DB_MODULE_PATH;
	}
}

/**
 * Resolves the canonical file path for backend/src/migrate.js.
 *
 * @param {string} [migratePath]
 * @returns {string}
 */
function getResolvedMigratePath(migratePath = MIGRATE_MODULE_PATH) {
	try {
		return require.resolve(migratePath);
	} catch {
		return migratePath;
	}
}

/**
 * Safely loads runMigrations from backend/src/migrate.js without importing backend/db.js.
 * Implements reversible, exception-safe module-cache isolation (AUD-8G5E-01 remediation):
 * 1. Resolves canonical paths for both backend/db.js and migrate.js.
 * 2. Snapshots prior require.cache state (module descriptors and presence).
 * 3. Temporarily installs POISONED_APPLICATION_POOL into require.cache[resolvedDbPath]
 *    as a fresh descriptor (never mutates existing cached module exports).
 * 4. Evicts any pre-existing migrate.js from require.cache to guarantee fresh compilation against poisoned sentinel.
 * 5. Compiles and loads fresh migration runner module.
 * 6. In a finally block, unconditionally restores both cache entries to their exact prior states
 *    (restoring exact object identity if present, or deleting if previously absent).
 *
 * @param {string} [migratePath]
 * @returns {Function} runMigrations function
 */
function loadIsolatedMigrationRunner(migratePath = MIGRATE_MODULE_PATH) {
	const resolvedDbPath = getResolvedDbPath();
	const resolvedMigratePath = getResolvedMigratePath(migratePath);

	// Snapshot exact prior require.cache states
	const hadPreviousDb = Object.prototype.hasOwnProperty.call(require.cache, resolvedDbPath);
	const previousDbEntry = require.cache[resolvedDbPath];

	const hadPreviousMigrate = Object.prototype.hasOwnProperty.call(require.cache, resolvedMigratePath);
	const previousMigrateEntry = require.cache[resolvedMigratePath];

	let isolatedRunner;
	try {
		// Rule 7: Replace entry with fresh descriptor; never mutate previousDbEntry.exports
		require.cache[resolvedDbPath] = {
			id: resolvedDbPath,
			filename: resolvedDbPath,
			loaded: true,
			exports: POISONED_APPLICATION_POOL,
		};

		// Rule 4: Evict prior cached migrate module so it cannot bypass the poisoned dependency
		delete require.cache[resolvedMigratePath];

		const migrateModule = require(migratePath);
		if (!migrateModule || typeof migrateModule.runMigrations !== "function") {
			const err = new Error("INVALID_MIGRATION_MODULE: migrate.js does not export a runMigrations function.");
			err.code = "INVALID_MIGRATION_MODULE";
			throw err;
		}

		isolatedRunner = migrateModule.runMigrations;
	} finally {
		// Rules 5, 6, 8, 9, 10: Unconditionally restore exact prior states in finally
		if (hadPreviousDb) {
			require.cache[resolvedDbPath] = previousDbEntry;
		} else {
			delete require.cache[resolvedDbPath];
		}

		if (hadPreviousMigrate) {
			require.cache[resolvedMigratePath] = previousMigrateEntry;
		} else {
			delete require.cache[resolvedMigratePath];
		}
	}

	return isolatedRunner;
}

/**
 * Creates a dedicated PostgreSQL pool exclusively configured for the disposable target.
 * Never reads DATABASE_URL, DIRECT_URL, or ambient application DB configuration.
 *
 * @param {Object} targetConfig
 * @param {Function} [poolFactory]
 * @returns {Object} pg.Pool or mock pool
 */
function createDedicatedMigrationPool(targetConfig, poolFactory) {
	if (!targetConfig || typeof targetConfig !== "object") {
		const err = new Error("MISSING_DISPOSABLE_CONFIG: Target configuration must be a non-null object.");
		err.code = "MISSING_DISPOSABLE_CONFIG";
		throw err;
	}

	// Guard 1: Reject forbidden environment or override keys
	if (
		targetConfig.DATABASE_URL ||
		targetConfig.DIRECT_URL ||
		targetConfig.databaseUrl ||
		targetConfig.directUrl
	) {
		const err = new Error(
			"FORBIDDEN_ENV_VARIABLE: Dedicated pool rejects DATABASE_URL or DIRECT_URL.",
		);
		err.code = "FORBIDDEN_ENV_VARIABLE";
		throw err;
	}

	// Guard 2: Validate database name
	const dbName = targetConfig.dbName;
	validateDisposableDbName(dbName);

	// Guard 3: Validate host (local loopback only)
	const host = targetConfig.host || "127.0.0.1";
	validateHarnessHost(host);

	// Guard 4: Validate port
	const rawPort = targetConfig.port !== undefined ? targetConfig.port : 5432;
	const port = parseInt(rawPort, 10);
	if (!Number.isInteger(port) || port <= 0 || port > 65535) {
		const err = new Error(`INVALID_HARNESS_PORT: Port must be an integer between 1 and 65535, got '${rawPort}'.`);
		err.code = "INVALID_HARNESS_PORT";
		throw err;
	}

	const poolConfig = {
		host,
		port,
		database: dbName,
		user: targetConfig.user || "postgres",
		password: targetConfig.password !== undefined ? targetConfig.password : "",
		max: targetConfig.max || 5,
		idleTimeoutMillis: targetConfig.idleTimeoutMillis || 5000,
		connectionTimeoutMillis: targetConfig.connectionTimeoutMillis || 5000,
	};

	const factory = typeof poolFactory === "function"
		? poolFactory
		: (cfg) => {
			const { Pool } = require("pg");
			return new Pool(cfg);
		};

	return factory(poolConfig);
}

/**
 * Allowlisted environment keys permitted in child processes.
 */
const ALLOWLISTED_SYSTEM_ENV_VARS = Object.freeze([
	"PATH",
	"Path",
	"SYSTEMROOT",
	"SystemRoot",
	"COMSPEC",
	"ComSpec",
	"TEMP",
	"TMP",
	"NODE_ENV",
]);

const FORBIDDEN_ENV_VARS = Object.freeze([
	"DATABASE_URL",
	"DIRECT_URL",
	"DB_HOST",
	"DB_PORT",
	"DB_USER",
	"DB_PASSWORD",
	"DB_NAME",
	"DB_SSL",
	"JWT_SECRET",
	"SESSION_SECRET",
]);

/**
 * Constructs an allowlist-only environment object for isolated child processes.
 * Completely strips application database coordinates, credentials, and secrets.
 *
 * @param {Object} targetConfig
 * @param {Object} [baseEnv]
 * @returns {Readonly<Object>}
 */
function buildIsolatedSubprocessEnv(targetConfig = {}, baseEnv = process.env) {
	if (
		targetConfig.DATABASE_URL ||
		targetConfig.DIRECT_URL ||
		targetConfig.databaseUrl ||
		targetConfig.directUrl
	) {
		const err = new Error(
			"FORBIDDEN_ENV_VARIABLE: DATABASE_URL and DIRECT_URL cannot be passed to isolated subprocess.",
		);
		err.code = "FORBIDDEN_ENV_VARIABLE";
		throw err;
	}

	const isolatedEnv = {};

	// 1. Copy only allowlisted operating system variables
	for (const key of ALLOWLISTED_SYSTEM_ENV_VARS) {
		if (baseEnv[key] !== undefined) {
			isolatedEnv[key] = baseEnv[key];
		}
	}

	// 2. Set deterministic test node environment
	isolatedEnv.NODE_ENV = "test";

	// 3. Set dedicated test variables from targetConfig
	if (targetConfig.host) isolatedEnv.TEST_PG_HOST = String(targetConfig.host);
	if (targetConfig.port) isolatedEnv.TEST_PG_PORT = String(targetConfig.port);
	if (targetConfig.user) isolatedEnv.TEST_PG_USER = String(targetConfig.user);
	if (targetConfig.password !== undefined) isolatedEnv.TEST_PG_PASSWORD = String(targetConfig.password);
	if (targetConfig.adminDb) isolatedEnv.TEST_PG_ADMIN_DB = String(targetConfig.adminDb);
	if (targetConfig.dbName) isolatedEnv.TEST_PG_TARGET_DB = String(targetConfig.dbName);

	// Mandatory opt-ins
	isolatedEnv.TEST_PG_OPT_IN = "1";
	if (targetConfig.allowDestructiveCleanup) {
		isolatedEnv.TEST_PG_ALLOW_DESTRUCTIVE_CLEANUP = "1";
	}

	// Guard: Ensure no forbidden environment variables leaked
	for (const forbidden of FORBIDDEN_ENV_VARS) {
		delete isolatedEnv[forbidden];
	}

	return Object.freeze(isolatedEnv);
}

/**
 * Runs canonical migrations in strict isolation against a dedicated disposable target.
 * Always passes dedicated pool explicitly; shuts down pool reliably in finally.
 *
 * @param {Object} targetConfig
 * @param {Object} [options]
 * @returns {Promise<Object>}
 */
async function runIsolatedMigrations(targetConfig, options = {}) {
	if (!targetConfig || typeof targetConfig !== "object") {
		const err = new Error("MISSING_DISPOSABLE_CONFIG: Target configuration must be a non-null object.");
		err.code = "MISSING_DISPOSABLE_CONFIG";
		throw err;
	}

	// Guard: Reject ambient DATABASE_URL or DIRECT_URL
	const env = options.env || process.env;
	if (
		env.DATABASE_URL ||
		env.DIRECT_URL ||
		targetConfig.DATABASE_URL ||
		targetConfig.DIRECT_URL ||
		targetConfig.databaseUrl
	) {
		const err = new Error(
			"FORBIDDEN_ENV_VARIABLE: Harness must not use or reference DATABASE_URL or DIRECT_URL.",
		);
		err.code = "FORBIDDEN_ENV_VARIABLE";
		throw err;
	}

	// Validate disposable DB name
	validateDisposableDbName(targetConfig.dbName);

	// Resolve runner (permits injected mock runner for testing)
	const runner = options.runner || loadIsolatedMigrationRunner(options.migrateModulePath);
	if (typeof runner !== "function") {
		const err = new Error("INVALID_RUNNER: Migration runner must be a function.");
		err.code = "INVALID_RUNNER";
		throw err;
	}

	// Create dedicated pool
	const pool = createDedicatedMigrationPool(targetConfig, options.poolFactory);
	if (!pool || typeof pool.connect !== "function") {
		const err = new Error("MISSING_DEDICATED_POOL: Failed to construct valid dedicated pool.");
		err.code = "MISSING_DEDICATED_POOL";
		throw err;
	}

	// Options for runMigrations: prevent runMigrations from closing pool prematurely if we handle it
	const migrationOpts = Object.assign(
		{ closeOnComplete: false },
		options.migrationOptions || {},
	);

	try {
		return await runner(pool, migrationOpts);
	} finally {
		if (pool && typeof pool.end === "function") {
			await pool.end().catch(() => {});
		}
	}
}

/**
 * Creates a migration runner adapter function compatible with executeDisposableHarness.
 *
 * @param {Object} baseConfig
 * @param {Object} [adapterOptions]
 * @returns {Function} (dbName, targetClient) => Promise<Object>
 */
function createIsolatedMigrationRunnerAdapter(baseConfig, adapterOptions = {}) {
	return async function isolatedMigrationRunner(dbName) {
		const targetConfig = Object.assign({}, baseConfig, { dbName });
		return runIsolatedMigrations(targetConfig, adapterOptions);
	};
}

module.exports = {
	POISONED_APPLICATION_POOL,
	loadIsolatedMigrationRunner,
	createDedicatedMigrationPool,
	buildIsolatedSubprocessEnv,
	runIsolatedMigrations,
	createIsolatedMigrationRunnerAdapter,
	getResolvedDbPath,
	getResolvedMigratePath,
	DB_MODULE_PATH,
	MIGRATE_MODULE_PATH,
};
