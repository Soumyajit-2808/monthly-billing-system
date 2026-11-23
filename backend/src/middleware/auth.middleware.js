const jwt = require("jsonwebtoken");
const defaultPool = require("../../db");
require("dotenv").config();

function authenticateToken(req, res, next) {
	const authHeader = req.headers.authorization;

	if (!authHeader || !authHeader.startsWith("Bearer ")) {
		return res.status(401).json({
			status: "error",
			message: "Authentication required",
		});
	}

	const token = authHeader.split(" ")[1];

	try {
		const decoded = jwt.verify(token, process.env.JWT_SECRET);

		req.user = decoded;

		next();
	} catch (error) {
		return res.status(401).json({
			status: "error",
			message: "Invalid or expired token",
		});
	}
}

/**
 * Factory to create requireAdmin middleware with custom database pool (for test isolation).
 *
 * @param {import('pg').Pool} dbPool
 * @returns {import('express').RequestHandler}
 */
function createRequireAdmin(dbPool = defaultPool) {
	return async function requireAdmin(req, res, next) {
		const userId = req.user && req.user.userId;
		if (!userId) {
			return res.status(401).json({
				status: "error",
				message: "Authentication required",
			});
		}

		try {
			const result = await dbPool.query(
				"SELECT id, role, is_active, token_version FROM users WHERE id = $1",
				[userId],
			);

			if (result.rows.length === 0) {
				return res.status(403).json({
					status: "error",
					message: "Account is inactive",
				});
			}

			const user = result.rows[0];

			if (user.is_active !== true) {
				return res.status(403).json({
					status: "error",
					message: "Account is inactive",
				});
			}

			if (user.role !== "ADMIN") {
				return res.status(403).json({
					status: "error",
					message: "Administrative privileges required",
				});
			}

			const rawClientVersion = req.user && req.user.tokenVersion;
			const clientVersion = rawClientVersion !== undefined ? Number(rawClientVersion) : 1;
			const dbVersion = Number(user.token_version || 1);

			if (clientVersion !== dbVersion) {
				return res.status(401).json({
					status: "error",
					message: "Session has been invalidated. Please log in again.",
				});
			}

			req.user.role = user.role;
			req.user.isActive = user.is_active;
			req.user.tokenVersion = dbVersion;

			next();
		} catch (error) {
			return res.status(500).json({
				status: "error",
				message: "Internal server error during authorization",
			});
		}
	};
}

const requireAdmin = createRequireAdmin(defaultPool);
requireAdmin.create = createRequireAdmin;

/**
 * Factory to create requireActiveUser middleware with custom database pool (for test isolation).
 *
 * @param {import('pg').Pool} dbPool
 * @returns {import('express').RequestHandler}
 */
function createRequireActiveUser(dbPool = defaultPool) {
	return async function requireActiveUser(req, res, next) {
		const userId = req.user && req.user.userId;
		if (!userId) {
			return res.status(401).json({
				status: "error",
				message: "Authentication required",
			});
		}

		try {
			const result = await dbPool.query(
				"SELECT id, is_active, token_version FROM users WHERE id = $1",
				[userId],
			);

			if (result.rows.length === 0) {
				return res.status(403).json({
					status: "error",
					message: "Account is inactive",
				});
			}

			const user = result.rows[0];

			if (user.is_active !== true) {
				return res.status(403).json({
					status: "error",
					message: "Account is inactive",
				});
			}

			const rawClientVersion = req.user && req.user.tokenVersion;
			const clientVersion = rawClientVersion !== undefined ? Number(rawClientVersion) : 1;
			const dbVersion = Number(user.token_version || 1);

			if (clientVersion !== dbVersion) {
				return res.status(401).json({
					status: "error",
					message: "Session has been invalidated. Please log in again.",
				});
			}

			req.user.isActive = user.is_active;
			req.user.tokenVersion = dbVersion;

			next();
		} catch (error) {
			return res.status(500).json({
				status: "error",
				message: "Internal server error during authorization",
			});
		}
	};
}

const requireActiveUser = createRequireActiveUser(defaultPool);
requireActiveUser.create = createRequireActiveUser;

module.exports = {
	authenticateToken,
	requireAdmin,
	createRequireAdmin,
	requireActiveUser,
	createRequireActiveUser,
};
