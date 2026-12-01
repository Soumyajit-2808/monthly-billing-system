const path = require("node:path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
const { validateStartupConfig } = require("./src/utils/startupConfig");

validateStartupConfig(process.env);

const app = require("./src/app");
const pool = require("./db");

const PORT = process.env.PORT || 3000;

const server = app.listen(PORT, () => {
	console.log(`Server running on http://localhost:${PORT}`);
});

let isShuttingDown = false;

function gracefulShutdown(signal, callback) {
	if (isShuttingDown) return;
	isShuttingDown = true;
	console.log(`Received ${signal}. Starting graceful shutdown...`);

	// Stop accepting new connections and drain existing in-flight requests
	server.close(async (err) => {
		if (err) {
			console.error("Error closing HTTP server:", err.message);
		} else {
			console.log("HTTP server closed. In-flight requests drained.");
		}

		try {
			await pool.end();
			console.log("PostgreSQL connection pool drained and closed cleanly.");
			if (callback) return callback(null);
			process.exit(0);
		} catch (dbErr) {
			console.error("Error closing PostgreSQL pool:", dbErr.message);
			if (callback) return callback(dbErr);
			process.exit(1);
		}
	});

	// Force exit if connections take longer than 10 seconds to drain
	const forceTimer = setTimeout(() => {
		console.error("Graceful shutdown timeout exceeded. Forcefully exiting.");
		if (callback) return callback(new Error("Shutdown timeout exceeded"));
		process.exit(1);
	}, 10000);

	if (forceTimer.unref) {
		forceTimer.unref();
	}
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

module.exports = {
	app,
	server,
	gracefulShutdown,
};
