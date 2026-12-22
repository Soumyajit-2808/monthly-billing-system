import React, { useRef, useState } from 'react';
import { useLocale } from '../../context/LocaleContext';
import { SafeNumberInput } from '../common/SafeNumberInput';

const DAILY_VIEW_STORAGE_KEY = 'mb_daily_entry_view';

export const DailyEntryTable = ({
  records,
  onRecordChange,
  onToggleStatus,
  isReadOnly = false,
}) => {
  const tableRef = useRef(null);
  const [expandedDate, setExpandedDate] = useState(null);
  const [viewMode, setViewMode] = useState(() => {
    try {
      const saved = localStorage.getItem(DAILY_VIEW_STORAGE_KEY);
      return saved === 'mobile' ? 'mobile' : 'desktop';
    } catch {
      return 'desktop';
    }
  });
  const { t, formatDigits, formatHeadcount, formatQty, getDayShortName } = useLocale();

  const handleViewModeChange = (nextMode) => {
    if (nextMode !== 'desktop' && nextMode !== 'mobile') return;
    setViewMode(nextMode);
    try {
      localStorage.setItem(DAILY_VIEW_STORAGE_KEY, nextMode);
    } catch {
      // Ignore storage errors
    }
  };

  // Keyboard navigation handler for Arrow keys, Enter, Tab
  const handleKeyDown = (e, rowIndex, colIndex) => {
    if (isReadOnly) return;
    let nextRow = rowIndex;
    let nextCol = colIndex;

    if (e.key === 'ArrowDown' || e.key === 'Enter') {
      e.preventDefault();
      nextRow = Math.min(records.length - 1, rowIndex + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      nextRow = Math.max(0, rowIndex - 1);
    } else if (e.key === 'ArrowRight' && (e.target.selectionStart === e.target.value.length || e.key === 'Tab')) {
      if (colIndex < 9) {
        nextCol = colIndex + 1;
      }
    } else if (e.key === 'ArrowLeft' && e.target.selectionStart === 0) {
      if (colIndex > 0) {
        nextCol = colIndex - 1;
      }
    } else {
      return;
    }

    if (nextRow !== rowIndex || nextCol !== colIndex) {
      const nextInput = tableRef.current?.querySelector(
        `input[data-r="${nextRow}"][data-c="${nextCol}"]`
      );
      if (nextInput) {
        nextInput.focus();
        nextInput.select();
      }
    }
  };

  const handleCellChange = (index, field, value, isValid) => {
    if (isReadOnly) return;
    if (!isValid) {
      onRecordChange(index, field, NaN);
      return;
    }
    const isSignedReceiptField = field.endsWith('_received');
    onRecordChange(index, field, isSignedReceiptField ? (value || 0) : Math.max(0, value || 0));
  };

  return (
    <>
      <div className="daily-view-toggle-bar" style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '0.75rem' }}>
        <div className="segmented-control" role="group" aria-label="Daily Entry View">
          <button
            type="button"
            className={`segmented-btn ${viewMode === 'desktop' ? 'active' : ''}`}
            aria-pressed={viewMode === 'desktop'}
            onClick={() => handleViewModeChange('desktop')}
          >
            {t('daily_view_desktop')}
          </button>
          <button
            type="button"
            className={`segmented-btn ${viewMode === 'mobile' ? 'active' : ''}`}
            aria-pressed={viewMode === 'mobile'}
            onClick={() => handleViewModeChange('mobile')}
          >
            {t('daily_view_mobile')}
          </button>
        </div>
      </div>

      {viewMode === 'mobile' ? (
      <div className="daily-cards-mobile" aria-label="Daily Billing Cards">
        {records.map((rec, index) => {
          const wd = new Date(`${rec.date}T00:00:00`).getDay();
          const isG1 = [1, 3, 5].includes(wd);
          const groupLabel = rec.status === 'WORKING' ? (isG1 ? 'Group 1' : 'Group 2') : 'Holiday';
          const isExpanded = expandedDate === rec.date;
          return (
            <div key={rec.date} className="daily-card">
              <div className="daily-card-header">
                <div>
                  <strong>{formatDigits(rec.date)}</strong> ({getDayShortName(rec.date)})
                  <span style={{ marginLeft: '0.4rem', fontSize: '0.75rem', padding: '0.1rem 0.4rem', borderRadius: '0.25rem', background: isG1 ? '#dbeafe' : '#fef3c7' }}>
                    {groupLabel}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '0.4rem' }}>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={isReadOnly}
                    onClick={() => onToggleStatus(index)}
                    style={{ padding: '0.35rem 0.6rem', fontSize: '0.8rem' }}
                  >
                    {rec.status === 'WORKING' ? t('status_working') : t('status_holiday')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    aria-expanded={isExpanded}
                    onClick={() => setExpandedDate(isExpanded ? null : rec.date)}
                    style={{ padding: '0.35rem 0.6rem', fontSize: '0.8rem', minWidth: '44px', minHeight: '44px' }}
                  >
                    {isExpanded ? '▲' : '▼'}
                  </button>
                </div>
              </div>
              <div className="daily-card-grid">
                {[
                  ['pregnant_mothers', t('hc_pregnant'), true],
                  ['lactating_mothers', t('hc_lactating'), true],
                  ['boys_6m_3y', t('hc_children_normal'), true],
                  ['girls_6m_3y', t('hc_children_severe'), true],
                  ['boys_3y_6y', t('hc_children_3to6_normal'), true],
                  ['girls_3y_6y', t('hc_children_3to6_severe'), true],
                ].map(([field, label, isInt]) => (
                  <div key={field} className="daily-card-field">
                    <label>{label}</label>
                    <SafeNumberInput
                      value={rec[field]}
                      allowDecimal={!isInt}
                      disabled={isReadOnly || (isInt && rec.status !== 'WORKING')}
                      onChange={(val, isValid) => handleCellChange(index, field, val, isValid)}
                    />
                  </div>
                ))}
              </div>
              {isExpanded && (
                <div className="daily-card-grid">
                  {[
                    ['rice_received', t('rec_rice'), false],
                    ['dal_received', t('rec_dal'), false],
                    ['oil_received', t('rec_oil'), false],
                    ['salt_received', t('rec_salt'), false],
                  ].map(([field, label, isInt]) => (
                    <div key={field} className="daily-card-field">
                      <label>{label}</label>
                      <SafeNumberInput
                        value={rec[field]}
                        allowDecimal={!isInt}
                        min={isInt ? 0 : null}
                        disabled={isReadOnly || (isInt && rec.status !== 'WORKING')}
                        onChange={(val, isValid) => handleCellChange(index, field, val, isValid)}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      ) : (
      <div className="daily-table-container" ref={tableRef}>
      <table className="daily-table" aria-label="Daily Billing Spreadsheet">
        <thead>
          <tr>
            <th colSpan={3} className="sticky-col-date">
              {t('table_date')} & {t('table_status')}
            </th>
            <th colSpan={6} style={{ backgroundColor: '#1e3a8a' }}>
              {t('table_headcount_header')}
            </th>
            <th colSpan={3} style={{ backgroundColor: '#1e293b' }}>
              {t('hc_grand_total')}
            </th>
            <th colSpan={4} style={{ backgroundColor: '#0f766e' }}>
              {t('table_received_header')}
            </th>
          </tr>
          <tr>
            <th className="sticky-col-date" style={{ minWidth: '65px' }}>{t('table_date')}</th>
            <th style={{ minWidth: '45px' }}>{t('table_day')}</th>
            <th style={{ minWidth: '85px' }}>{t('table_status')}</th>

            {/* 6 Headcount columns */}
            <th title={t('hc_pregnant')}>{t('hc_pregnant')}</th>
            <th title={t('hc_lactating')}>{t('hc_lactating')}</th>
            <th title={t('hc_children_normal')}>{t('hc_children_normal')}</th>
            <th title={t('hc_children_severe')}>{t('hc_children_severe')}</th>
            <th title={t('hc_children_3to6_normal')}>{t('hc_children_3to6_normal')}</th>
            <th title={t('hc_children_3to6_severe')}>{t('hc_children_3to6_severe')}</th>

            {/* Row totals */}
            <th title={t('hc_mothers_total')}>{t('hc_mothers_total')}</th>
            <th title={t('hc_children_total')}>{t('hc_children_total')}</th>
            <th title={t('hc_grand_total')}>{t('hc_grand_total')}</th>

            {/* 4 Received columns */}
            <th title={t('rec_rice')}>{t('rec_rice')}</th>
            <th title={t('rec_dal')}>{t('rec_dal')}</th>
            <th title={t('rec_oil')}>{t('rec_oil')}</th>
            <th title={t('rec_salt')}>{t('rec_salt')}</th>
          </tr>
        </thead>
        <tbody>
          {records.map((rec, idx) => {
            const isWorking = rec.status === 'WORKING';
            const totalMothers = (rec.pregnant_mothers || 0) + (rec.lactating_mothers || 0);
            const totalChildren =
              (rec.boys_6m_3y || 0) +
              (rec.girls_6m_3y || 0) +
              (rec.boys_3y_6y || 0) +
              (rec.girls_3y_6y || 0);
            const totalBeneficiaries = totalMothers + totalChildren;

            // Day of week index
            const dayOfWeek = new Date(rec.date).getDay();

            return (
              <tr
                key={rec.date}
                className={isWorking ? 'row-working' : 'row-holiday'}
              >
                {/* Date */}
                <td className="sticky-col-date" style={{ color: rec.isSunday ? '#b91c1c' : 'inherit' }}>
                  {formatDigits(rec.date.slice(8, 10))}
                </td>

                {/* Day */}
                <td style={{ fontWeight: 600, color: rec.isSunday ? '#b91c1c' : 'inherit' }}>
                  {getDayShortName(dayOfWeek)}
                </td>

                {/* Status Toggle */}
                <td>
                  <button
                    type="button"
                    className={`status-toggle-btn ${
                      isWorking ? 'status-toggle-working' : 'status-toggle-holiday'
                    }`}
                    onClick={() => !isReadOnly && onToggleStatus(idx)}
                    disabled={isReadOnly}
                    title={
                      rec.isSunday && isWorking
                        ? t('sunday_working_note')
                        : rec.holidayOccasion
                        ? `${rec.holidayOccasion}`
                        : undefined
                    }
                  >
                    {isWorking ? (rec.isSunday ? `${t('status_working')} (${t('group_2')})` : t('status_working')) : t('status_holiday')}
                  </button>
                </td>

                {/* 6 Headcount Inputs (columns 0..5) */}
                <td>
                  <SafeNumberInput
                    allowDecimal={false}
                    data-r={idx}
                    data-c={0}
                    disabled={isReadOnly}
                    className={`cell-input ${!isWorking ? 'cell-holiday' : ''}`}
                    value={rec.pregnant_mothers === 0 ? '' : rec.pregnant_mothers}
                    placeholder="0"
                    aria-label={`${rec.date} ${t('hc_pregnant')}`}
                    onChange={(val, isValid) => handleCellChange(idx, 'pregnant_mothers', val, isValid)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 0)}
                  />
                </td>

                <td>
                  <SafeNumberInput
                    allowDecimal={false}
                    data-r={idx}
                    data-c={1}
                    disabled={isReadOnly}
                    className={`cell-input ${!isWorking ? 'cell-holiday' : ''}`}
                    value={rec.lactating_mothers === 0 ? '' : rec.lactating_mothers}
                    placeholder="0"
                    aria-label={`${rec.date} ${t('hc_lactating')}`}
                    onChange={(val, isValid) => handleCellChange(idx, 'lactating_mothers', val, isValid)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 1)}
                  />
                </td>

                <td>
                  <SafeNumberInput
                    allowDecimal={false}
                    data-r={idx}
                    data-c={2}
                    disabled={isReadOnly}
                    className={`cell-input ${!isWorking ? 'cell-holiday' : ''}`}
                    value={rec.boys_6m_3y === 0 ? '' : rec.boys_6m_3y}
                    placeholder="0"
                    aria-label={`${rec.date} ${t('hc_children_normal')}`}
                    onChange={(val, isValid) => handleCellChange(idx, 'boys_6m_3y', val, isValid)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 2)}
                  />
                </td>

                <td>
                  <SafeNumberInput
                    allowDecimal={false}
                    data-r={idx}
                    data-c={3}
                    disabled={isReadOnly}
                    className={`cell-input ${!isWorking ? 'cell-holiday' : ''}`}
                    value={rec.girls_6m_3y === 0 ? '' : rec.girls_6m_3y}
                    placeholder="0"
                    aria-label={`${rec.date} ${t('hc_children_severe')}`}
                    onChange={(val, isValid) => handleCellChange(idx, 'girls_6m_3y', val, isValid)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 3)}
                  />
                </td>

                <td>
                  <SafeNumberInput
                    allowDecimal={false}
                    data-r={idx}
                    data-c={4}
                    disabled={isReadOnly}
                    className={`cell-input ${!isWorking ? 'cell-holiday' : ''}`}
                    value={rec.boys_3y_6y === 0 ? '' : rec.boys_3y_6y}
                    placeholder="0"
                    aria-label={`${rec.date} ${t('hc_children_3to6_normal')}`}
                    onChange={(val, isValid) => handleCellChange(idx, 'boys_3y_6y', val, isValid)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 4)}
                  />
                </td>

                <td>
                  <SafeNumberInput
                    allowDecimal={false}
                    data-r={idx}
                    data-c={5}
                    disabled={isReadOnly}
                    className={`cell-input ${!isWorking ? 'cell-holiday' : ''}`}
                    value={rec.girls_3y_6y === 0 ? '' : rec.girls_3y_6y}
                    placeholder="0"
                    aria-label={`${rec.date} ${t('hc_children_3to6_severe')}`}
                    onChange={(val, isValid) => handleCellChange(idx, 'girls_3y_6y', val, isValid)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 5)}
                  />
                </td>

                {/* Computed Row Totals */}
                <td style={{ fontWeight: 600, color: '#1e3a8a' }}>
                  {formatHeadcount(totalMothers)}
                </td>
                <td style={{ fontWeight: 600, color: '#0f766e' }}>
                  {formatHeadcount(totalChildren)}
                </td>
                <td style={{ fontWeight: 700, color: totalBeneficiaries > 0 ? '#059669' : '#94a3b8' }}>
                  {formatHeadcount(totalBeneficiaries)}
                </td>

                {/* 4 Received Commodity Inputs (columns 6..9) */}
                <td>
                  <SafeNumberInput
                    allowDecimal={true}
                    min={null}
                    data-r={idx}
                    data-c={6}
                    disabled={isReadOnly}
                    className="cell-input"
                    value={rec.rice_received === 0 ? '' : rec.rice_received}
                    placeholder="0"
                    aria-label={`${rec.date} ${t('rec_rice')}`}
                    onChange={(val, isValid) => handleCellChange(idx, 'rice_received', val, isValid)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 6)}
                  />
                </td>

                <td>
                  <SafeNumberInput
                    allowDecimal={true}
                    min={null}
                    data-r={idx}
                    data-c={7}
                    disabled={isReadOnly}
                    className="cell-input"
                    value={rec.dal_received === 0 ? '' : rec.dal_received}
                    placeholder="0"
                    aria-label={`${rec.date} ${t('rec_dal')}`}
                    onChange={(val, isValid) => handleCellChange(idx, 'dal_received', val, isValid)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 7)}
                  />
                </td>

                <td>
                  <SafeNumberInput
                    allowDecimal={true}
                    min={null}
                    data-r={idx}
                    data-c={8}
                    disabled={isReadOnly}
                    className="cell-input"
                    value={rec.oil_received === 0 ? '' : rec.oil_received}
                    placeholder="0"
                    aria-label={`${rec.date} ${t('rec_oil')}`}
                    onChange={(val, isValid) => handleCellChange(idx, 'oil_received', val, isValid)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 8)}
                  />
                </td>

                <td>
                  <SafeNumberInput
                    allowDecimal={true}
                    min={null}
                    data-r={idx}
                    data-c={9}
                    disabled={isReadOnly}
                    className="cell-input"
                    value={rec.salt_received === 0 ? '' : rec.salt_received}
                    placeholder="0"
                    aria-label={`${rec.date} ${t('rec_salt')}`}
                    onChange={(val, isValid) => handleCellChange(idx, 'salt_received', val, isValid)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 9)}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
      )}
    </>
  );
};
