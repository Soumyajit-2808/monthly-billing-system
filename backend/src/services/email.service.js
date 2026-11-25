const path = require("node:path");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });
const { Resend } = require("resend");
const nodemailer = require("nodemailer");
const { redactSensitiveData } = require("../utils/sanitizer");

const mockSentEmails = [];

/**
 * Safely sanitizes an error message or string before logging,
 * ensuring that sensitive tokens or reset URLs are replaced with [REDACTED].
 */
function sanitizeErrorMessage(rawMessage, sensitiveTokens = []) {
	if (!rawMessage) return "";
	let message = typeof rawMessage === "string" ? rawMessage : (rawMessage.message || String(rawMessage));
	for (const token of sensitiveTokens) {
		if (typeof token === "string" && token.length > 0) {
			message = message.split(token).join("[REDACTED]");
		}
	}
	message = message.replace(/token=[a-zA-Z0-9._~-]+/gi, "token=[REDACTED]");
	return redactSensitiveData(message);
}

/**
 * Escapes HTML characters to prevent injection in generated email templates.
 */
function escapeHtml(str) {
	if (typeof str !== "string") return "";
	return str
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#039;");
}

/**
 * Resolves and validates the application base URL for generating outbound links.
 *
 * Rules:
 * - Production: requires an explicitly configured, valid HTTPS URL (process.env.APP_URL or process.env.FRONTEND_URL).
 *   Rejects missing, insecure (http://), or malformed URLs by throwing an Error.
 * - Development/Test: if APP_URL or FRONTEND_URL is provided, validates that it parses as a valid URL.
 *   If not configured, safely defaults to "http://localhost:5173".
 */
function resolveAppBaseUrl() {
	const rawUrl = process.env.APP_URL || process.env.FRONTEND_URL;
	const isProd = process.env.NODE_ENV === "production";

	if (isProd) {
		if (!rawUrl || typeof rawUrl !== "string" || rawUrl.trim() === "") {
			throw new Error("MISCONFIGURED_APP_URL: APP_URL must be explicitly configured in production environment.");
		}
		let parsed;
		try {
			parsed = new URL(rawUrl.trim());
		} catch (err) {
			throw new Error("MALFORMED_APP_URL: APP_URL is not a valid URL.");
		}
		if (parsed.protocol !== "https:") {
			throw new Error("INSECURE_APP_URL: APP_URL must use HTTPS protocol in production environment.");
		}
		return parsed.origin + (parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, ""));
	}

	// Non-production fallback
	if (rawUrl && typeof rawUrl === "string" && rawUrl.trim() !== "") {
		try {
			const parsed = new URL(rawUrl.trim());
			return parsed.origin + (parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, ""));
		} catch (err) {
			throw new Error("MALFORMED_APP_URL: Configured APP_URL is not a valid URL.");
		}
	}

	return "http://localhost:5173";
}

/**
 * Resolves the active email provider.
 * Allowed: 'resend', 'smtp', 'mock'.
 */
function getActiveProvider() {
	if (process.env.EMAIL_PROVIDER) {
		return process.env.EMAIL_PROVIDER.toLowerCase().trim();
	}
	if (process.env.RESEND_API_KEY) {
		return "resend";
	}
	return "mock";
}

/**
 * Sends a 6-digit verification OTP email through the configured provider.
 */
async function sendVerificationOtp(email, otp) {
	const provider = getActiveProvider();
	const fromAddress = process.env.EMAIL_FROM || "onboarding@resend.dev";
	const subject = "Verify your Monthly Billing System account";
	const html = `
		<h2>Email Verification</h2>
		<p>Your verification OTP is:</p>
		<h1>${otp}</h1>
		<p>This OTP will expire in 10 minutes.</p>
	`;

	// 1. Mock Provider (Strictly limited to development and test environments)
	if (provider === "mock") {
		if (process.env.NODE_ENV === "production") {
			throw new Error("Mock email provider is strictly forbidden in production");
		}
		const record = {
			id: `mock-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
			to: email,
			from: fromAddress,
			otp,
			sentAt: new Date().toISOString(),
		};
		mockSentEmails.push(record);
		return { id: record.id, status: "mock_delivered" };
	}

	// 2. SMTP Provider (Works with any standard free-tier transactional SMTP relay)
	if (provider === "smtp") {
		try {
			const transporter = nodemailer.createTransport({
				host: process.env.SMTP_HOST,
				port: process.env.SMTP_PORT
					? parseInt(process.env.SMTP_PORT, 10)
					: 587,
				secure: process.env.SMTP_SECURE === "true",
				auth: {
					user: process.env.SMTP_USER,
					pass: process.env.SMTP_PASS,
				},
			});

			const info = await transporter.sendMail({
				from: fromAddress,
				to: email,
				subject,
				html,
			});

			return { id: info.messageId, status: "smtp_delivered" };
		} catch (error) {
			console.error("SMTP delivery failure:", redactSensitiveData(error.message));
			throw new Error("Unable to deliver verification email. Please verify SMTP settings or try again later.");
		}
	}

	// 3. Resend Provider (Default cloud transactional API)
	if (provider === "resend") {
		if (!process.env.RESEND_API_KEY) {
			throw new Error("RESEND_API_KEY is not configured");
		}

		try {
			const resend = new Resend(process.env.RESEND_API_KEY);
			const { data, error } = await resend.emails.send({
				from: fromAddress,
				to: [email],
				subject,
				html,
			});

			if (error) {
				console.error("Resend API rejection:", redactSensitiveData(error.message || error));
				throw new Error(error.message || "Email delivery rejected by provider");
			}

			return data;
		} catch (error) {
			console.error("Resend delivery failure:", redactSensitiveData(error.message));
			throw new Error(error.message || "Failed to deliver verification email");
		}
	}

	throw new Error(`Unsupported email provider: '${provider}'. Allowed: 'resend', 'smtp', 'mock'.`);
}

/**
 * Sends a password reset email with a single-use token link through the configured provider.
 *
 * @param {string} email - Recipient email address
 * @param {string} resetToken - 256-bit hexadecimal reset token (raw)
 * @param {string} [userName] - Optional recipient display name
 * @returns {Promise<object>}
 */
async function sendPasswordResetEmail(email, resetToken, userName) {
	if (!email || typeof email !== "string" || !email.includes("@")) {
		throw new Error("INVALID_EMAIL: A valid recipient email address is required.");
	}
	if (!resetToken || typeof resetToken !== "string" || resetToken.trim() === "") {
		throw new Error("INVALID_RESET_TOKEN: A valid reset token is required.");
	}

	const provider = getActiveProvider();
	const fromAddress = process.env.EMAIL_FROM || "onboarding@resend.dev";
	const baseUrl = resolveAppBaseUrl();
	const resetUrl = `${baseUrl}/reset-password?token=${encodeURIComponent(resetToken.trim())}`;
	const safeName = escapeHtml(typeof userName === "string" && userName.trim() ? userName.trim() : "User");
	const subject = "Password Reset Request - Monthly Billing System";

	const html = `
		<h2>Password Reset Request</h2>
		<p>Hello ${safeName},</p>
		<p>An administrator has initiated a password reset for your account.</p>
		<p>Please click the link below to set a new password:</p>
		<p><a href="${resetUrl}">Reset My Password</a></p>
		<p>Or paste this link into your browser:</p>
		<p><code>${resetUrl}</code></p>
		<p>This password reset link is valid for <strong>1 hour</strong>.</p>
		<p>If you did not request or expect this reset, please contact your administrator immediately.</p>
	`;

	// 1. Mock Provider (Strictly limited to development and test environments)
	if (provider === "mock") {
		if (process.env.NODE_ENV === "production") {
			throw new Error("Mock email provider is strictly forbidden in production");
		}
		// Security: NEVER store or persist the raw token or complete reset URL
		const record = {
			id: `mock-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
			type: "password_reset",
			to: email,
			from: fromAddress,
			subject,
			sentAt: new Date().toISOString(),
			hasToken: Boolean(resetToken),
		};
		mockSentEmails.push(record);
		return { id: record.id, status: "mock_delivered" };
	}

	// 2. SMTP Provider (Works with any standard free-tier transactional SMTP relay)
	if (provider === "smtp") {
		try {
			const transporter = nodemailer.createTransport({
				host: process.env.SMTP_HOST,
				port: process.env.SMTP_PORT
					? parseInt(process.env.SMTP_PORT, 10)
					: 587,
				secure: process.env.SMTP_SECURE === "true",
				auth: {
					user: process.env.SMTP_USER,
					pass: process.env.SMTP_PASS,
				},
				connectionTimeout: process.env.SMTP_CONNECTION_TIMEOUT
					? parseInt(process.env.SMTP_CONNECTION_TIMEOUT, 10)
					: 10000,
				greetingTimeout: process.env.SMTP_GREETING_TIMEOUT
					? parseInt(process.env.SMTP_GREETING_TIMEOUT, 10)
					: 10000,
				socketTimeout: process.env.SMTP_SOCKET_TIMEOUT
					? parseInt(process.env.SMTP_SOCKET_TIMEOUT, 10)
					: 15000,
			});

			const info = await transporter.sendMail({
				from: fromAddress,
				to: email,
				subject,
				html,
			});

			return { id: info.messageId, status: "smtp_delivered" };
		} catch (error) {
			console.error("SMTP delivery failure:", sanitizeErrorMessage(error.message, [resetToken, resetUrl]));
			throw new Error("Unable to deliver password reset email. Please verify SMTP settings or try again later.");
		}
	}

	// 3. Resend Provider (Default cloud transactional API)
	if (provider === "resend") {
		if (!process.env.RESEND_API_KEY) {
			throw new Error("RESEND_API_KEY is not configured");
		}

		try {
			const resend = new Resend(process.env.RESEND_API_KEY);
			const { data, error } = await resend.emails.send({
				from: fromAddress,
				to: [email],
				subject,
				html,
			});

			if (error) {
				console.error("Resend API rejection:", sanitizeErrorMessage(error.message || error, [resetToken, resetUrl]));
				throw new Error(error.message || "Email delivery rejected by provider");
			}

			return data;
		} catch (error) {
			console.error("Resend delivery failure:", sanitizeErrorMessage(error.message, [resetToken, resetUrl]));
			throw new Error(error.message || "Failed to deliver password reset email");
		}
	}

	throw new Error(`Unsupported email provider: '${provider}'. Allowed: 'resend', 'smtp', 'mock'.`);
}

function getMockSentEmails() {
	return [...mockSentEmails];
}

function clearMockSentEmails() {
	mockSentEmails.length = 0;
}

module.exports = {
	sendVerificationOtp,
	sendPasswordResetEmail,
	getActiveProvider,
	getMockSentEmails,
	clearMockSentEmails,
	resolveAppBaseUrl,
};
