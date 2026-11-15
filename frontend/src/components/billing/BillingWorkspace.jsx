import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useLocale } from '../../context/LocaleContext';
import { holidaysApi } from '../../api/holidays.api';
import { monthsApi } from '../../api/months.api';
import { billingApi } from '../../api/billing.api';
import { createInitialDailyRecords, getDaysInMonth } from '../../utils/calendar';
import { MonthConfigBar } from './MonthConfigBar';
import { OpeningStockPanel } from './OpeningStockPanel';
import { QuickFillBar } from './QuickFillBar';
import { DailyEntryTable } from './DailyEntryTable';
import { Form1SummaryCard } from './Form1SummaryCard';
import { Form2SummaryCard } from './Form2SummaryCard';
import { StockWarningBanner } from './StockWarningBanner';
import { AlertBanner } from '../layout/AlertBanner';
import { DeleteMonthModal } from '../history/DeleteMonthModal';
import { PrintModal } from '../print/PrintModal';

export const BillingWorkspace = ({
  onOpenAuthModal,
  activeMonth,
  activeYear,
  onMonthYearChange,
  onDirtyChange,
}) => {
  const { isAuthenticated, isGuest, profile } = useAuth();
  const { t, getMonthName, formatDigits } = useLocale();

  // Current Calendar state
  const today = new Date();
  const [month, setMonth] = useState(activeMonth || today.getMonth() + 1); // 1..12
  const [year, setYear] = useState(activeYear || today.getFullYear());
  const [rateStatus, setRateStatus] = useState('CURRENT'); // 'CURRENT' | 'PREVIOUS'

  // Stock & Daily records state
  const [openingStock, setOpeningStock] = useState({
    rice: 0,
    dal: 0,
    oil: 0,
    salt: 0,
  });
  const [dailyRecords, setDailyRecords] = useState([]);
  const [holidays, setHolidays] = useState([]);

  // Live Summary & Warning state
  const [form1Summary, setForm1Summary] = useState(null);
  const [form2Summary, setForm2Summary] = useState(null);
  const [form1Daily, setForm1Daily] = useState([]);
  const [form2Daily, setForm2Daily] = useState([]);
  const [stockWarnings, setStockWarnings] = useState([]);
  const [hasStockWarnings, setHasStockWarnings] = useState(false);

  // Status flags
  const [currentMonthId, setCurrentMonthId] = useState(null);
  const [isDirty, setIsDirty] = useState(false);
  const [isQuickFillOpen, setIsQuickFillOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [isDeletingMonth, setIsDeletingMonth] = useState(false);
  const [statusFeedback, setStatusFeedback] = useState(null);

  const debounceTimerRef = useRef(null);

  // Sync activeMonth and activeYear props from parent
  useEffect(() => {
    if (activeMonth && activeYear) {
      if (activeMonth !== month || activeYear !== year) {
        setMonth(activeMonth);
        setYear(activeYear);
        setIsDirty(false);
      }
    }
  }, [activeMonth, activeYear]);

  // Notify parent of dirty state changes for tab-navigation protection
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  // 1. Load Month Data & Holidays when Month/Year changes
  useEffect(() => {
    let isCancelled = false;

    async function loadMonth() {
      setStatusFeedback(null);
      setIsDirty(false);

      // Fetch official holidays for this month/year
      let monthHolidays = [];
      try {
        const holidayRes = await holidaysApi.getHolidays(year, month);
        if (holidayRes?.status === 'ok' && Array.isArray(holidayRes.holidays)) {
          monthHolidays = holidayRes.holidays;
          if (!isCancelled) setHolidays(monthHolidays);
        }
      } catch (err) {
        console.warn('Could not fetch holidays:', err.message);
      }

      // If authenticated, check if saved month exists in database
      if (isAuthenticated) {
        try {
          const listRes = await monthsApi.listMonths();
          if (listRes?.months && Array.isArray(listRes.months)) {
            const existing = listRes.months.find(
              (m) => Number(m.month) === Number(month) && Number(m.year) === Number(year)
            );

            if (existing) {
              const detailRes = await monthsApi.getMonth(existing.id);
              if (!isCancelled && detailRes?.status === 'ok' && detailRes.month) {
                const mData = detailRes.month;
                setCurrentMonthId(existing.id);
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

                const initialDefaults = createInitialDailyRecords(year, month, monthHolidays);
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
                return;
              }
            }
          }
        } catch (err) {
          console.warn('Could not check saved months:', err.message);
        }
      }

      // Guest mode or new month: initialize fresh calendar records
      if (!isCancelled) {
        setCurrentMonthId(null);
        setDailyRecords(createInitialDailyRecords(year, month, monthHolidays));
      }
    }

    loadMonth();

    return () => {
      isCancelled = true;
    };
  }, [month, year, isAuthenticated]);

  // 2. Unsaved Changes Protection (Window beforeunload)
  useEffect(() => {
    const handleBeforeUnload = (e) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [isDirty]);

  // 3. Debounced Live Calculation via Backend APIs
  const triggerLiveCalculation = useCallback(
    (recordsToCalc, stockToCalc, rateStatusToUse) => {
      if (!recordsToCalc || recordsToCalc.length === 0) return;

      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }

      debounceTimerRef.current = setTimeout(async () => {
        try {
          const payload = {
            month: Number(month),
            year: Number(year),
            rate_status: rateStatusToUse,
            opening_stock: {
              rice: Number(stockToCalc.rice || 0),
              dal: Number(stockToCalc.dal || 0),
              oil: Number(stockToCalc.oil || 0),
              salt: Number(stockToCalc.salt || 0),
            },
            daily_records: recordsToCalc.map((r) => ({
              date: r.date,
              status: r.status,
              pregnant_mothers: Number(r.pregnant_mothers || 0),
              lactating_mothers: Number(r.lactating_mothers || 0),
              boys_6m_3y: Number(r.boys_6m_3y || 0),
              girls_6m_3y: Number(r.girls_6m_3y || 0),
              boys_3y_6y: Number(r.boys_3y_6y || 0),
              girls_3y_6y: Number(r.girls_3y_6y || 0),
              rice_received: Number(r.rice_received || 0),
              dal_received: Number(r.dal_received || 0),
              oil_received: Number(r.oil_received || 0),
              salt_received: Number(r.salt_received || 0),
            })),
          };

          // Always calculate live preview statelessly via guest-summary API
          const summary = await billingApi.calculateGuestSummary(payload);
          if (summary && summary.status === 'ok') {
            setForm1Summary(summary.form1);
            setForm2Summary(summary.form2);
            setForm1Daily(summary.form1Daily || []);
            setForm2Daily(summary.form2Daily || []);
            setStockWarnings(summary.stockWarnings || []);
            setHasStockWarnings(Boolean(summary.hasStockWarnings));
          }
        } catch (err) {
          console.error('Live calculation error:', err.message);
        }
      }, 250);
    },
    [month, year]
  );

  // Trigger calculation when inputs or rate status change
  useEffect(() => {
    if (dailyRecords.length > 0) {
      triggerLiveCalculation(dailyRecords, openingStock, rateStatus);
    }
  }, [dailyRecords, openingStock, rateStatus, triggerLiveCalculation]);

  // 4. Update Single Cell in Daily Records
  const handleRecordChange = (index, field, value) => {
    setIsDirty(true);
    setDailyRecords((prev) => {
      const updated = [...prev];
      updated[index] = {
        ...updated[index],
        [field]: value,
      };
      return updated;
    });
  };

  // 5. Toggle Day Status (WORKING <-> HOLIDAY)
  const handleToggleStatus = (index) => {
    setIsDirty(true);
    setDailyRecords((prev) => {
      const updated = [...prev];
      const current = updated[index];
      const nextStatus = current.status === 'WORKING' ? 'HOLIDAY' : 'WORKING';

      updated[index] = {
        ...current,
        status: nextStatus,
      };
      return updated;
    });
  };

  // 6. Quick Fill Working Days with Typical Headcounts
  const handleApplyQuickFill = (typicalCounts) => {
    setIsDirty(true);
    setDailyRecords((prev) =>
      prev.map((r) => {
        if (r.status === 'WORKING') {
          return {
            ...r,
            pregnant_mothers: typicalCounts.pregnant_mothers,
            lactating_mothers: typicalCounts.lactating_mothers,
            boys_6m_3y: typicalCounts.boys_6m_3y,
            girls_6m_3y: typicalCounts.girls_6m_3y,
            boys_3y_6y: typicalCounts.boys_3y_6y,
            girls_3y_6y: typicalCounts.girls_3y_6y,
          };
        }
        return r;
      })
    );
  };

  // 7. Clear All Daily Headcounts
  const handleClearHeadcounts = () => {
    setIsDirty(true);
    setDailyRecords((prev) =>
      prev.map((r) => ({
        ...r,
        pregnant_mothers: 0,
        lactating_mothers: 0,
        boys_6m_3y: 0,
        girls_6m_3y: 0,
        boys_3y_6y: 0,
        girls_3y_6y: 0,
      }))
    );
  };

  // 8. Month and Year Navigation with Unsaved Changes Protection
  const handleMonthChange = (newMonth) => {
    if (newMonth === month) return;
    if (isDirty) {
      const confirmSwitch = window.confirm(t('unsaved_modal_desc'));
      if (!confirmSwitch) return;
    }
    setMonth(newMonth);
    setIsDirty(false);
    onMonthYearChange?.(newMonth, year);
  };

  const handleYearChange = (newYear) => {
    if (newYear === year) return;
    if (isDirty) {
      const confirmSwitch = window.confirm(t('unsaved_modal_desc'));
      if (!confirmSwitch) return;
    }
    setYear(newYear);
    setIsDirty(false);
    onMonthYearChange?.(month, newYear);
  };

  const handleNavigateMonth = (delta) => {
    let nextM = month + delta;
    let nextY = year;
    if (nextM > 12) {
      nextM = 1;
      nextY += 1;
    } else if (nextM < 1) {
      nextM = 12;
      nextY -= 1;
    }

    if (isDirty) {
      const confirmSwitch = window.confirm(t('unsaved_modal_desc'));
      if (!confirmSwitch) return;
    }

    setMonth(nextM);
    setYear(nextY);
    setIsDirty(false);
    onMonthYearChange?.(nextM, nextY);
  };

  // 9. Reset Month to Defaults
  const handleResetMonth = () => {
    if (isDirty) {
      const confirmReset = window.confirm(t('unsaved_modal_desc'));
      if (!confirmReset) return;
    }
    setOpeningStock({ rice: 0, dal: 0, oil: 0, salt: 0 });
    setDailyRecords(createInitialDailyRecords(year, month, holidays));
    setIsDirty(false);
    setStatusFeedback({ type: 'info', message: t('profile_btn_reset') });
  };

  // 10. Delete Current Month (Authenticated)
  const handleConfirmDeleteCurrentMonth = async () => {
    if (!currentMonthId) return;

    setIsDeletingMonth(true);
    setStatusFeedback(null);
    try {
      const res = await monthsApi.deleteMonth(currentMonthId);
      if (res?.status === 'ok') {
        setStatusFeedback({
          type: 'info',
          message: t('toast_delete_success', {
            month: getMonthName(month),
            year: formatDigits(year),
          }),
        });
        setCurrentMonthId(null);
        setShowDeleteModal(false);
        setOpeningStock({ rice: 0, dal: 0, oil: 0, salt: 0 });
        setDailyRecords(createInitialDailyRecords(year, month, holidays));
        setIsDirty(false);
      } else {
        setStatusFeedback({
          type: 'danger',
          message: res?.message || 'Failed to delete month',
        });
      }
    } catch (err) {
      setStatusFeedback({
        type: 'danger',
        message: err.message || 'Failed to communicate with billing service',
      });
    } finally {
      setIsDeletingMonth(false);
    }
  };

  // 11. Save Month (Authenticated Users)
  const handleSaveMonth = async () => {
    if (!isAuthenticated) {
      onOpenAuthModal();
      return;
    }

    // Check for any invalid numeric input in openingStock or dailyRecords
    const hasInvalidStock = Object.values(openingStock).some(
      (val) => typeof val === 'number' && Number.isNaN(val)
    );
    const hasInvalidDaily = dailyRecords.some((r) =>
      [
        r.pregnant_mothers,
        r.lactating_mothers,
        r.boys_6m_3y,
        r.girls_6m_3y,
        r.boys_3y_6y,
        r.girls_3y_6y,
        r.rice_received,
        r.dal_received,
        r.oil_received,
        r.salt_received,
      ].some((val) => typeof val === 'number' && Number.isNaN(val))
    );

    if (hasInvalidStock || hasInvalidDaily) {
      setStatusFeedback({
        type: 'danger',
        message: t('val_invalid_number'),
      });
      return;
    }

    setIsSaving(true);
    setStatusFeedback(null);

    try {
      let targetMonthId = currentMonthId;

      if (!targetMonthId) {
        // Create new month header
        const createPayload = {
          month: Number(month),
          year: Number(year),
          opening_rice: Number(openingStock.rice || 0),
          opening_dal: Number(openingStock.dal || 0),
          opening_oil: Number(openingStock.oil || 0),
          opening_salt: Number(openingStock.salt || 0),
        };

        try {
          const createRes = await monthsApi.createMonth(createPayload);
          if (createRes?.status === 'ok' && createRes.month?.id) {
            targetMonthId = createRes.month.id;
            setCurrentMonthId(targetMonthId);
          } else {
            throw new Error(createRes?.message || 'Failed to create month header');
          }
        } catch (createErr) {
          // If month already exists (409 Conflict), recover by finding existing month ID
          if (createErr.status === 409 || createErr.message?.includes('already exists')) {
            const listRes = await monthsApi.listMonths();
            const existing = listRes?.months?.find(
              (m) => Number(m.month) === Number(month) && Number(m.year) === Number(year)
            );
            if (existing) {
              targetMonthId = existing.id;
              setCurrentMonthId(targetMonthId);
              // Update opening stock on the recovered month
              await monthsApi.updateMonth(targetMonthId, {
                opening_rice: Number(openingStock.rice || 0),
                opening_dal: Number(openingStock.dal || 0),
                opening_oil: Number(openingStock.oil || 0),
                opening_salt: Number(openingStock.salt || 0),
              });
            } else {
              throw createErr;
            }
          } else {
            throw createErr;
          }
        }
      } else {
        // Update opening stock on existing month
        await monthsApi.updateMonth(targetMonthId, {
          opening_rice: Number(openingStock.rice || 0),
          opening_dal: Number(openingStock.dal || 0),
          opening_oil: Number(openingStock.oil || 0),
          opening_salt: Number(openingStock.salt || 0),
        });
      }

      // Save batch daily records
      const cleanRecords = dailyRecords.map((r) => ({
        date: r.date,
        status: r.status,
        pregnant_mothers: Number(r.pregnant_mothers || 0),
        lactating_mothers: Number(r.lactating_mothers || 0),
        boys_6m_3y: Number(r.boys_6m_3y || 0),
        girls_6m_3y: Number(r.girls_6m_3y || 0),
        boys_3y_6y: Number(r.boys_3y_6y || 0),
        girls_3y_6y: Number(r.girls_3y_6y || 0),
        rice_received: Number(r.rice_received || 0),
        dal_received: Number(r.dal_received || 0),
        oil_received: Number(r.oil_received || 0),
        salt_received: Number(r.salt_received || 0),
      }));

      const batchRes = await monthsApi.saveBatchDailyRecords(targetMonthId, cleanRecords);
      if (batchRes?.status === 'ok') {
        setIsDirty(false);
        setStatusFeedback({
          type: 'info',
          message: t('toast_save_success', {
            month: getMonthName(month),
            year: formatDigits(year),
          }),
        });
      } else {
        throw new Error(batchRes?.message || 'Failed to save daily records batch');
      }
    } catch (err) {
      setStatusFeedback({
        type: 'danger',
        message: err.message || t('toast_save_error'),
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="billing-workspace">
      {statusFeedback && (
        <AlertBanner
          type={statusFeedback.type}
          message={statusFeedback.message}
          onDismiss={() => setStatusFeedback(null)}
        />
      )}

      {/* Negative Stock Warning Banner */}
      <StockWarningBanner
        stockWarnings={stockWarnings}
        hasStockWarnings={hasStockWarnings}
      />

      {/* Month, Year, Rates & Action Controls */}
      <MonthConfigBar
        month={month}
        year={year}
        rateStatus={rateStatus}
        onMonthChange={handleMonthChange}
        onYearChange={handleYearChange}
        onNavigateMonth={handleNavigateMonth}
        onRateStatusChange={setRateStatus}
        onResetMonth={handleResetMonth}
        onToggleQuickFill={() => setIsQuickFillOpen((prev) => !prev)}
        isQuickFillOpen={isQuickFillOpen}
        onSaveMonth={handleSaveMonth}
        isSaving={isSaving}
        isSaved={Boolean(currentMonthId && !isDirty)}
        currentMonthId={currentMonthId}
        onDeleteMonth={() => setShowDeleteModal(true)}
        onOpenPrintModal={() => setShowPrintModal(true)}
        isDirty={isDirty}
        isAuthenticated={isAuthenticated}
      />

      {/* Quick Fill Tool */}
      <QuickFillBar
        isOpen={isQuickFillOpen}
        onClose={() => setIsQuickFillOpen(false)}
        onApplyQuickFill={handleApplyQuickFill}
        onClearHeadcounts={handleClearHeadcounts}
      />

      {/* Opening Stock Balances (Form 1) */}
      <OpeningStockPanel
        openingStock={openingStock}
        onChange={(newStock) => {
          setIsDirty(true);
          setOpeningStock(newStock);
        }}
      />

      {/* Spreadsheet-like Daily Entry Grid */}
      <DailyEntryTable
        records={dailyRecords}
        onRecordChange={handleRecordChange}
        onToggleStatus={handleToggleStatus}
      />

      {/* Live Form 1 & Form 2 Summaries */}
      <div className="grid-2">
        <Form1SummaryCard
          form1Summary={form1Summary}
          openingStock={openingStock}
          dailyRecords={dailyRecords}
        />

        <Form2SummaryCard
          form2Summary={form2Summary}
          rateStatus={rateStatus}
        />
      </div>

      {/* Safe Delete Month Modal */}
      {showDeleteModal && (
        <DeleteMonthModal
          isOpen={showDeleteModal}
          onClose={() => setShowDeleteModal(false)}
          month={month}
          year={year}
          dailyRecordCount={dailyRecords.length}
          onConfirmDelete={handleConfirmDeleteCurrentMonth}
          isDeleting={isDeletingMonth}
        />
      )}

      {/* Form 1 & Form 2 Printable View & PDF Modal */}
      {showPrintModal && (
        <PrintModal
          isOpen={showPrintModal}
          onClose={() => setShowPrintModal(false)}
          month={month}
          year={year}
          rateStatus={rateStatus}
          openingStock={openingStock}
          dailyRecords={dailyRecords}
          profile={profile}
          form1Summary={form1Summary}
          form2Summary={form2Summary}
          form1Daily={form1Daily}
          form2Daily={form2Daily}
        />
      )}
    </div>
  );
};
