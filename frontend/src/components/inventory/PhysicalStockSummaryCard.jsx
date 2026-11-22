import React from 'react';
import { useLocale } from '../../context/LocaleContext';
import { AlertTriangle, Calculator, HelpCircle, Info } from 'lucide-react';

const COMMODITIES = [
  { key: 'rice', labelKey: 'stock_rice', unitKey: 'unit_kg', maxDecimals: 3 },
  { key: 'dal', labelKey: 'stock_dal', unitKey: 'unit_kg', maxDecimals: 3 },
  { key: 'oil', labelKey: 'stock_oil', unitKey: 'unit_ml', maxDecimals: 0 },
  { key: 'salt', labelKey: 'stock_salt', unitKey: 'unit_kg', maxDecimals: 3 },
];

/**
 * Physical Stock Summary Card (View A)
 * Working estimate of physical warehouse stock movements for the active month:
 * Closing = Opening + Official Receipts - Actual Daily Issues + Borrowed Inflows - Borrowed Repayments + Physical Adjustments
 *
 * Safeguards:
 * - Never labels frontend arithmetic as "Balanced" or verified; uses "Unverified Working Estimate".
 * - Fails closed when opening stock, receipts, daily issues, or events are missing or unverified (closing = null, renders '—').
 * - Never converts unknown opening stock or unverified records to zero.
 * - Prominently identifies negative physical balances with anomaly badges.
 * - Does not include eggs.
 */
export const PhysicalStockSummaryCard = ({
  openingStock = null,
  officialReceipts = null,
  dailyIssues = null,
  borrowedInflows = null,
  borrowedRepayments = null,
  physicalAdjustments = null,
  isLoading = false,
  isUnknownState = false,
}) => {
  const { t, digitPreference, formatQty } = useLocale();

  const rows = COMMODITIES.map((c) => {
    const rawOpening = openingStock ? openingStock[c.key] : null;
    const isOpeningValid = rawOpening !== null && rawOpening !== undefined && !Number.isNaN(Number(rawOpening));
    const openingVal = isOpeningValid ? Number(rawOpening) : null;

    const rawReceipts = officialReceipts ? officialReceipts[c.key] : null;
    const isReceiptsValid = rawReceipts !== null && rawReceipts !== undefined && !Number.isNaN(Number(rawReceipts));
    const receiptsVal = isReceiptsValid ? Number(rawReceipts) : null;

    const rawIssues = dailyIssues ? dailyIssues[c.key] : null;
    const isIssuesValid = rawIssues !== null && rawIssues !== undefined && !Number.isNaN(Number(rawIssues));
    const issuesVal = isIssuesValid ? Number(rawIssues) : null;

    const rawInflows = borrowedInflows ? borrowedInflows[c.key] : null;
    const isInflowsValid = rawInflows !== null && rawInflows !== undefined && !Number.isNaN(Number(rawInflows));
    const inflowsVal = isInflowsValid ? Number(rawInflows) : null;

    const rawRepayments = borrowedRepayments ? borrowedRepayments[c.key] : null;
    const isRepaymentsValid = rawRepayments !== null && rawRepayments !== undefined && !Number.isNaN(Number(rawRepayments));
    const repaymentsVal = isRepaymentsValid ? Number(rawRepayments) : null;

    const rawAdjustments = physicalAdjustments ? physicalAdjustments[c.key] : null;
    const isAdjustmentsValid = rawAdjustments !== null && rawAdjustments !== undefined && !Number.isNaN(Number(rawAdjustments));
    const adjustmentsVal = isAdjustmentsValid ? Number(rawAdjustments) : null;

    let closingVal = null;
    let isNegative = false;
    const isUnknown =
      isUnknownState ||
      !isOpeningValid ||
      !isReceiptsValid ||
      !isIssuesValid ||
      !isInflowsValid ||
      !isRepaymentsValid ||
      !isAdjustmentsValid;

    if (
      !isUnknown &&
      openingVal !== null &&
      receiptsVal !== null &&
      issuesVal !== null &&
      inflowsVal !== null &&
      repaymentsVal !== null &&
      adjustmentsVal !== null
    ) {
      closingVal = openingVal + receiptsVal - issuesVal + inflowsVal - repaymentsVal + adjustmentsVal;
      // Round to prevent floating point noise
      closingVal = c.key === 'oil' ? Math.round(closingVal) : Math.round(closingVal * 1000) / 1000;
      isNegative = closingVal < 0;
    }

    return {
      ...c,
      opening: openingVal,
      receipts: receiptsVal,
      issues: issuesVal,
      inflows: inflowsVal,
      repayments: repaymentsVal,
      adjustments: adjustmentsVal,
      closing: closingVal,
      isNegative,
      isUnknown,
    };
  });

  const hasNegativeAnomaly = rows.some((r) => r.isNegative);
  const hasUnknownState = isUnknownState || rows.some((r) => r.isUnknown);

  return (
    <div className="card physical-stock-summary-card">
      <div className="card-header" style={{ marginBottom: '0.75rem' }}>
        <h3 className="card-title">{t('inventory_summary_title')}</h3>
        <p className="card-subtitle">{t('inventory_summary_subtitle')}</p>
      </div>

      {/* Explanatory disclaimer banner: Unverified Working Estimate */}
      <div
        className="alert-banner"
        style={{
          marginBottom: '1rem',
          display: 'flex',
          alignItems: 'center',
          gap: '0.5rem',
          backgroundColor: '#f8fafc',
          border: '1px solid #cbd5e1',
          color: '#334155',
        }}
      >
        <Info size={18} style={{ flexShrink: 0, color: '#64748b' }} />
        <div style={{ fontSize: '0.8125rem', lineHeight: '1.4' }}>
          {t('inv_unverified_estimate_notice')}
        </div>
      </div>

      {hasNegativeAnomaly && (
        <div
          className="alert-banner alert-danger"
          style={{ marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}
        >
          <AlertTriangle size={18} style={{ flexShrink: 0 }} />
          <div>
            <strong>{t('inv_state_negative')}:</strong>{' '}
            {rows
              .filter((r) => r.isNegative)
              .map((r) => `${t(r.labelKey)}: ${formatQty(r.closing, r.maxDecimals, digitPreference)} ${t(r.unitKey)}`)
              .join('; ')}
          </div>
        </div>
      )}

      {hasUnknownState && (
        <div
          className="alert-banner alert-warning"
          style={{ marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}
        >
          <HelpCircle size={18} style={{ flexShrink: 0 }} />
          <div>
            <strong>{t('inv_state_unknown')}:</strong> {t('inv_missing_inputs_desc')}
          </div>
        </div>
      )}

      <div className="table-responsive" style={{ overflowX: 'auto' }}>
        <table className="daily-table" style={{ width: '100%', textAlign: 'right' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>{t('inv_col_commodity')}</th>
              <th>{t('inv_col_opening')}</th>
              <th>{t('inv_col_receipts')}</th>
              <th>{t('inv_col_issues')}</th>
              <th>{t('inv_col_borrowed_in')}</th>
              <th>{t('inv_col_repayments')}</th>
              <th>{t('inv_col_adjustments')}</th>
              <th>{t('inv_col_closing')}</th>
              <th style={{ textAlign: 'center' }}>{t('inv_col_status')}</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={9} style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--color-text-muted)' }}>
                  {t('loading')}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={row.key} style={row.isNegative ? { backgroundColor: 'var(--color-danger-bg)' } : {}}>
                  <td style={{ textAlign: 'left', fontWeight: 600 }}>
                    {t(row.labelKey)} <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>({t(row.unitKey)})</span>
                  </td>
                  <td>
                    {row.opening === null
                      ? '—'
                      : formatQty(row.opening, row.maxDecimals, digitPreference)}
                  </td>
                  <td>
                    {row.receipts === null
                      ? '—'
                      : formatQty(row.receipts, row.maxDecimals, digitPreference)}
                  </td>
                  <td>
                    {row.issues === null
                      ? '—'
                      : formatQty(row.issues, row.maxDecimals, digitPreference)}
                  </td>
                  <td style={{ color: row.inflows !== null && row.inflows > 0 ? 'var(--color-primary)' : 'inherit' }}>
                    {row.inflows === null
                      ? '—'
                      : row.inflows > 0
                      ? `+${formatQty(row.inflows, row.maxDecimals, digitPreference)}`
                      : formatQty(0, row.maxDecimals, digitPreference)}
                  </td>
                  <td style={{ color: row.repayments !== null && row.repayments > 0 ? 'var(--color-warning)' : 'inherit' }}>
                    {row.repayments === null
                      ? '—'
                      : row.repayments > 0
                      ? `-${formatQty(row.repayments, row.maxDecimals, digitPreference)}`
                      : formatQty(0, row.maxDecimals, digitPreference)}
                  </td>
                  <td
                    style={{
                      color:
                        row.adjustments !== null && row.adjustments > 0
                          ? 'var(--color-success)'
                          : row.adjustments !== null && row.adjustments < 0
                          ? 'var(--color-danger)'
                          : 'inherit',
                      fontWeight: row.adjustments !== null && row.adjustments !== 0 ? 600 : 'normal',
                    }}
                  >
                    {row.adjustments === null
                      ? '—'
                      : row.adjustments > 0
                      ? `+${formatQty(row.adjustments, row.maxDecimals, digitPreference)}`
                      : row.adjustments < 0
                      ? `${formatQty(row.adjustments, row.maxDecimals, digitPreference)}`
                      : formatQty(0, row.maxDecimals, digitPreference)}
                  </td>
                  <td
                    style={{
                      fontWeight: 700,
                      color: row.isNegative ? 'var(--color-danger)' : 'var(--color-text-main)',
                      fontSize: '0.9375rem',
                    }}
                  >
                    {row.closing === null
                      ? '—'
                      : `${formatQty(row.closing, row.maxDecimals, digitPreference)} ${t(row.unitKey)}`}
                  </td>
                  <td style={{ textAlign: 'center' }}>
                    {row.isUnknown ? (
                      <span
                        className="badge"
                        title={t('inv_state_unknown')}
                        style={{ backgroundColor: '#fffbeb', color: '#92400e', border: '1px solid #fde68a' }}
                      >
                        <HelpCircle size={12} style={{ marginRight: '3px' }} />
                        {t('inv_state_unknown')}
                      </span>
                    ) : row.isNegative ? (
                      <span className="badge badge-locked" title={t('inv_state_negative')}>
                        <AlertTriangle size={12} style={{ marginRight: '3px' }} />
                        {t('inv_state_negative')}
                      </span>
                    ) : (
                      <span
                        className="badge badge-draft"
                        title={t('inv_state_unverified_estimate')}
                        style={{ backgroundColor: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1' }}
                      >
                        <Calculator size={12} style={{ marginRight: '3px' }} />
                        {t('inv_state_unverified_estimate')}
                      </span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div
        className="form-hint"
        style={{
          marginTop: '0.75rem',
          fontSize: '0.75rem',
          color: 'var(--color-text-muted)',
          display: 'flex',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '0.5rem',
        }}
      >
        <span>{t('inv_formula_note')}</span>
        <span>{t('sunday_working_note')}</span>
      </div>
    </div>
  );
};
