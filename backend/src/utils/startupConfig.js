"use strict";

const DEFAULT_DEV_ORIGINS = Object.freeze([
	"http://localhost:5173",
	"http://127.0.0.1:5173",
	"http://localhost:4173",
	"http://127.0.0.1:4173",
	"http://localhost:3000",
	"http://127.0.0.1:3000",
]);

const WEAK_JWT_SECRETS = new Set([
	"secret",
	"changeme",
	"change_me",
	"default",
	"default_secret",
	"jwt_secret",
	"your_jwt_secret",
	"test-secret",
	"unit-test-secret",
	"dev_secret",
	"password",
	"your_secure_jwt_secret_placeholder",
	"00000000000000000000000000000000",
	"12345678901234567890123456789012",
]);

const PLACEHOLDER_JWT_PATTERNS = [
	/placeholder/i,
	/changeme/i,
	/change_me/i,
	/replace_with/i,
	/your_jwt_secret/i,
];

function isLoopbackOrigin(origin) {
	try {
		const parsed = new URL(origin);
		let host = parsed.hostname.toLowerCase();
		if (host.startsWith("[") && host.endsWith("]")) {
			host = host.slice(1, -1);
		}

		if (
			host === "localhost" ||
			host.endsWith(".localhost") ||
			host === "::1" ||
			host === "0:0:0:0:0:0:0:1" ||
			host === "0.0.0.0" ||
			host === "::"
		) {
			return true;
		}

		// IPv4 127.0.0.0/8
		if (/^127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(host)) {
			return true;
		}

		// IPv4-mapped IPv6 loopback/unspecified (::ffff:127.x.x.x, ::ffff:7fxx:xxxx, ::ffff:0.0.0.0, ::ffff:0:0)
		if (host.startsWith("::ffff:")) {
			const tail = host.slice(7);
			if (
				/^127\./.test(tail) ||
				/^7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(tail) ||
				tail === "0.0.0.0" ||
				tail === "0:0"
			) {
				return true;
			}
		}

		return false;
	} catch {
		return false;
	}
}

/**
 * Resolves allowed CORS / CSP connectSrc origins.
 * - Production: parses each CORS_ORIGIN entry via URL, normalizes to parsed.origin
 *   (stripping trailing slashes and default :443 ports), and rejects malformed,
 *   non-HTTPS, or loopback/unspecified origins.
 * - Non-production: preserves local development origins plus any explicit CORS_ORIGIN entries.
 */
function resolveCorsOrigins(env = process.env) {
	const isProd = env.NODE_ENV === "production";
	const envOrigins = env.CORS_ORIGIN
		? String(env.CORS_ORIGIN)
			.split(",")
			.map((o) => o.trim())
			.filter(Boolean)
		: [];

	if (isProd) {
		const normalized = [];
		for (const rawOrigin of envOrigins) {
			let parsed;
			try {
				parsed = new URL(rawOrigin);
			} catch {
				const err = new Error("MALFORMED_CORS_ORIGIN: CORS_ORIGIN contains a malformed origin URL.");
				err.code = "MALFORMED_CORS_ORIGIN";
				throw err;
			}
			if (parsed.protocol !== "https:") {
				const err = new Error("INSECURE_CORS_ORIGIN: Production CORS_ORIGIN entries must use HTTPS.");
				err.code = "INSECURE_CORS_ORIGIN";
				throw err;
			}
			if (
				parsed.username !== "" ||
				parsed.password !== "" ||
				parsed.pathname !== "/" ||
				parsed.search !== "" ||
				parsed.hash !== "" ||
				rawOrigin.includes("?") ||
				rawOrigin.includes("#")
			) {
				const err = new Error(
					"MALFORMED_CORS_ORIGIN: Production CORS_ORIGIN entries must be pure origins without credentials, paths, queries, or fragments.",
				);
				err.code = "MALFORMED_CORS_ORIGIN";
				throw err;
			}
			if (isLoopbackOrigin(parsed.origin)) {
				const err = new Error("LOOPBACK_CORS_ORIGIN: Production CORS_ORIGIN must not include localhost or loopback origins.");
				err.code = "LOOPBACK_CORS_ORIGIN";
				throw err;
			}
			normalized.push(parsed.origin);
		}
		return Array.from(new Set(normalized));
	}

	return Array.from(new Set([...DEFAULT_DEV_ORIGINS, ...envOrigins]));
}

/**
 * Validates JWT_SECRET in production.
 * Rejects missing, empty, leading/trailing whitespace, short (< 32 chars),
 * repeated-character, and placeholder secrets without exposing secret contents.
 */
function validateJwtSecret(env = process.env) {
	if (env.NODE_ENV !== "production") {
		return true;
	}

	const rawSecret = env.JWT_SECRET;
	if (!rawSecret || typeof rawSecret !== "string" || rawSecret.trim() === "") {
		const err = new Error("MISSING_JWT_SECRET: JWT_SECRET must be explicitly configured in production.");
		err.code = "MISSING_JWT_SECRET";
		throw err;
	}

	if (rawSecret !== rawSecret.trim()) {
		const err = new Error("WEAK_JWT_SECRET: JWT_SECRET must not contain leading or trailing whitespace.");
		err.code = "WEAK_JWT_SECRET";
		throw err;
	}

	if (
		rawSecret.length < 32 ||
		new Set(rawSecret).size < 6 ||
		WEAK_JWT_SECRETS.has(rawSecret.toLowerCase()) ||
		PLACEHOLDER_JWT_PATTERNS.some((re) => re.test(rawSecret))
	) {
		const err = new Error(
			"WEAK_JWT_SECRET: JWT_SECRET must be a strong random secret of at least 32 characters in production.",
		);
		err.code = "WEAK_JWT_SECRET";
		throw err;
	}

	return true;
}

function parseConfiguredUrl(rawUrl, varName, requireHttps) {
	let parsed;
	try {
		parsed = new URL(rawUrl.trim());
	} catch {
		const err = new Error(`MALFORMED_APP_URL: ${varName} is not a valid URL.`);
		err.code = "MALFORMED_APP_URL";
		throw err;
	}
	if (requireHttps && parsed.protocol !== "https:") {
		const err = new Error(`INSECURE_APP_URL: ${varName} must use HTTPS protocol in production.`);
		err.code = "INSECURE_APP_URL";
		throw err;
	}
	return parsed.origin + (parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, ""));
}

/**
 * Validates APP_URL and FRONTEND_URL configuration used for password-reset links.
 * - Production: requires at least one of APP_URL or FRONTEND_URL; validates both
 *   independently if both are provided (neither may be malformed or non-HTTPS).
 *   When both are valid, APP_URL takes precedence over FRONTEND_URL.
 * - Non-production: validates any provided value(s), otherwise defaults to http://localhost:5173.
 */
function validateAppUrl(env = process.env) {
	const isProd = env.NODE_ENV === "production";
	const hasAppUrl = typeof env.APP_URL === "string" && env.APP_URL.trim() !== "";
	const hasFrontendUrl = typeof env.FRONTEND_URL === "string" && env.FRONTEND_URL.trim() !== "";

	if (isProd && !hasAppUrl && !hasFrontendUrl) {
		const err = new Error(
			"MISCONFIGURED_APP_URL: APP_URL or FRONTEND_URL must be explicitly configured in production.",
		);
		err.code = "MISCONFIGURED_APP_URL";
		throw err;
	}

	const normalizedAppUrl = hasAppUrl ? parseConfiguredUrl(env.APP_URL, "APP_URL", isProd) : null;
	const normalizedFrontendUrl = hasFrontendUrl
		? parseConfiguredUrl(env.FRONTEND_URL, "FRONTEND_URL", isProd)
		: null;

	return normalizedAppUrl || normalizedFrontendUrl || "http://localhost:5173";
}

/**
 * Resolves the active email provider consistently for both startup validation
 * and runtime email delivery.
 * Allowed: 'resend', 'smtp', 'mock'.
 */
function resolveEmailProvider(env = process.env) {
	if (env.EMAIL_PROVIDER && String(env.EMAIL_PROVIDER).trim() !== "") {
		return String(env.EMAIL_PROVIDER).toLowerCase().trim();
	}
	if (env.RESEND_API_KEY && String(env.RESEND_API_KEY).trim() !== "") {
		return "resend";
	}
	return "mock";
}

function extractSenderEmail(rawFrom) {
	const trimmed = String(rawFrom || "").trim();
	if (!trimmed) return null;

	const angleMatch = /^[^<>]+<\s*([^<>\s]+)\s*>$/.exec(trimmed);
	const address = angleMatch ? angleMatch[1] : trimmed;
	if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address)) {
		return null;
	}
	return address.toLowerCase();
}

/**
 * Validates email provider and sender configuration.
 * - Production: forbids mock, requires 'resend' or 'smtp', requires valid non-sandbox
 *   EMAIL_FROM (rejecting @resend.dev), and requires provider credentials.
 * - Non-production: preserves mock and local development provider behavior.
 */
function validateEmailConfig(env = process.env) {
	const provider = resolveEmailProvider(env);
	if (env.NODE_ENV !== "production") {
		return { provider };
	}

	if (provider === "mock") {
		const err = new Error("MOCK_EMAIL_FORBIDDEN: Mock email provider is strictly forbidden in production.");
		err.code = "MOCK_EMAIL_FORBIDDEN";
		throw err;
	}

	if (provider === "disabled") {
		if (env.APP_ENV === "staging" && env.ALLOW_DISABLED_EMAIL_IN_STAGING === "true") {
			return { provider };
		}
		const err = new Error(
			"DISABLED_EMAIL_FORBIDDEN: EMAIL_PROVIDER=disabled requires APP_ENV=staging and ALLOW_DISABLED_EMAIL_IN_STAGING=true.",
		);
		err.code = "DISABLED_EMAIL_FORBIDDEN";
		throw err;
	}

	if (provider !== "resend" && provider !== "smtp") {
		const err = new Error(
			"UNSUPPORTED_EMAIL_PROVIDER: EMAIL_PROVIDER must be 'resend' or 'smtp' in production.",
		);
		err.code = "UNSUPPORTED_EMAIL_PROVIDER";
		throw err;
	}

	const rawFrom = env.EMAIL_FROM;
	if (!rawFrom || typeof rawFrom !== "string" || rawFrom.trim() === "") {
		const err = new Error("MISSING_EMAIL_FROM: EMAIL_FROM must be explicitly configured in production.");
		err.code = "MISSING_EMAIL_FROM";
		throw err;
	}

	const senderAddress = extractSenderEmail(rawFrom);
	if (!senderAddress) {
		const err = new Error("INVALID_EMAIL_FROM: EMAIL_FROM must be a valid email sender address.");
		err.code = "INVALID_EMAIL_FROM";
		throw err;
	}

	const senderDomain = senderAddress.split("@")[1];
	if (senderDomain === "resend.dev" || senderDomain.endsWith(".resend.dev")) {
		const err = new Error(
			"SANDBOX_EMAIL_FROM_FORBIDDEN: Production EMAIL_FROM must use a verified custom domain, not resend.dev.",
		);
		err.code = "SANDBOX_EMAIL_FROM_FORBIDDEN";
		throw err;
	}

	if (provider === "resend") {
		if (!env.RESEND_API_KEY || typeof env.RESEND_API_KEY !== "string" || env.RESEND_API_KEY.trim() === "") {
			const err = new Error("MISSING_RESEND_API_KEY: RESEND_API_KEY is required when EMAIL_PROVIDER=resend.");
			err.code = "MISSING_RESEND_API_KEY";
			throw err;
		}
	}

	if (provider === "smtp") {
		const hasHost = typeof env.SMTP_HOST === "string" && env.SMTP_HOST.trim() !== "";
		const hasUser = typeof env.SMTP_USER === "string" && env.SMTP_USER.trim() !== "";
		const hasPass = typeof env.SMTP_PASS === "string" && env.SMTP_PASS.trim() !== "";
		if (!hasHost || !hasUser || !hasPass) {
			const err = new Error(
				"MISSING_SMTP_CONFIG: SMTP_HOST, SMTP_USER, and SMTP_PASS are required when EMAIL_PROVIDER=smtp.",
			);
			err.code = "MISSING_SMTP_CONFIG";
			throw err;
		}
		if (env.SMTP_PORT !== undefined && String(env.SMTP_PORT).trim() !== "") {
			const portNum = Number(env.SMTP_PORT);
			if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
				const err = new Error("INVALID_SMTP_PORT: SMTP_PORT must be an integer between 1 and 65535.");
				err.code = "INVALID_SMTP_PORT";
				throw err;
			}
		}
	}

	return { provider };
}

/**
 * Parses and validates TRUST_PROXY configuration.
 * Supports:
 * - unset / empty string -> false (safe default; does not blindly trust client headers)
 * - boolean or "true"/"false" (case-insensitive)
 * - non-negative integer hop count (number or numeric string, e.g. "0", "1", "2")
 */
function resolveTrustProxy(env = process.env) {
	const raw = env.TRUST_PROXY;
	if (raw === undefined || raw === null) {
		return false;
	}
	if (typeof raw === "boolean") {
		return raw;
	}
	if (typeof raw === "number") {
		if (!Number.isInteger(raw) || raw < 0) {
			const err = new Error("INVALID_TRUST_PROXY: TRUST_PROXY must be a boolean or a non-negative integer hop count.");
			err.code = "INVALID_TRUST_PROXY";
			throw err;
		}
		return raw;
	}
	if (typeof raw !== "string") {
		const err = new Error("INVALID_TRUST_PROXY: TRUST_PROXY must be a boolean or a non-negative integer hop count.");
		err.code = "INVALID_TRUST_PROXY";
		throw err;
	}
	const trimmed = raw.trim();
	if (trimmed === "") {
		return false;
	}
	const lower = trimmed.toLowerCase();
	if (lower === "true") {
		return true;
	}
	if (lower === "false") {
		return false;
	}
	if (/^\d+$/.test(trimmed)) {
		const parsed = Number(trimmed);
		if (Number.isSafeInteger(parsed) && parsed >= 0) {
			return parsed;
		}
	}
	const err = new Error("INVALID_TRUST_PROXY: TRUST_PROXY must be a boolean or a non-negative integer hop count.");
	err.code = "INVALID_TRUST_PROXY";
	throw err;
}

/**
 * Validates required production startup configuration before binding the HTTP listener.
 */
function validateStartupConfig(env = process.env) {
	validateJwtSecret(env);
	const appBaseUrl = validateAppUrl(env);
	const allowedOrigins = resolveCorsOrigins(env);
	const emailConfig = validateEmailConfig(env);
	const trustProxy = resolveTrustProxy(env);
	return {
		isProduction: env.NODE_ENV === "production",
		appBaseUrl,
		allowedOrigins,
		emailProvider: emailConfig.provider,
		trustProxy,
	};
}

module.exports = {
	DEFAULT_DEV_ORIGINS,
	isLoopbackOrigin,
	resolveCorsOrigins,
	resolveTrustProxy,
	validateJwtSecret,
	validateAppUrl,
	resolveEmailProvider,
	validateEmailConfig,
	validateStartupConfig,
};
