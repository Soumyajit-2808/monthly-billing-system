import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialDailyRecords,
  getDaysInMonth,
  isSunday,
  formatDate,
} from './calendar.js';

test('Calendar - 1. Accurate days in month and February leap year calculation', () => {
  assert.strictEqual(getDaysInMonth(2026, 1), 31); // Jan 2026
  assert.strictEqual(getDaysInMonth(2026, 2), 28); // Feb 2026 (non-leap)
  assert.strictEqual(getDaysInMonth(2024, 2), 29); // Feb 2024 (leap)
  assert.strictEqual(getDaysInMonth(2026, 4), 30); // Apr 2026
  assert.strictEqual(getDaysInMonth(2026, 10), 31); // Oct 2026
});

test('Calendar - 2. Sundays default to HOLIDAY status', () => {
  const records = createInitialDailyRecords(2026, 10, []);
  assert.strictEqual(records.length, 31);

  // October 2026 Sundays: 4th, 11th, 18th, 25th
  const sundays = records.filter((r) => r.isSunday);
  assert.strictEqual(sundays.length, 4);
  for (const sun of sundays) {
    assert.strictEqual(sun.status, 'HOLIDAY');
  }
});

test('Calendar - 3. Public/Gazetted holidays (is_awc_holiday: true) map to HOLIDAY status', () => {
  const holidays = [
    {
      holiday_date: '2026-10-02',
      name: 'Mahatma Gandhi Birthday',
      category: 'public',
      is_awc_holiday: true,
    },
    {
      holiday_date: '2026-10-21',
      name: 'Vijaya Dashami',
      category: 'public',
      is_awc_holiday: true,
    },
  ];

  const records = createInitialDailyRecords(2026, 10, holidays);
  const oct2 = records.find((r) => r.date === '2026-10-02');
  const oct21 = records.find((r) => r.date === '2026-10-21');

  assert.ok(oct2);
  assert.strictEqual(oct2.status, 'HOLIDAY');
  assert.strictEqual(oct2.holidayOccasion, 'Mahatma Gandhi Birthday');

  assert.ok(oct21);
  assert.strictEqual(oct21.status, 'HOLIDAY');
  assert.strictEqual(oct21.holidayOccasion, 'Vijaya Dashami');
});

test('Calendar - 4. Sectional holidays (is_awc_holiday: false) remain WORKING by default', () => {
  const holidays = [
    {
      holiday_date: '2026-04-01',
      name: 'Mahavir Jayanti',
      category: 'sectional',
      is_awc_holiday: false,
    },
    {
      holiday_date: '2026-04-03',
      name: 'Good Friday',
      category: 'public',
      is_awc_holiday: true,
    },
  ];

  // April 1, 2026 is a Wednesday (non-Sunday)
  const records = createInitialDailyRecords(2026, 4, holidays);
  const apr1 = records.find((r) => r.date === '2026-04-01');
  const apr3 = records.find((r) => r.date === '2026-04-03');

  assert.ok(apr1);
  assert.strictEqual(apr1.isSunday, false);
  assert.strictEqual(apr1.holidayOccasion, 'Mahavir Jayanti');
  // Must remain WORKING by default so Anganwadi billing is not automatically reduced
  assert.strictEqual(apr1.status, 'WORKING');

  assert.ok(apr3);
  assert.strictEqual(apr3.status, 'HOLIDAY');
  assert.strictEqual(apr3.holidayOccasion, 'Good Friday');
});

test('Calendar - 5. Legacy holiday schema fallback (date and occasion)', () => {
  const legacyHolidays = [
    {
      date: '2026-05-01',
      occasion: 'May Day',
    },
  ];

  const records = createInitialDailyRecords(2026, 5, legacyHolidays);
  const may1 = records.find((r) => r.date === '2026-05-01');

  assert.ok(may1);
  assert.strictEqual(may1.status, 'HOLIDAY');
  assert.strictEqual(may1.holidayOccasion, 'May Day');
});
