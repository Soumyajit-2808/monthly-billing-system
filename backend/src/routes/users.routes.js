const express = require("express");
const bcrypt = require("bcrypt");
const validator = require("validator");
const pool = require("../../db");
const { generateOtp } = require("../utils/otp");
const { sendVerificationOtp } = require("../services/email.service");
const { generateToken } = require("../utils/jwt");
const { authenticateToken } = require("../middleware/auth.middleware");
const { encrypt, decrypt, maskAccountNumber, resolveKey } = require("../utils/crypto");
const { redactSensitiveData } = require("../utils/sanitizer");
const {
	loginLimiter,
	registerLimiter,
	verifyOtpLimiter,
	resendOtpLimiter,
	bankAccountLimiter,
} = require("../middleware/rate-limit.middleware");

const router = express.Router();

router.post("/register", registerLimiter, async (req, res) => {
	const { name, email, password } = req.body;

	if (!name || !email || !password) {
		return res.status(400).json({
			status: "error",
			message: "Name, email and password are required",
		});
	}

	const cleanEmail = String(email).trim().toLowerCase();
	if (!validator.isEmail(cleanEmail)) {
		return res.status(400).json({
			status: "error",
			message: "Please provide a valid email address",
		});
	}

	if (typeof password !== "string" || password.length < 8) {
		return res.status(400).json({
			status: "error",
			message: "Password must be at least 8 characters long",
		});
	}

	try {
		const passwordHash = await bcrypt.hash(password, 12);

		const otp = generateOtp();
		const otpHash = await bcrypt.hash(otp, 10);

		const otpExpiresAt = new Date(Date.now() + 10 * 60 * 1000);

		const result = await pool.query(
			`INSERT INTO users (
			name,
			email,
			password_hash,
			verification_otp_hash,
			verification_otp_expires_at,
			verification_otp_sent_at
			)
			VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
			RETURNING id, name, email, email_verified`,
			[
				name.trim(),
				cleanEmail,
				passwordHash,
				otpHash,
				otpExpiresAt,
			],
		);
		await sendVerificationOtp(cleanEmail, otp);

		res.status(201).json({
			status: "ok",
			message: "Registration successful. Verify your email with the OTP.",
			user: result.rows[0],
		});
	} catch (error) {
		if (error.code === "23505") {
			return res.status(409).json({
				status: "error",
				message: "Email already registered",
			});
		}

		console.error("Registration failed:", redactSensitiveData(error.message));

		res.status(500).json({
			status: "error",
			message: "Registration failed",
		});
	}
});

router.post("/login", loginLimiter, async (req, res) => {
	const { email, password } = req.body;

	if (!email || !password) {
		return res.status(400).json({
			status: "error",
			message: "Email and password are required",
		});
	}

	const cleanEmail = String(email).trim().toLowerCase();
	if (!validator.isEmail(cleanEmail)) {
		return res.status(400).json({
			status: "error",
			message: "Please provide a valid email address",
		});
	}

	try {
		const result = await pool.query(
			`SELECT id, name, email, password_hash, email_verified
             FROM users
             WHERE LOWER(email) = $1`,
			[cleanEmail],
		);

		if (result.rows.length === 0) {
			return res.status(401).json({
				status: "error",
				message: "Invalid email or password",
			});
		}

		const user = result.rows[0];

		if (!user.email_verified) {
			return res.status(403).json({
				status: "error",
				message: "Please verify your email before logging in",
			});
		}

		const passwordMatches = await bcrypt.compare(
			password,
			user.password_hash,
		);

		if (!passwordMatches) {
			return res.status(401).json({
				status: "error",
				message: "Invalid email or password",
			});
		}

		const token = generateToken(user);

		return res.json({
			status: "ok",
			message: "Login successful",
			token,
			user: {
				id: user.id,
				name: user.name,
				email: user.email,
			},
		});
	} catch (error) {
		console.error("Login failed:", error.message);

		return res.status(500).json({
			status: "error",
			message: "Login failed",
		});
	}
});

router.post("/verify-email", verifyOtpLimiter, async (req, res) => {
	const { email, otp } = req.body;

	if (!email || !otp) {
		return res.status(400).json({
			status: "error",
			message: "Email and OTP are required",
		});
	}

	const cleanEmail = String(email).trim().toLowerCase();
	const cleanOtp = String(otp).trim();

	if (!validator.isEmail(cleanEmail)) {
		return res.status(400).json({
			status: "error",
			message: "Please provide a valid email address",
		});
	}

	if (!/^\d{6}$/.test(cleanOtp)) {
		return res.status(400).json({
			status: "error",
			message: "OTP must be a 6-digit number",
		});
	}

	try {
		const result = await pool.query(
			`SELECT
				id,
				email_verified,
				verification_otp_hash,
				verification_otp_expires_at,
				verification_otp_attempts
			FROM users
			WHERE LOWER(email) = $1`,
			[cleanEmail],
		);

		if (result.rows.length === 0) {
			return res.status(404).json({
				status: "error",
				message: "User not found",
			});
		}

		const user = result.rows[0];

		if (user.email_verified) {
			return res.status(400).json({
				status: "error",
				message: "Email is already verified",
			});
		}

		if (!user.verification_otp_hash || !user.verification_otp_expires_at) {
			return res.status(400).json({
				status: "error",
				message: "No active verification OTP",
			});
		}
		if (user.verification_otp_attempts >= 5) {
			return res.status(400).json({
				status: "error",
				message:
					"Too many incorrect attempts. Please request a new OTP.",
			});
		}

		if (new Date() > new Date(user.verification_otp_expires_at)) {
			return res.status(400).json({
				status: "error",
				message: "OTP has expired",
			});
		}

		const otpMatches = await bcrypt.compare(
			cleanOtp,
			user.verification_otp_hash,
		);

		if (!otpMatches) {
			await pool.query(
				`UPDATE users
				 SET verification_otp_attempts = verification_otp_attempts + 1
				 WHERE id = $1`,
				[user.id],
			);

			return res.status(400).json({
				status: "error",
				message: "Invalid OTP",
			});
		}

		await pool.query(
			`UPDATE users
			 SET
				email_verified = TRUE,
				verification_otp_hash = NULL,
				verification_otp_expires_at = NULL,
				verification_otp_attempts = 0
			 WHERE id = $1`,
			[user.id],
		);

		return res.json({
			status: "ok",
			message: "Email verified successfully",
		});
	} catch (error) {
		console.error("Email verification failed:", error.message);

		return res.status(500).json({
			status: "error",
			message: "Email verification failed",
		});
	}
});

router.post("/resend-verification", resendOtpLimiter, async (req, res) => {
	const { email } = req.body;

	if (!email) {
		return res.status(400).json({
			status: "error",
			message: "Email is required",
		});
	}

	const cleanEmail = String(email).trim().toLowerCase();
	if (!validator.isEmail(cleanEmail)) {
		return res.status(400).json({
			status: "error",
			message: "Please provide a valid email address",
		});
	}

	const client = await pool.connect();
	try {
		await client.query("BEGIN");

		// Atomic row-level lock ensures concurrent requests cannot bypass the cooldown check
		const result = await client.query(
			`SELECT id, email_verified, verification_otp_sent_at
             FROM users
             WHERE LOWER(email) = $1
             FOR UPDATE`,
			[cleanEmail],
		);

		if (result.rows.length === 0) {
			await client.query("ROLLBACK");
			return res.status(404).json({
				status: "error",
				message: "User not found",
			});
		}

		const user = result.rows[0];

		if (user.email_verified) {
			await client.query("ROLLBACK");
			return res.status(400).json({
				status: "error",
				message: "Email is already verified",
			});
		}

		// Enforce 60-second database-backed cooldown under row lock
		if (user.verification_otp_sent_at) {
			const lastSentTime = new Date(user.verification_otp_sent_at).getTime();
			const elapsedSeconds = Math.floor((Date.now() - lastSentTime) / 1000);
			const COOLDOWN_SECONDS = 60;

			if (elapsedSeconds < COOLDOWN_SECONDS) {
				await client.query("ROLLBACK");
				const remainingSeconds = COOLDOWN_SECONDS - elapsedSeconds;
				return res.status(429).json({
					status: "error",
					message: `Please wait ${remainingSeconds} seconds before requesting a new OTP.`,
					remainingSeconds,
				});
			}
		}

		const otp = generateOtp();
		const otpHash = await bcrypt.hash(otp, 10);
		const otpExpiresAt = new Date(Date.now() + 10 * 60 * 1000);

		// Atomically update timestamp, reset attempts, and set new OTP under the lock
		await client.query(
			`UPDATE users
             SET
                verification_otp_hash = $1,
                verification_otp_expires_at = $2,
                verification_otp_attempts = 0,
                verification_otp_sent_at = CURRENT_TIMESTAMP
             WHERE id = $3`,
			[otpHash, otpExpiresAt, user.id],
		);

		await client.query("COMMIT");

		// Deliver email after transaction is safely committed
		await sendVerificationOtp(cleanEmail, otp);

		return res.json({
			status: "ok",
			message: "A new verification OTP has been sent to your email",
		});
	} catch (error) {
		await client.query("ROLLBACK").catch(() => {});
		console.error("Resend verification failed:", redactSensitiveData(error.message));

		return res.status(500).json({
			status: "error",
			message: "Failed to resend verification OTP",
		});
	} finally {
		client.release();
	}
});

router.get("/profile", authenticateToken, async (req, res) => {
	try {
		const result = await pool.query(
			`SELECT
				u.id AS user_id,
				u.name AS account_name,
				u.email,
				p.centre_name,
				p.centre_no,
				p.awc_code,
				p.worker_name,
				p.project_name,
				p.gram_panchayat,
				p.block,
				p.district,
				p.bank_account_number,
				p.bank_name,
				p.branch_name,
				p.ifsc_code,
				COALESCE(p.language_preference, 'bn') AS language_preference,
				COALESCE(p.digit_preference, 'en') AS digit_preference,
				p.updated_at
			FROM users u
			LEFT JOIN user_profiles p ON u.id = p.user_id
			WHERE u.id = $1`,
			[req.user.userId],
		);

		if (result.rows.length === 0) {
			return res.status(404).json({
				status: "error",
				message: "User not found",
			});
		}

		const rawProfile = result.rows[0];
		let maskedAccount = "";
		let bankAccountStatus = "empty";

		if (rawProfile.bank_account_number) {
			try {
				const decrypted = decrypt(rawProfile.bank_account_number);
				maskedAccount = maskAccountNumber(decrypted);
				bankAccountStatus = "configured";
			} catch (decryptErr) {
				console.error("Bank account decryption failed during profile load:", redactSensitiveData(decryptErr.message));
				maskedAccount = "[Unavailable]";
				bankAccountStatus = "decryption_failed";
			}
		}

		// Ensure raw ciphertext / plaintext is NEVER exposed in ordinary profile retrieval
		const { bank_account_number: _, ...safeProfile } = rawProfile;

		return res.json({
			status: "ok",
			profile: {
				...safeProfile,
				bank_account_number: maskedAccount,
				bank_account_masked: maskedAccount,
				bank_account_status: bankAccountStatus,
			},
		});
	} catch (error) {
		console.error("Fetch profile failed:", redactSensitiveData(error.message));
		return res.status(500).json({
			status: "error",
			message: "Failed to fetch user profile",
		});
	}
});

/**
 * Dedicated authenticated, owner-scoped endpoint to retrieve decrypted bank account number
 * strictly for authorized Form 2 reimbursement PDF generation.
 * Enforces no-store cache headers, rate-limiting, and owner isolation.
 */
router.get("/profile/bank-account", bankAccountLimiter, authenticateToken, async (req, res) => {
	res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
	res.setHeader("Pragma", "no-cache");
	res.setHeader("Expires", "0");

	try {
		const result = await pool.query(
			"SELECT bank_account_number FROM user_profiles WHERE user_id = $1",
			[req.user.userId],
		);

		if (result.rows.length === 0 || !result.rows[0].bank_account_number) {
			return res.json({
				status: "ok",
				bank_account_number: "",
			});
		}

		const rawAccount = result.rows[0].bank_account_number;
		try {
			const decryptedAccount = decrypt(rawAccount);
			return res.json({
				status: "ok",
				bank_account_number: decryptedAccount,
			});
		} catch (decryptErr) {
			console.error("Decryption failed for bank account retrieval:", redactSensitiveData(decryptErr.message));
			return res.status(500).json({
				status: "error",
				message: "Failed to decrypt bank account. Please verify encryption key configuration.",
			});
		}
	} catch (error) {
		console.error("Fetch bank account failed:", redactSensitiveData(error.message));
		return res.status(500).json({
			status: "error",
			message: "Failed to retrieve bank account",
		});
	}
});

router.put("/profile", authenticateToken, async (req, res) => {
	const {
		centre_name,
		centre_no,
		awc_code,
		worker_name,
		project_name,
		gram_panchayat,
		block,
		district,
		bank_account_number,
		bank_name,
		branch_name,
		ifsc_code,
		language_preference,
		digit_preference,
	} = req.body;

	if (language_preference !== undefined && !["bn", "en"].includes(language_preference)) {
		return res.status(400).json({
			status: "error",
			message: "Invalid language preference. Allowed: 'bn', 'en'",
		});
	}

	if (digit_preference !== undefined && !["en", "bn"].includes(digit_preference)) {
		return res.status(400).json({
			status: "error",
			message: "Invalid digit preference. Allowed: 'en', 'bn'",
		});
	}

	try {
		const existingRes = await pool.query(
			"SELECT * FROM user_profiles WHERE user_id = $1",
			[req.user.userId],
		);
		const existing = existingRes.rows[0];

		// Bank Account Number: strict validation & AES-256-GCM encryption
		let finalBankAccountNumber = existing?.bank_account_number ?? null;
		if (req.body.hasOwnProperty("bank_account_number")) {
			const rawAcc = req.body.bank_account_number;
			if (rawAcc === null || rawAcc === "") {
				finalBankAccountNumber = null;
			} else {
				const cleanAcc = String(rawAcc).trim();
				// If the submitted value is the existing masked representation or unavailable placeholder, preserve the current encrypted value
				if (cleanAcc.includes("•") || cleanAcc.includes("X") || cleanAcc === "[Unavailable]") {
					finalBankAccountNumber = existing?.bank_account_number ?? null;
				} else {
					if (!/^\d{9,18}$/.test(cleanAcc)) {
						return res.status(400).json({
							status: "error",
							message: "Bank account number must be between 9 and 18 digits",
						});
					}
					// Verify valid encryption configuration before attempting write
					try {
						resolveKey();
					} catch (keyErr) {
						return res.status(500).json({
							status: "error",
							message: "Encryption service configuration error. Cannot process bank account.",
						});
					}
					finalBankAccountNumber = encrypt(cleanAcc);
				}
			}
		}

		// IFSC Code: strict format validation (11 characters: 4 letters, 0, 6 alphanumeric)
		let finalIfscCode = existing?.ifsc_code ?? null;
		if (req.body.hasOwnProperty("ifsc_code")) {
			const rawIfsc = req.body.ifsc_code;
			if (rawIfsc === null || rawIfsc === "") {
				finalIfscCode = null;
			} else {
				const cleanIfsc = String(rawIfsc).trim().toUpperCase();
				if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(cleanIfsc)) {
					return res.status(400).json({
						status: "error",
						message: "Invalid IFSC code format (expected 11 alphanumeric characters, e.g. SBIN0001409)",
					});
				}
				finalIfscCode = cleanIfsc;
			}
		}

		const finalCentreName = req.body.hasOwnProperty("centre_name")
			? centre_name
			: (existing?.centre_name ?? null);
		const finalCentreNo = req.body.hasOwnProperty("centre_no")
			? centre_no
			: (existing?.centre_no ?? null);
		const finalAwcCode = req.body.hasOwnProperty("awc_code")
			? awc_code
			: (existing?.awc_code ?? null);
		const finalWorkerName = req.body.hasOwnProperty("worker_name")
			? worker_name
			: (existing?.worker_name ?? null);
		const finalProjectName = req.body.hasOwnProperty("project_name")
			? project_name
			: (existing?.project_name ?? null);
		const finalGramPanchayat = req.body.hasOwnProperty("gram_panchayat")
			? gram_panchayat
			: (existing?.gram_panchayat ?? null);
		const finalBlock = req.body.hasOwnProperty("block")
			? block
			: (existing?.block ?? null);
		const finalDistrict = req.body.hasOwnProperty("district")
			? district
			: (existing?.district ?? null);
		const finalBankName = req.body.hasOwnProperty("bank_name")
			? bank_name
			: (existing?.bank_name ?? null);
		const finalBranchName = req.body.hasOwnProperty("branch_name")
			? branch_name
			: (existing?.branch_name ?? null);
		const finalLanguagePreference = req.body.hasOwnProperty("language_preference")
			? language_preference
			: (existing?.language_preference ?? "bn");
		const finalDigitPreference = req.body.hasOwnProperty("digit_preference")
			? digit_preference
			: (existing?.digit_preference ?? "en");

		const result = await pool.query(
			`INSERT INTO user_profiles (
				user_id,
				centre_name,
				centre_no,
				awc_code,
				worker_name,
				project_name,
				gram_panchayat,
				block,
				district,
				bank_account_number,
				bank_name,
				branch_name,
				ifsc_code,
				language_preference,
				digit_preference,
				updated_at
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, CURRENT_TIMESTAMP)
			ON CONFLICT (user_id)
			DO UPDATE SET
				centre_name = EXCLUDED.centre_name,
				centre_no = EXCLUDED.centre_no,
				awc_code = EXCLUDED.awc_code,
				worker_name = EXCLUDED.worker_name,
				project_name = EXCLUDED.project_name,
				gram_panchayat = EXCLUDED.gram_panchayat,
				block = EXCLUDED.block,
				district = EXCLUDED.district,
				bank_account_number = EXCLUDED.bank_account_number,
				bank_name = EXCLUDED.bank_name,
				branch_name = EXCLUDED.branch_name,
				ifsc_code = EXCLUDED.ifsc_code,
				language_preference = EXCLUDED.language_preference,
				digit_preference = EXCLUDED.digit_preference,
				updated_at = CURRENT_TIMESTAMP
			RETURNING *`,
			[
				req.user.userId,
				finalCentreName,
				finalCentreNo,
				finalAwcCode,
				finalWorkerName,
				finalProjectName,
				finalGramPanchayat,
				finalBlock,
				finalDistrict,
				finalBankAccountNumber,
				finalBankName,
				finalBranchName,
				finalIfscCode,
				finalLanguagePreference,
				finalDigitPreference,
			],
		);

		const updated = result.rows[0];
		let maskedAccount = "";
		let bankAccountStatus = "empty";
		if (updated.bank_account_number) {
			try {
				const decrypted = decrypt(updated.bank_account_number);
				maskedAccount = maskAccountNumber(decrypted);
				bankAccountStatus = "configured";
			} catch (decryptErr) {
				console.error("Bank account decryption failed after profile update:", redactSensitiveData(decryptErr.message));
				maskedAccount = "[Unavailable]";
				bankAccountStatus = "decryption_failed";
			}
		}

		// Ensure raw ciphertext / plaintext is NEVER exposed in profile responses
		const { bank_account_number: _, ...safeUpdated } = updated;

		return res.json({
			status: "ok",
			message: "Profile updated successfully",
			profile: {
				...safeUpdated,
				bank_account_number: maskedAccount,
				bank_account_masked: maskedAccount,
				bank_account_status: bankAccountStatus,
			},
		});
	} catch (error) {
		console.error("Update profile failed:", redactSensitiveData(error.message));
		return res.status(500).json({
			status: "error",
			message: "Failed to update profile",
		});
	}
});

module.exports = router;
