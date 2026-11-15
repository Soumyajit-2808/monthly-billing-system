const crypto = require("node:crypto");

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12; // Standard 96-bit IV recommended by NIST for GCM
const PREFIX = "enc:v1:";

// Fallback key strictly for development and testing environments
const DEV_FALLBACK_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

/**
 * Resolves a 32-byte Buffer key from the environment or custom parameter.
 * Strictly accepts only valid 32-byte keys in supported formats:
 *   1. 64-character hexadecimal string
 *   2. 44-character canonical Base64 string
 *   3. Exactly 32-byte raw UTF-8 string or Buffer
 * Arbitrary passphrases are rejected; no silent derivation or hashing.
 */
function resolveKey(customKey) {
	const rawKey = customKey || process.env.BANK_ENCRYPTION_KEY;

	if (!rawKey) {
		if (process.env.NODE_ENV === "production") {
			throw new Error("BANK_ENCRYPTION_KEY configuration error: Environment variable must be set in production");
		}
		return Buffer.from(DEV_FALLBACK_KEY, "hex");
	}

	if (typeof rawKey !== "string" && !Buffer.isBuffer(rawKey)) {
		throw new Error("BANK_ENCRYPTION_KEY configuration error: Key must be a string or Buffer");
	}

	// 1. Pre-buffered 32-byte Buffer
	if (Buffer.isBuffer(rawKey)) {
		if (rawKey.length === 32) return rawKey;
		throw new Error(
			`BANK_ENCRYPTION_KEY configuration error: Key Buffer must be exactly 32 bytes, got ${rawKey.length}`,
		);
	}

	const strKey = String(rawKey).trim();

	// 2. 64-character hex string (32 bytes)
	if (/^[0-9a-fA-F]{64}$/.test(strKey)) {
		return Buffer.from(strKey, "hex");
	}

	// 3. 44-character canonical Base64 string (32 bytes)
	// Base64 encoding of 32 bytes produces exactly 44 characters ending with '='
	if (/^[A-Za-z0-9+/]{43}=$/.test(strKey)) {
		const buf = Buffer.from(strKey, "base64");
		// Canonical check: re-encoding must produce the identical string
		if (buf.length === 32 && buf.toString("base64") === strKey) {
			return buf;
		}
		throw new Error(
			"BANK_ENCRYPTION_KEY configuration error: Base64 key is not canonically encoded or does not decode to 32 bytes",
		);
	}

	// 4. Exactly 32-byte raw UTF-8 string
	const utf8Buf = Buffer.from(strKey, "utf8");
	if (utf8Buf.length === 32) {
		return utf8Buf;
	}

	// Reject any arbitrary passphrase or non-32-byte key
	throw new Error(
		"BANK_ENCRYPTION_KEY configuration error: Key must be exactly 32 bytes (64 hex characters, canonical 44-character Base64, or 32-byte UTF-8 string). Arbitrary passphrases are not permitted.",
	);
}

/**
 * Encrypts a plaintext string using AES-256-GCM.
 * Output format: enc:v1:<iv_hex>:<tag_hex>:<ciphertext_hex>
 */
function encrypt(plaintext, customKey) {
	if (plaintext === null || plaintext === undefined || plaintext === "") {
		return null;
	}

	const key = resolveKey(customKey);
	const iv = crypto.randomBytes(IV_LENGTH);
	const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

	let ciphertext = cipher.update(String(plaintext), "utf8", "hex");
	ciphertext += cipher.final("hex");

	const tag = cipher.getAuthTag();

	return `${PREFIX}${iv.toString("hex")}:${tag.toString("hex")}:${ciphertext}`;
}

/**
 * Decrypts an AES-256-GCM ciphertext.
 * Backward compatible: if string does not start with enc:v1:, returns it as legacy plaintext.
 */
function decrypt(ciphertext, customKey) {
	if (!ciphertext) {
		return "";
	}

	const str = String(ciphertext).trim();

	// If legacy plaintext, return as is
	if (!str.startsWith(PREFIX)) {
		return str;
	}

	const parts = str.slice(PREFIX.length).split(":");
	if (parts.length !== 3) {
		throw new Error("Malformed ciphertext payload");
	}

	const [ivHex, tagHex, encryptedHex] = parts;
	const key = resolveKey(customKey);
	const iv = Buffer.from(ivHex, "hex");
	const tag = Buffer.from(tagHex, "hex");

	const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
	decipher.setAuthTag(tag);

	let decrypted = decipher.update(encryptedHex, "hex", "utf8");
	decrypted += decipher.final("utf8");

	return decrypted;
}

/**
 * Checks if a string is encrypted with the enc:v1: scheme.
 */
function isEncrypted(value) {
	return typeof value === "string" && value.startsWith(PREFIX);
}

/**
 * Masks a bank account number for ordinary UI presentation.
 * Example: '20248660625' -> '•••• •••• 0625'
 */
function maskAccountNumber(accountNumber) {
	if (!accountNumber) return "";
	const clean = String(accountNumber).trim();
	if (clean.length <= 4) {
		return "••••";
	}
	const last4 = clean.slice(-4);
	return `•••• •••• ${last4}`;
}

module.exports = {
	encrypt,
	decrypt,
	isEncrypted,
	maskAccountNumber,
	resolveKey,
};
