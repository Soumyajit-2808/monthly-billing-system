const path = require("node:path");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });
const { Resend } = require("resend");
const nodemailer = require("nodemailer");
const { redactSensitiveData } = require("../utils/sanitizer");

const mockSentEmails = [];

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

function getMockSentEmails() {
	return [...mockSentEmails];
}

function clearMockSentEmails() {
	mockSentEmails.length = 0;
}

module.exports = {
	sendVerificationOtp,
	getActiveProvider,
	getMockSentEmails,
	clearMockSentEmails,
};
