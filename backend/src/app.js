const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const { redactSensitiveData } = require("./utils/sanitizer");
const { resolveCorsOrigins, resolveTrustProxy } = require("./utils/startupConfig");

const healthRouter = require("./routes/health.routes");
const usersRouter = require("./routes/users.routes");
const monthsRouter = require("./routes/months.routes");
const dailyRecordsRouter = require("./routes/daily-records.routes");
const billingRouter = require("./routes/billing.routes");
const holidaysRouter = require("./routes/holidays.routes");
const inventoryRouter = require("./routes/inventory.routes");
const adminRouter = require("./routes/admin.routes");
const ratesConfigRouter = require("./routes/rates-config.routes");
const { createDiagnosticsRouter } = require("./routes/diagnostics.routes");

function buildCspDirectives(allowedOrigins) {
	return {
		defaultSrc: ["'self'"],
		scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
		workerSrc: ["'self'", "blob:"],
		childSrc: ["'self'", "blob:"],
		styleSrc: ["'self'", "'unsafe-inline'"],
		fontSrc: ["'self'", "data:"],
		imgSrc: ["'self'", "data:", "blob:"],
		connectSrc: ["'self'", ...allowedOrigins],
		objectSrc: ["'none'"],
	};
}

function createApp(env = process.env) {
	const app = express();

	// Trust reverse proxy only as explicitly configured (safe default: false)
	const trustProxy = resolveTrustProxy(env);
	app.set("trust proxy", trustProxy);

	const allowedOrigins = resolveCorsOrigins(env);

	// Configure Helmet security headers and Content Security Policy
	app.use(
		helmet({
			contentSecurityPolicy: {
				directives: buildCspDirectives(allowedOrigins),
			},
			crossOriginResourcePolicy: { policy: "cross-origin" },
		}),
	);

	// Configure CORS with explicit allowlisting
	const corsOptions = {
		origin: (origin, callback) => {
			// Allow requests with no origin (e.g. server-to-server, curl, same-origin)
			if (!origin || allowedOrigins.includes(origin)) {
				return callback(null, true);
			}
			return callback(new Error(`Origin ${origin} not allowed by CORS`));
		},
		methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
		allowedHeaders: ["Content-Type", "Authorization"],
		credentials: false,
	};

	app.use(cors(corsOptions));

	app.use(express.json());

	app.get("/", (req, res) => {
		res.send("Monthly Billing System API is running");
	});

	app.use("/api/health", healthRouter);
	app.use("/api/users", usersRouter);
	app.use("/api/holidays", holidaysRouter);
	app.use("/api/months", monthsRouter);
	app.use("/api/months/:monthId/daily-records", dailyRecordsRouter);
	app.use("/api/months/:monthId/summary", billingRouter);
	app.use("/api/billing", billingRouter);
	app.use("/api/inventory", inventoryRouter);
	app.use("/api/admin", adminRouter);
	app.use("/api/rates-config", ratesConfigRouter);
	app.use("/api/diagnostics", createDiagnosticsRouter(undefined, env));

	// Central error handler
	app.use((err, req, res, _next) => {
		if (err && err.message && err.message.includes("CORS")) {
			return res.status(403).json({
				status: "error",
				message: err.message,
			});
		}
		console.error("Unhandled server error:", redactSensitiveData(err.message || err));
		return res.status(500).json({
			status: "error",
			message: "Internal server error",
		});
	});

	return app;
}

const app = createApp(process.env);
app.createApp = createApp;
app.buildCspDirectives = buildCspDirectives;

module.exports = app;
