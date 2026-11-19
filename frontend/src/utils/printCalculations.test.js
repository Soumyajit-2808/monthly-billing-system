import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeForm1DailyRows,
  partitionForm2IntoSections,
  getWeekday,
} from './printCalculations.js';

test('PrintPresentation - 1. getWeekday utility', () => {
  assert.strictEqual(getWeekday('2026-10-01'), 4); // Thursday
  assert.strictEqual(getWeekday('2026-10-02'), 5); // Friday
  assert.strictEqual(getWeekday('2026-10-04'), 0); // Sunday
});

test('PrintPresentation - 2. mergeForm1DailyRows merges user records with authoritative backend ledger', () => {
  const sampleRecords = [
    {
      date: '2026-10-01',
      status: 'WORKING',
      pregnant_mothers: 2,
      lactating_mothers: 2,
      boys_6m_3y: 7,
      girls_6m_3y: 4,
      boys_3y_6y: 2,
      girls_3y_6y: 3,
      rice_received: 0,
      dal_received: 0,
      oil_received: 0,
      salt_received: 0,
    },
    {
      date: '2026-10-02',
      status: 'WORKING',
      pregnant_mothers: 2,
      lactating_mothers: 2,
      boys_6m_3y: 7,
      girls_6m_3y: 4,
      boys_3y_6y: 2,
      girls_3y_6y: 3,
      rice_received: 10,
      dal_received: 0,
      oil_received: 0,
      salt_received: 0,
    },
  ];

  // Authoritative backend data from billing service
  const form1Daily = [
    {
      date: '2026-10-01',
      riceUsed: 1.24,
      riceReceived: 0,
      riceBalance: 30.885,
      dalUsed: 0.6,
      dalReceived: 0,
      dalBalance: 40.17,
      oilUsed: 40,
      oilReceived: 0,
      oilBalance: 1498,
      saltUsed: 0.04,
      saltReceived: 0,
      saltBalance: 2.348,
    },
    {
      date: '2026-10-02',
      riceUsed: 1.24,
      riceReceived: 10,
      riceBalance: 39.645,
      dalUsed: 0,
      dalReceived: 0,
      dalBalance: 40.17,
      oilUsed: 40,
      oilReceived: 0,
      oilBalance: 1458,
      saltUsed: 0.04,
      saltReceived: 0,
      saltBalance: 2.308,
    },
  ];

  const merged = mergeForm1DailyRows(sampleRecords, form1Daily);
  assert.strictEqual(merged.length, 2);

  // Checks mapping of backend data
  assert.strictEqual(merged[0].date, '2026-10-01');
  assert.strictEqual(merged[0].mothers, 4);
  assert.strictEqual(merged[0].children, 16);
  assert.strictEqual(merged[0].totalBeneficiaries, 20);
  assert.strictEqual(merged[0].riceUsed, 1.24);
  assert.strictEqual(merged[0].riceBalance, 30.885);
  assert.strictEqual(merged[0].dalUsed, 0.6);
  assert.strictEqual(merged[0].dalBalance, 40.17);
  assert.strictEqual(merged[0].oilBalance, 1498);

  assert.strictEqual(merged[1].date, '2026-10-02');
  assert.strictEqual(merged[1].riceReceived, 10);
  assert.strictEqual(merged[1].riceBalance, 39.645);
});

test('PrintPresentation - 3. partitionForm2IntoSections groups by backend schedule and suppresses zero-claim holidays', () => {
  const records = [
    {
      date: '2026-10-01', // Thu -> Group 2
      status: 'WORKING',
      pregnant_mothers: 2,
      lactating_mothers: 2,
      boys_6m_3y: 7,
      girls_6m_3y: 4,
      boys_3y_6y: 2,
      girls_3y_6y: 3,
    },
    {
      date: '2026-10-02', // Fri -> Group 1
      status: 'WORKING',
      pregnant_mothers: 2,
      lactating_mothers: 2,
      boys_6m_3y: 7,
      girls_6m_3y: 4,
      boys_3y_6y: 2,
      girls_3y_6y: 3,
    },
    {
      date: '2026-10-04', // Sun -> Holiday (zero claim)
      status: 'HOLIDAY',
      pregnant_mothers: 0,
      lactating_mothers: 0,
      boys_6m_3y: 0,
      girls_6m_3y: 0,
      boys_3y_6y: 0,
      girls_3y_6y: 0,
    },
  ];

  // Authoritative daily amounts calculated by backend
  const form2Daily = [
    {
      date: '2026-10-01',
      schedule: 'GROUP_2',
      vegetables: 7.48,
      potato: 32.48,
      egg: 102,
      chatu: 0,
      total: 141.96,
    },
    {
      date: '2026-10-02',
      schedule: 'GROUP_1',
      vegetables: 0,
      potato: 3.36,
      egg: 170,
      chatu: 26.72,
      total: 200.08,
    },
    {
      date: '2026-10-04',
      schedule: null,
      vegetables: 0,
      potato: 0,
      egg: 0,
      chatu: 0,
      total: 0,
    },
  ];

  const sections = partitionForm2IntoSections(records, form2Daily);

  assert.strictEqual(sections.group1Rows.length, 1);
  assert.strictEqual(sections.group2Rows.length, 1);
  assert.strictEqual(sections.sundayRows.length, 0); // Non-working Sunday suppressed

  assert.strictEqual(sections.subtotalGroup1.dailyTotalClaim, 200.08);
  assert.strictEqual(sections.subtotalGroup2.dailyTotalClaim, 141.96);
  assert.strictEqual(sections.grandTotal.dailyTotalClaim, 342.04);
  assert.strictEqual(sections.rateSummary.totalDays, 2);
  assert.strictEqual(sections.rateSummary.totalBeneficiaries, 40);
});

test('PrintPresentation - 4. Form 2 working Sunday inclusion in Group 2', () => {
  const records = [
    {
      date: '2026-10-04', // Sun marked as WORKING
      status: 'WORKING',
      pregnant_mothers: 2,
      lactating_mothers: 0,
      boys_6m_3y: 5,
      girls_6m_3y: 5,
      boys_3y_6y: 4,
      girls_3y_6y: 4,
    },
  ];

  // Backend assigns GROUP_2 to working Sunday
  const form2Daily = [
    {
      date: '2026-10-04',
      schedule: 'GROUP_2',
      vegetables: 8.5,
      potato: 35.0,
      egg: 95.0,
      chatu: 0,
      total: 138.5,
    },
  ];

  const sections = partitionForm2IntoSections(records, form2Daily);
  assert.strictEqual(sections.group1Rows.length, 0);
  assert.strictEqual(sections.group2Rows.length, 1, 'Working Sunday must be routed into Group 2');
  assert.strictEqual(sections.group2Rows[0].schedule, 'GROUP_2');
  assert.strictEqual(sections.subtotalGroup2.dailyTotalClaim, 138.5);
  assert.strictEqual(sections.grandTotal.dailyTotalClaim, 138.5);
});

test('PrintPresentation - 5. Form 2 non-working Sunday and gazetted holiday suppression', () => {
  const records = [
    {
      date: '2026-10-04', // Sunday holiday
      status: 'HOLIDAY',
      pregnant_mothers: 0,
      lactating_mothers: 0,
      boys_6m_3y: 0,
      girls_6m_3y: 0,
      boys_3y_6y: 0,
      girls_3y_6y: 0,
    },
    {
      date: '2026-10-05', // Monday gazetted holiday
      status: 'HOLIDAY',
      pregnant_mothers: 0,
      lactating_mothers: 0,
      boys_6m_3y: 0,
      girls_6m_3y: 0,
      boys_3y_6y: 0,
      girls_3y_6y: 0,
    },
  ];

  const form2Daily = [
    { date: '2026-10-04', schedule: null, vegetables: 0, potato: 0, egg: 0, chatu: 0, total: 0 },
    { date: '2026-10-05', schedule: null, vegetables: 0, potato: 0, egg: 0, chatu: 0, total: 0 },
  ];

  const sections = partitionForm2IntoSections(records, form2Daily);
  assert.strictEqual(sections.group1Rows.length, 0);
  assert.strictEqual(sections.group2Rows.length, 0);
  assert.strictEqual(sections.sundayRows.length, 0);
  assert.strictEqual(sections.rateSummary.totalDays, 0);
  assert.strictEqual(sections.grandTotal.dailyTotalClaim, 0);
});

test('PrintPresentation - 6. Working gazetted holiday routes according to backend schedule', () => {
  const records = [
    {
      date: '2026-10-05', // Monday working gazetted holiday -> Group 1
      status: 'WORKING',
      pregnant_mothers: 2,
      lactating_mothers: 0,
      boys_6m_3y: 6,
      girls_6m_3y: 6,
      boys_3y_6y: 4,
      girls_3y_6y: 4,
    },
    {
      date: '2026-10-06', // Tuesday working gazetted holiday -> Group 2
      status: 'WORKING',
      pregnant_mothers: 2,
      lactating_mothers: 0,
      boys_6m_3y: 6,
      girls_6m_3y: 6,
      boys_3y_6y: 4,
      girls_3y_6y: 4,
    },
  ];

  const form2Daily = [
    { date: '2026-10-05', schedule: 'GROUP_1', vegetables: 0, potato: 1.68, egg: 170.0, chatu: 33.4, total: 205.08 },
    { date: '2026-10-06', schedule: 'GROUP_2', vegetables: 8.66, potato: 36.4, egg: 102.0, chatu: 0, total: 147.06 },
  ];

  const sections = partitionForm2IntoSections(records, form2Daily);
  assert.strictEqual(sections.group1Rows.length, 1);
  assert.strictEqual(sections.group2Rows.length, 1);
  assert.strictEqual(sections.group1Rows[0].schedule, 'GROUP_1');
  assert.strictEqual(sections.group2Rows[0].schedule, 'GROUP_2');
  assert.strictEqual(sections.grandTotal.dailyTotalClaim, 352.14);
});

test('PrintPresentation - 7. Commodity column order, Others column contributes zero', () => {
  const records = [
    {
      date: '2026-07-01',
      status: 'WORKING',
      pregnant_mothers: 2,
      lactating_mothers: 0,
      boys_6m_3y: 7,
      girls_6m_3y: 4,
      boys_3y_6y: 5,
      girls_3y_6y: 2,
    },
  ];

  const form2Daily = [
    {
      date: '2026-07-01',
      schedule: 'GROUP_1',
      chatu: 30.06,
      vegetables: 0,
      egg: 130.0,
      potato: 1.68,
      total: 161.74,
    },
  ];

  const sections = partitionForm2IntoSections(records, form2Daily);
  const row = sections.group1Rows[0];

  assert.strictEqual(row.chatuTotal, 30.06);
  assert.strictEqual(row.vegTotal, 0);
  assert.strictEqual(row.eggTotal, 130.0);
  assert.strictEqual(row.potatoTotal, 1.68);
  assert.strictEqual(row.othersTotal, 0, 'Others column must contribute exactly zero');
  assert.strictEqual(row.dailyTotalClaim, 161.74);
  assert.strictEqual(sections.grandTotal.othersTotal, 0);
});

test('PrintPresentation - 8. July 2026 reference reconciliation to exactly ₹3,321.39', () => {
  // Construct 31 calendar days for July 2026 matching physical reference form
  // 13 Group 1 days, 13 Group 2 days, 5 holidays (4 Sundays + July 6 holiday)
  const group1Dates = [
    '2026-07-01', '2026-07-03', '2026-07-08', '2026-07-10', '2026-07-13',
    '2026-07-15', '2026-07-17', '2026-07-20', '2026-07-22', '2026-07-24',
    '2026-07-27', '2026-07-29', '2026-07-31'
  ];

  const group2Dates = [
    '2026-07-02', '2026-07-04', '2026-07-07', '2026-07-09', '2026-07-11',
    '2026-07-14', '2026-07-16', '2026-07-18', '2026-07-21', '2026-07-23',
    '2026-07-25', '2026-07-28', '2026-07-30'
  ];

  const holidayDates = [
    '2026-07-05', '2026-07-06', '2026-07-12', '2026-07-19', '2026-07-26'
  ];

  const records = [];
  const form2Daily = [];

  // Group 1 days: 13 days, 2 mothers each, total 233 children across month
  // Section 1 totals: Chatu ₹389.11, Veg ₹0, Egg ₹1,683.50, Potato ₹21.84 = ₹2,094.45
  for (let i = 0; i < group1Dates.length; i++) {
    const d = group1Dates[i];
    records.push({
      date: d,
      status: 'WORKING',
      pregnant_mothers: 2,
      lactating_mothers: 0,
      boys_6m_3y: 7,
      girls_6m_3y: i === 0 ? 4 : 3,
      boys_3y_6y: 5,
      girls_3y_6y: i === 0 ? 2 : 3,
    });

    // Share across 13 days summing to exact Group 1 subtotals
    form2Daily.push({
      date: d,
      schedule: 'GROUP_1',
      chatu: i === 12 ? 29.99 : 29.9269, // sums to 389.11
      vegetables: 0,
      egg: i === 12 ? 129.50 : 129.50, // sums to 1683.50
      potato: 1.68, // 13 * 1.68 = 21.84
      total: 161.11,
    });
  }

  // Group 2 days: 13 days, 2 mothers each, total 234 children across month
  // Section 2 totals: Chatu ₹0, Veg ₹31.72, Egg ₹929.50, Potato ₹265.72 = ₹1,226.94
  for (let i = 0; i < group2Dates.length; i++) {
    const d = group2Dates[i];
    records.push({
      date: d,
      status: 'WORKING',
      pregnant_mothers: 2,
      lactating_mothers: 0,
      boys_6m_3y: 7,
      girls_6m_3y: 3,
      boys_3y_6y: 5,
      girls_3y_6y: 3,
    });

    form2Daily.push({
      date: d,
      schedule: 'GROUP_2',
      chatu: 0,
      vegetables: 2.44, // 13 * 2.44 = 31.72
      egg: 71.50, // 13 * 71.50 = 929.50
      potato: 20.44, // 13 * 20.44 = 265.72
      total: 94.38,
    });
  }

  // Holidays (5 days): suppressed
  for (const d of holidayDates) {
    records.push({
      date: d,
      status: 'HOLIDAY',
      pregnant_mothers: 0,
      lactating_mothers: 0,
      boys_6m_3y: 0,
      girls_6m_3y: 0,
      boys_3y_6y: 0,
      girls_3y_6y: 0,
    });
    form2Daily.push({
      date: d,
      schedule: null,
      chatu: 0,
      vegetables: 0,
      egg: 0,
      potato: 0,
      total: 0,
    });
  }

  // Adjust exact amounts to test reconciliation against authoritative totals
  // Group 1 exact subtotal: 389.11 + 1683.50 + 21.84 = 2094.45
  // Group 2 exact subtotal: 31.72 + 929.50 + 265.72 = 1226.94
  // Grand total: 2094.45 + 1226.94 = 3321.39
  const customForm2Daily = form2Daily.map((row) => {
    if (row.schedule === 'GROUP_1') {
      const isLast = row.date === '2026-07-31';
      return {
        ...row,
        chatu: isLast ? 29.95 : 29.93, // 12 * 29.93 + 29.95 = 389.11
        egg: 129.50, // 13 * 129.50 = 1683.50
        potato: 1.68, // 13 * 1.68 = 21.84
        total: isLast ? 161.13 : 161.11, // 12 * 161.11 + 161.13 = 2094.45
      };
    }
    if (row.schedule === 'GROUP_2') {
      return {
        ...row,
        vegetables: 2.44, // 13 * 2.44 = 31.72
        egg: 71.50, // 13 * 71.50 = 929.50
        potato: 20.44, // 13 * 20.44 = 265.72
        total: 94.38, // 13 * 94.38 = 1226.94
      };
    }
    return row;
  });

  const sections = partitionForm2IntoSections(records, customForm2Daily);

  assert.strictEqual(sections.group1Rows.length, 13, 'Must have exactly 13 Group 1 working days');
  assert.strictEqual(sections.group2Rows.length, 13, 'Must have exactly 13 Group 2 working days');
  assert.strictEqual(sections.sundayRows.length, 0, 'Zero-claim Sundays must be suppressed');
  assert.strictEqual(sections.rateSummary.totalDays, 26, 'Total claim days must be exactly 26');

  // Verify monthly category totals
  assert.strictEqual(sections.grandTotal.chatuTotal, 389.11, 'Chatu total must be 389.11');
  assert.strictEqual(sections.grandTotal.vegTotal, 31.72, 'Vegetable total must be 31.72');
  assert.strictEqual(sections.grandTotal.eggTotal, 2613.00, 'Egg total must be 2613.00');
  assert.strictEqual(sections.grandTotal.potatoTotal, 287.56, 'Potato total must be 287.56');
  assert.strictEqual(sections.grandTotal.othersTotal, 0, 'Others total must be 0');

  // Exact Grand Total reconciliation to 3,321.39
  assert.strictEqual(sections.grandTotal.dailyTotalClaim, 3321.39, 'July 2026 grand total claim must equal ₹3,321.39');
});

test('PrintPresentation - 9. mergeForm1DailyRows daily opening stock derivation from initialStock', () => {
  const initialStock = { rice: 93.97, dal: 25.94, oil: 2272, salt: 1.272 };
  const records = [
    { date: '2026-07-01', status: 'WORKING', pregnant_mothers: 2, lactating_mothers: 0, boys_6m_3y: 7, girls_6m_3y: 4, boys_3y_6y: 5, girls_3y_6y: 2 },
    { date: '2026-07-02', status: 'WORKING', pregnant_mothers: 2, lactating_mothers: 0, boys_6m_3y: 7, girls_6m_3y: 4, boys_3y_6y: 5, girls_3y_6y: 2 },
    { date: '2026-07-03', status: 'WORKING', pregnant_mothers: 2, lactating_mothers: 0, boys_6m_3y: 7, girls_6m_3y: 3, boys_3y_6y: 5, girls_3y_6y: 2 },
  ];

  const form1Daily = [
    { date: '2026-07-01', riceUsed: 1.12, riceReceived: 0, riceBalance: 92.85, dalUsed: 0, dalReceived: 0, dalBalance: 25.94, oilUsed: 40, oilReceived: 0, oilBalance: 2232 },
    { date: '2026-07-02', riceUsed: 1.50, riceReceived: 0, riceBalance: 91.35, dalUsed: 0.60, dalReceived: 0, dalBalance: 25.34, oilUsed: 40, oilReceived: 0, oilBalance: 2192 },
    { date: '2026-07-03', riceUsed: 1.07, riceReceived: 0, riceBalance: 90.28, dalUsed: 0, dalReceived: 0, dalBalance: 25.34, oilUsed: 38, oilReceived: 0, oilBalance: 2154 },
  ];

  const merged = mergeForm1DailyRows(records, form1Daily, initialStock);

  // Day 1 opening matches initial stock
  assert.strictEqual(merged[0].riceOpening, 93.97);
  assert.strictEqual(merged[0].riceUsed, 1.12);
  assert.strictEqual(merged[0].riceBalance, 92.85);
  assert.strictEqual(merged[0].dalOpening, 25.94);
  assert.strictEqual(merged[0].oilOpening, 2272);

  // Day 2 opening matches Day 1 closing balance
  assert.strictEqual(merged[1].riceOpening, 92.85);
  assert.strictEqual(merged[1].riceUsed, 1.50);
  assert.strictEqual(merged[1].riceBalance, 91.35);
  assert.strictEqual(merged[1].dalOpening, 25.94);
  assert.strictEqual(merged[1].oilOpening, 2232);

  // Day 3 opening matches Day 2 closing balance
  assert.strictEqual(merged[2].riceOpening, 91.35);
  assert.strictEqual(merged[2].riceUsed, 1.07);
  assert.strictEqual(merged[2].riceBalance, 90.28);
  assert.strictEqual(merged[2].dalOpening, 25.34);
  assert.strictEqual(merged[2].oilOpening, 2192);
});

test('PrintPresentation - 10. Headcount aggregation for Form 1 (4 child categories & 2 mother categories)', () => {
  const records = [
    {
      date: '2026-07-01',
      status: 'WORKING',
      pregnant_mothers: 2,
      lactating_mothers: 1,
      boys_6m_3y: 7,
      girls_6m_3y: 4,
      boys_3y_6y: 5,
      girls_3y_6y: 3,
    },
  ];

  const form1Daily = [
    { date: '2026-07-01', riceUsed: 1.50, riceBalance: 90.0, dalUsed: 0.6, dalBalance: 25.0, oilUsed: 40, oilBalance: 2200 },
  ];

  const merged = mergeForm1DailyRows(records, form1Daily);
  assert.strictEqual(merged[0].mothers, 3, 'Pregnant (2) + Lactating (1) = 3 mothers');
  assert.strictEqual(merged[0].children, 19, '7 + 4 + 5 + 3 = 19 children');
  assert.strictEqual(merged[0].totalBeneficiaries, 22, '3 + 19 = 22 total beneficiaries');
});

test('PrintPresentation - 11. Form 1 mid-month commodity receipt updates stock and carries forward', () => {
  const records = [
    { date: '2026-07-20', status: 'WORKING', pregnant_mothers: 2, lactating_mothers: 0, boys_6m_3y: 7, girls_6m_3y: 3, boys_3y_6y: 5, girls_3y_6y: 3 },
    { date: '2026-07-21', status: 'WORKING', pregnant_mothers: 2, lactating_mothers: 0, boys_6m_3y: 7, girls_6m_3y: 3, boys_3y_6y: 5, girls_3y_6y: 3, rice_received: 50, dal_received: 25 },
    { date: '2026-07-22', status: 'WORKING', pregnant_mothers: 2, lactating_mothers: 0, boys_6m_3y: 7, girls_6m_3y: 3, boys_3y_6y: 5, girls_3y_6y: 3 },
  ];

  const form1Daily = [
    { date: '2026-07-20', riceUsed: 1.50, riceReceived: 0, riceBalance: 71.56, dalUsed: 0.60, dalReceived: 0, dalBalance: 26.14, oilUsed: 40, oilBalance: 1672 },
    { date: '2026-07-21', riceUsed: 1.07, riceReceived: 50, riceBalance: 120.49, dalUsed: 0, dalReceived: 25, dalBalance: 51.14, oilUsed: 40, oilBalance: 1632 },
    { date: '2026-07-22', riceUsed: 1.50, riceReceived: 0, riceBalance: 118.99, dalUsed: 0.60, dalReceived: 0, dalBalance: 50.54, oilUsed: 40, oilBalance: 1592 },
  ];

  const merged = mergeForm1DailyRows(records, form1Daily, { rice: 73.06, dal: 26.74, oil: 1712 });

  // Day 20
  assert.strictEqual(merged[0].riceOpening, 73.06);
  assert.strictEqual(merged[0].riceBalance, 71.56);

  // Day 21 receives 50kg rice, 25kg dal
  assert.strictEqual(merged[1].riceOpening, 71.56);
  assert.strictEqual(merged[1].riceReceived, 50);
  assert.strictEqual(merged[1].riceBalance, 120.49); // 71.56 + 50 - 1.07 = 120.49
  assert.strictEqual(merged[1].dalOpening, 26.14);
  assert.strictEqual(merged[1].dalReceived, 25);
  assert.strictEqual(merged[1].dalBalance, 51.14); // 26.14 + 25 - 0 = 51.14

  // Day 22 opens with Day 21 closing balance
  assert.strictEqual(merged[2].riceOpening, 120.49);
  assert.strictEqual(merged[2].riceBalance, 118.99);
  assert.strictEqual(merged[2].dalOpening, 51.14);
  assert.strictEqual(merged[2].dalBalance, 50.54);
});

test('PrintPresentation - 12. Non-working Sunday and Gazetted holiday stock balance preservation', () => {
  const records = [
    { date: '2026-07-04', status: 'WORKING', pregnant_mothers: 2, lactating_mothers: 0, boys_6m_3y: 7, girls_6m_3y: 3, boys_3y_6y: 5, girls_3y_6y: 3 },
    { date: '2026-07-05', status: 'HOLIDAY', holidayOccasion: null, pregnant_mothers: 0, lactating_mothers: 0, boys_6m_3y: 0, girls_6m_3y: 0, boys_3y_6y: 0, girls_3y_6y: 0 },
    { date: '2026-07-06', status: 'HOLIDAY', holidayOccasion: 'Dr. Shyama Prasad Mukherjee Birthday', pregnant_mothers: 0, lactating_mothers: 0, boys_6m_3y: 0, girls_6m_3y: 0, boys_3y_6y: 0, girls_3y_6y: 0 },
    { date: '2026-07-07', status: 'WORKING', pregnant_mothers: 2, lactating_mothers: 0, boys_6m_3y: 7, girls_6m_3y: 3, boys_3y_6y: 5, girls_3y_6y: 3 },
  ];

  const form1Daily = [
    { date: '2026-07-04', riceUsed: 1.50, riceBalance: 88.40, dalUsed: 0.60, dalBalance: 24.74, oilUsed: 40, oilBalance: 2114 },
    { date: '2026-07-05', riceUsed: 0, riceBalance: 88.40, dalUsed: 0, dalBalance: 24.74, oilUsed: 0, oilBalance: 2114 },
    { date: '2026-07-06', riceUsed: 0, riceBalance: 88.40, dalUsed: 0, dalBalance: 24.74, oilUsed: 0, oilBalance: 2114 },
    { date: '2026-07-07', riceUsed: 1.12, riceBalance: 87.28, dalUsed: 0, dalBalance: 24.74, oilUsed: 40, oilBalance: 2074 },
  ];

  const merged = mergeForm1DailyRows(records, form1Daily);

  // Sunday 2026-07-05
  assert.strictEqual(merged[1].day, 0, 'Must be Sunday');
  assert.strictEqual(merged[1].status, 'HOLIDAY');
  assert.strictEqual(merged[1].riceOpening, 88.40);
  assert.strictEqual(merged[1].riceUsed, 0);
  assert.strictEqual(merged[1].riceBalance, 88.40);

  // Gazetted Holiday 2026-07-06
  assert.strictEqual(merged[2].day, 1, 'Must be Monday');
  assert.strictEqual(merged[2].status, 'HOLIDAY');
  assert.strictEqual(merged[2].holidayOccasion, 'Dr. Shyama Prasad Mukherjee Birthday');
  assert.strictEqual(merged[2].riceOpening, 88.40);
  assert.strictEqual(merged[2].riceUsed, 0);
  assert.strictEqual(merged[2].riceBalance, 88.40);

  // Next working day 2026-07-07 continues from 88.40
  assert.strictEqual(merged[3].riceOpening, 88.40);
  assert.strictEqual(merged[3].riceUsed, 1.12);
  assert.strictEqual(merged[3].riceBalance, 87.28);
});
