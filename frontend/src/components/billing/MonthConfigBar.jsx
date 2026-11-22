import React from 'react';
import { useLocale } from '../../context/LocaleContext';
import {
  Save,
  RotateCcw,
  Zap,
  CheckCircle2,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Trash2,
  FileText,
  Tag,
  Printer,
  Boxes,
  Send,
  Lock,
} from 'lucide-react';

export const MonthConfigBar = ({
  month,
  year,
  rateStatus,
  monthStatus = 'DRAFT',
  onMonthChange,
  onYearChange,
  onNavigateMonth,
  onRateStatusChange,
  onResetMonth,
  onToggleQuickFill,
  isQuickFillOpen,
  onSaveMonth,
  isSaving,
  isSaved,
  currentMonthId,
  onDeleteMonth,
  onOpenPrintModal,
  onOpenInventory,
  onSubmitMonth,
  onRetractMonth,
  onFinalizeMonth,
  isProcessingLifecycle = false,
  isDirty,
  isAuthenticated,
}) => {
  const { t, getMonthName, formatDigits } = useLocale();

  const currentYear = new Date().getFullYear();
  const yearOptions = [];
  for (let y = currentYear - 3; y <= currentYear + 4; y++) {
    yearOptions.push(y);
  }

  return (
    <div className="config-bar">
      <div className="config-group">
        {/* Previous Month Navigation */}
        <div style={{ display: 'flex', alignItems: 'flex-end' }}>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => onNavigateMonth && onNavigateMonth(-1)}
            title={t('config_prev_month')}
            style={{ padding: '0.45rem 0.55rem', height: '38px' }}
          >
            <ChevronLeft size={16} />
          </button>
        </div>

        <div>
          <label htmlFor="config-month" style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-text-muted)', display: 'block', marginBottom: '0.25rem' }}>
            {t('config_month')}
          </label>
          <select
            id="config-month"
            className="select-input"
            value={month}
            onChange={(e) => onMonthChange(Number(e.target.value))}
          >
            {Array.from({ length: 12 }, (_, idx) => (
              <option key={idx + 1} value={idx + 1}>
                {getMonthName(idx + 1)} ({formatDigits(idx + 1)})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="config-year" style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-text-muted)', display: 'block', marginBottom: '0.25rem' }}>
            {t('config_year')}
          </label>
          <select
            id="config-year"
            className="select-input"
            value={year}
            onChange={(e) => onYearChange(Number(e.target.value))}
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
            onClick={() => onNavigateMonth && onNavigateMonth(1)}
            title={t('config_next_month')}
            style={{ padding: '0.45rem 0.55rem', height: '38px' }}
          >
            <ChevronRight size={16} />
          </button>
        </div>

        <div>
          <label htmlFor="config-rate-status" style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-text-muted)', display: 'block', marginBottom: '0.25rem' }}>
            {t('config_rate_status')}
          </label>
          <select
            id="config-rate-status"
            className="select-input"
            value={rateStatus}
            disabled={monthStatus !== 'DRAFT'}
            onChange={(e) => onRateStatusChange(e.target.value)}
          >
            <option value="CURRENT">{t('config_rate_current')}</option>
            <option value="PREVIOUS">{t('config_rate_previous')}</option>
          </select>
        </div>

        {/* Month Status Badges */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.375rem', alignSelf: 'flex-end', marginBottom: '4px' }}>
          {monthStatus === 'LOCKED' ? (
            <span className="badge badge-locked" title="Month is locked and permanently immutable">
              <Lock size={12} />
              <span>{t('status_locked')}</span>
            </span>
          ) : monthStatus === 'SUBMITTED' ? (
            <span className="badge badge-submitted" title="Month is submitted and awaiting finalization">
              <CheckCircle2 size={12} />
              <span>{t('status_submitted')}</span>
            </span>
          ) : isSaved ? (
            <span className="badge badge-draft" title={`Saved Draft (Month ID: ${currentMonthId})`}>
              <FileText size={12} />
              <span>{t('status_draft')}</span>
            </span>
          ) : isAuthenticated ? (
            <span className="badge badge-guest" title="Draft bill not yet saved to database">
              <FileText size={12} />
              <span>{t('status_unsaved')}</span>
            </span>
          ) : (
            <span className="badge badge-guest" title="Guest mode calculation active">
              <Tag size={12} />
              <span>{t('nav_guest_mode')}</span>
            </span>
          )}

          {isDirty && (
            <span className="badge badge-holiday" title={t('config_unsaved_warning')}>
              <AlertCircle size={12} />
              <span>{t('config_unsaved_warning')}</span>
            </span>
          )}
        </div>
      </div>

      <div className="config-group">
        {/* Quick Fill Tool (DRAFT only) */}
        {monthStatus === 'DRAFT' && (
          <button
            type="button"
            className={`btn btn-sm ${isQuickFillOpen ? 'btn-primary' : 'btn-outline'}`}
            onClick={onToggleQuickFill}
            disabled={isProcessingLifecycle}
            title={t('quick_fill_desc')}
          >
            <Zap size={15} />
            <span>{t('quick_fill_title')}</span>
          </button>
        )}

        {/* Reset Month (DRAFT only) */}
        {monthStatus === 'DRAFT' && (
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={onResetMonth}
            disabled={isProcessingLifecycle}
            title={t('profile_btn_reset')}
          >
            <RotateCcw size={15} />
            <span>{t('profile_btn_reset')}</span>
          </button>
        )}

        {/* Print / PDF Preview Button (Available for all modes) */}
        <button
          type="button"
          className="btn btn-outline btn-sm"
          onClick={onOpenPrintModal}
          title={t('print_btn_preview')}
          style={{ borderColor: 'var(--color-primary)', color: 'var(--color-primary)' }}
        >
          <Printer size={15} />
          <span>{t('print_btn_preview')}</span>
        </button>

        {/* Physical Stock & Liabilities Ledger Jump Button */}
        {onOpenInventory && (
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={onOpenInventory}
            title={t('config_inventory_btn')}
            style={{ borderColor: '#0891b2', color: '#0891b2' }}
          >
            <Boxes size={15} />
            <span>{t('config_inventory_btn')}</span>
          </button>
        )}

        {/* Delete Month (When authenticated, saved, and DRAFT) */}
        {isAuthenticated && isSaved && monthStatus === 'DRAFT' && onDeleteMonth && (
          <button
            type="button"
            className="btn btn-outline btn-sm"
            style={{ color: 'var(--color-danger)', borderColor: 'var(--color-danger-border)' }}
            onClick={onDeleteMonth}
            disabled={isProcessingLifecycle}
            title={t('history_btn_delete')}
          >
            <Trash2 size={15} />
            <span>{t('history_btn_delete')}</span>
          </button>
        )}

        {/* Save Month (DRAFT only) */}
        {isAuthenticated && monthStatus === 'DRAFT' && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onSaveMonth}
            disabled={isSaving || isProcessingLifecycle}
            title={t('config_save_month')}
          >
            <Save size={15} />
            <span>{isSaving ? t('config_saving') : t('config_save_month')}</span>
          </button>
        )}

        {/* Submit Month Action (DRAFT only, when saved) */}
        {isAuthenticated && monthStatus === 'DRAFT' && isSaved && onSubmitMonth && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            style={{ backgroundColor: '#059669', borderColor: '#059669', color: '#ffffff' }}
            onClick={onSubmitMonth}
            disabled={isSaving || isProcessingLifecycle || isDirty}
            title={isDirty ? t('config_unsaved_warning') : t('config_submit_month')}
          >
            <Send size={15} />
            <span>{t('config_submit_month')}</span>
          </button>
        )}

        {/* Retract Month Action (SUBMITTED only) */}
        {isAuthenticated && monthStatus === 'SUBMITTED' && onRetractMonth && (
          <button
            type="button"
            className="btn btn-outline btn-sm"
            style={{ color: '#d97706', borderColor: '#d97706' }}
            onClick={onRetractMonth}
            disabled={isProcessingLifecycle}
            title={t('config_retract_month')}
          >
            <RotateCcw size={15} />
            <span>{t('config_retract_month')}</span>
          </button>
        )}

        {/* Finalize Month Action (SUBMITTED only) */}
        {isAuthenticated && monthStatus === 'SUBMITTED' && onFinalizeMonth && (
          <button
            type="button"
            className="btn btn-danger btn-sm"
            onClick={onFinalizeMonth}
            disabled={isProcessingLifecycle}
            title={t('config_finalize_month')}
          >
            <Lock size={15} />
            <span>{t('config_finalize_month')}</span>
          </button>
        )}
      </div>
    </div>
  );
};
