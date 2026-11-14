import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { formatQty } from '../../utils/formatters';

export const StockWarningBanner = ({ stockWarnings = [], hasStockWarnings = false }) => {
  if (!hasStockWarnings || stockWarnings.length === 0) return null;

  return (
    <div className="alert-banner alert-danger" style={{ marginBottom: '1.25rem' }}>
      <AlertTriangle size={20} style={{ color: '#dc2626', flexShrink: 0, marginTop: '2px' }} />
      <div>
        <strong style={{ fontSize: '0.9375rem', display: 'block', marginBottom: '0.25rem' }}>
          Negative Stock Balance Detected:
        </strong>
        <p style={{ fontSize: '0.875rem', marginBottom: '0.5rem' }}>
          Total consumption exceeds available stock (opening stock + received quantities). Please review your opening stock balance or entered receipts:
        </p>
        <ul style={{ paddingLeft: '1.25rem', fontSize: '0.8125rem' }}>
          {stockWarnings.map((w, idx) => (
            <li key={idx} style={{ marginBottom: '0.2rem' }}>
              <strong>{w.commodity.toUpperCase()}</strong>: Remaining balance is{' '}
              <span style={{ fontWeight: 700, color: '#dc2626' }}>
                {formatQty(w.remaining)} {w.commodity === 'oil' ? 'ml' : 'kg'}
              </span>{' '}
              (Opening: {formatQty(w.opening)}, Received: {formatQty(w.received)}, Used: {formatQty(w.used)})
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};
