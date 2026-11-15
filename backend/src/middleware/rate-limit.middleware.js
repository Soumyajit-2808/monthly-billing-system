const rateLimit = require("express-rate-limit");

/**
 * Standard rate-limit handler returning a consistent JSON error response.
 */
function createRateLimitHandler(defaultMessage) {
	return (req, res, _next, options) => {
		res.status(options.statusCode).json({
			status: "error",
			message: options.message || defaultMessage,
		});
	};
}

// 1. Login Limiter: 10 attempts per 15 minutes per IP
const loginLimiter = rateLimit({
	windowMs: 15 * 60 * 1000,
	max: process.env.RATE_LIMIT_LOGIN_MAX
		? parseInt(process.env.RATE_LIMIT_LOGIN_MAX, 10)
		: 10,
	standardHeaders: true,
	legacyHeaders: false,
	message: "Too many login attempts. Please try again after 15 minutes.",
	handler: createRateLimitHandler("Too many login attempts. Please try again after 15 minutes."),
});

// 2. Registration Limiter: 10 attempts per hour per IP
const registerLimiter = rateLimit({
	windowMs: 60 * 60 * 1000,
	max: process.env.RATE_LIMIT_REGISTER_MAX
		? parseInt(process.env.RATE_LIMIT_REGISTER_MAX, 10)
		: 10,
	standardHeaders: true,
	legacyHeaders: false,
	message: "Too many registration attempts. Please try again after an hour.",
	handler: createRateLimitHandler("Too many registration attempts. Please try again after an hour."),
});

// 3. OTP Verification Limiter: 20 attempts per 15 minutes per IP
const verifyOtpLimiter = rateLimit({
	windowMs: 15 * 60 * 1000,
	max: process.env.RATE_LIMIT_VERIFY_OTP_MAX
		? parseInt(process.env.RATE_LIMIT_VERIFY_OTP_MAX, 10)
		: 20,
	standardHeaders: true,
	legacyHeaders: false,
	message: "Too many verification attempts. Please try again later.",
	handler: createRateLimitHandler("Too many verification attempts. Please try again later."),
});

// 4. OTP Resend Limiter: 5 attempts per 15 minutes per IP
const resendOtpLimiter = rateLimit({
	windowMs: 15 * 60 * 1000,
	max: process.env.RATE_LIMIT_RESEND_OTP_MAX
		? parseInt(process.env.RATE_LIMIT_RESEND_OTP_MAX, 10)
		: 5,
	standardHeaders: true,
	legacyHeaders: false,
	message: "Too many OTP resend requests. Please try again later.",
	handler: createRateLimitHandler("Too many OTP resend requests. Please try again later."),
});

// 5. Guest Summary Limiter: 60 calculation requests per minute per IP
const guestSummaryLimiter = rateLimit({
	windowMs: 60 * 1000,
	max: process.env.RATE_LIMIT_GUEST_SUMMARY_MAX
		? parseInt(process.env.RATE_LIMIT_GUEST_SUMMARY_MAX, 10)
		: 60,
	standardHeaders: true,
	legacyHeaders: false,
	message: "Too many calculation requests. Please slow down.",
	handler: createRateLimitHandler("Too many calculation requests. Please slow down."),
});

// 6. Bank Account Limiter: 30 requests per 15 minutes per IP
const bankAccountLimiter = rateLimit({
	windowMs: 15 * 60 * 1000,
	max: process.env.RATE_LIMIT_BANK_ACCOUNT_MAX
		? parseInt(process.env.RATE_LIMIT_BANK_ACCOUNT_MAX, 10)
		: 30,
	standardHeaders: true,
	legacyHeaders: false,
	message: "Too many bank account retrieval requests. Please try again later.",
	handler: createRateLimitHandler("Too many bank account retrieval requests. Please try again later."),
});

module.exports = {
	loginLimiter,
	registerLimiter,
	verifyOtpLimiter,
	resendOtpLimiter,
	guestSummaryLimiter,
	bankAccountLimiter,
};
