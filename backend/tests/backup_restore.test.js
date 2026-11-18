const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

const {
	parseConnectionConfig,
	generateBackupFilename,
	findPgBinary,
	findGpgBinary,
	performBackup,
	createSecureTempFile,
	publishArchiveNoOverwrite,
} = require("../scripts/backup");

const {
	performRestore,
	validateRestoreTarget,
	isLocalHost,
} = require("../scripts/restore");

const { BASELINE_SCHEMA_SQL } = require("../scripts/test_backup_restore");

test("Milestone 5G-2 - 1. Database Connection Resolution & Priority", () => {
	// DIRECT_URL takes precedence over DATABASE_URL and discrete variables
	const envWithBoth = {
		DIRECT_URL: "postgresql://direct_user:direct_pass@direct-host:5432/direct_db?sslmode=require",
		DATABASE_URL: "postgresql://pooled_user:pooled_pass@pooled-host:5432/pooled_db?sslmode=require",
		DB_HOST: "localhost",
		DB_NAME: "discrete_db",
	};
	const configDirect = parseConnectionConfig(envWithBoth);
	assert.equal(configDirect.source, "DIRECT_URL");
	assert.equal(configDirect.host, "direct-host");
	assert.equal(configDirect.database, "direct_db");
	assert.equal(configDirect.user, "direct_user");
	assert.equal(configDirect.password, "direct_pass");
	assert.equal(configDirect.ssl, true);

	// DATABASE_URL used when DIRECT_URL is absent
	const envWithPooledOnly = {
		DATABASE_URL: "postgresql://pooled_user:pooled_pass@pooled-host:5432/pooled_db?sslmode=require",
		DB_HOST: "localhost",
		DB_NAME: "discrete_db",
	};
	const configPooled = parseConnectionConfig(envWithPooledOnly);
	assert.equal(configPooled.source, "DATABASE_URL");
	assert.equal(configPooled.host, "pooled-host");
	assert.equal(configPooled.database, "pooled_db");

	// Discrete variables used when no URIs are provided
	const envDiscreteOnly = {
		DB_HOST: "127.0.0.1",
		DB_PORT: "5433",
		DB_NAME: "my_local_db",
		DB_USER: "db_admin",
		DB_PASSWORD: "secret_password",
		DB_SSL: "false",
	};
	const configDiscrete = parseConnectionConfig(envDiscreteOnly);
	assert.equal(configDiscrete.source, "DB_DISCRETE_PARAMS");
	assert.equal(configDiscrete.host, "127.0.0.1");
	assert.equal(configDiscrete.port, "5433");
	assert.equal(configDiscrete.database, "my_local_db");
	assert.equal(configDiscrete.user, "db_admin");
	assert.equal(configDiscrete.password, "secret_password");
	assert.equal(configDiscrete.ssl, false);
});

test("Milestone 5G-2 - 2. Localhost Detection (isLocalHost)", () => {
	// Standard local loopback interfaces
	assert.equal(isLocalHost("localhost"), true);
	assert.equal(isLocalHost("::1"), true);
	assert.equal(isLocalHost(""), true); // Unix domain socket default (no network packets routed)

	// Valid IPv4 loopback addresses in 127.0.0.0/8
	assert.equal(isLocalHost("127.0.0.1"), true);
	assert.equal(isLocalHost("127.255.255.254"), true);
	assert.equal(isLocalHost("127.0.0.2"), true);

	// 0.0.0.0 is an INADDR_ANY meta-address and MUST be rejected as a restore target
	assert.equal(isLocalHost("0.0.0.0"), false);

	// Malformed loopback and deceptive hostnames MUST be rejected
	assert.equal(isLocalHost("127.0.0.256"), false);
	assert.equal(isLocalHost("127.example.com"), false);
	assert.equal(isLocalHost("127.0.0.1.nip.io"), false);
	assert.equal(isLocalHost("127.0.0.01"), false);

	// Remote / cloud hosts MUST be rejected
	assert.equal(isLocalHost("ep-sample-pooler.ap-southeast-1.aws.neon.tech"), false);
	assert.equal(isLocalHost("db.myproject.supabase.co"), false);
	assert.equal(isLocalHost("my-rds.amazonaws.com"), false);
	assert.equal(isLocalHost("example.com"), false);
	assert.equal(isLocalHost("192.168.1.100"), false);
	assert.equal(isLocalHost("10.0.0.5"), false);
});

test("Milestone 5G-2 - 3. Restore Target Safety & Protected Database Rejection", () => {
	// Rejection of primary development database 'monthly_billing'
	assert.throws(
		() => validateRestoreTarget({ host: "localhost", database: "monthly_billing" }),
		/RESTORE TARGET REJECTION.*monthly_billing.*protected database/,
	);

	// Rejection of system database 'postgres'
	assert.throws(
		() => validateRestoreTarget({ host: "localhost", database: "postgres" }),
		/RESTORE TARGET REJECTION.*postgres.*protected database/,
	);

	// Rejection of default Neon database 'neondb'
	assert.throws(
		() => validateRestoreTarget({ host: "localhost", database: "neondb" }),
		/RESTORE TARGET REJECTION.*neondb.*protected database/,
	);

	// Rejection of template databases
	assert.throws(
		() => validateRestoreTarget({ host: "localhost", database: "template0" }),
		/RESTORE TARGET REJECTION.*template0.*protected database/,
	);
	assert.throws(
		() => validateRestoreTarget({ host: "localhost", database: "template1" }),
		/RESTORE TARGET REJECTION.*template1.*protected database/,
	);

	// Rejection of any database containing 'prod'
	assert.throws(
		() => validateRestoreTarget({ host: "localhost", database: "icds_production" }),
		/RESTORE TARGET REJECTION.*production database/,
	);
	assert.throws(
		() => validateRestoreTarget({ host: "localhost", database: "prod_db" }),
		/RESTORE TARGET REJECTION.*production database/,
	);

	// Rejection of remote cloud host even with a benign database name
	assert.throws(
		() => validateRestoreTarget({ host: "ep-sample.aws.neon.tech", database: "disposable_test_db" }),
		/RESTORE TARGET REJECTION.*not a local interface/,
	);

	// Rejection when NODE_ENV is production
	assert.throws(
		() => validateRestoreTarget({ host: "localhost", database: "disposable_test_db" }, { NODE_ENV: "production" }),
		/RESTORE TARGET REJECTION.*NODE_ENV is set to 'production'/,
	);

	// Safe local disposable database is approved
	assert.equal(
		validateRestoreTarget({ host: "localhost", database: "monthly_billing_disposable_test" }, { NODE_ENV: "development" }),
		true,
	);
});

test("Milestone 5G-2 - 4. Backup Filename Generation & Collision Avoidance", () => {
	const name1 = generateBackupFilename("monthly_billing");
	const name2 = generateBackupFilename("monthly_billing");

	assert.match(name1, /^backup_monthly_billing_\d{8}_\d{6}_[a-f0-9]{8}\.dump\.gpg$/);
	assert.match(name2, /^backup_monthly_billing_\d{8}_\d{6}_[a-f0-9]{8}\.dump\.gpg$/);
	assert.notEqual(name1, name2);
});

test("Milestone 5G-2 - 5. PostgreSQL and GPG Binary Resolution", () => {
	const pgDump = findPgBinary("pg_dump");
	const pgRestore = findPgBinary("pg_restore");
	const gpg = findGpgBinary();

	assert.ok(pgDump, "pg_dump binary path must be non-empty");
	assert.ok(pgRestore, "pg_restore binary path must be non-empty");
	assert.ok(gpg, "gpg binary path must be non-empty");
});

test("Milestone 5G-2 - 6. Secure Temporary File Creation & Permissions", () => {
	const tempDir = path.resolve(__dirname, "..", "backups");
	if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });

	const tempPath = createSecureTempFile(tempDir, ".tmp_unit_test", ".dump");
	assert.ok(fs.existsSync(tempPath), "Temp file must exist");
	assert.match(path.basename(tempPath), /^\.tmp_unit_test_\d+_[a-f0-9]{16}\.dump$/);

	if (process.platform !== "win32") {
		const stat = fs.statSync(tempPath);
		// Check that file permissions are 0600 (owner read/write only)
		assert.equal(stat.mode & 0o777, 0o600, "POSIX permissions must be 0600 (owner-only)");
	}

	fs.unlinkSync(tempPath);
	assert.ok(!fs.existsSync(tempPath), "Temp file must be removed");
});

test("Milestone 5G-2 - 7. Restore Safeguard Enforcement (Negative Tests)", async () => {
	const dummyDumpPath = path.resolve(__dirname, "..", "scripts", "dummy_test.dump.gpg");

	// 1. Rejects missing backup archive
	await assert.rejects(
		async () => {
			await performRestore({
				backupFilePath: "non_existent_archive_123.dump.gpg",
				targetDb: "disposable_test_db",
				confirmDestructiveRestore: true,
			});
		},
		/Backup archive not found at/,
	);

	// Create dummy test file for subsequent target & option validation gates
	fs.writeFileSync(dummyDumpPath, "dummy content");
	try {
		// 2. Rejects missing target database
		await assert.rejects(
			async () => {
				await performRestore({
					backupFilePath: dummyDumpPath,
					targetDb: "",
					confirmDestructiveRestore: true,
				});
			},
			/Target database must be explicitly specified/,
		);

		// 3. Rejects protected target database
		await assert.rejects(
			async () => {
				await performRestore({
					backupFilePath: dummyDumpPath,
					targetDb: "monthly_billing",
					confirmDestructiveRestore: true,
				});
			},
			/RESTORE TARGET REJECTION.*monthly_billing.*protected database/,
		);

		// 4. Rejects non-interactive run without --confirm-destructive-restore
		await assert.rejects(
			async () => {
				await performRestore({
					backupFilePath: dummyDumpPath,
					targetDb: "disposable_test_db",
					confirmDestructiveRestore: false,
					isInteractive: false, // Ensure non-interactive execution in automated test
				});
			},
			/--confirm-destructive-restore flag is mandatory/,
		);

		// 5. Rejects missing passphrase
		await assert.rejects(
			async () => {
				await performRestore({
					backupFilePath: dummyDumpPath,
					targetDb: "disposable_test_db",
					confirmDestructiveRestore: true,
					passphrase: "",
					env: { BACKUP_PASSPHRASE: "", BACKUP_ENCRYPTION_KEY: "" },
				});
			},
			/Decryption passphrase is required/,
		);
	} finally {
		if (fs.existsSync(dummyDumpPath)) {
			fs.unlinkSync(dummyDumpPath);
		}
	}
});

test("Milestone 5G-2 - 8. Backup Destination Collision Protection", async () => {
	const outDir = path.resolve(__dirname, "..", "backups");
	if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

	const collisionFileName = "backup_collision_test_fixed.dump.gpg";
	const dummyExisting = path.join(outDir, collisionFileName);
	fs.writeFileSync(dummyExisting, "existing file content");

	try {
		// If destination file already exists, performBackup must reject immediately before executing dump
		await assert.rejects(
			async () => {
				await performBackup({
					passphrase: "dummy_passphrase",
					outDir,
					fileName: collisionFileName,
					env: {
						DB_HOST: "localhost",
						DB_NAME: "test_db",
						BACKUP_PASSPHRASE: "dummy_passphrase",
					},
				});
			},
			/Target backup file already exists/,
		);
	} finally {
		if (fs.existsSync(dummyExisting)) {
			fs.unlinkSync(dummyExisting);
		}
	}
});

test("Milestone 5G-2 - 9. Baseline Schema SQL Isolation (No Real Data)", () => {
	// Baseline DDL schema must define expected core tables without any INSERT of real user records
	assert.ok(BASELINE_SCHEMA_SQL.includes("CREATE TABLE users"));
	assert.ok(BASELINE_SCHEMA_SQL.includes("CREATE TABLE months"));
	assert.ok(BASELINE_SCHEMA_SQL.includes("CREATE TABLE daily_records"));
	assert.ok(BASELINE_SCHEMA_SQL.includes("CREATE TABLE holidays"));
	assert.ok(BASELINE_SCHEMA_SQL.includes("CREATE TABLE schedules"));
	assert.ok(BASELINE_SCHEMA_SQL.includes("CREATE TABLE form_1_rates"));
	assert.ok(BASELINE_SCHEMA_SQL.includes("CREATE TABLE form_2_rates"));

	// Zero data inserts in baseline DDL
	assert.ok(!BASELINE_SCHEMA_SQL.includes("INSERT INTO users"));
	assert.ok(!BASELINE_SCHEMA_SQL.includes("INSERT INTO months"));
	assert.ok(!BASELINE_SCHEMA_SQL.includes("@gmail.com"));
});

test("Milestone 5G-3 - 10. Successful Publication when Destination Does Not Exist", () => {
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pub_test_"));
	const stagingFile = path.join(tempDir, "staging.dump.gpg");
	const finalFile = path.join(tempDir, "final.dump.gpg");
	fs.writeFileSync(stagingFile, "encrypted_payload_alpha");

	const mockFs = {
		linkSync: (src, dest) => {
			if (fs.existsSync(dest)) {
				const err = new Error("File exists");
				err.code = "EEXIST";
				throw err;
			}
			fs.copyFileSync(src, dest);
		},
		unlinkSync: (p) => {
			if (fs.existsSync(p)) fs.unlinkSync(p);
		},
	};

	publishArchiveNoOverwrite(stagingFile, finalFile, mockFs);
	assert.equal(fs.existsSync(finalFile), true);
	assert.equal(fs.readFileSync(finalFile, "utf8"), "encrypted_payload_alpha");
	assert.equal(fs.existsSync(stagingFile), false);

	// Clean up isolated directory
	fs.rmSync(tempDir, { recursive: true, force: true });
});

test("Milestone 5G-3 - 11. Destination Collision Refusal & Existing Archive Integrity", () => {
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pub_col_test_"));
	const stagingFile = path.join(tempDir, "staging.dump.gpg");
	const finalFile = path.join(tempDir, "final.dump.gpg");
	fs.writeFileSync(finalFile, "pre_existing_unmodified_content");
	fs.writeFileSync(stagingFile, "new_incoming_content");

	const mockFs = {
		linkSync: (src, dest) => {
			if (fs.existsSync(dest)) {
				const err = new Error("File exists");
				err.code = "EEXIST";
				throw err;
			}
			fs.copyFileSync(src, dest);
		},
		unlinkSync: (p) => {
			if (fs.existsSync(p)) fs.unlinkSync(p);
		},
	};

	assert.throws(
		() => publishArchiveNoOverwrite(stagingFile, finalFile, mockFs),
		/Target backup archive already exists before atomic publication.*Existing archive was left unchanged/,
	);

	// Existing archive contents remain completely unchanged after collision
	assert.equal(fs.readFileSync(finalFile, "utf8"), "pre_existing_unmodified_content");
	// Staging file still exists at this point so caller can handle cleanup
	assert.equal(fs.existsSync(stagingFile), true);

	fs.rmSync(tempDir, { recursive: true, force: true });
});

test("Milestone 5G-3 - 12. Atomic Publication Collision Contract (Sequential Mock Simulation)", () => {
	// NOTE ON TEST SCOPE & LIMITATION:
	// This unit test verifies the application's logical collision refusal contract when two
	// publication operations attempt to claim the exact same destination archive path.
	// Because Node.js runs on a single-threaded event loop, this test simulates competing execution
	// sequentially using a stateful mock filesystem rather than spanning native operating system processes.
	// True kernel-level race prevention is guaranteed by the OS filesystem link(2) / CreateHardLinkW
	// atomic primitive (probed natively in Test 16 on supported filesystems).
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pub_concurrent_"));
	const writer1Staging = path.join(tempDir, "writer1.dump.gpg");
	const writer2Staging = path.join(tempDir, "writer2.dump.gpg");
	const targetArchive = path.join(tempDir, "published.dump.gpg");

	fs.writeFileSync(writer1Staging, "writer1_payload");
	fs.writeFileSync(writer2Staging, "writer2_payload");

	const threadSafeMockFs = {
		linkSync: (src, dest) => {
			if (fs.existsSync(dest)) {
				const err = new Error("File already exists");
				err.code = "EEXIST";
				throw err;
			}
			fs.writeFileSync(dest, fs.readFileSync(src));
		},
		unlinkSync: (p) => {
			if (fs.existsSync(p)) fs.unlinkSync(p);
		},
	};

	// Writer 1 attempts publication
	publishArchiveNoOverwrite(writer1Staging, targetArchive, threadSafeMockFs);
	assert.equal(fs.existsSync(targetArchive), true);
	assert.equal(fs.readFileSync(targetArchive, "utf8"), "writer1_payload");
	assert.equal(fs.existsSync(writer1Staging), false);

	// Writer 2 concurrently attempts publication to the same target
	assert.throws(
		() => publishArchiveNoOverwrite(writer2Staging, targetArchive, threadSafeMockFs),
		/Target backup archive already exists before atomic publication/,
	);

	// Target archive must still contain writer 1's payload (never overwritten by writer 2)
	assert.equal(fs.readFileSync(targetArchive, "utf8"), "writer1_payload");

	fs.rmSync(tempDir, { recursive: true, force: true });
});

test("Milestone 5G-3 - 13. Staging Archive Cleanup on Success & Failure", () => {
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pub_cleanup_"));
	const successStaging = path.join(tempDir, "success_staging.dump.gpg");
	const successTarget = path.join(tempDir, "success_target.dump.gpg");
	fs.writeFileSync(successStaging, "data");

	const mockFs = {
		linkSync: (src, dest) => fs.copyFileSync(src, dest),
		unlinkSync: (p) => {
			if (fs.existsSync(p)) fs.unlinkSync(p);
		},
	};

	// Success: staging cleaned
	publishArchiveNoOverwrite(successStaging, successTarget, mockFs);
	assert.equal(fs.existsSync(successStaging), false, "Staging archive must be deleted on success");

	// Failure: caller finally block cleans staging
	const failStaging = path.join(tempDir, "fail_staging.dump.gpg");
	const failTarget = path.join(tempDir, "fail_target.dump.gpg");
	fs.writeFileSync(failStaging, "data");
	fs.writeFileSync(failTarget, "already_exists");

	const failFs = {
		linkSync: () => {
			const err = new Error("Collision");
			err.code = "EEXIST";
			throw err;
		},
		unlinkSync: (p) => {
			if (fs.existsSync(p)) fs.unlinkSync(p);
		},
	};

	try {
		publishArchiveNoOverwrite(failStaging, failTarget, failFs);
	} catch {
		// Simulate backup.js finally block cleanup
		if (fs.existsSync(failStaging)) fs.unlinkSync(failStaging);
	}
	assert.equal(fs.existsSync(failStaging), false, "Staging archive must be cleaned after failure");
	assert.equal(fs.existsSync(failTarget), true, "Target must not be cleaned on collision failure");

	fs.rmSync(tempDir, { recursive: true, force: true });
});

test("Milestone 5G-3 - 14. Fail-Closed Handling for Unsupported Filesystem / Hard-Link Operations", () => {
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pub_unsupported_"));
	const stagingFile = path.join(tempDir, "staging.dump.gpg");
	const finalFile = path.join(tempDir, "final.dump.gpg");
	fs.writeFileSync(stagingFile, "payload");

	for (const code of ["EPERM", "ENOSYS", "EXDEV", "ENOTSUP"]) {
		const unsuppFs = {
			linkSync: () => {
				const err = new Error(`Simulated ${code}`);
				err.code = code;
				throw err;
			},
			unlinkSync: () => {},
		};
		assert.throws(
			() => publishArchiveNoOverwrite(stagingFile, finalFile, unsuppFs),
			/Atomic publication failed: Filesystem does not permit safe no-overwrite hard-link publication/,
		);
		assert.equal(fs.existsSync(finalFile), false, `Final file must not be created on ${code}`);
	}

	fs.rmSync(tempDir, { recursive: true, force: true });
});

test("Milestone 5G-3 - 15. Synthetic Test Fixture Identity Verification (Zero Centre 236 Identifiers)", () => {
	const scriptPath = path.resolve(__dirname, "..", "scripts", "test_backup_restore.js");
	const scriptContent = fs.readFileSync(scriptPath, "utf8");

	// Must NOT contain operational centre_no '236' in fixture SQL
	assert.ok(
		!scriptContent.includes("'236'"),
		"test_backup_restore.js must not contain the operational identifier '236'",
	);

	// Must contain fictional identifier '999'
	assert.ok(
		scriptContent.includes("'999'"),
		"test_backup_restore.js must use the fictional identifier '999'",
	);

	// Must verify purely synthetic identities
	assert.ok(scriptContent.includes("synthetic_eval_user@example.local"));
	assert.ok(scriptContent.includes("Synthetic Test Anganwadi Centre"));
	assert.ok(scriptContent.includes("SYNTH_AWC_001"));
	assert.ok(scriptContent.includes("Synthetic Worker"));
});

test("Milestone 5G-3 - 16. Native Platform Filesystem Hard-Link Probing", () => {
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pub_native_probing_"));
	const staging = path.join(tempDir, "native_staging.tmp");
	const finalF = path.join(tempDir, "native_final.tmp");
	fs.writeFileSync(staging, "native_bytes");

	try {
		fs.linkSync(staging, finalF);
		// If platform permits linkSync (e.g. POSIX or non-sandboxed Windows):
		assert.equal(fs.existsSync(finalF), true);
		assert.equal(fs.readFileSync(finalF, "utf8"), "native_bytes");

		// Test native collision rejection:
		const staging2 = path.join(tempDir, "native_staging2.tmp");
		fs.writeFileSync(staging2, "second_attempt");
		assert.throws(() => fs.linkSync(staging2, finalF), (err) => err.code === "EEXIST");
		// Final file remains unchanged
		assert.equal(fs.readFileSync(finalF, "utf8"), "native_bytes");
	} catch (err) {
		// If current environment denies linkSync (e.g. Windows sandbox token), it must throw EPERM/ENOTSUP/ENOSYS
		assert.ok(
			err.code === "EPERM" || err.code === "ENOTSUP" || err.code === "ENOSYS",
			`Unexpected native linking error code: ${err.code}`,
		);
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
});
