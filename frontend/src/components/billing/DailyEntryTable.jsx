import React, { useRef } from 'react';
import { useLocale } from '../../context/LocaleContext';
import { SafeNumberInput } from '../common/SafeNumberInput';

export const DailyEntryTable = ({
  records,
  onRecordChange,
  onToggleStatus,
  isReadOnly = false,
}) => {
  const tableRef = useRef(null);
  const { t, formatDigits, formatHeadcount, formatQty, getDayShortName } = useLocale();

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
    onRecordChange(index, field, Math.max(0, value || 0));
  };

  return (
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
  );
};
