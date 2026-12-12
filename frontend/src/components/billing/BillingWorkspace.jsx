import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useLocale } from '../../context/LocaleContext';
import { holidaysApi } from '../../api/holidays.api';
import { monthsApi } from '../../api/months.api';
import { billingApi } from '../../api/billing.api';
import { resolveCalculationSummary } from './billingCalculation';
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
import { LifecycleModal } from './LifecycleModal';
import { FormOcrReviewModal } from './FormOcrReviewModal';
import { validateFormOcrApplication } from '../../utils/formOcrExtractor';
import { createRequestSequencer, loadSequencedMonth } from '../../utils/requestSequencer';

export const BillingWorkspace = ({
  onOpenAuthModal,
  activeMonth,
  activeYear,
  onMonthYearChange,
  onDirtyChange,
  onNavigateToInventory,
}) => {
  const { isAuthenticated, isGuest, profile } = useAuth();
  const { t, getMonthName, formatDigits } = useLocale();
  const tRef = useRef(t);
  tRef.current = t;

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
  const [isFormOcrOpen, setIsFormOcrOpen] = useState(false);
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
  const [monthStatus, setMonthStatus] = useState('DRAFT'); // 'DRAFT' | 'SUBMITTED' | 'LOCKED'
  const [isLoadingMonth, setIsLoadingMonth] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [isQuickFillOpen, setIsQuickFillOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [isDeletingMonth, setIsDeletingMonth] = useState(false);
  const [statusFeedback, setStatusFeedback] = useState(null);
  const [lifecycleModal, setLifecycleModal] = useState({ isOpen: false, type: 'submit' });
  const [isProcessingLifecycle, setIsProcessingLifecycle] = useState(false);

  const debounceTimerRef = useRef(null);
  const loadedMonthRef = useRef(null);
  const sequencerRef = useRef(null);
  if (!sequencerRef.current) {
    sequencerRef.current = createRequestSequencer();
  }
  const sequencer = sequencerRef.current;
  const isReadOnly = monthStatus !== 'DRAFT';

  // Invalidate any active load request when workspace unmounts
  useEffect(() => {
    return () => {
      sequencer.invalidate();
    };
  }, [sequencer]);

  // Auto-close QuickFill toolbar whenever month is not in DRAFT status
  useEffect(() => {
    if (monthStatus !== 'DRAFT') {
      setIsQuickFillOpen(false);
    }
  }, [monthStatus]);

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

  // 1. Load Month Data & Holidays when Month/Year changes (with request sequencing)
  const loadMonth = useCallback(
    async (options = {}) => {
      setIsDirty(false);
      await loadSequencedMonth({
        targetMonth: options?.targetMonth ?? month,
        targetYear: options?.targetYear ?? year,
        isAuthenticated,
        loadedMonth: loadedMonthRef.current,
        options,
        sequencer,
        t: (...args) => tRef.current(...args),
        setHolidays,
        setCurrentMonthId,
        setMonthStatus,
        setOpeningStock,
        setDailyRecords,
        setStatusFeedback,
        setIsLoadingMonth,
        setLoadedMonth: (lm) => {
          loadedMonthRef.current = lm;
        },
      });
    },
    [month, year, isAuthenticated, sequencer]
  );

  useEffect(() => {
    loadMonth();
  }, [loadMonth]);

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
          const summary = await resolveCalculationSummary({
            billingApi,
            month,
            year,
            currentMonthId,
            monthStatus,
            rateStatus: rateStatusToUse,
            openingStock: stockToCalc,
            dailyRecords: recordsToCalc,
          });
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
    [month, year, currentMonthId, monthStatus]
  );

  // Trigger calculation when inputs or rate status change
  useEffect(() => {
    if (dailyRecords.length > 0) {
      triggerLiveCalculation(dailyRecords, openingStock, rateStatus);
    }
  }, [dailyRecords, openingStock, rateStatus, triggerLiveCalculation]);

  // 4. Update Single Cell in Daily Records
  const handleRecordChange = (index, field, value) => {
    if (isReadOnly || monthStatus !== 'DRAFT') return;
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
    if (isReadOnly || monthStatus !== 'DRAFT') return;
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
    if (isReadOnly || monthStatus !== 'DRAFT') {
      setIsQuickFillOpen(false);
      return;
    }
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
    if (isReadOnly || monthStatus !== 'DRAFT') {
      setIsQuickFillOpen(false);
      return;
    }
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
    sequencer.invalidate();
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
    sequencer.invalidate();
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

    sequencer.invalidate();
    setMonth(nextM);
    setYear(nextY);
    setIsDirty(false);
    onMonthYearChange?.(nextM, nextY);
  };

  // 9. Reset Month to Defaults
  const handleResetMonth = () => {
    if (isReadOnly || monthStatus !== 'DRAFT') return;
    if (isDirty) {
      const confirmReset = window.confirm(t('unsaved_modal_desc'));
      if (!confirmReset) return;
    }
    sequencer.invalidate();
    setOpeningStock({ rice: 0, dal: 0, oil: 0, salt: 0 });
    setDailyRecords(createInitialDailyRecords(year, month, holidays));
    setIsDirty(false);
    setStatusFeedback({ type: 'info', message: t('profile_btn_reset') });
  };

  // 10. Delete Current Month (Authenticated)
  const handleConfirmDeleteCurrentMonth = async () => {
    if (!currentMonthId || isReadOnly || monthStatus !== 'DRAFT') return;

    sequencer.invalidate();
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
        setMonthStatus('DRAFT');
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
    if (isReadOnly || monthStatus !== 'DRAFT') return;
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

  // 12. Lifecycle Action Handlers (Submit, Retract, Finalize)
  const handleOpenLifecycleModal = (type) => {
    if (type === 'submit' && monthStatus !== 'DRAFT') return;
    if ((type === 'retract' || type === 'finalize') && monthStatus !== 'SUBMITTED') return;

    if (isDirty && type === 'submit') {
      setStatusFeedback({
        type: 'warning',
        message: t('config_unsaved_warning') || 'Please save changes before submitting.',
      });
      return;
    }
    setLifecycleModal({ isOpen: true, type });
  };

  const handleConfirmLifecycle = async ({ reason }) => {
    if (!currentMonthId) return;

    setIsProcessingLifecycle(true);
    setStatusFeedback(null);

    const type = lifecycleModal.type;

    try {
      let res;
      if (type === 'submit') {
        res = await monthsApi.submitMonth(currentMonthId);
      } else if (type === 'retract') {
        res = await monthsApi.retractMonth(currentMonthId, reason);
      } else if (type === 'finalize') {
        res = await monthsApi.finalizeMonth(currentMonthId);
      }

      if (res?.status === 'ok') {
        setLifecycleModal((prev) => ({ ...prev, isOpen: false }));
        let successMsg = '';
        if (type === 'submit') {
          successMsg = t('toast_submit_success', {
            month: getMonthName(month),
            year: formatDigits(year),
          });
        } else if (type === 'retract') {
          successMsg = t('toast_retract_success', {
            month: getMonthName(month),
            year: formatDigits(year),
          });
        } else if (type === 'finalize') {
          successMsg = t('toast_finalize_success', {
            month: getMonthName(month),
            year: formatDigits(year),
          });
        }
        setStatusFeedback({
          type: 'info',
          message: successMsg,
        });

        // Refresh authoritative month data from backend (preserving success banner)
        await loadMonth({ preserveFeedback: true });
      } else {
        throw new Error(res?.message || 'Operation failed');
      }
    } catch (err) {
      let errorMsg = err.message || 'Operation failed';
      if (err.status === 401) {
        errorMsg = t('error_401_auth');
      } else if (err.status === 404) {
        errorMsg = t('error_404_month');
      } else if (err.status === 409) {
        errorMsg = t('error_409_conflict');
      } else if (err.status === 422) {
        errorMsg = t('error_422_validation');
      }
      setStatusFeedback({
        type: 'danger',
        message: errorMsg,
      });
      setLifecycleModal((prev) => ({ ...prev, isOpen: false }));
    } finally {
      setIsProcessingLifecycle(false);
    }
  };

  return (
    <div className="billing-workspace">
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
                loadMonth();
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

      {/* Read-Only Notice Banner for Submitted or Locked Months */}
      {monthStatus === 'SUBMITTED' && (
        <AlertBanner
          type="info"
          message={t('readonly_submitted_notice')}
        />
      )}
      {monthStatus === 'LOCKED' && (
        <AlertBanner
          type="warning"
          message={t('readonly_locked_notice')}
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
        monthStatus={monthStatus}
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
        onOpenInventory={onNavigateToInventory}
        onSubmitMonth={() => handleOpenLifecycleModal('submit')}
        onRetractMonth={() => handleOpenLifecycleModal('retract')}
        onFinalizeMonth={() => handleOpenLifecycleModal('finalize')}
        isProcessingLifecycle={isProcessingLifecycle || isLoadingMonth}
        isDirty={isDirty}
        isAuthenticated={isAuthenticated}
      />

      {/* Quick Fill Tool (DRAFT only) */}
      {!isReadOnly && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '0.5rem' }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setIsFormOcrOpen(true)}
          >
            {t('form_ocr_import_btn')}
          </button>
        </div>
      )}

      <QuickFillBar
        isOpen={isQuickFillOpen && monthStatus === 'DRAFT'}
        onClose={() => setIsQuickFillOpen(false)}
        onApplyQuickFill={handleApplyQuickFill}
        onClearHeadcounts={handleClearHeadcounts}
      />

      {/* Opening Stock Balances (Form 1) */}
      <OpeningStockPanel
        openingStock={openingStock}
        disabled={isReadOnly}
        onChange={(newStock) => {
          if (isReadOnly) return;
          setIsDirty(true);
          setOpeningStock(newStock);
        }}
      />

      {/* Spreadsheet-like Daily Entry Grid */}
      <DailyEntryTable
        records={dailyRecords}
        isReadOnly={isReadOnly}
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
          status={monthStatus}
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

      {/* Month Lifecycle Modal (Submit / Retract / Finalize) */}
      <LifecycleModal
        isOpen={lifecycleModal.isOpen}
        type={lifecycleModal.type}
        month={month}
        year={year}
        onClose={() => setLifecycleModal((prev) => ({ ...prev, isOpen: false }))}
        onConfirm={handleConfirmLifecycle}
        isProcessing={isProcessingLifecycle}
      />

      <FormOcrReviewModal
        isOpen={isFormOcrOpen}
        onClose={() => setIsFormOcrOpen(false)}
        isReadOnly={isReadOnly}
        onApplyForm1={({ openingStock: nextOpening, dailyRows }) => {
          if (isReadOnly) return;
          const validation = validateFormOcrApplication({ openingStock: nextOpening, dailyRows, month, year });
          if (!validation.isValid) {
            return;
          }
          if (nextOpening) {
            setOpeningStock((prev) => ({
              rice: nextOpening.rice !== '' ? Number(nextOpening.rice) : prev.rice,
              dal: nextOpening.dal !== '' ? Number(nextOpening.dal) : prev.dal,
              oil: nextOpening.oil !== '' ? Number(nextOpening.oil) : prev.oil,
              salt: nextOpening.salt !== '' ? Number(nextOpening.salt) : prev.salt,
            }));
          }
          if (Array.isArray(dailyRows) && dailyRows.length > 0) {
            setDailyRecords((prev) =>
              prev.map((rec) => {
                const dayNum = Number(String(rec.date || '').split('-')[2]);
                const match = dailyRows.find((r) => r.day === dayNum);
                if (!match) return rec;
                return {
                  ...rec,
                  status: match.status || rec.status,
                  pregnant_mothers: match.pregnant_mothers !== '' ? Number(match.pregnant_mothers) : rec.pregnant_mothers,
                  lactating_mothers: match.lactating_mothers !== '' ? Number(match.lactating_mothers) : rec.lactating_mothers,
                  boys_6m_3y: match.boys_6m_3y !== '' ? Number(match.boys_6m_3y) : rec.boys_6m_3y,
                  girls_6m_3y: match.girls_6m_3y !== '' ? Number(match.girls_6m_3y) : rec.girls_6m_3y,
                  boys_3y_6y: match.boys_3y_6y !== '' ? Number(match.boys_3y_6y) : rec.boys_3y_6y,
                  girls_3y_6y: match.girls_3y_6y !== '' ? Number(match.girls_3y_6y) : rec.girls_3y_6y,
                };
              }),
            );
          }
        }}
      />
    </div>
  );
};
