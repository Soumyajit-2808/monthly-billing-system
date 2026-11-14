import React from 'react';
import { MONTH_NAMES } from '../../utils/calendar';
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
  isDirty,
  isAuthenticated,
}) => {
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
            title="Go to Previous Month"
            style={{ padding: '0.45rem 0.55rem', height: '38px' }}
          >
            <ChevronLeft size={16} />
          </button>
        </div>

        <div>
          <label htmlFor="config-month" style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-text-muted)', display: 'block', marginBottom: '0.25rem' }}>
            Month
          </label>
          <select
            id="config-month"
            className="select-input"
            value={month}
            onChange={(e) => onMonthChange(Number(e.target.value))}
          >
            {MONTH_NAMES.map((name, idx) => (
              <option key={idx + 1} value={idx + 1}>
                {name} ({idx + 1})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="config-year" style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-text-muted)', display: 'block', marginBottom: '0.25rem' }}>
            Year
          </label>
          <select
            id="config-year"
            className="select-input"
            value={year}
            onChange={(e) => onYearChange(Number(e.target.value))}
          >
            {yearOptions.map((y) => (
              <option key={y} value={y}>
                {y}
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
            title="Go to Next Month"
            style={{ padding: '0.45rem 0.55rem', height: '38px' }}
          >
            <ChevronRight size={16} />
          </button>
        </div>

        <div>
          <label htmlFor="config-rate-status" style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-text-muted)', display: 'block', marginBottom: '0.25rem' }}>
            Rate Status
          </label>
          <select
            id="config-rate-status"
            className="select-input"
            value={rateStatus}
            onChange={(e) => onRateStatusChange(e.target.value)}
          >
            <option value="CURRENT">Current Rates (Standard)</option>
            <option value="PREVIOUS">Previous Rates</option>
          </select>
        </div>

        {/* Month Status Badges */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.375rem', alignSelf: 'flex-end', marginBottom: '4px' }}>
          {isSaved ? (
            <span className="badge badge-auth" title={`Saved in database (Month ID: ${currentMonthId})`}>
              <CheckCircle2 size={12} />
              <span>Saved Month</span>
            </span>
          ) : isAuthenticated ? (
            <span className="badge badge-guest" title="Draft bill not yet saved to database">
              <FileText size={12} />
              <span>Draft Bill</span>
            </span>
          ) : (
            <span className="badge badge-guest" title="Guest mode calculation active">
              <Tag size={12} />
              <span>Guest Mode</span>
            </span>
          )}

          {isDirty && (
            <span className="badge badge-holiday" title="You have unsaved changes in this month">
              <AlertCircle size={12} />
              <span>Unsaved Changes</span>
            </span>
          )}
        </div>
      </div>

      <div className="config-group">
        <button
          type="button"
          className={`btn btn-sm ${isQuickFillOpen ? 'btn-primary' : 'btn-outline'}`}
          onClick={onToggleQuickFill}
          title="Quick-fill typical daily headcounts across all working days"
        >
          <Zap size={15} />
          <span>Quick Fill Days</span>
        </button>

        <button
          type="button"
          className="btn btn-outline btn-sm"
          onClick={onResetMonth}
          title="Reset all days to default"
        >
          <RotateCcw size={15} />
          <span>Reset</span>
        </button>

        {/* Delete Month (When authenticated and saved) */}
        {isAuthenticated && isSaved && onDeleteMonth && (
          <button
            type="button"
            className="btn btn-outline btn-sm"
            style={{ color: 'var(--color-danger)', borderColor: 'var(--color-danger-border)' }}
            onClick={onDeleteMonth}
            title="Delete this saved month"
          >
            <Trash2 size={15} />
            <span>Delete</span>
          </button>
        )}

        {isAuthenticated && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onSaveMonth}
            disabled={isSaving}
            title="Save complete month to database"
          >
            <Save size={15} />
            <span>{isSaving ? 'Saving...' : isSaved ? 'Update Saved Bill' : 'Save Month'}</span>
          </button>
        )}
      </div>
    </div>
  );
};
