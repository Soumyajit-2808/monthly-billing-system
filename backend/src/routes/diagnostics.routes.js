"use strict";

const crypto = require("node:crypto");
const express = require("express");
const defaultPool = require("../../db");

const TARGET_MIGRATIONS = Object.freeze([
	"024_months_opening_stock_non_negative.sql",
	"025_user_quick_fill_defaults.sql",
]);

function safeCompareSecret(provided, expected) {
	if (typeof provided !== "string" || typeof expected !== "string") {
		return false;
	}
	if (provided.length === 0 || expected.length === 0) {
		return false;
	}
	const providedDigest = crypto.createHash("sha256").update(provided, "utf8").digest();
	const expectedDigest = crypto.createHash("sha256").update(expected, "utf8").digest();
	return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

/**
 * Temporary read-only diagnostic router to identify the live PostgreSQL
 * database and verify whether migrations 024 and 025 are recorded.
 *
 * Security:
 * - Requires dedicated env var DIAGNOSTIC_DB_SECRET (>= 16 chars).
 * - Fails closed with HTTP 404 when DIAGNOSTIC_DB_SECRET is unset/weak.
 * - Compares x-diagnostic-secret header via SHA-256 + crypto.timingSafeEqual.
 * - Executes strictly SELECT queries using the existing pool.
 * - Never logs or returns secrets, tokens, passwords, or connection strings.
 */
function createDiagnosticsRouter(dbPool = defaultPool, env = process.env) {
	const router = express.Router();

	router.get("/production-db", async (req, res) => {
		res.set("Cache-Control", "no-store");

		const rawExpected = env && typeof env.DIAGNOSTIC_DB_SECRET === "string"
			? env.DIAGNOSTIC_DB_SECRET.trim()
			: "";

		// Fail closed and hide route when diagnostic secret is not configured
		if (rawExpected.length < 16) {
			return res.status(404).json({
				status: "error",
				message: "Not found",
			});
		}

		// Accept secret strictly from request header (never query string)
		const provided = req.get("x-diagnostic-secret") || "";
		if (!safeCompareSecret(provided, rawExpected)) {
			return res.status(401).json({
				status: "error",
				message: "Unauthorized",
			});
		}

		try {
			const identityRes = await dbPool.query(
				`SELECT
					current_database() AS current_database,
					current_user AS current_user,
					inet_server_addr()::text AS server_addr,
					inet_server_port() AS server_port,
					version() AS pg_version`,
			);
			const identity = identityRes.rows[0] || {};

			const tableCheckRes = await dbPool.query(
				`SELECT to_regclass('public.schema_migrations') IS NOT NULL AS exists`,
			);
			const schemaMigrationsExists = Boolean(tableCheckRes.rows[0] && tableCheckRes.rows[0].exists);

			const migrations = {};
			for (const name of TARGET_MIGRATIONS) {
				migrations[name] = {
					exists: false,
					checksum: null,
					applied_at: null,
				};
			}

			if (schemaMigrationsExists) {
				const migRes = await dbPool.query(
					`SELECT version, checksum, applied_at
					 FROM public.schema_migrations
					 WHERE version = ANY($1::text[])
					 ORDER BY version`,
					[TARGET_MIGRATIONS],
				);
				for (const row of migRes.rows) {
					if (Object.prototype.hasOwnProperty.call(migrations, row.version)) {
						migrations[row.version] = {
							exists: true,
							checksum: row.checksum ?? null,
							applied_at: row.applied_at instanceof Date
								? row.applied_at.toISOString()
								: (row.applied_at ?? null),
						};
					}
				}
			}

			return res.json({
				status: "ok",
				database: {
					current_database: identity.current_database ?? null,
					current_user: identity.current_user ?? null,
					server_addr: identity.server_addr ?? null,
					server_port: identity.server_port ?? null,
					pg_version: identity.pg_version ?? null,
				},
				schema_migrations_exists: schemaMigrationsExists,
				migrations,
				checked_at: new Date().toISOString(),
			});
		} catch (error) {
			const safeCode = error && typeof error.code === "string" ? error.code : "UNKNOWN";
			console.error("Production DB diagnostic failed (code:", safeCode + ")");
			return res.status(500).json({
				status: "error",
				message: "Diagnostic query failed",
			});
		}
	});

	return router;
}

const defaultDiagnosticsRouter = createDiagnosticsRouter(defaultPool, process.env);
defaultDiagnosticsRouter.createDiagnosticsRouter = createDiagnosticsRouter;

module.exports = defaultDiagnosticsRouter;
module.exports.createDiagnosticsRouter = createDiagnosticsRouter;
