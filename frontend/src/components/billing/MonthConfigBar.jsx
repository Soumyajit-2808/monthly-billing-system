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
} from 'lucide-react';

export const MonthConfigBar = ({
  month,
  year,
  rateStatus,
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
            onChange={(e) => onRateStatusChange(e.target.value)}
          >
            <option value="CURRENT">{t('config_rate_current')}</option>
            <option value="PREVIOUS">{t('config_rate_previous')}</option>
          </select>
        </div>

        {/* Month Status Badges */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.375rem', alignSelf: 'flex-end', marginBottom: '4px' }}>
          {isSaved ? (
            <span className="badge badge-auth" title={`Saved in database (Month ID: ${currentMonthId})`}>
              <CheckCircle2 size={12} />
              <span>{t('status_saved')}</span>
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
        <button
          type="button"
          className={`btn btn-sm ${isQuickFillOpen ? 'btn-primary' : 'btn-outline'}`}
          onClick={onToggleQuickFill}
          title={t('quick_fill_desc')}
        >
          <Zap size={15} />
          <span>{t('quick_fill_title')}</span>
        </button>

        <button
          type="button"
          className="btn btn-outline btn-sm"
          onClick={onResetMonth}
          title={t('profile_btn_reset')}
        >
          <RotateCcw size={15} />
          <span>{t('profile_btn_reset')}</span>
        </button>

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

        {/* Delete Month (When authenticated and saved) */}
        {isAuthenticated && isSaved && onDeleteMonth && (
          <button
            type="button"
            className="btn btn-outline btn-sm"
            style={{ color: 'var(--color-danger)', borderColor: 'var(--color-danger-border)' }}
            onClick={onDeleteMonth}
            title={t('history_btn_delete')}
          >
            <Trash2 size={15} />
            <span>{t('history_btn_delete')}</span>
          </button>
        )}

        {isAuthenticated && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onSaveMonth}
            disabled={isSaving}
            title={t('config_save_month')}
          >
            <Save size={15} />
            <span>{isSaving ? t('config_saving') : t('config_save_month')}</span>
          </button>
        )}
      </div>
    </div>
  );
};
