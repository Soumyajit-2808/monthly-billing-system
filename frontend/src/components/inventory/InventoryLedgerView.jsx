import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useLocale } from '../../context/LocaleContext';
import { monthsApi } from '../../api/months.api';
import { billingApi } from '../../api/billing.api';
import { inventoryApi } from '../../api/inventory.api';
import { createRequestSequencer } from '../../utils/requestSequencer';
import { AlertBanner } from '../layout/AlertBanner';
import { PhysicalStockSummaryCard } from './PhysicalStockSummaryCard';
import { BorrowedLiabilityTable } from './BorrowedLiabilityTable';
import { InventoryEventHistoryTable } from './InventoryEventHistoryTable';
import { RecordInflowModal } from './RecordInflowModal';
import { RecordRepaymentModal } from './RecordRepaymentModal';
import { RecordReversalModal } from './RecordReversalModal';
import { RecordAdjustmentModal } from './RecordAdjustmentModal';
import {
  Boxes,
  RotateCw,
  PlusCircle,
  CornerDownRight,
  Scale,
  ChevronLeft,
  ChevronRight,
  LogIn,
} from 'lucide-react';

export const InventoryLedgerView = ({
  activeMonth,
  activeYear,
  onMonthYearChange,
  onOpenAuthModal,
}) => {
  const { isAuthenticated, isGuest } = useAuth();
  const { t, getMonthName, formatDigits } = useLocale();

  const today = new Date();
  const [month, setMonth] = useState(activeMonth || today.getMonth() + 1);
  const [year, setYear] = useState(activeYear || today.getFullYear());

  // Authoritative month state
  const [currentMonthId, setCurrentMonthId] = useState(null);
  const [monthStatus, setMonthStatus] = useState('DRAFT');
  const [openingStock, setOpeningStock] = useState(null);
  const [officialReceipts, setOfficialReceipts] = useState(null);
  const [dailyIssues, setDailyIssues] = useState(null);

  // Inventory data state
  const [events, setEvents] = useState([]);
  const [eventsLoaded, setEventsLoaded] = useState(false);
  const [liabilities, setLiabilities] = useState([]);
  const [liabilityFilter, setLiabilityFilter] = useState('active'); // 'active' | 'settled' | 'all'

  // Loading & UI states
  const [isLoading, setIsLoading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [statusFeedback, setStatusFeedback] = useState(null);
  const [isUnknownState, setIsUnknownState] = useState(false);

  // Modals state
  const [showInflowModal, setShowInflowModal] = useState(false);
  const [showRepayModal, setShowRepayModal] = useState(false);
  const [showReversalModal, setShowReversalModal] = useState(false);
  const [showAdjustmentModal, setShowAdjustmentModal] = useState(false);
  const [preselectedLiability, setPreselectedLiability] = useState(null);
  const [preselectedRepaymentEvent, setPreselectedRepaymentEvent] = useState(null);

  // Sequencer to prevent race conditions during rapid month/year switching (FL-01)
  const sequencerRef = useRef(null);
  if (!sequencerRef.current) {
    sequencerRef.current = createRequestSequencer();
  }

  // Cleanup sequencer on unmount
  useEffect(() => {
    return () => {
      sequencerRef.current?.invalidate();
    };
  }, []);

  // Sync with activeMonth & activeYear props from parent
  useEffect(() => {
    if (activeMonth && activeYear) {
      if (activeMonth !== month || activeYear !== year) {
        sequencerRef.current?.invalidate();
        setMonth(activeMonth);
        setYear(activeYear);
      }
    }
  }, [activeMonth, activeYear]);

  // Handle month/year change
  const handleMonthChange = (newMonth) => {
    sequencerRef.current?.invalidate();
    setMonth(newMonth);
    onMonthYearChange?.(newMonth, year);
  };

  const handleYearChange = (newYear) => {
    sequencerRef.current?.invalidate();
    setYear(newYear);
    onMonthYearChange?.(month, newYear);
  };

  const handleNavigateMonth = (direction) => {
    sequencerRef.current?.invalidate();
    let nextMonth = month + direction;
    let nextYear = year;
    if (nextMonth < 1) {
      nextMonth = 12;
      nextYear -= 1;
    } else if (nextMonth > 12) {
      nextMonth = 1;
      nextYear += 1;
    }
    setMonth(nextMonth);
    setYear(nextYear);
    onMonthYearChange?.(nextMonth, nextYear);
  };

  // 1. Fetch Authoritative Month & Inventory Data (Sequenced with FL-01 protection)
  const loadAuthoritativeData = useCallback(async () => {
    const sequencer = sequencerRef.current;
    const requestId = sequencer.nextId();

    setIsLoading(true);
    setStatusFeedback(null);
    setIsUnknownState(false);

    try {
      let resolvedMonthId = null;
      let loadedMonthData = null;

      // 1. Resolve Month Record
      if (isAuthenticated) {
        try {
          const listRes = await monthsApi.listMonths();
          if (!sequencer.isLatest(requestId)) return;

          const monthsList = listRes?.months || (Array.isArray(listRes) ? listRes : []);
          const existing = monthsList.find(
            (m) => Number(m.month) === Number(month) && Number(m.year) === Number(year)
          );

          if (existing) {
            resolvedMonthId = existing.id;
            setCurrentMonthId(existing.id);
            setMonthStatus(existing.status || 'DRAFT');

            // Fetch full month details
            const monthDetail = await monthsApi.getMonth(existing.id);
            if (!sequencer.isLatest(requestId)) return;

            if (monthDetail && monthDetail.month) {
              loadedMonthData = monthDetail.month;

              const hasOpeningStock =
                loadedMonthData.opening_rice !== null &&
                loadedMonthData.opening_rice !== undefined &&
                loadedMonthData.opening_dal !== null &&
                loadedMonthData.opening_dal !== undefined &&
                loadedMonthData.opening_oil !== null &&
                loadedMonthData.opening_oil !== undefined &&
                loadedMonthData.opening_salt !== null &&
                loadedMonthData.opening_salt !== undefined;

              if (hasOpeningStock) {
                setOpeningStock({
                  rice: Number(loadedMonthData.opening_rice),
                  dal: Number(loadedMonthData.opening_dal),
                  oil: Number(loadedMonthData.opening_oil),
                  salt: Number(loadedMonthData.opening_salt),
                });
              } else {
                setOpeningStock(null);
                setIsUnknownState(true);
              }

              // Compute official receipts from daily records
              const dRecords = loadedMonthData.daily_records;
              if (Array.isArray(dRecords)) {
                const receipts = dRecords.reduce(
                  (acc, r) => ({
                    rice: acc.rice + Number(r.rice_received || 0),
                    dal: acc.dal + Number(r.dal_received || 0),
                    oil: acc.oil + Number(r.oil_received || 0),
                    salt: acc.salt + Number(r.salt_received || 0),
                  }),
                  { rice: 0, dal: 0, oil: 0, salt: 0 }
                );
                setOfficialReceipts(receipts);
              } else {
                setOfficialReceipts(null);
                setIsUnknownState(true);
              }

              // Calculate authoritative Form 1 issues via billing guest-summary
              try {
                const summaryRes = await billingApi.calculateGuestSummary({
                  month: Number(month),
                  year: Number(year),
                  rate_status: loadedMonthData.rate_snapshot ? 'CURRENT' : 'CURRENT',
                  opening_stock: hasOpeningStock
                    ? {
                        rice: Number(loadedMonthData.opening_rice),
                        dal: Number(loadedMonthData.opening_dal),
                        oil: Number(loadedMonthData.opening_oil),
                        salt: Number(loadedMonthData.opening_salt),
                      }
                    : { rice: 0, dal: 0, oil: 0, salt: 0 },
                  daily_records: dRecords || [],
                });

                if (!sequencer.isLatest(requestId)) return;

                if (summaryRes && summaryRes.form1) {
                  setDailyIssues({
                    rice: Number(summaryRes.form1.rice?.consumed ?? 0),
                    dal: Number(summaryRes.form1.dal?.consumed ?? 0),
                    oil: Number(summaryRes.form1.oil?.consumed ?? 0),
                    salt: Number(summaryRes.form1.salt?.consumed ?? 0),
                  });
                } else {
                  setDailyIssues(null);
                  setIsUnknownState(true);
                }
              } catch (sumErr) {
                if (!sequencer.isLatest(requestId)) return;
                console.warn('Form 1 summary computation error:', sumErr.message);
                setDailyIssues(null);
                setIsUnknownState(true);
              }
            } else {
              setOpeningStock(null);
              setOfficialReceipts(null);
              setDailyIssues(null);
              setIsUnknownState(true);
            }
          } else {
            // Month record not created in DB yet
            resolvedMonthId = null;
            setCurrentMonthId(null);
            setMonthStatus('DRAFT');
            setOpeningStock(null);
            setOfficialReceipts(null);
            setDailyIssues(null);
            setIsUnknownState(true);
          }
        } catch (err) {
          if (!sequencer.isLatest(requestId)) return;
          console.warn('Could not load month details:', err.message);
          setOpeningStock(null);
          setOfficialReceipts(null);
          setDailyIssues(null);
          setIsUnknownState(true);
        }
      } else {
        // Guest mode
        resolvedMonthId = null;
        setCurrentMonthId(null);
        setMonthStatus('DRAFT');
        setOpeningStock(null);
        setOfficialReceipts(null);
        setDailyIssues(null);
        setIsUnknownState(true);
      }

      if (!sequencer.isLatest(requestId)) return;

      // 2. Fetch Events for Resolved Month
      if (resolvedMonthId && isAuthenticated) {
        try {
          const eventsRes = await inventoryApi.getMonthEvents(resolvedMonthId);
          if (!sequencer.isLatest(requestId)) return;
          if (eventsRes && Array.isArray(eventsRes.events)) {
            setEvents(eventsRes.events);
            setEventsLoaded(true);
          } else {
            setEvents([]);
            setEventsLoaded(false);
            setIsUnknownState(true);
          }
        } catch (err) {
          if (!sequencer.isLatest(requestId)) return;
          console.error('Failed to load events:', err.message);
          setEvents([]);
          setEventsLoaded(false);
          setIsUnknownState(true);
        }
      } else {
        setEvents([]);
        setEventsLoaded(false);
      }

      if (!sequencer.isLatest(requestId)) return;

      // 3. Fetch Liabilities (User-wide or filtered by status)
      if (isAuthenticated) {
        try {
          const liabRes = await inventoryApi.getLiabilities({
            status: liabilityFilter,
          });
          if (!sequencer.isLatest(requestId)) return;
          setLiabilities(liabRes?.liabilities || []);
        } catch (err) {
          if (!sequencer.isLatest(requestId)) return;
          console.error('Failed to load liabilities:', err.message);
          setLiabilities([]);
        }
      } else {
        setLiabilities([]);
      }
    } catch (err) {
      if (!sequencer.isLatest(requestId)) return;
      setStatusFeedback({
        type: 'danger',
        message: err.message || t('error_load_month_failed'),
        canRetry: true,
      });
    } finally {
      if (sequencer.isLatest(requestId)) {
        setIsLoading(false);
      }
    }
  }, [month, year, isAuthenticated, liabilityFilter, t]);

  useEffect(() => {
    loadAuthoritativeData();
  }, [loadAuthoritativeData]);

  // Aggregated Stock Movement sums from events
  const movementSums = eventsLoaded
    ? events.reduce(
        (acc, ev) => {
          const comm = ev.commodity?.toLowerCase();
          const qty = Number(ev.quantity || 0);

          if (acc.borrowedInflows[comm] !== undefined) {
            if (ev.event_type === 'BORROWED_INFLOW') {
              acc.borrowedInflows[comm] += qty;
            } else if (ev.event_type === 'BORROWED_REPAYMENT') {
              acc.borrowedRepayments[comm] += qty;
            } else if (ev.event_type === 'REPAYMENT_REVERSAL') {
              // Reversal reduces net repayment
              acc.borrowedRepayments[comm] -= qty;
            } else if (ev.event_type === 'PHYSICAL_ADJUSTMENT') {
              acc.physicalAdjustments[comm] += qty;
            }
          }
          return acc;
        },
        {
          borrowedInflows: { rice: 0, dal: 0, oil: 0, salt: 0 },
          borrowedRepayments: { rice: 0, dal: 0, oil: 0, salt: 0 },
          physicalAdjustments: { rice: 0, dal: 0, oil: 0, salt: 0 },
        }
      )
    : {
        borrowedInflows: null,
        borrowedRepayments: null,
        physicalAdjustments: null,
      };

  // --------------------------------------------------------------------------
  // Mutation Handlers (strictly reload authoritative data after response)
  // --------------------------------------------------------------------------

  const handleRecordInflow = async (payload) => {
    if (!currentMonthId) {
      throw new Error('Please initialize and save this billing month before recording inventory movements.');
    }
    setIsSubmitting(true);
    try {
      await inventoryApi.recordBorrowedInflow(currentMonthId, payload);
      setStatusFeedback({
        type: 'success',
        message: t('toast_inflow_success'),
      });
      await loadAuthoritativeData();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRecordRepayment = async (payload) => {
    if (!currentMonthId) {
      throw new Error('Please initialize and save this billing month before recording inventory movements.');
    }
    setIsSubmitting(true);
    try {
      await inventoryApi.recordBorrowedRepayment(currentMonthId, payload);
      setStatusFeedback({
        type: 'success',
        message: t('toast_repay_success'),
      });
      await loadAuthoritativeData();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRecordReversal = async (payload) => {
    if (!currentMonthId) {
      throw new Error('Please initialize and save this billing month before recording inventory movements.');
    }
    setIsSubmitting(true);
    try {
      await inventoryApi.recordRepaymentReversal(currentMonthId, payload);
      setStatusFeedback({
        type: 'success',
        message: t('toast_reversal_success'),
      });
      await loadAuthoritativeData();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRecordAdjustment = async (payload) => {
    if (!currentMonthId) {
      throw new Error('Please initialize and save this billing month before recording inventory movements.');
    }
    setIsSubmitting(true);
    try {
      await inventoryApi.recordPhysicalAdjustment(currentMonthId, payload);
      setStatusFeedback({
        type: 'success',
        message: t('toast_adjustment_success'),
      });
      await loadAuthoritativeData();
    } finally {
      setIsSubmitting(false);
    }
  };

  // Replayable repayment events in active month
  const repaymentEvents = events.filter((e) => e.event_type === 'BORROWED_REPAYMENT');

  const currentYear = new Date().getFullYear();
  const yearOptions = [];
  for (let y = currentYear - 3; y <= currentYear + 4; y++) {
    yearOptions.push(y);
  }

  return (
    <div className="inventory-ledger-view">
      {/* Feedback Alert Banner */}
      {statusFeedback && (
        <AlertBanner
          type={statusFeedback.type}
          message={statusFeedback.message}
          onDismiss={() => setStatusFeedback(null)}
        >
          {statusFeedback.canRetry && (
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => {
                setStatusFeedback(null);
                loadAuthoritativeData();
              }}
              style={{
                marginLeft: '0.75rem',
                padding: '0.2rem 0.6rem',
                fontSize: '0.75rem',
                backgroundColor: 'transparent',
                borderColor: 'currentColor',
                color: 'inherit',
                cursor: 'pointer',
              }}
            >
              {t('btn_retry')}
            </button>
          )}
        </AlertBanner>
      )}

      {/* Guest Mode Notice */}
      {isGuest && (
        <div
          className="alert-banner alert-warning"
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
        >
          <div>
            <strong>{t('nav_guest_mode')}:</strong> Physical stock movements and borrowed liability
            tracking require an authenticated Anganwadi account.
          </div>
          {onOpenAuthModal && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={onOpenAuthModal}
              style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}
            >
              <LogIn size={14} />
              <span>{t('nav_login')}</span>
            </button>
          )}
        </div>
      )}

      {/* Top Header & Navigation Bar */}
      <div className="config-bar" style={{ marginBottom: '1.25rem' }}>
        <div className="config-group" style={{ alignItems: 'center' }}>
          {/* Previous Month Navigation */}
          <div style={{ display: 'flex', alignItems: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => handleNavigateMonth(-1)}
              title={t('config_prev_month')}
              style={{ padding: '0.45rem 0.55rem', height: '38px' }}
            >
              <ChevronLeft size={16} />
            </button>
          </div>

          <div>
            <label
              htmlFor="inv-config-month"
              style={{
                fontSize: '0.75rem',
                fontWeight: 600,
                color: 'var(--color-text-muted)',
                display: 'block',
                marginBottom: '0.25rem',
              }}
            >
              {t('config_month')}
            </label>
            <select
              id="inv-config-month"
              className="select-input"
              value={month}
              onChange={(e) => handleMonthChange(Number(e.target.value))}
            >
              {Array.from({ length: 12 }, (_, idx) => (
                <option key={idx + 1} value={idx + 1}>
                  {getMonthName(idx + 1)} ({formatDigits(idx + 1)})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="inv-config-year"
              style={{
                fontSize: '0.75rem',
                fontWeight: 600,
                color: 'var(--color-text-muted)',
                display: 'block',
                marginBottom: '0.25rem',
              }}
            >
              {t('config_year')}
            </label>
            <select
              id="inv-config-year"
              className="select-input"
              value={year}
              onChange={(e) => handleYearChange(Number(e.target.value))}
            >
              {yearOptions.map((y) => (
                <option key={y} value={y}>
                  {formatDigits(y)}
                </option>
              ))}
            </select>
          </div>

          {/* Next Month Navigation */}
          <div style={{ display: 'flex', alignItems: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => handleNavigateMonth(1)}
              title={t('config_next_month')}
              style={{ padding: '0.45rem 0.55rem', height: '38px' }}
            >
              <ChevronRight size={16} />
            </button>
          </div>

          {/* Month Lifecycle Badge */}
          <div style={{ display: 'flex', alignItems: 'flex-end', height: '38px', marginLeft: '0.5rem' }}>
            {monthStatus === 'DRAFT' && <span className="badge badge-draft">{t('status_draft')}</span>}
            {monthStatus === 'SUBMITTED' && (
              <span className="badge badge-submitted">{t('status_submitted')}</span>
            )}
            {monthStatus === 'LOCKED' && <span className="badge badge-locked">{t('status_locked')}</span>}
          </div>
        </div>

        {/* Action Controls & Refresh Button */}
        <div className="config-group">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={loadAuthoritativeData}
            disabled={isLoading}
            title={t('btn_retry')}
          >
            <RotateCw size={14} className={isLoading ? 'spin' : ''} />
            <span>{isLoading ? t('loading') : t('btn_retry')}</span>
          </button>

          {/* Inflow Recording Button */}
          {isAuthenticated && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setShowInflowModal(true)}
              disabled={!currentMonthId || isSubmitting}
            >
              <PlusCircle size={15} />
              <span>{t('inv_btn_record_inflow')}</span>
            </button>
          )}

          {/* Repayment Recording Button */}
          {isAuthenticated && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ backgroundColor: '#059669', borderColor: '#059669' }}
              onClick={() => {
                setPreselectedLiability(null);
                setShowRepayModal(true);
              }}
              disabled={!currentMonthId || isSubmitting}
            >
              <CornerDownRight size={15} />
              <span>{t('inv_btn_record_repayment')}</span>
            </button>
          )}

          {/* Physical Adjustment Recording Button */}
          {isAuthenticated && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ backgroundColor: '#6b21a8', borderColor: '#6b21a8' }}
              onClick={() => setShowAdjustmentModal(true)}
              disabled={!currentMonthId || isSubmitting}
            >
              <Scale size={15} />
              <span>{t('inv_btn_record_adjustment')}</span>
            </button>
          )}
        </div>
      </div>

      {/* View A: Physical Stock Summary */}
      <PhysicalStockSummaryCard
        openingStock={openingStock}
        officialReceipts={officialReceipts}
        dailyIssues={dailyIssues}
        borrowedInflows={movementSums.borrowedInflows}
        borrowedRepayments={movementSums.borrowedRepayments}
        physicalAdjustments={movementSums.physicalAdjustments}
        isLoading={isLoading}
        isUnknownState={isUnknownState}
      />

      {/* View B: Borrowed Liability Ledger */}
      <BorrowedLiabilityTable
        liabilities={liabilities}
        activeFilter={liabilityFilter}
        onFilterChange={setLiabilityFilter}
        onOpenRepay={(liability) => {
          setPreselectedLiability(liability);
          setShowRepayModal(true);
        }}
        isLoading={isLoading}
        isReadOnly={monthStatus === 'LOCKED'}
      />

      {/* View C: Immutable Inventory Event History */}
      <InventoryEventHistoryTable
        events={events}
        onOpenReversal={(ev) => {
          setPreselectedRepaymentEvent(ev);
          setShowReversalModal(true);
        }}
        isLoading={isLoading}
        isReadOnly={monthStatus === 'LOCKED'}
      />

      {/* Mutation Modals */}
      {showInflowModal && (
        <RecordInflowModal
          isOpen={showInflowModal}
          onClose={() => setShowInflowModal(false)}
          onSubmit={handleRecordInflow}
          month={month}
          year={year}
          isSubmitting={isSubmitting}
        />
      )}

      {showRepayModal && (
        <RecordRepaymentModal
          isOpen={showRepayModal}
          onClose={() => {
            setShowRepayModal(false);
            setPreselectedLiability(null);
          }}
          onSubmit={handleRecordRepayment}
          liabilities={liabilities}
          preselectedLiability={preselectedLiability}
          month={month}
          year={year}
          isSubmitting={isSubmitting}
        />
      )}

      {showReversalModal && (
        <RecordReversalModal
          isOpen={showReversalModal}
          onClose={() => {
            setShowReversalModal(false);
            setPreselectedRepaymentEvent(null);
          }}
          onSubmit={handleRecordReversal}
          repaymentEvents={repaymentEvents}
          preselectedEvent={preselectedRepaymentEvent}
          month={month}
          year={year}
          isSubmitting={isSubmitting}
        />
      )}

      {showAdjustmentModal && (
        <RecordAdjustmentModal
          isOpen={showAdjustmentModal}
          onClose={() => setShowAdjustmentModal(false)}
          onSubmit={handleRecordAdjustment}
          month={month}
          year={year}
          isSubmitting={isSubmitting}
        />
      )}
    </div>
  );
};
