import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { useLocale } from '../../context/LocaleContext';

export const StockWarningBanner = ({ stockWarnings = [], hasStockWarnings = false }) => {
  const { t, formatQty } = useLocale();

  if (!hasStockWarnings || stockWarnings.length === 0) return null;

  return (
    <div className="alert-banner alert-danger" style={{ marginBottom: '1.25rem' }}>
      <AlertTriangle size={20} style={{ color: '#dc2626', flexShrink: 0, marginTop: '2px' }} />
      <div>
        <strong style={{ fontSize: '0.9375rem', display: 'block', marginBottom: '0.25rem' }}>
          {t('stock_warning_title')}
        </strong>
        <p style={{ fontSize: '0.875rem', marginBottom: '0.5rem' }}>
          {t('stock_warning_desc')}
        </p>
        <ul style={{ paddingLeft: '1.25rem', fontSize: '0.8125rem' }}>
          {stockWarnings.map((w, idx) => {
            const commodityKey = `stock_${w.commodity.toLowerCase()}`;
            const commodityLabel = t(commodityKey) || w.commodity.toUpperCase();
            const unit = w.commodity.toLowerCase() === 'oil' ? t('unit_ml') : t('unit_kg');

            return (
              <li key={idx} style={{ marginBottom: '0.2rem' }}>
                <strong>{commodityLabel}</strong>: {t('form1_closing')}{' '}
                <span style={{ fontWeight: 700, color: '#dc2626' }}>
                  {formatQty(w.remaining)} {unit}
                </span>{' '}
                ({t('form1_opening')}: {formatQty(w.opening)}, {t('form1_received')}: {formatQty(w.received)}, {t('form1_consumed')}: {formatQty(w.used)})
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
};
