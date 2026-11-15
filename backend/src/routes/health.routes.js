const express = require("express");
const pool = require("../../db");

const router = express.Router();

router.get("/", async (req, res) => {
	const startTime = Date.now();
	try {
		await pool.query("SELECT 1");
		const latencyMs = Date.now() - startTime;

		return res.json({
			status: "ok",
			message: "API and database are healthy",
			database: "connected",
			latencyMs,
			uptime: Math.floor(process.uptime()),
			timestamp: new Date().toISOString(),
		});
	} catch (error) {
		return res.status(503).json({
			status: "error",
			message: "Service unavailable: Database connection failed",
			database: "disconnected",
			error:
				process.env.NODE_ENV === "production"
					? "Database unreachable"
					: error.message,
			timestamp: new Date().toISOString(),
		});
	}
});

module.exports = router;
