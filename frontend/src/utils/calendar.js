export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Returns the exact number of days in the specified month and year.
 * Correctly accounts for February leap years (28 or 29 days).
 */
export function getDaysInMonth(year, month) {
  return new Date(Number(year), Number(month), 0).getDate();
}

/**
 * Formats year, month, day into standard YYYY-MM-DD.
 */
export function formatDate(year, month, day) {
  const y = Number(year);
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Returns the day of the week (0 = Sunday, 1 = Monday, ..., 6 = Saturday).
 */
export function getDayOfWeek(year, month, day) {
  return new Date(Number(year), Number(month) - 1, Number(day)).getDay();
}

/**
 * Checks if a specific calendar day is a Sunday.
 */
export function isSunday(year, month, day) {
  return getDayOfWeek(year, month, day) === 0;
}

/**
 * Initializes a complete 28-31 day record set for the selected month and year.
 * Automatically marks Sundays as HOLIDAY and flags official holidays from API.
 */
export function createInitialDailyRecords(year, month, holidays = []) {
  const daysCount = getDaysInMonth(year, month);
  const holidayMap = new Map();

  if (Array.isArray(holidays)) {
    holidays.forEach((h) => {
      if (h && h.date) {
        holidayMap.set(h.date, h.occasion || 'Holiday');
      }
    });
  }

  const records = [];
  for (let d = 1; d <= daysCount; d++) {
    const dateStr = formatDate(year, month, d);
    const dayOfWeek = getDayOfWeek(year, month, d);
    const sunday = dayOfWeek === 0;
    const holidayOccasion = holidayMap.get(dateStr) || null;
    const isHoliday = sunday || Boolean(holidayOccasion);

    records.push({
      date: dateStr,
      day: d,
      dayName: DAY_NAMES[dayOfWeek],
      isSunday: sunday,
      holidayOccasion,
      status: isHoliday ? 'HOLIDAY' : 'WORKING',
      pregnant_mothers: 0,
      lactating_mothers: 0,
      boys_6m_3y: 0,
      girls_6m_3y: 0,
      boys_3y_6y: 0,
      girls_3y_6y: 0,
      rice_received: 0,
      dal_received: 0,
      oil_received: 0,
      salt_received: 0,
    });
  }

  return records;
}
