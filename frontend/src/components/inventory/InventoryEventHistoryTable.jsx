import React from 'react';
import { useLocale } from '../../context/LocaleContext';
import { RotateCcw, ArrowDownRight, ArrowUpRight, Scale, Undo2 } from 'lucide-react';

/**
 * Inventory Event History Table (View C)
 * Displays the immutable, chronological event log for the active month.
 * Preserves deterministic backend ordering and displays signed quantities.
 */
export const InventoryEventHistoryTable = ({
  events = [],
  onOpenReversal,
  isLoading = false,
  isReadOnly = false,
}) => {
  const { t, digitPreference, formatQty } = useLocale();

  const getEventTypeBadge = (type) => {
    switch (type) {
      case 'BORROWED_INFLOW':
        return (
          <span
            className="badge"
            style={{ backgroundColor: '#eff6ff', color: '#1e40af', border: '1px solid #bfdbfe' }}
          >
            <ArrowDownRight size={12} style={{ marginRight: '3px' }} />
            {t('ev_type_BORROWED_INFLOW')}
          </span>
        );
      case 'BORROWED_REPAYMENT':
        return (
          <span
            className="badge"
            style={{ backgroundColor: '#ecfdf5', color: '#065f46', border: '1px solid #a7f3d0' }}
          >
            <ArrowUpRight size={12} style={{ marginRight: '3px' }} />
            {t('ev_type_BORROWED_REPAYMENT')}
          </span>
        );
      case 'REPAYMENT_REVERSAL':
        return (
          <span
            className="badge"
            style={{ backgroundColor: '#fef2f2', color: '#991b1b', border: '1px solid #fecaca' }}
          >
            <RotateCcw size={12} style={{ marginRight: '3px' }} />
            {t('ev_type_REPAYMENT_REVERSAL')}
          </span>
        );
      case 'PHYSICAL_ADJUSTMENT':
        return (
          <span
            className="badge"
            style={{ backgroundColor: '#f3e8ff', color: '#6b21a8', border: '1px solid #d8b4fe' }}
          >
            <Scale size={12} style={{ marginRight: '3px' }} />
            {t('ev_type_PHYSICAL_ADJUSTMENT')}
          </span>
        );
      default:
        return <span className="badge badge-draft">{type}</span>;
    }
  };

  return (
    <div className="card inventory-event-history-card">
      <div className="card-header" style={{ marginBottom: '1rem' }}>
        <h3 className="card-title">{t('inventory_events_title')}</h3>
        <p className="card-subtitle">{t('inventory_events_subtitle')}</p>
      </div>

      <div className="table-responsive" style={{ overflowX: 'auto' }}>
        <table className="daily-table" style={{ width: '100%', textAlign: 'left' }}>
          <thead>
            <tr>
              <th style={{ width: '45px' }}>#</th>
              <th>{t('inv_ev_th_date')}</th>
              <th>{t('inv_ev_th_type')}</th>
              <th>{t('inv_ev_th_commodity')}</th>
              <th style={{ textAlign: 'right' }}>{t('inv_ev_th_quantity')}</th>
              <th>{t('inv_ev_th_party')}</th>
              <th>{t('inv_ev_th_incident')}</th>
              <th>{t('inv_ev_th_notes')}</th>
              <th style={{ textAlign: 'center' }}>{t('inv_ev_th_actions')}</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={9} style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--color-text-muted)' }}>
                  {t('loading')}
                </td>
              </tr>
            ) : events.length === 0 ? (
              <tr>
                <td colSpan={9} style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--color-text-muted)' }}>
                  {t('inv_no_events')}
                </td>
              </tr>
            ) : (
              events.map((ev) => {
                const maxDecimals = ev.unit === 'ml' ? 0 : 3;
                const isRepayment = ev.event_type === 'BORROWED_REPAYMENT';
                const isReversal = ev.event_type === 'REPAYMENT_REVERSAL';
                const isAdjustment = ev.event_type === 'PHYSICAL_ADJUSTMENT';

                // Signed quantity formatting
                let signedDisplay = '';
                let qtyColor = 'inherit';

                if (ev.event_type === 'BORROWED_INFLOW') {
                  signedDisplay = `+${formatQty(ev.quantity, maxDecimals, digitPreference)} ${ev.unit}`;
                  qtyColor = 'var(--color-primary)';
                } else if (isRepayment) {
                  signedDisplay = `-${formatQty(ev.quantity, maxDecimals, digitPreference)} ${ev.unit}`;
                  qtyColor = '#059669';
                } else if (isReversal) {
                  signedDisplay = `+${formatQty(ev.quantity, maxDecimals, digitPreference)} ${ev.unit}`;
                  qtyColor = '#d97706';
                } else if (isAdjustment) {
                  const num = Number(ev.quantity);
                  signedDisplay = `${num > 0 ? '+' : ''}${formatQty(num, maxDecimals, digitPreference)} ${ev.unit}`;
                  qtyColor = num > 0 ? 'var(--color-success)' : 'var(--color-danger)';
                } else {
                  signedDisplay = `${formatQty(ev.quantity, maxDecimals, digitPreference)} ${ev.unit}`;
                }

                return (
                  <tr key={ev.id}>
                    <td style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{ev.id}</td>
                    <td style={{ whiteSpace: 'nowrap', fontWeight: 500 }}>{ev.event_date}</td>
                    <td>{getEventTypeBadge(ev.event_type)}</td>
                    <td style={{ fontWeight: 600 }}>
                      {t(`stock_${ev.commodity}`) || ev.commodity}
                    </td>
                    <td style={{ textAlign: 'right', fontWeight: 700, color: qtyColor }}>
                      {signedDisplay}
                    </td>
                    <td>{ev.lender_or_recipient || '—'}</td>
                    <td>
                      {ev.incident_type ? (
                        <div>
                          <span
                            style={{
                              fontSize: '0.75rem',
                              fontWeight: 600,
                              color: '#6b21a8',
                              display: 'block',
                            }}
                          >
                            {t(`incident_${ev.incident_type}`) || ev.incident_type}
                          </span>
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', maxWidth: '200px' }}>
                      {ev.notes || '—'}
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      {isRepayment ? (
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          onClick={() => onOpenReversal && onOpenReversal(ev)}
                          title={t('inv_btn_reverse')}
                          style={{
                            padding: '0.2rem 0.5rem',
                            fontSize: '0.72rem',
                            color: '#b91c1c',
                            borderColor: '#fca5a5',
                          }}
                        >
                          <Undo2 size={12} style={{ marginRight: '2px' }} />
                          {t('inv_btn_reverse')}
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
