import React from 'react';
import { MONTH_NAMES } from '../../utils/calendar';
import { Save, RotateCcw, Zap, Sparkles, CheckCircle2, AlertCircle } from 'lucide-react';

export const MonthConfigBar = ({
  month,
  year,
  rateStatus,
  onMonthChange,
  onYearChange,
  onRateStatusChange,
  onResetMonth,
  onToggleQuickFill,
  isQuickFillOpen,
  onSaveMonth,
  isSaving,
  isSaved,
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

        {isDirty && (
          <span className="badge badge-guest" style={{ alignSelf: 'flex-end', marginBottom: '4px' }}>
            Unsaved Changes
          </span>
        )}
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

        {isAuthenticated && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onSaveMonth}
            disabled={isSaving}
            title="Save complete month to database"
          >
            <Save size={15} />
            <span>{isSaving ? 'Saving...' : isSaved ? 'Saved in DB' : 'Save Month'}</span>
          </button>
        )}
      </div>
    </div>
  );
};
