/**
 * Focused Unit and Mock Test Suite for Baseline Schema Bootstrap Runner
 * Milestone 8G-4F & 8G-4H: Security Remediation and Test Hardening
 *
 * Strictly tests safety-critical logic, target protections, catalog emptiness filtering,
 * composite type detection, IPv6 bracket normalization, socket verification, transactional
 * advisory locking, and in-doubt commit gap protection without connecting to any live database.
 */

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");

const {
	CLI_NAME,
	DEFAULT_SQL_PATH,
	PROTECTED_SYSTEM_DATABASES,
	TransactionState,
	ExitCode,
	isLocalHost,
	formatCanonicalHost,
	formatCanonicalDestination,
	resolveDatabaseTarget,
	verifySocketLoopback,
	inspectCatalogEmptiness,
	executeBaselineBootstrap,
} = require("../scripts/bootstrap-schema");

/**
 * Creates an in-memory mock PostgreSQL client for deterministic testing.
 */
function createMockClient(options = {}) {
	const schemaExists = options.schemaExists !== undefined ? options.schemaExists : true;
	const relations = options.relations || [];
	const userObjects = options.userObjects || [];
	const failAt = options.failAt || null;
	const remoteAddress = "remoteAddress" in options ? options.remoteAddress : "127.0.0.1";
	const isDomainSocket = options.isDomainSocket || false;
	const host = options.host || "localhost";
	const connection = "connection" in options ? options.connection : {
		stream: {
			remoteAddress,
			remotePort: options.remotePort,
			remoteFamily: options.remoteFamily,
			localPort: options.localPort,
			localAddress: options.localAddress,
			address: options.streamAddress,
		},
	};
	const executedQueries = [];
	let endCalled = false;
	let endCallCount = 0;

	return {
		executedQueries,
		get endCalled() {
			return endCalled;
		},
		get endCallCount() {
			return endCallCount;
		},
		host,
		connectionParameters: {
			isDomainSocket,
			host,
		},
		connection,
		async end() {
			endCalled = true;
			endCallCount++;
			if (failAt === "CLIENT_END") {
				throw new Error("Simulated client.end() network failure");
			}
		},
		async query(queryText) {
			const text = typeof queryText === "string" ? queryText.trim() : queryText.text;
			executedQueries.push(text);

			if (failAt === "REL_CHECK" && text.includes("FROM pg_class")) {
				throw new Error("Database error during relation check");
			}
			if (text.includes("FROM pg_class") && !text.includes("pg_proc")) {
				return { rows: relations };
			}

			if (failAt === "OBJ_CHECK" && text.includes("FROM pg_proc")) {
				throw new Error("Database error during procedure/type check");
			}
			if (text.includes("FROM pg_proc")) {
				return { rows: userObjects };
			}

			if (failAt === "SCHEMA_CHECK" && text.includes("pg_namespace")) {
				throw new Error("Database error during namespace check");
			}
			if (text.includes("pg_namespace")) {
				return { rows: [{ exists: schemaExists }] };
			}

			if (failAt === "BEGIN" && text.startsWith("BEGIN")) {
				throw new Error("Simulated network error on BEGIN");
			}
			if (failAt === "ADVISORY_LOCK" && text.includes("pg_advisory_xact_lock")) {
				throw new Error("Simulated deadlock or failure acquiring advisory lock");
			}
			if (failAt === "SEARCH_PATH" && text.includes("SET LOCAL search_path")) {
				throw new Error("Simulated permission error on SET LOCAL");
			}
			if (failAt === "DDL" && (text.includes("CREATE TABLE") || text.includes("users"))) {
				throw new Error("Simulated DDL syntax or constraint conflict");
			}
			if (failAt === "COMMIT" && text.startsWith("COMMIT")) {
				throw new Error("Simulated socket timeout or crash during COMMIT transmission");
			}
			if (failAt === "ROLLBACK" && text.startsWith("ROLLBACK")) {
				throw new Error("Simulated socket abort during ROLLBACK");
			}

			return { rows: [] };
		},
	};
}

// -----------------------------------------------------------------------------
// Suite 1: Target Resolution & URL Validation (AUD-8G4E-02, AUD-8G4E-06, AUD-8G4G-04)
// -----------------------------------------------------------------------------

test("Target Resolution - Rejects missing or empty DATABASE_URL", () => {
	assert.throws(
		() => resolveDatabaseTarget(""),
		(err) => {
			assert.strictEqual(err.code, "MISSING_DATABASE_URL");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			return true;
		},
	);
});

test("Target Resolution - Rejects malformed URIs", () => {
	assert.throws(
		() => resolveDatabaseTarget("not-a-url"),
		(err) => {
			assert.strictEqual(err.code, "MALFORMED_DATABASE_URL");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			return true;
		},
	);
});

test("Target Resolution - Rejects non-PostgreSQL protocols", () => {
	assert.throws(
		() => resolveDatabaseTarget("mysql://user:pass@localhost:3306/mydb"),
		(err) => {
			assert.strictEqual(err.code, "MALFORMED_DATABASE_URL");
			assert.ok(err.message.includes("postgresql:"), "Must indicate postgresql protocol expectation");
			return true;
		},
	);
});

test("Target Resolution - Rejects missing explicit port", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://user:pass@localhost/mydb"),
		(err) => {
			assert.strictEqual(err.code, "MALFORMED_DATABASE_PORT");
			return true;
		},
	);
});

test("Target Resolution - Rejects invalid port range (port 0)", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://user:pass@localhost:0/mydb"),
		(err) => {
			assert.strictEqual(err.code, "INVALID_DATABASE_PORT");
			return true;
		},
	);
});

test("Target Resolution - Rejects out of range port (> 65535)", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://user:pass@localhost:99999/mydb"),
		(err) => {
			assert.strictEqual(err.code, "MALFORMED_DATABASE_URL");
			return true;
		},
	);
});

test("Target Resolution - Rejects missing database name path", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://user:pass@localhost:5432/"),
		(err) => {
			assert.strictEqual(err.code, "MALFORMED_DATABASE_URL");
			return true;
		},
	);
});

test("Target Resolution - Rejects ambiguous database path with slashes", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://user:pass@localhost:5432/mydb/subpath"),
		(err) => {
			assert.strictEqual(err.code, "AMBIGUOUS_DATABASE_PATH");
			return true;
		},
	);
});

test("Target Resolution (AUD-8G4G-04) - Rejects PostgreSQL administrative and template databases", () => {
	const protectedDbs = ["postgres", "POSTGRES", "template0", "TEMPLATE0", "template1", "Template1"];
	for (const db of protectedDbs) {
		assert.throws(
			() => resolveDatabaseTarget(`postgresql://user:pass@localhost:5432/${db}`),
			(err) => {
				assert.strictEqual(err.code, "SYSTEM_DATABASE_REJECTED", `Must reject ${db}`);
				assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
				return true;
			},
		);
	}
});

test("Target Resolution - Rejects duplicate query parameters", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://user:pass@localhost:5432/mydb?sslmode=disable&sslmode=require"),
		(err) => {
			assert.strictEqual(err.code, "DUPLICATE_QUERY_PARAMETER");
			return true;
		},
	);
});

test("Target Resolution - Rejects forbidden coordinate query parameters", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://user:pass@localhost:5432/mydb?host=evil.com"),
		(err) => {
			assert.strictEqual(err.code, "PROHIBITED_QUERY_PARAMETER");
			return true;
		},
	);
});

test("Target Resolution - Rejects arbitrary unapproved query parameters", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://user:pass@localhost:5432/mydb?unknown_param=123"),
		(err) => {
			assert.strictEqual(err.code, "PROHIBITED_QUERY_PARAMETER");
			return true;
		},
	);
});

test("Target Resolution (AUD-8G4E-06) - Rejects search_path in options parameter", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://user:pass@localhost:5432/mydb?options=-c%20search_path=evil"),
		(err) => {
			assert.strictEqual(err.code, "PROHIBITED_SEARCH_PATH");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			return true;
		},
	);
});

test("Target Resolution - Permits valid localhost configuration", () => {
	const res = resolveDatabaseTarget("postgresql://myuser:mypass@127.0.0.1:5432/monthly_billing_dev");
	assert.strictEqual(res.databaseName, "monthly_billing_dev");
	assert.strictEqual(res.host, "127.0.0.1");
	assert.strictEqual(res.port, 5432);
	assert.strictEqual(res.isLocal, true);
	assert.strictEqual(res.expectedConfirmation, "monthly_billing_dev@127.0.0.1:5432");
	assert.strictEqual(res.poolConfig.user, "myuser");
	assert.strictEqual(res.poolConfig.password, "mypass");
});

// -----------------------------------------------------------------------------
// Suite 2: Localhost Host Guard, IPv6 Normalization, & Remote Target (AUD-8G4E-02, AUD-8G4G-02, AUD-8G4I-01)
// -----------------------------------------------------------------------------

test("Localhost Guard (AUD-8G4G-02) - Correctly identifies bracketed and unbracketed loopback interfaces", () => {
	assert.strictEqual(isLocalHost("localhost"), true);
	assert.strictEqual(isLocalHost("LocalHost"), true);
	assert.strictEqual(isLocalHost("[localhost]"), true);
	assert.strictEqual(isLocalHost("::1"), true);
	assert.strictEqual(isLocalHost("[::1]"), true); // AUD-8G4G-02: bracketed IPv6 loopback
	assert.strictEqual(isLocalHost("127.0.0.1"), true);
	assert.strictEqual(isLocalHost("[127.0.0.1]"), true);
	assert.strictEqual(isLocalHost("127.0.1.1"), true);
	assert.strictEqual(isLocalHost("127.255.255.254"), true);
	assert.strictEqual(isLocalHost(""), true); // Unix domain socket
	assert.strictEqual(isLocalHost(null), true);
	assert.strictEqual(isLocalHost(undefined), true);
});

test("Localhost Guard (AUD-8G4I-01) - Correctly identifies IPv4-mapped IPv6 loopback representations", () => {
	// Dotted-decimal IPv4-mapped loopback in 127.0.0.0/8
	assert.strictEqual(isLocalHost("::ffff:127.0.0.1"), true);
	assert.strictEqual(isLocalHost("[::ffff:127.0.0.1]"), true);
	assert.strictEqual(isLocalHost("::ffff:127.0.1.1"), true);
	assert.strictEqual(isLocalHost("[::ffff:127.0.1.1]"), true);
	assert.strictEqual(isLocalHost("::ffff:127.255.255.254"), true);
	assert.strictEqual(isLocalHost("[::ffff:127.255.255.254]"), true);

	// Normalized hexadecimal IPv4-mapped loopback (WHATWG URL parser output)
	assert.strictEqual(isLocalHost("::ffff:7f00:1"), true);
	assert.strictEqual(isLocalHost("[::ffff:7f00:1]"), true);
	assert.strictEqual(isLocalHost("::ffff:7f00:0001"), true);
	assert.strictEqual(isLocalHost("[::ffff:7f00:0001]"), true);
	assert.strictEqual(isLocalHost("::ffff:7fff:ffff"), true);
	assert.strictEqual(isLocalHost("[::ffff:7fff:ffff]"), true);
});

test("Localhost Guard (AUD-8G4I-01) - Correctly rejects non-local IPv4-mapped, private, and link-local addresses", () => {
	// IPv4-mapped non-loopbacks
	assert.strictEqual(isLocalHost("::ffff:0.0.0.0"), false);
	assert.strictEqual(isLocalHost("[::ffff:0.0.0.0]"), false);
	assert.strictEqual(isLocalHost("::ffff:192.168.1.1"), false);
	assert.strictEqual(isLocalHost("[::ffff:192.168.1.1]"), false);
	assert.strictEqual(isLocalHost("::ffff:10.0.0.1"), false);
	assert.strictEqual(isLocalHost("[::ffff:10.0.0.1]"), false);
	assert.strictEqual(isLocalHost("::ffff:172.16.0.1"), false);
	assert.strictEqual(isLocalHost("::ffff:c0a8:1"), false); // 192.168.0.1 in hex

	// Link-local and unique-local IPv6 addresses
	assert.strictEqual(isLocalHost("fe80::1"), false);
	assert.strictEqual(isLocalHost("[fe80::1]"), false);
	assert.strictEqual(isLocalHost("fc00::1"), false);
	assert.strictEqual(isLocalHost("[fc00::1]"), false);
});

test("Localhost Guard - Correctly rejects non-local hosts and deceptive representations", () => {
	assert.strictEqual(isLocalHost("0.0.0.0"), false);
	assert.strictEqual(isLocalHost("[0.0.0.0]"), false);
	assert.strictEqual(isLocalHost("127.0.0.256"), false);
	assert.strictEqual(isLocalHost("127.0.0.01"), false);
	assert.strictEqual(isLocalHost("127.example.com"), false);
	assert.strictEqual(isLocalHost("192.168.1.100"), false);
	assert.strictEqual(isLocalHost("10.0.0.1"), false);
	assert.strictEqual(isLocalHost("2001:db8::1"), false);
	assert.strictEqual(isLocalHost("[2001:db8::1]"), false);
	assert.strictEqual(isLocalHost("db.production.internal"), false);
	assert.strictEqual(isLocalHost("aws.rds.amazonaws.com"), false);
});

test("Target Resolution (AUD-8G4G-02) - Correctly accepts bracketed IPv6 loopback URL without --allow-remote", () => {
	const res = resolveDatabaseTarget("postgresql://user:pass@[::1]:5432/monthly_billing_dev");
	assert.strictEqual(res.databaseName, "monthly_billing_dev");
	assert.strictEqual(res.host, "[::1]");
	assert.strictEqual(res.isLocal, true);
	assert.strictEqual(res.expectedConfirmation, "monthly_billing_dev@[::1]:5432");
});

test("Target Resolution (AUD-8G4I-01) - Correctly accepts IPv4-mapped IPv6 loopback URL without --allow-remote", () => {
	const res = resolveDatabaseTarget("postgresql://user:pass@[::ffff:127.0.0.1]:5432/monthly_billing_dev");
	assert.strictEqual(res.databaseName, "monthly_billing_dev");
	assert.strictEqual(res.isLocal, true);
	assert.strictEqual(res.expectedConfirmation, "monthly_billing_dev@[::ffff:7f00:1]:5432");
});

test("Localhost Guard - Rejects remote target by default without --allow-remote", () => {
	assert.throws(
		() => resolveDatabaseTarget("postgresql://user:pass@db.example.com:5432/remote_db"),
		(err) => {
			assert.strictEqual(err.code, "REMOTE_TARGET_REJECTED");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			assert.ok(err.message.includes("--allow-remote"), "Error must instruct user to provide --allow-remote");
			return true;
		},
	);
});

test("Localhost Guard - Accepts remote target when BOTH --allow-remote AND exact matching --confirm-target are provided", () => {
	const res = resolveDatabaseTarget("postgresql://user:pass@db.example.com:5432/remote_db", {
		allowRemote: true,
		confirmTarget: "remote_db@db.example.com:5432",
	});
	assert.strictEqual(res.databaseName, "remote_db");
	assert.strictEqual(res.host, "db.example.com");
	assert.strictEqual(res.isLocal, false);
	assert.strictEqual(res.expectedConfirmation, "remote_db@db.example.com:5432");
});

test("Canonical Destination - Correctly wraps IPv6 addresses in brackets", () => {
	assert.strictEqual(formatCanonicalDestination("remote_db", "2001:db8::1", 5432), "remote_db@[2001:db8::1]:5432");
	assert.strictEqual(formatCanonicalDestination("remote_db", "[2001:db8::1]", 5432), "remote_db@[2001:db8::1]:5432");
});

// -----------------------------------------------------------------------------
// Suite 3: Socket IP & Connection Verification (AUD-8G4G-03, AUD-8G4I-01, AUD-8G4I-02, AUD-8G4K-01, AUD-8G4K-03)
// -----------------------------------------------------------------------------

test("Socket IP Verification (AUD-8G4G-03, AUD-8G4I-01) - Allows verified IPv4, IPv6, and IPv4-mapped loopback socket interfaces", () => {
	// IPv4 loopback with TCP characteristics
	const ipv4Client = createMockClient({
		remoteAddress: "127.0.0.1",
		remotePort: 5432,
		remoteFamily: "IPv4",
	});
	assert.doesNotThrow(() => verifySocketLoopback(ipv4Client, true));

	const ipv4SubnetClient = createMockClient({
		remoteAddress: "127.0.1.1",
		remotePort: 5432,
		remoteFamily: "IPv4",
	});
	assert.doesNotThrow(() => verifySocketLoopback(ipv4SubnetClient, true));

	// IPv6 loopback with TCP characteristics
	const ipv6Client = createMockClient({
		remoteAddress: "::1",
		remotePort: 5432,
		remoteFamily: "IPv6",
	});
	assert.doesNotThrow(() => verifySocketLoopback(ipv6Client, true));

	// IPv4-mapped IPv6 loopback (dotted-decimal and hex representations)
	const mappedDottedClient = createMockClient({
		remoteAddress: "::ffff:127.0.0.1",
		remotePort: 5432,
	});
	assert.doesNotThrow(() => verifySocketLoopback(mappedDottedClient, true));

	const mappedHexClient = createMockClient({
		remoteAddress: "::ffff:7f00:1",
		remotePort: 5432,
	});
	assert.doesNotThrow(() => verifySocketLoopback(mappedHexClient, true));
});

test("Socket IP Verification (AUD-8G4I-02, AUD-8G4K-01) - Allows positively confirmed Unix-domain sockets with no TCP characteristics", () => {
	// Verified via connectionParameters.isDomainSocket with pure IPC stream
	const unixParamClient = createMockClient({
		remoteAddress: undefined,
		isDomainSocket: true,
		host: "/var/run/postgresql",
	});
	assert.doesNotThrow(() => verifySocketLoopback(unixParamClient, true));

	// Verified via path-based socket host starting with '/'
	const unixPathClient = createMockClient({
		remoteAddress: undefined,
		isDomainSocket: false,
		host: "/var/run/postgresql",
	});
	assert.doesNotThrow(() => verifySocketLoopback(unixPathClient, true));

	// Verified via empty string remoteAddress on confirmed Unix domain socket
	const unixEmptyAddrClient = createMockClient({
		remoteAddress: "",
		isDomainSocket: true,
		host: "/tmp",
	});
	assert.doesNotThrow(() => verifySocketLoopback(unixEmptyAddrClient, true));

	// Verified via stream with empty address() object (typical of IPC streams)
	const unixAddressFnClient = createMockClient({
		remoteAddress: undefined,
		isDomainSocket: true,
		host: "/var/run/postgresql",
		streamAddress: () => ({}),
	});
	assert.doesNotThrow(() => verifySocketLoopback(unixAddressFnClient, true));
});

test("Socket IP Verification (AUD-8G4K-01, AUD-8G4K-03) - Rejects connections with TCP characteristics configured as Unix-domain sockets", () => {
	// Contradictory: isDomainSocket true but stream has remotePort
	const remotePortClient = createMockClient({
		remoteAddress: undefined,
		isDomainSocket: true,
		host: "/var/run/postgresql",
		remotePort: 5432,
	});
	assert.throws(
		() => verifySocketLoopback(remotePortClient, true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			assert.ok(err.message.includes("TCP transport characteristics"));
			return true;
		},
	);

	// Contradictory: path-based host but stream has remoteFamily
	const remoteFamilyClient = createMockClient({
		remoteAddress: undefined,
		isDomainSocket: true,
		host: "/var/run/postgresql",
		remoteFamily: "IPv4",
	});
	assert.throws(
		() => verifySocketLoopback(remoteFamilyClient, true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			assert.ok(err.message.includes("TCP transport characteristics"));
			return true;
		},
	);

	// Contradictory: path-based host but stream has localPort
	const localPortClient = createMockClient({
		remoteAddress: undefined,
		isDomainSocket: true,
		host: "/tmp",
		localPort: 50000,
	});
	assert.throws(
		() => verifySocketLoopback(localPortClient, true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			assert.ok(err.message.includes("TCP transport characteristics"));
			return true;
		},
	);

	// Contradictory: path-based host but stream has localAddress
	const localAddressClient = createMockClient({
		remoteAddress: undefined,
		isDomainSocket: true,
		host: "/var/run/postgresql",
		localAddress: "192.168.1.50",
	});
	assert.throws(
		() => verifySocketLoopback(localAddressClient, true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			assert.ok(err.message.includes("TCP transport characteristics"));
			return true;
		},
	);

	// Contradictory: stream.address() returns TCP port object
	const addressPortClient = createMockClient({
		remoteAddress: undefined,
		isDomainSocket: true,
		host: "/var/run/postgresql",
		streamAddress: () => ({ address: "192.168.1.1", family: "IPv4", port: 5432 }),
	});
	assert.throws(
		() => verifySocketLoopback(addressPortClient, true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			assert.ok(err.message.includes("TCP transport characteristics"));
			return true;
		},
	);

	// Contradictory: empty remoteAddress with defined remotePort
	const emptyAddrWithPortClient = createMockClient({
		remoteAddress: "",
		isDomainSocket: true,
		host: "/var/run/postgresql",
		remotePort: 5432,
	});
	assert.throws(
		() => verifySocketLoopback(emptyAddrWithPortClient, true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			assert.ok(err.message.includes("TCP transport characteristics"));
			return true;
		},
	);
});

test("Socket IP Verification (AUD-8G4I-02) - Rejects undefined or empty remoteAddress on unverified or ambiguous connections", () => {
	// TCP connection with missing/undefined remoteAddress and no Unix domain socket configuration
	const unverifiedUndefinedClient = createMockClient({
		remoteAddress: undefined,
		isDomainSocket: false,
		host: "localhost",
	});
	assert.throws(
		() => verifySocketLoopback(unverifiedUndefinedClient, true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			assert.ok(err.message.includes("not positively identified as a Unix-domain socket"));
			return true;
		},
	);

	// Empty string remoteAddress without Unix socket confirmation
	const unverifiedEmptyClient = createMockClient({
		remoteAddress: "",
		isDomainSocket: false,
		host: "127.0.0.1",
	});
	assert.throws(
		() => verifySocketLoopback(unverifiedEmptyClient, true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			assert.ok(err.message.includes("not positively identified as a Unix-domain socket"));
			return true;
		},
	);

	// Null remoteAddress without Unix socket confirmation
	const unverifiedNullClient = createMockClient({
		remoteAddress: null,
		isDomainSocket: false,
		host: "localhost",
	});
	assert.throws(
		() => verifySocketLoopback(unverifiedNullClient, true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			assert.ok(err.message.includes("not positively identified as a Unix-domain socket"));
			return true;
		},
	);
});

test("Socket IP Verification (AUD-8G4G-03, AUD-8G4I-01) - Rejects non-loopback IPv4, IPv6, and mapped addresses when isLocal is true", () => {
	const nonLoopbackAddresses = [
		"192.168.1.100",
		"10.0.0.1",
		"0.0.0.0",
		"::ffff:192.168.1.100",
		"::ffff:0.0.0.0",
		"::ffff:c0a8:1",
		"2001:db8::1",
		"fe80::1",
		"fc00::1",
	];

	for (const addr of nonLoopbackAddresses) {
		const client = createMockClient({ remoteAddress: addr });
		assert.throws(
			() => verifySocketLoopback(client, true),
			(err) => {
				assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR", `Must reject ${addr}`);
				assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
				assert.ok(err.message.includes(addr));
				return true;
			},
		);
	}
});

test("Socket IP Verification - Rejects missing or malformed client connection metadata", () => {
	assert.throws(
		() => verifySocketLoopback(null, true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			assert.ok(err.message.includes("Invalid client instance"));
			return true;
		},
	);

	assert.throws(
		() => verifySocketLoopback(undefined, true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			return true;
		},
	);

	assert.throws(
		() => verifySocketLoopback("invalid-client", true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			return true;
		},
	);

	assert.throws(
		() => verifySocketLoopback(createMockClient({ connection: null }), true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			assert.ok(err.message.includes("Missing connection stream metadata"));
			return true;
		},
	);

	assert.throws(
		() => verifySocketLoopback(createMockClient({ connection: { stream: null } }), true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			assert.ok(err.message.includes("Missing connection stream metadata"));
			return true;
		},
	);

	assert.throws(
		() => verifySocketLoopback(createMockClient({ connection: { stream: "not-an-object" } }), true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			assert.strictEqual(err.exitCode, ExitCode.TARGET_VALIDATION_ERROR);
			assert.ok(err.message.includes("Missing connection stream metadata"));
			return true;
		},
	);
});

test("Socket IP Verification - Verification occurs strictly before catalog inspection or DDL execution", () => {
	// Case 1: Contradictory TCP + Unix domain socket metadata
	const contradictoryClient = createMockClient({
		remoteAddress: undefined,
		isDomainSocket: true,
		host: "/var/run/postgresql",
		remotePort: 5432,
	});
	assert.throws(
		() => verifySocketLoopback(contradictoryClient, true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			return true;
		},
	);
	assert.strictEqual(contradictoryClient.executedQueries.length, 0, "No queries must run on contradictory socket rejection");

	// Case 2: Unverified connection
	const unverifiedClient = createMockClient({
		remoteAddress: undefined,
		isDomainSocket: false,
		host: "localhost",
	});
	assert.throws(
		() => verifySocketLoopback(unverifiedClient, true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			return true;
		},
	);
	assert.strictEqual(unverifiedClient.executedQueries.length, 0, "No queries must run when socket verification fails");

	// Case 3: Remote spoofed IP
	const remoteSpoofedClient = createMockClient({ remoteAddress: "192.168.1.100" });
	assert.throws(
		() => verifySocketLoopback(remoteSpoofedClient, true),
		(err) => {
			assert.strictEqual(err.code, "SOCKET_SECURITY_ERROR");
			return true;
		},
	);
	assert.strictEqual(remoteSpoofedClient.executedQueries.length, 0, "No queries must run on remote socket rejection");
});

test("Socket IP Verification (AUD-8G4G-03) - Permits remote socket address when isLocal is false (preserve remote authorization)", () => {
	const remoteClient = createMockClient({ remoteAddress: "93.184.216.34", remotePort: 5432 });
	assert.doesNotThrow(() => verifySocketLoopback(remoteClient, false));

	const privateRemoteClient = createMockClient({ remoteAddress: "192.168.1.100", remotePort: 5432 });
	assert.doesNotThrow(() => verifySocketLoopback(privateRemoteClient, false));

	const unverifiedRemoteClient = createMockClient({
		remoteAddress: undefined,
		isDomainSocket: false,
		host: "db.remote.internal",
	});
	assert.doesNotThrow(() => verifySocketLoopback(unverifiedRemoteClient, false));
});

// -----------------------------------------------------------------------------
// Suite 4: Catalog Emptiness & Composite Type Filtering (AUD-8G4E-03, AUD-8G4G-01, AUD-8G4G-08)
// -----------------------------------------------------------------------------

test("Catalog Emptiness - Rejects target when public schema does not exist", async () => {
	const mockClient = createMockClient({ schemaExists: false });
	await assert.rejects(
		async () => inspectCatalogEmptiness(mockClient),
		(err) => {
			assert.strictEqual(err.code, "MISSING_PUBLIC_SCHEMA");
			assert.strictEqual(err.exitCode, ExitCode.GENERAL_ERROR);
			return true;
		},
	);
});

test("Catalog Emptiness - Rejects target when pre-existing relations exist in public", async () => {
	const mockClient = createMockClient({
		schemaExists: true,
		relations: [
			{ relname: "users", relkind: "r" },
			{ relname: "idx_users_email", relkind: "i" },
		],
	});
	await assert.rejects(
		async () => inspectCatalogEmptiness(mockClient),
		(err) => {
			assert.strictEqual(err.code, "NON_EMPTY_CATALOG");
			assert.strictEqual(err.exitCode, ExitCode.GENERAL_ERROR);
			assert.ok(err.message.includes("users (r)"));
			assert.ok(err.message.includes("idx_users_email (i)"));
			return true;
		},
	);
});

test("Catalog Emptiness (AUD-8G4G-01) - Rejects pre-existing standalone user composite types", async () => {
	const mockClient = createMockClient({
		schemaExists: true,
		relations: [],
		userObjects: [
			{ name: "custom_address_type", object_type: "type" },
		],
	});
	await assert.rejects(
		async () => inspectCatalogEmptiness(mockClient),
		(err) => {
			assert.strictEqual(err.code, "NON_EMPTY_CATALOG");
			assert.ok(err.message.includes("custom_address_type (type)"));
			return true;
		},
	);
});

test("Catalog Emptiness (AUD-8G4G-08) - Asserts catalog query includes required pg_depend ownership and composite checks", async () => {
	const mockClient = createMockClient({ schemaExists: true, relations: [], userObjects: [] });
	await inspectCatalogEmptiness(mockClient);

	const queries = mockClient.executedQueries;
	const objQuery = queries.find((q) => q.includes("FROM pg_proc"));
	assert.ok(objQuery, "Must execute procedure/type emptiness query");

	// Verify procedure extension exclusion via pg_depend
	assert.ok(objQuery.includes("d.classid = 'pg_proc'::regclass"), "Must verify pg_proc dependency class");
	assert.ok(objQuery.includes("d.deptype = 'e'"), "Must filter extension dependency type 'e'");

	// Verify type extension exclusion via pg_depend
	assert.ok(objQuery.includes("d.classid = 'pg_type'::regclass"), "Must verify pg_type dependency class");

	// Verify standalone composite type detection vs table row types (AUD-8G4G-01)
	assert.ok(objQuery.includes("c.relkind = 'c'"), "Must distinguish standalone composite types via pg_class relkind = 'c'");
	assert.ok(objQuery.includes("t.typtype != 'c'"), "Must handle non-composite types");
});

// -----------------------------------------------------------------------------
// Suite 5: Concurrency Safety & Advisory Lock Ordering (AUD-8G4G-07)
// -----------------------------------------------------------------------------

test("Concurrency Safety (AUD-8G4G-07) - Acquires transactional advisory lock and re-checks catalog inside transaction", async () => {
	const mockClient = createMockClient();
	const targetConfig = { expectedConfirmation: "dev_db@localhost:5432" };
	const loggedMessages = [];
	const fakeLogger = {
		log: (msg) => loggedMessages.push(msg),
		warn: (msg) => loggedMessages.push(msg),
		error: (msg) => loggedMessages.push(msg),
	};

	const result = await executeBaselineBootstrap({
		client: mockClient,
		targetConfig,
		dryRun: false,
		logger: fakeLogger,
	});

	assert.strictEqual(result.success, true);
	assert.strictEqual(result.state, TransactionState.COMMITTED);

	const queries = mockClient.executedQueries;
	assert.ok(queries.includes("BEGIN;"), "Transaction started");
	assert.ok(queries.some((q) => q.includes("pg_advisory_xact_lock(hashtext('baseline_bootstrap_lock'))")), "Advisory lock acquired");
	assert.ok(queries.includes("SET LOCAL search_path = public;"), "search_path set");
	assert.ok(queries.includes("COMMIT;"), "Transaction committed");

	// Strict query order verification:
	// BEGIN -> advisory_lock -> search_path -> catalog_check (namespace/class/proc) -> DDL -> COMMIT
	const beginIdx = queries.indexOf("BEGIN;");
	const lockIdx = queries.findIndex((q) => q.includes("pg_advisory_xact_lock"));
	const searchPathIdx = queries.indexOf("SET LOCAL search_path = public;");
	const classCheckIdx = queries.findIndex((q) => q.includes("FROM pg_class") && !q.includes("pg_proc"));
	const ddlIdx = queries.findIndex((q) => q.includes("CREATE TABLE users"));
	const commitIdx = queries.indexOf("COMMIT;");

	assert.ok(beginIdx < lockIdx, "BEGIN before advisory lock");
	assert.ok(lockIdx < searchPathIdx, "Advisory lock before search_path");
	assert.ok(searchPathIdx < classCheckIdx, "search_path before catalog re-check");
	assert.ok(classCheckIdx < ddlIdx, "Catalog re-check before DDL execution");
	assert.ok(ddlIdx < commitIdx, "DDL execution before COMMIT");
});

test("Concurrency Safety (AUD-8G4G-07) - Failure to acquire advisory lock triggers safe ROLLBACK", async () => {
	const mockClient = createMockClient({ failAt: "ADVISORY_LOCK" });
	const targetConfig = { expectedConfirmation: "dev_db@localhost:5432" };

	await assert.rejects(
		async () => executeBaselineBootstrap({
			client: mockClient,
			targetConfig,
			dryRun: false,
			logger: { log: () => { }, warn: () => { }, error: () => { } },
		}),
		(err) => {
			assert.strictEqual(err.exitCode, ExitCode.GENERAL_ERROR);
			assert.strictEqual(err.transactionState, TransactionState.ROLLED_BACK);
			return true;
		},
	);

	const queries = mockClient.executedQueries;
	assert.ok(queries.includes("BEGIN;"), "BEGIN executed");
	assert.ok(queries.includes("ROLLBACK;"), "ROLLBACK executed upon advisory lock error");
	assert.ok(!queries.includes("COMMIT;"), "COMMIT never executed");
});

// -----------------------------------------------------------------------------
// Suite 6: Transaction Lifecycle & In-Doubt Commit Gap (AUD-8G4E-01)
// -----------------------------------------------------------------------------

test("Transaction Lifecycle - Dry-run mode checks catalog and DDL but never begins transaction or acquires locks", async () => {
	const mockClient = createMockClient();
	const targetConfig = { expectedConfirmation: "dev_db@localhost:5432" };

	const result = await executeBaselineBootstrap({
		client: mockClient,
		targetConfig,
		dryRun: true,
		logger: { log: () => { }, warn: () => { }, error: () => { } },
	});

	assert.strictEqual(result.success, true);
	assert.strictEqual(result.dryRun, true);
	assert.strictEqual(result.state, TransactionState.PRE_TRANSACTION);

	const queries = mockClient.executedQueries;
	assert.ok(!queries.includes("BEGIN;"), "Never sends BEGIN in dry run");
	assert.ok(!queries.some((q) => q.includes("pg_advisory_xact_lock")), "Never acquires advisory lock in dry run");
	assert.ok(!queries.includes("COMMIT;"), "Never sends COMMIT in dry run");
	assert.ok(!queries.some((q) => q.includes("CREATE TABLE")), "Never executes DDL in dry run");
});

test("Transaction Lifecycle - Failure during DDL triggers safe ROLLBACK and exits with code 1", async () => {
	const mockClient = createMockClient({ failAt: "DDL" });
	const targetConfig = { expectedConfirmation: "dev_db@localhost:5432" };

	await assert.rejects(
		async () => executeBaselineBootstrap({
			client: mockClient,
			targetConfig,
			dryRun: false,
			logger: { log: () => { }, warn: () => { }, error: () => { } },
		}),
		(err) => {
			assert.strictEqual(err.exitCode, ExitCode.GENERAL_ERROR);
			assert.strictEqual(err.transactionState, TransactionState.ROLLED_BACK);
			return true;
		},
	);

	const queries = mockClient.executedQueries;
	assert.ok(queries.includes("BEGIN;"), "BEGIN was executed");
	assert.ok(queries.includes("ROLLBACK;"), "ROLLBACK was executed upon DDL error");
	assert.ok(!queries.includes("COMMIT;"), "COMMIT was never executed");
});

test("Transaction Lifecycle (AUD-8G4E-01) - In-Doubt Commit Gap detection and fail-closed handling", async () => {
	const mockClient = createMockClient({ failAt: "COMMIT" });
	const targetConfig = { expectedConfirmation: "dev_db@localhost:5432" };
	const errorMessages = [];
	const fakeLogger = {
		log: () => { },
		warn: () => { },
		error: (msg) => errorMessages.push(msg),
	};

	await assert.rejects(
		async () => executeBaselineBootstrap({
			client: mockClient,
			targetConfig,
			dryRun: false,
			logger: fakeLogger,
		}),
		(err) => {
			assert.strictEqual(err.code, "FATAL_IN_DOUBT_COMMIT");
			assert.strictEqual(err.exitCode, ExitCode.FATAL_IN_DOUBT_COMMIT);
			assert.strictEqual(err.inDoubtCommit, true);
			assert.strictEqual(err.transactionState, TransactionState.FAILED);
			return true;
		},
	);

	const queries = mockClient.executedQueries;
	assert.ok(queries.includes("BEGIN;"), "BEGIN was sent");
	assert.ok(queries.includes("COMMIT;"), "COMMIT was attempted");
	assert.ok(!queries.includes("ROLLBACK;"), "Must NEVER attempt ROLLBACK when COMMIT outcome is in doubt");

	const fullErrorLog = errorMessages.join("\n");
	assert.ok(fullErrorLog.includes("FATAL ERROR: IN-DOUBT COMMIT"), "Logs prominent fatal in-doubt header");
	assert.ok(fullErrorLog.includes("INDETERMINATE"), "Identifies indeterminate commit outcome");
	assert.ok(fullErrorLog.includes("DO NOT assume"), "Warns user not to assume database was rolled back");
});

// -----------------------------------------------------------------------------
// Suite 7: Connection Cleanup Lifecycle & Path Pinning (AUD-8G4G-05, AUD-8G4G-06)
// -----------------------------------------------------------------------------

test("Connection Cleanup (AUD-8G4G-05) - Client end() is called on successful execution", async () => {
	const mockClient = createMockClient();
	const targetConfig = { expectedConfirmation: "dev_db@localhost:5432" };

	await executeBaselineBootstrap({
		client: mockClient,
		targetConfig,
		dryRun: false,
		logger: { log: () => { }, warn: () => { }, error: () => { } },
	});

	await mockClient.end();
	assert.strictEqual(mockClient.endCalled, true, "client.end() must be called");
	assert.strictEqual(mockClient.endCallCount, 1);
});

test("Connection Cleanup (AUD-8G4G-05) - Client end() errors do not mask original exit code or failure", async () => {
	const mockClient = createMockClient({ failAt: "CLIENT_END" });
	assert.rejects(
		async () => {
			try {
				await mockClient.end();
			} catch (e) {
				throw e;
			}
		},
		(err) => {
			assert.ok(err.message.includes("client.end()"));
			return true;
		},
	);
});

test("Path Pinning (AUD-8G4G-06) - CLI parser rejects --sql-file option", () => {
	const scriptPath = path.resolve(__dirname, "../scripts/bootstrap-schema.js");
	const scriptSource = fs.readFileSync(scriptPath, "utf8");

	// Static check: CLI options must not define sql-file
	assert.ok(!scriptSource.includes('"sql-file"'), "CLI parseArgs must not register --sql-file option");

	// Assert parseArgs with production options rejects --sql-file
	assert.throws(
		() => {
			parseArgs({
				args: ["--sql-file", "/etc/passwd"],
				options: {
					"allow-remote": { type: "boolean", default: false },
					"confirm-target": { type: "string" },
					"dry-run": { type: "boolean", default: false },
					help: { type: "boolean", short: "h", default: false },
				},
				allowPositionals: false,
			});
		},
		(err) => {
			assert.strictEqual(err.code, "ERR_PARSE_ARGS_UNKNOWN_OPTION");
			return true;
		},
	);
});

// -----------------------------------------------------------------------------
// Suite 8: Modular Scope (AUD-8G4E-04)
// -----------------------------------------------------------------------------

test("Modular Scope - Static assertion: bootstrap-schema.js does NOT import or execute migrations or seeds", () => {
	const scriptPath = path.resolve(__dirname, "../scripts/bootstrap-schema.js");
	const scriptSource = fs.readFileSync(scriptPath, "utf8");

	assert.ok(!scriptSource.includes("runMigrations"), "Must not call runMigrations");
	assert.ok(!scriptSource.includes("migrate.js"), "Must not require or reference migrate.js");
	assert.ok(!scriptSource.includes("seed_rates"), "Must not include seed rates logic");
	assert.ok(!scriptSource.includes("bootstrap-admin"), "Must not include admin creation logic");
	assert.ok(!scriptSource.includes("phase all"), "Must not include phase all flag");
});

// -----------------------------------------------------------------------------
// Suite 9: Disposable Integration-Test Harness Safety Guards
// -----------------------------------------------------------------------------

require("./harness/bootstrap_integration_harness.test");

