"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { calculateRiceUsage, calculateMonthlyRiceUsage } = require("../src/services/billing.service");

function makeRecord(date, status = "WORKING", mothers = 10, children = 20) {
	return {
		date,
		status,
		pregnant_mothers: mothers,
		lactating_mothers: 0,
		boys_6m_3y: children,
		girls_6m_3y: 0,
		boys_3y_6y: 0,
		girls_3y_6y: 0,
	};
}

test("Group 1 days (Mon, Wed, Fri) use 0.110 kg mother and 0.050 kg child", () => {
	// 2026-11-02 Mon, 2026-11-04 Wed, 2026-11-06 Fri
	for (const date of ["2026-11-02", "2026-11-04", "2026-11-06"]) {
		const usage = calculateRiceUsage(makeRecord(date, "WORKING", 10, 20));
		assert.ok(Math.abs(usage - (10 * 0.11 + 20 * 0.05)) < 1e-9, `Failed for ${date}: ${usage}`);
	}
});

test("Group 2 days (Tue, Thu, Sat) use 0.075 kg mother and 0.075 kg child", () => {
	// 2026-11-03 Tue, 2026-11-05 Thu, 2026-11-07 Sat
	for (const date of ["2026-11-03", "2026-11-05", "2026-11-07"]) {
		const usage = calculateRiceUsage(makeRecord(date, "WORKING", 10, 20));
		assert.ok(Math.abs(usage - (10 * 0.075 + 20 * 0.075)) < 1e-9, `Failed for ${date}: ${usage}`);
	}
});

test("Working Sunday uses Group 2 norms (0.075 / 0.075)", () => {
	// 2026-11-08 Sun
	const usage = calculateRiceUsage(makeRecord("2026-11-08", "WORKING", 10, 20));
	assert.ok(Math.abs(usage - (10 * 0.075 + 20 * 0.075)) < 1e-9, `Failed for working Sunday: ${usage}`);
});

test("Holiday Sunday allocates 0 rice", () => {
	const usage = calculateRiceUsage(makeRecord("2026-11-08", "HOLIDAY", 10, 20));
	assert.equal(usage, 0);
});

test("Monthly aggregation sums daily Group 1, Group 2, working Sunday, and excludes holiday Sunday", () => {
	const records = [
		makeRecord("2026-11-02", "WORKING", 10, 20), // Mon (G1): 2.1
		makeRecord("2026-11-03", "WORKING", 10, 20), // Tue (G2): 2.25
		makeRecord("2026-11-04", "WORKING", 10, 20), // Wed (G1): 2.1
		makeRecord("2026-11-05", "WORKING", 10, 20), // Thu (G2): 2.25
		makeRecord("2026-11-06", "WORKING", 10, 20), // Fri (G1): 2.1
		makeRecord("2026-11-07", "WORKING", 10, 20), // Sat (G2): 2.25
		makeRecord("2026-11-08", "WORKING", 10, 20), // Working Sun (G2): 2.25
		makeRecord("2026-11-15", "HOLIDAY", 10, 20), // Holiday Sun: 0
	];
	const expected = 3 * 2.1 + 4 * 2.25; // 6.3 + 9.0 = 15.3
	const total = calculateMonthlyRiceUsage(records);
	assert.ok(Math.abs(total - expected) < 1e-9, `Expected ${expected}, got ${total}`);
});

test("Configured Group 2 rice norms override default 0.075 while older snapshots fall back to 0.075", () => {
	const customConfig = {
		form1Norms: {
			rice_mother: 0.11,
			rice_child: 0.05,
			rice_g2_mother: 0.8,
			rice_g2_child: 0.6,
			dal_group2_person: 0.03,
			oil_person_ml: 2,
			salt_person: 0.002,
		},
	};
	const g2Usage = calculateRiceUsage(makeRecord("2026-11-03", "WORKING", 10, 20), customConfig);
	assert.ok(Math.abs(g2Usage - (10 * 0.8 + 20 * 0.6)) < 1e-9);

	const legacySnapshot = {
		form1Norms: {
			rice_mother: 0.11,
			rice_child: 0.05,
			dal_group2_person: 0.03,
			oil_person_ml: 2,
			salt_person: 0.002,
		},
	};
	const legacyG2Usage = calculateRiceUsage(makeRecord("2026-11-03", "WORKING", 10, 20), legacySnapshot);
	assert.ok(Math.abs(legacyG2Usage - (10 * 0.075 + 20 * 0.075)) < 1e-9, `Expected 2.25, got ${legacyG2Usage}`);
});
