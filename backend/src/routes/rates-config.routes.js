"use strict";

const express = require("express");
const defaultPool = require("../../db");
const { authenticateToken, requireActiveUser } = require("../middleware/auth.middleware");
const defaultRatesConfigService = require("../services/rates-config.service");

function createRatesConfigRouter(deps = {}) {
	const pool = deps.pool || defaultPool;
	const activeUserMiddleware = deps.requireActiveUser || requireActiveUser;
	const authMiddleware = deps.authenticateToken || authenticateToken;
	const {
		getActiveRatesConfig,
		getRatesConfigHistory,
		saveActiveRatesConfig,
	} = deps.ratesConfigService || defaultRatesConfigService;

	const router = express.Router();

	// GET /api/rates-config — Active authenticated users view current defaults & change history
	router.get("/", authMiddleware, activeUserMiddleware, async (req, res) => {
		try {
			const [config, history] = await Promise.all([
				getActiveRatesConfig(pool),
				getRatesConfigHistory(pool, 20),
			]);
			return res.json({
				status: "ok",
				config,
				history,
			});
		} catch (err) {
			if (err.code === "CONFIG_NOT_FOUND") {
				return res.status(404).json({
					status: "error",
					message: err.message,
				});
			}
			console.error("Failed to fetch rates & weights configuration:", err.message);
			return res.status(500).json({
				status: "error",
				message: "Failed to load rates and weights configuration",
			});
		}
	});

	// PUT /api/rates-config — Active authenticated users save updated Form 1 weights & Form 2 rates
	router.put("/", authMiddleware, activeUserMiddleware, async (req, res) => {
		try {
			const updatedConfig = await saveActiveRatesConfig({
				dbPool: pool,
				actorUserId: req.user.userId,
				input: req.body,
			});
			const history = await getRatesConfigHistory(pool, 20);
			return res.json({
				status: "ok",
				message: "Rates and weights configuration updated",
				config: updatedConfig,
				history,
			});
		} catch (err) {
			if (err.code === "INVALID_RATE_CONFIG" || err.code === "INVALID_ACTOR") {
				return res.status(400).json({
					status: "error",
					code: err.code,
					message: err.message,
				});
			}
			if (err.code === "STALE_CONFIG_VERSION") {
				return res.status(409).json({
					status: "error",
					code: err.code,
					message: err.message,
				});
			}
			console.error("Failed to save rates & weights configuration:", err.message);
			return res.status(500).json({
				status: "error",
				message: "Failed to save rates and weights configuration",
			});
		}
	});

	return router;
}

const defaultRouter = createRatesConfigRouter();
defaultRouter.createRatesConfigRouter = createRatesConfigRouter;

module.exports = defaultRouter;
