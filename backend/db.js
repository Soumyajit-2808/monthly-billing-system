const path = require("path");
const fs = require("fs");
const { Pool } = require("pg");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });

function createPoolConfig(env = process.env) {
	const poolConfig = {
		max: env.DB_POOL_MAX ? parseInt(env.DB_POOL_MAX, 10) : 20,
		idleTimeoutMillis: env.DB_IDLE_TIMEOUT
			? parseInt(env.DB_IDLE_TIMEOUT, 10)
			: 30000,
		connectionTimeoutMillis: env.DB_CONNECT_TIMEOUT
			? parseInt(env.DB_CONNECT_TIMEOUT, 10)
			: 5000,
	};

	// Determine SSL requirement
	let enableSSL = false;
	if (env.DB_SSL === "true") {
		enableSSL = true;
	} else if (env.DB_SSL === "false") {
		enableSSL = false;
	} else if (env.DATABASE_URL) {
		const lowerUrl = env.DATABASE_URL.toLowerCase();
		if (lowerUrl.includes("sslmode=disable")) {
			enableSSL = false;
		} else if (
			lowerUrl.includes("sslmode=require") ||
			lowerUrl.includes("sslmode=verify-ca") ||
			lowerUrl.includes("sslmode=verify-full")
		) {
			enableSSL = true;
		}
	}

	if (enableSSL) {
		const sslConfig = {
			rejectUnauthorized:
				env.DB_SSL_REJECT_UNAUTHORIZED === "false" ? false : true,
		};
		if (env.DB_SSL_CA && fs.existsSync(env.DB_SSL_CA)) {
			try {
				sslConfig.ca = fs.readFileSync(env.DB_SSL_CA, "utf8");
			} catch (e) {
				console.error("Warning: Could not read DB_SSL_CA file.");
			}
		}
		poolConfig.ssl = sslConfig;
	}

	if (env.DATABASE_URL) {
		poolConfig.connectionString = env.DATABASE_URL;
	} else {
		poolConfig.host = env.DB_HOST;
		poolConfig.port = env.DB_PORT ? parseInt(env.DB_PORT, 10) : 5432;
		poolConfig.database = env.DB_NAME;
		poolConfig.user = env.DB_USER;
		poolConfig.password = env.DB_PASSWORD;
	}

	return poolConfig;
}

const pool = new Pool(createPoolConfig(process.env));

// Handle unexpected idle client errors to prevent process crash
// Never logs raw connection strings or user credentials
pool.on("error", (err) => {
	console.error("Unexpected error on idle PostgreSQL client:", err.message);
});

module.exports = pool;
module.exports.createPoolConfig = createPoolConfig;
