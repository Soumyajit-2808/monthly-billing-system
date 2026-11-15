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

test('PrintPresentation - 3. partitionForm2IntoSections groups by weekday and sums backend claims', () => {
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
      date: '2026-10-04', // Sun -> Holiday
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
  assert.strictEqual(sections.sundayRows.length, 1);

  assert.strictEqual(sections.subtotalGroup1.dailyTotalClaim, 200.08);
  assert.strictEqual(sections.subtotalGroup2.dailyTotalClaim, 141.96);
  assert.strictEqual(sections.subtotalSunday.dailyTotalClaim, 0);
  assert.strictEqual(sections.grandTotal.dailyTotalClaim, 342.04);
});
