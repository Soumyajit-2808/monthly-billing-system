const express = require("express");
const crypto = require("node:crypto");
const bcrypt = require("bcrypt");
const validator = require("validator");
const defaultPool = require("../../db");
const { generateOtp } = require("../utils/otp");
const { sendVerificationOtp } = require("../services/email.service");
const { generateToken } = require("../utils/jwt");
const {
	authenticateToken,
	requireActiveUser: defaultRequireActiveUser,
	createRequireActiveUser,
} = require("../middleware/auth.middleware");
const { redactSensitiveData } = require("../utils/sanitizer");
const {
	loginLimiter,
	registerLimiter,
	verifyOtpLimiter,
	resendOtpLimiter,
	passwordChangeLimiter,
	passwordResetConfirmLimiter,
} = require("../middleware/rate-limit.middleware");

function createUsersRouter(dbPool = defaultPool) {
	const router = express.Router();
	const requireActiveUser = createRequireActiveUser(dbPool);
	const pool = dbPool;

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

	const client = await pool.connect();
	let committed = false;
	try {
		await client.query("BEGIN");

		const existing = await client.query(
			`SELECT id, email_verified
			 FROM users
			 WHERE LOWER(email) = $1
			 FOR UPDATE`,
			[cleanEmail],
		);

		if (existing.rows.length > 0) {
			await client.query("ROLLBACK");
			if (!existing.rows[0].email_verified) {
				return res.status(409).json({
					status: "error",
					code: "EMAIL_UNVERIFIED",
					message: "This email is already registered but not verified yet. Please verify your email or request a new OTP.",
				});
			}
			return res.status(409).json({
				status: "error",
				message: "Email already registered",
			});
		}

		const passwordHash = await bcrypt.hash(password, 12);

		const otp = generateOtp();
		const otpHash = await bcrypt.hash(otp, 10);

		const otpExpiresAt = new Date(Date.now() + 10 * 60 * 1000);

		const result = await client.query(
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

		try {
			await sendVerificationOtp(cleanEmail, otp);
		} catch (emailErr) {
			await client.query("ROLLBACK").catch(() => {});
			console.error("Registration email delivery failed:", redactSensitiveData(emailErr.message));
			return res.status(502).json({
				status: "error",
				code: "EMAIL_DELIVERY_FAILED",
				message: "Unable to deliver verification email. Your account was not created; please verify email provider settings or try again later.",
			});
		}

		await client.query("COMMIT");
		committed = true;

		return res.status(201).json({
			status: "ok",
			message: "Registration successful. Verify your email with the OTP.",
			user: result.rows[0],
		});
	} catch (error) {
		if (!committed) {
			await client.query("ROLLBACK").catch(() => {});
		}
		if (error.code === "23505") {
			return res.status(409).json({
				status: "error",
				message: "Email already registered",
			});
		}

		console.error("Registration failed:", redactSensitiveData(error.message));

		return res.status(500).json({
			status: "error",
			message: "Registration failed",
		});
	} finally {
		client.release();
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
			`SELECT id, name, email, password_hash, email_verified, is_active, token_version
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
				code: "EMAIL_NOT_VERIFIED",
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

		if (user.is_active !== true) {
			return res.status(403).json({
				status: "error",
				message: "Account is inactive",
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

// Accept both canonical /verify-email and alias /verify-otp for seamless compatibility
router.post(["/verify-email", "/verify-otp"], verifyOtpLimiter, async (req, res) => {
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
			`SELECT id, email_verified, verification_otp_hash, verification_otp_expires_at, verification_otp_attempts, verification_otp_sent_at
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

		// Deliver email after transaction is safely committed; compensate if delivery fails
		try {
			await sendVerificationOtp(cleanEmail, otp);
		} catch (emailErr) {
			console.error("Resend verification email delivery failed:", redactSensitiveData(emailErr.message));
			await pool.query(
				`UPDATE users
                 SET
                    verification_otp_hash = $1,
                    verification_otp_expires_at = $2,
                    verification_otp_attempts = $3,
                    verification_otp_sent_at = $4
                 WHERE id = $5 AND verification_otp_hash = $6`,
				[
					user.verification_otp_hash,
					user.verification_otp_expires_at,
					user.verification_otp_attempts ?? 0,
					user.verification_otp_sent_at,
					user.id,
					otpHash,
				],
			).catch((compErr) => {
				console.error("OTP compensation failed:", redactSensitiveData(compErr.message));
			});
			return res.status(502).json({
				status: "error",
				code: "EMAIL_DELIVERY_FAILED",
				message: "Unable to deliver verification email. Please verify email provider settings or try again later.",
			});
		}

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

router.get("/profile", authenticateToken, requireActiveUser, async (req, res) => {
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

		return res.json({
			status: "ok",
			profile: result.rows[0],
		});
	} catch (error) {
		console.error("Fetch profile failed:", redactSensitiveData(error.message));
		return res.status(500).json({
			status: "error",
			message: "Failed to fetch user profile",
		});
	}
});

router.put("/profile", authenticateToken, requireActiveUser, async (req, res) => {
	const {
		centre_name,
		centre_no,
		awc_code,
		worker_name,
		project_name,
		gram_panchayat,
		block,
		district,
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
				language_preference,
				digit_preference,
				updated_at
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, CURRENT_TIMESTAMP)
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
				finalLanguagePreference,
				finalDigitPreference,
			],
		);

		return res.json({
			status: "ok",
			message: "Profile updated successfully",
			profile: result.rows[0],
		});
	} catch (error) {
		console.error("Update profile failed:", redactSensitiveData(error.message));
		return res.status(500).json({
			status: "error",
			message: "Failed to update profile",
		});
	}
});

	// =========================================================================
	// AUTHENTICATED PASSWORD CHANGE (POST /change-password)
	// =========================================================================
	router.post(
		"/change-password",
		passwordChangeLimiter,
		authenticateToken,
		requireActiveUser,
		async (req, res) => {
			const { currentPassword, newPassword, confirmPassword } = req.body || {};

			if (!currentPassword || !newPassword || !confirmPassword) {
				return res.status(400).json({
					status: "error",
					message: "Current password, new password, and confirm password are required",
				});
			}

			if (
				typeof currentPassword !== "string" ||
				typeof newPassword !== "string" ||
				typeof confirmPassword !== "string"
			) {
				return res.status(400).json({
					status: "error",
					message: "Password fields must be strings",
				});
			}

			if (newPassword !== confirmPassword) {
				return res.status(400).json({
					status: "error",
					message: "New password and confirm password do not match",
				});
			}

			if (newPassword.length < 8) {
				return res.status(400).json({
					status: "error",
					message: "Password must be at least 8 characters long",
				});
			}

			if (currentPassword === newPassword) {
				return res.status(400).json({
					status: "error",
					message: "New password must be different from current password",
				});
			}

			let client;
			try {
				client = await dbPool.connect();
				await client.query("BEGIN");

				// 1. Lock user row inside transaction
				const userRes = await client.query(
					`SELECT id, email, password_hash, is_active, token_version
					 FROM public.users
					 WHERE id = $1
					 FOR UPDATE`,
					[req.user.userId],
				);

				if (userRes.rows.length === 0) {
					await client.query("ROLLBACK");
					return res.status(403).json({
						status: "error",
						message: "Account is inactive",
					});
				}

				const user = userRes.rows[0];

				if (user.is_active !== true) {
					await client.query("ROLLBACK");
					return res.status(403).json({
						status: "error",
						message: "Account is inactive",
					});
				}

				// 2. Verify current password with bcrypt
				const isPasswordValid = await bcrypt.compare(currentPassword, user.password_hash);
				if (!isPasswordValid) {
					await client.query("ROLLBACK");
					return res.status(401).json({
						status: "error",
						message: "Current password is incorrect",
					});
				}

				// 3. Hash new password with bcrypt (cost factor 12)
				const newPasswordHash = await bcrypt.hash(newPassword, 12);

				// 4. Atomic update and token_version increment
				const updateRes = await client.query(
					`UPDATE public.users
					 SET password_hash = $1,
					     password_changed_at = CURRENT_TIMESTAMP,
					     token_version = token_version + 1
					 WHERE id = $2
					 RETURNING id, email, token_version`,
					[newPasswordHash, user.id],
				);

				const updatedUser = updateRes.rows[0];

				// 5. Record immutable audit log event
				await client.query(
					`INSERT INTO public.admin_audit_log (
						actor_user_id,
						actor_attribution_type,
						operation,
						target_user_id,
						old_data,
						new_data,
						reason
					) VALUES (
						$1,
						'APPLICATION',
						'USER_PASSWORD_CHANGE',
						$1,
						'{}'::jsonb,
						jsonb_build_object('password_changed_at', CURRENT_TIMESTAMP),
						'User self-service password update'
					)`,
					[user.id],
				);

				await client.query("COMMIT");

				// 6. Issue fresh JWT containing incremented tokenVersion
				const token = generateToken(updatedUser);

				return res.status(200).json({
					status: "ok",
					message: "Password changed successfully",
					token,
				});
			} catch (error) {
				if (client) {
					try {
						await client.query("ROLLBACK");
					} catch (rbError) {
						// Suppress secondary rollback error
					}
				}
				console.error("Password change failed:", redactSensitiveData(error.message));
				return res.status(500).json({
					status: "error",
					message: "Failed to change password",
				});
			} finally {
				if (client) {
					client.release();
				}
			}
		},
	);

	// =========================================================================
	// PASSWORD RESET CONFIRMATION (POST /reset-password/confirm)
	// =========================================================================
	router.post(
		"/reset-password/confirm",
		passwordResetConfirmLimiter,
		async (req, res) => {
			const { token, newPassword, confirmPassword } = req.body || {};

			if (!token || !newPassword) {
				return res.status(400).json({
					status: "error",
					message: "Reset token and new password are required",
				});
			}

			if (typeof token !== "string" || typeof newPassword !== "string") {
				return res.status(400).json({
					status: "error",
					message: "Token and password fields must be strings",
				});
			}

			const cleanToken = token.trim();
			if (cleanToken.length === 0) {
				return res.status(400).json({
					status: "error",
					message: "Reset token cannot be empty",
				});
			}

			if (newPassword.length < 8) {
				return res.status(400).json({
					status: "error",
					message: "New password must be at least 8 characters long",
				});
			}

			if (confirmPassword !== undefined && (typeof confirmPassword !== "string" || newPassword !== confirmPassword)) {
				return res.status(400).json({
					status: "error",
					message: "New password and confirmation do not match",
				});
			}

			const tokenHash = crypto.createHash("sha256").update(cleanToken).digest("hex");

			let client;
			try {
				client = await pool.connect();
				await client.query("BEGIN");

				// 1. Look up and lock matching user row
				const userRes = await client.query(
					`SELECT id, email, is_active, password_reset_expires_at, token_version
					 FROM public.users
					 WHERE password_reset_token_hash = $1
					 FOR UPDATE`,
					[tokenHash],
				);

				if (userRes.rows.length === 0) {
					await client.query("ROLLBACK");
					return res.status(400).json({
						status: "error",
						message: "Invalid or expired password reset link",
					});
				}

				const user = userRes.rows[0];

				// 2. Expiry check
				if (!user.password_reset_expires_at || new Date(user.password_reset_expires_at) <= new Date()) {
					await client.query("ROLLBACK");
					return res.status(400).json({
						status: "error",
						message: "Invalid or expired password reset link",
					});
				}

				// 3. Inactive account check (Milestone 8E-4 contract: HTTP 403)
				if (user.is_active !== true) {
					await client.query("ROLLBACK");
					return res.status(403).json({
						status: "error",
						message: "Account is inactive",
					});
				}

				// 4. Hash new password with bcrypt (cost factor 12)
				const passwordHash = await bcrypt.hash(newPassword, 12);

				// 5. Atomic update: password, clear reset token & expiry, increment token_version, password_changed_at
				await client.query(
					`UPDATE public.users
					 SET password_hash = $1,
					     password_reset_token_hash = NULL,
					     password_reset_expires_at = NULL,
					     password_changed_at = CURRENT_TIMESTAMP,
					     token_version = token_version + 1
					 WHERE id = $2`,
					[passwordHash, user.id],
				);

				// 6. Record immutable audit log event inside transaction
				const metadata = {
					ip: req.ip,
					userAgent: req.get("user-agent") || null,
					endpoint: req.originalUrl,
				};

				await client.query(
					`INSERT INTO public.admin_audit_log (
						actor_user_id,
						actor_attribution_type,
						operation,
						target_user_id,
						old_data,
						new_data,
						reason,
						metadata
					) VALUES ($1, 'APPLICATION', $2, $3, NULL, $4, $5, $6)`,
					[
						user.id,
						"USER_PASSWORD_RESET_COMPLETED",
						user.id,
						JSON.stringify({ password_changed_at: new Date().toISOString() }),
						"Password reset completed via token confirmation",
						JSON.stringify(metadata),
					],
				);

				await client.query("COMMIT");

				return res.status(200).json({
					status: "ok",
					message: "Password has been reset successfully. Please log in with your new password.",
				});
			} catch (error) {
				if (client) {
					try {
						await client.query("ROLLBACK");
					} catch {
						// Suppress secondary rollback error
					}
				}
				console.error("Password reset confirmation failed:", redactSensitiveData(error.message));
				return res.status(500).json({
					status: "error",
					message: "Failed to reset password",
				});
			} finally {
				if (client) {
					client.release();
				}
			}
		},
	);

	// =========================================================================
	// ACCOUNT-LEVEL QUICK FILL ATTENDANCE DEFAULTS
	// Strictly scoped to authenticated req.user.userId (ignores any client user_id).
	// Stored separately from daily_records.
	// =========================================================================
	const QUICK_FILL_FIELDS = [
		"pregnant_mothers",
		"lactating_mothers",
		"boys_6m_3y",
		"girls_6m_3y",
		"boys_3y_6y",
		"girls_3y_6y",
	];

	function parseOptionalNonNegInt(raw) {
		if (raw === undefined || raw === null || raw === "") {
			return { valid: true, value: null };
		}
		if (typeof raw === "boolean" || typeof raw === "object") {
			return { valid: false };
		}
		if (typeof raw === "string" && raw.trim() === "") {
			return { valid: true, value: null };
		}
		if (typeof raw !== "number" && typeof raw !== "string") {
			return { valid: false };
		}
		const num = Number(raw);
		if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0) {
			return { valid: false };
		}
		return { valid: true, value: num };
	}

	router.get("/quick-fill-defaults", authenticateToken, requireActiveUser, async (req, res) => {
		const userId = req.user.userId;
		try {
			const result = await pool.query(
				`SELECT
					pregnant_mothers,
					lactating_mothers,
					boys_6m_3y,
					girls_6m_3y,
					boys_3y_6y,
					girls_3y_6y,
					updated_at
				 FROM user_quick_fill_defaults
				 WHERE user_id = $1`,
				[userId],
			);

			if (result.rows.length === 0) {
				return res.json({ status: "ok", defaults: null });
			}

			return res.json({ status: "ok", defaults: result.rows[0] });
		} catch (error) {
			if (error && error.code === "42P01") {
				return res.json({ status: "ok", defaults: null, migrationPending: true });
			}
			console.error("Load quick fill defaults failed:", redactSensitiveData(error.message));
			return res.status(500).json({ status: "error", message: "Failed to load Quick Fill defaults" });
		}
	});

	router.put("/quick-fill-defaults", authenticateToken, requireActiveUser, async (req, res) => {
		const userId = req.user.userId;
		const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
		const sanitized = {};
		let hasAnyValue = false;

		for (const field of QUICK_FILL_FIELDS) {
			const parsed = parseOptionalNonNegInt(body[field]);
			if (!parsed.valid) {
				return res.status(400).json({
					status: "error",
					message: `${field} must be a non-negative integer or blank`,
				});
			}
			sanitized[field] = parsed.value;
			if (parsed.value !== null) {
				hasAnyValue = true;
			}
		}

		if (!hasAnyValue) {
			return res.status(400).json({
				status: "error",
				message: "At least one attendance value is required to save Quick Fill defaults",
			});
		}

		try {
			const result = await pool.query(
				`INSERT INTO user_quick_fill_defaults (
					user_id,
					pregnant_mothers,
					lactating_mothers,
					boys_6m_3y,
					girls_6m_3y,
					boys_3y_6y,
					girls_3y_6y,
					updated_at
				)
				VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
				ON CONFLICT (user_id) DO UPDATE SET
					pregnant_mothers = EXCLUDED.pregnant_mothers,
					lactating_mothers = EXCLUDED.lactating_mothers,
					boys_6m_3y = EXCLUDED.boys_6m_3y,
					girls_6m_3y = EXCLUDED.girls_6m_3y,
					boys_3y_6y = EXCLUDED.boys_3y_6y,
					girls_3y_6y = EXCLUDED.girls_3y_6y,
					updated_at = NOW()
				RETURNING
					pregnant_mothers,
					lactating_mothers,
					boys_6m_3y,
					girls_6m_3y,
					boys_3y_6y,
					girls_3y_6y,
					updated_at`,
				[
					userId,
					sanitized.pregnant_mothers,
					sanitized.lactating_mothers,
					sanitized.boys_6m_3y,
					sanitized.girls_6m_3y,
					sanitized.boys_3y_6y,
					sanitized.girls_3y_6y,
				],
			);

			return res.json({ status: "ok", defaults: result.rows[0] });
		} catch (error) {
			if (error && error.code === "42P01") {
				return res.status(503).json({
					status: "error",
					code: "MIGRATION_PENDING",
					message: "Quick Fill defaults storage is not initialized yet. Please apply migration 025.",
				});
			}
			console.error("Save quick fill defaults failed:", redactSensitiveData(error.message));
			return res.status(500).json({ status: "error", message: "Failed to save Quick Fill defaults" });
		}
	});

	router.delete("/quick-fill-defaults", authenticateToken, requireActiveUser, async (req, res) => {
		const userId = req.user.userId;
		try {
			await pool.query("DELETE FROM user_quick_fill_defaults WHERE user_id = $1", [userId]);
			return res.json({ status: "ok", message: "Quick Fill defaults cleared" });
		} catch (error) {
			if (error && error.code === "42P01") {
				return res.json({ status: "ok", message: "Quick Fill defaults cleared" });
			}
			console.error("Clear quick fill defaults failed:", redactSensitiveData(error.message));
			return res.status(500).json({ status: "error", message: "Failed to clear Quick Fill defaults" });
		}
	});

	return router;
}

const defaultUsersRouter = createUsersRouter(defaultPool);
defaultUsersRouter.createUsersRouter = createUsersRouter;

module.exports = defaultUsersRouter;
module.exports.createUsersRouter = createUsersRouter;
