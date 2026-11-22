import React from 'react';
import { useLocale } from '../../context/LocaleContext';
import { AlertCircle, AlertTriangle, CheckCircle2, CornerDownRight } from 'lucide-react';

/**
 * Borrowed Liability Table (View B)
 * Displays authoritative borrowing liabilities, ledger-derived repayments,
 * outstanding balances, derived accounting statuses, and reconciliation discrepancy badges.
 */
export const BorrowedLiabilityTable = ({
  liabilities = [],
  activeFilter = 'active',
  onFilterChange,
  onOpenRepay,
  isLoading = false,
  isReadOnly = false,
}) => {
  const { t, digitPreference, formatQty } = useLocale();

  const getStatusBadge = (status) => {
    switch (status) {
      case 'OUTSTANDING':
        return (
          <span className="badge badge-submitted" style={{ backgroundColor: '#eff6ff', color: '#1d4ed8' }}>
            {t('status_OUTSTANDING')}
          </span>
        );
      case 'PARTIAL':
        return (
          <span className="badge" style={{ backgroundColor: '#fef3c7', color: '#b45309', border: '1px solid #fde68a' }}>
            {t('status_PARTIAL')}
          </span>
        );
      case 'SETTLED':
        return (
          <span className="badge badge-auth">
            <CheckCircle2 size={12} style={{ marginRight: '2px' }} />
            {t('status_SETTLED')}
          </span>
        );
      case 'OVER_REPAID':
        return (
          <span className="badge badge-danger" title={t('status_OVER_REPAID')}>
            <AlertTriangle size={12} style={{ marginRight: '2px' }} />
            {t('status_OVER_REPAID')}
          </span>
        );
      case 'EXCESSIVE_REVERSALS':
        return (
          <span className="badge badge-danger" title={t('status_EXCESSIVE_REVERSALS')}>
            <AlertTriangle size={12} style={{ marginRight: '2px' }} />
            {t('status_EXCESSIVE_REVERSALS')}
          </span>
        );
      case 'ORPHANED_NO_LEDGER':
        return (
          <span className="badge" style={{ backgroundColor: '#fee2e2', color: '#991b1b', border: '1px solid #fca5a5' }}>
            <AlertCircle size={12} style={{ marginRight: '2px' }} />
            {t('status_ORPHANED_NO_LEDGER')}
          </span>
        );
      case 'ORPHANED_INFLOW_NO_LIABILITY':
        return (
          <span className="badge" style={{ backgroundColor: '#fed7aa', color: '#9a3412', border: '1px solid #fdba74' }}>
            <AlertCircle size={12} style={{ marginRight: '2px' }} />
            {t('status_ORPHANED_INFLOW_NO_LIABILITY')}
          </span>
        );
      default:
        return <span className="badge badge-draft">{status || '—'}</span>;
    }
  };

  const getReconciliationBadge = (reconStatus, borrowedDelta, repaidDelta, unit) => {
    const hasBorrowedDiscrepancy = borrowedDelta !== null && borrowedDelta !== undefined && Number(borrowedDelta) !== 0;
    const hasRepaidDiscrepancy = repaidDelta !== null && repaidDelta !== undefined && Number(repaidDelta) !== 0;

    if (reconStatus === 'RECONCILED' && !hasBorrowedDiscrepancy && !hasRepaidDiscrepancy) {
      return (
        <span className="badge badge-working" style={{ fontSize: '0.7rem' }}>
          {t('recon_RECONCILED')}
        </span>
      );
    }

    const driftLabels = [];
    if (hasBorrowedDiscrepancy) {
      driftLabels.push(`Borrow Drift: ${formatQty(borrowedDelta, unit === 'ml' ? 0 : 3, digitPreference)} ${unit}`);
    }
    if (hasRepaidDiscrepancy) {
      driftLabels.push(`Repay Drift: ${formatQty(repaidDelta, unit === 'ml' ? 0 : 3, digitPreference)} ${unit}`);
    }

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'flex-start' }}>
        <span
          className="badge"
          style={{
            backgroundColor: '#fff7ed',
            color: '#c2410c',
            border: '1px solid #ffedd5',
            fontSize: '0.68rem',
            whiteSpace: 'nowrap',
          }}
          title={reconStatus}
        >
          <AlertCircle size={11} style={{ marginRight: '2px' }} />
          {t(`recon_${reconStatus}`) || reconStatus}
        </span>
        {driftLabels.map((lbl, idx) => (
          <span
            key={idx}
            style={{
              fontSize: '0.65rem',
              color: '#dc2626',
              fontWeight: 600,
              backgroundColor: '#fef2f2',
              padding: '1px 4px',
              borderRadius: '3px',
              border: '1px solid #fecaca',
            }}
          >
            {lbl}
          </span>
        ))}
      </div>
    );
  };

  return (
    <div className="card borrowed-liability-table-card">
      <div
        className="card-header"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '0.75rem',
          marginBottom: '1rem',
        }}
      >
        <div>
          <h3 className="card-title">{t('inventory_liabilities_title')}</h3>
          <p className="card-subtitle">{t('inventory_liabilities_subtitle')}</p>
        </div>

        {/* Status Filter Segmented Control */}
        <div className="segmented-control" role="group" aria-label={t('inventory_liabilities_title')}>
          <button
            type="button"
            className={`segmented-btn ${activeFilter === 'active' ? 'active' : ''}`}
            onClick={() => onFilterChange('active')}
          >
            {t('inv_filter_active')}
          </button>
          <button
            type="button"
            className={`segmented-btn ${activeFilter === 'settled' ? 'active' : ''}`}
            onClick={() => onFilterChange('settled')}
          >
            {t('inv_filter_settled')}
          </button>
          <button
            type="button"
            className={`segmented-btn ${activeFilter === 'all' ? 'active' : ''}`}
            onClick={() => onFilterChange('all')}
          >
            {t('inv_filter_all')}
          </button>
        </div>
      </div>

      <div className="table-responsive" style={{ overflowX: 'auto' }}>
        <table className="daily-table" style={{ width: '100%', textAlign: 'left' }}>
          <thead>
            <tr>
              <th style={{ width: '50px' }}>{t('inv_th_id')}</th>
              <th>{t('inv_th_commodity')}</th>
              <th>{t('inv_th_borrowing_date')}</th>
              <th>{t('inv_th_lender')}</th>
              <th style={{ textAlign: 'right' }}>{t('inv_th_borrowed_qty')}</th>
              <th style={{ textAlign: 'right' }}>{t('inv_th_repaid_qty')}</th>
              <th style={{ textAlign: 'right' }}>{t('inv_th_balance')}</th>
              <th style={{ textAlign: 'center' }}>{t('inv_th_status')}</th>
              <th style={{ textAlign: 'left' }}>{t('inv_th_reconciliation')}</th>
              <th style={{ textAlign: 'center' }}>{t('inv_th_actions')}</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={10} style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--color-text-muted)' }}>
                  {t('loading')}
                </td>
              </tr>
            ) : liabilities.length === 0 ? (
              <tr>
                <td colSpan={10} style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--color-text-muted)' }}>
                  {t('inv_no_liabilities')}
                </td>
              </tr>
            ) : (
              liabilities.map((item) => {
                const maxDecimals = item.unit === 'ml' ? 0 : 3;
                const canRepay = item.outstanding_balance !== null && item.outstanding_balance > 0;

                return (
                  <tr key={`${item.id}-${item.borrowing_event_id}`}>
                    <td style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                      #{item.id || item.borrowing_event_id}
                    </td>
                    <td style={{ fontWeight: 600 }}>
                      {t(`stock_${item.commodity}`) || item.commodity}{' '}
                      <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>({item.unit})</span>
                    </td>
                    <td>{item.borrowing_date || '—'}</td>
                    <td>{item.lender || '—'}</td>
                    <td style={{ textAlign: 'right', fontWeight: 500 }}>
                      {item.borrowed_quantity !== null
                        ? `${formatQty(item.borrowed_quantity, maxDecimals, digitPreference)} ${item.unit}`
                        : '—'}
                    </td>
                    <td style={{ textAlign: 'right', color: 'var(--color-success)', fontWeight: 500 }}>
                      {item.repaid_quantity !== null
                        ? `${formatQty(item.repaid_quantity, maxDecimals, digitPreference)} ${item.unit}`
                        : '—'}
                    </td>
                    <td
                      style={{
                        textAlign: 'right',
                        fontWeight: 700,
                        fontSize: '0.9375rem',
                        color:
                          item.outstanding_balance === null
                            ? 'var(--color-text-muted)'
                            : item.outstanding_balance > 0
                            ? 'var(--color-primary)'
                            : item.outstanding_balance < 0
                            ? 'var(--color-danger)'
                            : 'var(--color-success)',
                      }}
                    >
                      {item.outstanding_balance !== null
                        ? `${formatQty(item.outstanding_balance, maxDecimals, digitPreference)} ${item.unit}`
                        : '—'}
                    </td>
                    <td style={{ textAlign: 'center' }}>{getStatusBadge(item.status)}</td>
                    <td>
                      {getReconciliationBadge(
                        item.reconciliation_status,
                        item.borrowed_discrepancy,
                        item.repaid_discrepancy,
                        item.unit
                      )}
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      {canRepay ? (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => onOpenRepay && onOpenRepay(item)}
                          title={t('inv_btn_repay')}
                          style={{ padding: '0.2rem 0.6rem', fontSize: '0.75rem' }}
                        >
                          <CornerDownRight size={13} style={{ marginRight: '2px' }} />
                          {t('inv_btn_repay')}
                        </button>
                      ) : (
                        <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>—</span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
