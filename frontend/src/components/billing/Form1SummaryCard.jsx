import React from 'react';
import { useLocale } from '../../context/LocaleContext';
import { Package, AlertTriangle } from 'lucide-react';

export const Form1SummaryCard = ({ form1Summary, openingStock = {}, dailyRecords = [] }) => {
  const { t, formatQty } = useLocale();

  if (!form1Summary) return null;

  const commodities = [
    { key: 'rice', label: t('stock_rice'), unit: t('unit_kg') },
    { key: 'dal', label: t('stock_dal'), unit: t('unit_kg') },
    { key: 'oil', label: t('stock_oil'), unit: t('unit_ml') },
    { key: 'salt', label: t('stock_salt'), unit: t('unit_kg') },
  ];

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <Package size={18} style={{ color: 'var(--color-primary)' }} />
          <h3 className="card-title" style={{ fontSize: '1rem', marginBottom: 0 }}>
            {t('form1_title')}
          </h3>
        </div>
        <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
          {t('form1_subtitle')}
        </span>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table className="summary-table">
          <thead>
            <tr>
              <th>{t('stock_panel_title')}</th>
              <th>{t('form1_opening')}</th>
              <th>{t('form1_received')}</th>
              <th>{t('form1_total_stock')}</th>
              <th>{t('form1_consumed')}</th>
              <th>{t('form1_closing')}</th>
            </tr>
          </thead>
          <tbody>
            {commodities.map(({ key, label, unit }) => {
              const opening = Number(openingStock[key] || 0);
              const received = Array.isArray(dailyRecords)
                ? dailyRecords.reduce((sum, r) => sum + Number(r[`${key}_received`] || 0), 0)
                : 0;
              const totalAvailable = opening + received;
              const used = form1Summary[key]?.used ?? 0;
              const remaining = form1Summary[key]?.remaining ?? (totalAvailable - used);
              const isNegative = remaining < 0;

              return (
                <tr key={key}>
                  <td style={{ fontWeight: 600 }}>{label}</td>
                  <td>{formatQty(opening)} {unit}</td>
                  <td>{formatQty(received)} {unit}</td>
                  <td>{formatQty(totalAvailable)} {unit}</td>
                  <td style={{ fontWeight: 600, color: '#1e3a8a' }}>{formatQty(used)} {unit}</td>
                  <td>
                    {isNegative ? (
                      <span className="summary-value-danger" title={t('stock_warning_title')}>
                        <AlertTriangle size={12} style={{ display: 'inline', marginRight: '3px' }} />
                        {formatQty(remaining)} {unit}
                      </span>
                    ) : (
                      <span className="summary-value" style={{ color: '#059669' }}>
                        {formatQty(remaining)} {unit}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
