const SENSITIVE_KEY_PATTERNS = [
	/password/i,
	/token/i,
	/jwt/i,
	/secret/i,
	/otp/i,
	/authorization/i,
	/cookie/i,
	/api_?key/i,
	/bank_account/i,
	/encryption_key/i,
];

/**
 * Checks if a key name matches any sensitive data pattern.
 */
function isSensitiveKey(key) {
	if (typeof key !== "string") return false;
	return SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

/**
 * Recursively creates a sanitized copy of an object/array, replacing sensitive values with [REDACTED].
 */
function redactSensitiveData(data, depth = 0) {
	if (depth > 10) return "[MAX_DEPTH]";
	if (data === null || data === undefined) return data;

	if (typeof data === "string") {
		// Redact Bearer tokens in raw strings
		if (/bearer\s+[a-zA-Z0-9._-]+/i.test(data)) {
			return data.replace(/bearer\s+[a-zA-Z0-9._-]+/gi, "Bearer [REDACTED]");
		}
		return data;
	}

	if (typeof data !== "object") {
		return data;
	}

	if (Array.isArray(data)) {
		return data.map((item) => redactSensitiveData(item, depth + 1));
	}

	if (data instanceof Error) {
		return {
			name: data.name,
			message: redactSensitiveData(data.message, depth + 1),
			status: data.status || data.statusCode,
		};
	}

	const sanitized = {};
	for (const [key, value] of Object.entries(data)) {
		if (isSensitiveKey(key)) {
			sanitized[key] = "[REDACTED]";
		} else {
			sanitized[key] = redactSensitiveData(value, depth + 1);
		}
	}

	return sanitized;
}

/**
 * Escapes PostgreSQL LIKE/ILIKE special pattern characters (%, _, \).
 *
 * @param {string} input
 * @returns {string}
 */
function escapeSqlWildcards(input) {
	if (typeof input !== "string") return "";
	return input.replace(/[%_\\]/g, "\\$&").trim();
}

module.exports = {
	redactSensitiveData,
	isSensitiveKey,
	escapeSqlWildcards,
};
