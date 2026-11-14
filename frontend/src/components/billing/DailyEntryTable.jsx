import React, { useRef } from 'react';
import { Calendar, ToggleLeft, ToggleRight, Sparkles } from 'lucide-react';

export const DailyEntryTable = ({
  records,
  onRecordChange,
  onToggleStatus,
}) => {
  const tableRef = useRef(null);

  // Keyboard navigation handler
  const handleKeyDown = (e, rowIndex, colIndex) => {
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

  const handleCellChange = (index, field, value, isInteger = true) => {
    let num;
    if (value === '' || value === null || value === undefined) {
      num = 0;
    } else {
      num = isInteger ? parseInt(value, 10) : parseFloat(value);
      if (isNaN(num) || num < 0) num = 0;
    }
    onRecordChange(index, field, num);
  };

  return (
    <div className="daily-table-container" ref={tableRef}>
      <table className="daily-table" aria-label="Daily Billing Spreadsheet">
        <thead>
          <tr>
            <th colSpan={3} className="sticky-col-date">Date & Status</th>
            <th colSpan={6} style={{ backgroundColor: '#1e3a8a' }}>Beneficiary Headcounts (উপভোক্তার সংখ্যা)</th>
            <th colSpan={3} style={{ backgroundColor: '#1e293b' }}>Summary</th>
            <th colSpan={4} style={{ backgroundColor: '#0f766e' }}>Received Commodity Stock (প্রাপ্ত সামগ্রী)</th>
          </tr>
          <tr>
            <th className="sticky-col-date" style={{ minWidth: '75px' }}>Date</th>
            <th style={{ minWidth: '45px' }}>Day</th>
            <th style={{ minWidth: '85px' }}>Status</th>

            {/* 6 Headcount columns */}
            <th title="Pregnant Mothers (গর্ভবতী মা)">Preg</th>
            <th title="Lactating Mothers (প্রসূতি মা)">Lact</th>
            <th title="Boys 6 months to 3 years">B 6m-3y</th>
            <th title="Girls 6 months to 3 years">G 6m-3y</th>
            <th title="Boys 3 years to 6 years">B 3y-6y</th>
            <th title="Girls 3 years to 6 years">G 3y-6y</th>

            {/* Row totals */}
            <th title="Total Mothers = Pregnant + Lactating">Mothers</th>
            <th title="Total Children = 4 categories">Children</th>
            <th title="Total Beneficiaries">Total</th>

            {/* 4 Received columns */}
            <th title="Rice Received in kg">Rice (kg)</th>
            <th title="Dal Received in kg">Dal (kg)</th>
            <th title="Oil Received in g/ml">Oil (g)</th>
            <th title="Salt Received in kg">Salt (kg)</th>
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

            return (
              <tr
                key={rec.date}
                className={isWorking ? 'row-working' : 'row-holiday'}
              >
                {/* Date */}
                <td className="sticky-col-date" style={{ color: rec.isSunday ? '#b91c1c' : 'inherit' }}>
                  {rec.date.slice(8, 10)}
                </td>

                {/* Day */}
                <td style={{ fontWeight: 600, color: rec.isSunday ? '#b91c1c' : 'inherit' }}>
                  {rec.dayName}
                </td>

                {/* Status Toggle */}
                <td>
                  <button
                    type="button"
                    className={`status-toggle-btn ${
                      isWorking ? 'status-toggle-working' : 'status-toggle-holiday'
                    }`}
                    onClick={() => onToggleStatus(idx)}
                    title={
                      rec.isSunday && isWorking
                        ? 'Sunday marked WORKING (Calculates as Group 2)'
                        : rec.holidayOccasion
                        ? `${rec.holidayOccasion} — click to toggle`
                        : 'Click to toggle WORKING / HOLIDAY'
                    }
                  >
                    {isWorking ? (rec.isSunday ? 'WRK (G2)' : 'WORKING') : 'HOLIDAY'}
                  </button>
                </td>

                {/* 6 Headcount Inputs (columns 0..5) */}
                <td>
                  <input
                    type="number"
                    min="0"
                    data-r={idx}
                    data-c={0}
                    className={`cell-input ${!isWorking ? 'cell-holiday' : ''}`}
                    value={rec.pregnant_mothers === 0 ? '' : rec.pregnant_mothers}
                    placeholder="0"
                    onChange={(e) => handleCellChange(idx, 'pregnant_mothers', e.target.value, true)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 0)}
                  />
                </td>

                <td>
                  <input
                    type="number"
                    min="0"
                    data-r={idx}
                    data-c={1}
                    className={`cell-input ${!isWorking ? 'cell-holiday' : ''}`}
                    value={rec.lactating_mothers === 0 ? '' : rec.lactating_mothers}
                    placeholder="0"
                    onChange={(e) => handleCellChange(idx, 'lactating_mothers', e.target.value, true)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 1)}
                  />
                </td>

                <td>
                  <input
                    type="number"
                    min="0"
                    data-r={idx}
                    data-c={2}
                    className={`cell-input ${!isWorking ? 'cell-holiday' : ''}`}
                    value={rec.boys_6m_3y === 0 ? '' : rec.boys_6m_3y}
                    placeholder="0"
                    onChange={(e) => handleCellChange(idx, 'boys_6m_3y', e.target.value, true)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 2)}
                  />
                </td>

                <td>
                  <input
                    type="number"
                    min="0"
                    data-r={idx}
                    data-c={3}
                    className={`cell-input ${!isWorking ? 'cell-holiday' : ''}`}
                    value={rec.girls_6m_3y === 0 ? '' : rec.girls_6m_3y}
                    placeholder="0"
                    onChange={(e) => handleCellChange(idx, 'girls_6m_3y', e.target.value, true)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 3)}
                  />
                </td>

                <td>
                  <input
                    type="number"
                    min="0"
                    data-r={idx}
                    data-c={4}
                    className={`cell-input ${!isWorking ? 'cell-holiday' : ''}`}
                    value={rec.boys_3y_6y === 0 ? '' : rec.boys_3y_6y}
                    placeholder="0"
                    onChange={(e) => handleCellChange(idx, 'boys_3y_6y', e.target.value, true)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 4)}
                  />
                </td>

                <td>
                  <input
                    type="number"
                    min="0"
                    data-r={idx}
                    data-c={5}
                    className={`cell-input ${!isWorking ? 'cell-holiday' : ''}`}
                    value={rec.girls_3y_6y === 0 ? '' : rec.girls_3y_6y}
                    placeholder="0"
                    onChange={(e) => handleCellChange(idx, 'girls_3y_6y', e.target.value, true)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 5)}
                  />
                </td>

                {/* Computed Row Totals */}
                <td style={{ fontWeight: 600, color: '#1e3a8a' }}>
                  {totalMothers}
                </td>
                <td style={{ fontWeight: 600, color: '#0f766e' }}>
                  {totalChildren}
                </td>
                <td style={{ fontWeight: 700, color: totalBeneficiaries > 0 ? '#059669' : '#94a3b8' }}>
                  {totalBeneficiaries}
                </td>

                {/* 4 Received Commodity Inputs (columns 6..9) */}
                <td>
                  <input
                    type="number"
                    step="0.001"
                    min="0"
                    data-r={idx}
                    data-c={6}
                    className="cell-input"
                    value={rec.rice_received === 0 ? '' : rec.rice_received}
                    placeholder="0"
                    onChange={(e) => handleCellChange(idx, 'rice_received', e.target.value, false)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 6)}
                  />
                </td>

                <td>
                  <input
                    type="number"
                    step="0.001"
                    min="0"
                    data-r={idx}
                    data-c={7}
                    className="cell-input"
                    value={rec.dal_received === 0 ? '' : rec.dal_received}
                    placeholder="0"
                    onChange={(e) => handleCellChange(idx, 'dal_received', e.target.value, false)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 7)}
                  />
                </td>

                <td>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    data-r={idx}
                    data-c={8}
                    className="cell-input"
                    value={rec.oil_received === 0 ? '' : rec.oil_received}
                    placeholder="0"
                    onChange={(e) => handleCellChange(idx, 'oil_received', e.target.value, false)}
                    onKeyDown={(e) => handleKeyDown(e, idx, 8)}
                  />
                </td>

                <td>
                  <input
                    type="number"
                    step="0.001"
                    min="0"
                    data-r={idx}
                    data-c={9}
                    className="cell-input"
                    value={rec.salt_received === 0 ? '' : rec.salt_received}
                    placeholder="0"
                    onChange={(e) => handleCellChange(idx, 'salt_received', e.target.value, false)}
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
