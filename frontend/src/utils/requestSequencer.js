import { apiClient } from '../api/client.js';
import { monthsApi as defaultMonthsApi } from '../api/months.api.js';
import { createInitialDailyRecords } from './calendar.js';

const defaultHolidaysApi = {
  async getHolidays(year, month) {
    return apiClient(`/api/holidays?year=${year}&month=${month}`);
  },
};

/**
 * RequestSequencer tracks monotonically increasing request sequence IDs
 * and provides synchronous invalidation so that stale asynchronous
 * operations cannot mutate application state.
 */
export class RequestSequencer {
  constructor() {
    this.latestId = 0;
  }

  nextId() {
    this.latestId += 1;
    return this.latestId;
  }

  isLatest(id) {
    return id === this.latestId;
  }

  invalidate() {
    this.latestId += 1;
    return this.latestId;
  }

  currentId() {
    return this.latestId;
  }
}

export function createRequestSequencer() {
  return new RequestSequencer();
}

/**
 * Executes a sequenced, authoritative month-load from backend APIs.
 *
 * Guarantees:
 * 1. Stale responses arriving after a newer request or invalidation cannot update state.
 * 2. Stale errors cannot overwrite newer successful state or display stale error banners.
 * 3. Loading indicators remain active until the latest active request completes.
 * 4. Failed refresh of an existing loaded month preserves authoritative state and offers retry.
 * 5. Failed initial load of an unverified month fails closed into LOCKED mode.
 * 6. Lifecycle transition refreshes reload authoritative backend state while preserving success notifications.
 */
export async function loadSequencedMonth({
  targetMonth,
  targetYear,
  isAuthenticated,
  loadedMonth,
  options = {},
  sequencer,
  t = (key) => key,
  holidaysApi = defaultHolidaysApi,
  monthsApi = defaultMonthsApi,
  setHolidays = () => {},
  setCurrentMonthId = () => {},
  setMonthStatus = () => {},
  setOpeningStock = () => {},
  setDailyRecords = () => {},
  setStatusFeedback = () => {},
  setIsLoadingMonth = () => {},
  setLoadedMonth = () => {},
}) {
  const requestId = sequencer.nextId();
  const m = Number(targetMonth);
  const y = Number(targetYear);

  if (!options?.preserveFeedback) {
    setStatusFeedback(null);
  }
  setIsLoadingMonth(true);

  let monthHolidays = [];
  try {
    // 1. Fetch official holidays for this month/year
    try {
      const holidayRes = await holidaysApi.getHolidays(y, m);
      if (!sequencer.isLatest(requestId)) return;
      if (holidayRes?.status === 'ok' && Array.isArray(holidayRes.holidays)) {
        monthHolidays = holidayRes.holidays;
        setHolidays(monthHolidays);
      }
    } catch (err) {
      if (!sequencer.isLatest(requestId)) return;
      console.warn('Could not fetch holidays:', err.message);
    }

    if (!sequencer.isLatest(requestId)) return;

    // 2. If authenticated, check if saved month exists in database
    if (isAuthenticated) {
      try {
        const listRes = await monthsApi.listMonths();
        if (!sequencer.isLatest(requestId)) return;

        if (!listRes || listRes.status !== 'ok' || !Array.isArray(listRes.months)) {
          throw new Error(listRes?.message || 'Failed to retrieve saved months list');
        }

        const existing = listRes.months.find(
          (item) => Number(item.month) === m && Number(item.year) === y
        );

        if (existing) {
          const detailRes = await monthsApi.getMonth(existing.id);
          if (!sequencer.isLatest(requestId)) return;

          if (!detailRes || detailRes.status !== 'ok' || !detailRes.month) {
            throw new Error(detailRes?.message || 'Failed to retrieve month details');
          }

          const mData = detailRes.month;
          const rawStatus = mData.status || existing.status;
          const VALID_STATUSES = new Set(['DRAFT', 'SUBMITTED', 'LOCKED']);

          let resolvedStatus = 'LOCKED';
          if (rawStatus && VALID_STATUSES.has(rawStatus)) {
            resolvedStatus = rawStatus;
          } else {
            // Missing or unknown status from saved month: fail-closed!
            resolvedStatus = 'LOCKED';
            setStatusFeedback({
              type: 'danger',
              message: t('error_unknown_status'),
            });
          }

          if (!sequencer.isLatest(requestId)) return;

          setCurrentMonthId(existing.id);
          setMonthStatus(resolvedStatus);
          setOpeningStock({
            rice: Number(mData.opening_rice || 0),
            dal: Number(mData.opening_dal || 0),
            oil: Number(mData.opening_oil || 0),
            salt: Number(mData.opening_salt || 0),
          });

          // Map database daily records
          const dbRecordsMap = new Map();
          if (Array.isArray(mData.daily_records)) {
            mData.daily_records.forEach((dr) => dbRecordsMap.set(dr.date, dr));
          }

          const initialDefaults = createInitialDailyRecords(y, m, monthHolidays);
          const merged = initialDefaults.map((def) => {
            const saved = dbRecordsMap.get(def.date);
            if (saved) {
              return {
                ...def,
                status: saved.status || def.status,
                pregnant_mothers: Number(saved.pregnant_mothers || 0),
                lactating_mothers: Number(saved.lactating_mothers || 0),
                boys_6m_3y: Number(saved.boys_6m_3y || 0),
                girls_6m_3y: Number(saved.girls_6m_3y || 0),
                boys_3y_6y: Number(saved.boys_3y_6y || 0),
                girls_3y_6y: Number(saved.girls_3y_6y || 0),
                rice_received: Number(saved.rice_received || 0),
                dal_received: Number(saved.dal_received || 0),
                oil_received: Number(saved.oil_received || 0),
                salt_received: Number(saved.salt_received || 0),
              };
            }
            return def;
          });

          setDailyRecords(merged);
          setLoadedMonth({
            month: m,
            year: y,
            id: existing.id,
            status: resolvedStatus,
          });
          return;
        } else {
          // Confirmed clean new month: not found in database
          if (!sequencer.isLatest(requestId)) return;
          setCurrentMonthId(null);
          setMonthStatus('DRAFT');
          setOpeningStock({ rice: 0, dal: 0, oil: 0, salt: 0 });
          setDailyRecords(createInitialDailyRecords(y, m, monthHolidays));
          setLoadedMonth({
            month: m,
            year: y,
            id: null,
            status: 'DRAFT',
          });
          return;
        }
      } catch (err) {
        if (!sequencer.isLatest(requestId)) return;

        console.warn('Could not load month from server:', err.message);
        const isSameMonthReload =
          loadedMonth &&
          Number(loadedMonth.month) === m &&
          Number(loadedMonth.year) === y;

        if (isSameMonthReload) {
          // Preserve currently displayed authoritative state!
          setStatusFeedback({
            type: 'danger',
            message: t('error_load_month_failed'),
            canRetry: true,
          });
          return;
        } else {
          // Initial load or month switch failed: fail closed!
          setCurrentMonthId(null);
          setMonthStatus('LOCKED');
          setDailyRecords(createInitialDailyRecords(y, m, monthHolidays));
          setOpeningStock({ rice: 0, dal: 0, oil: 0, salt: 0 });
          setStatusFeedback({
            type: 'danger',
            message: t('error_load_month_failed'),
            canRetry: true,
          });
          return;
        }
      }
    }

    if (!sequencer.isLatest(requestId)) return;

    // Guest mode: initialize fresh calendar records
    setCurrentMonthId(null);
    setMonthStatus('DRAFT');
    setOpeningStock({ rice: 0, dal: 0, oil: 0, salt: 0 });
    setDailyRecords(createInitialDailyRecords(y, m, monthHolidays));
    setLoadedMonth({
      month: m,
      year: y,
      id: null,
      status: 'DRAFT',
    });
  } finally {
    if (sequencer.isLatest(requestId)) {
      setIsLoadingMonth(false);
    }
  }
}
