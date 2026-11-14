import React from 'react';
import { formatQty } from '../../utils/formatters';
import { Package, AlertTriangle } from 'lucide-react';

export const Form1SummaryCard = ({ form1Summary, openingStock = {}, dailyRecords = [] }) => {
  if (!form1Summary) return null;

  const commodities = [
    { key: 'rice', label: 'Rice (চাল)', unit: 'kg' },
    { key: 'dal', label: 'Dal (ডাল)', unit: 'kg' },
    { key: 'oil', label: 'Mustard Oil (তেল)', unit: 'ml' },
    { key: 'salt', label: 'Salt (লবণ)', unit: 'kg' },
  ];

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <Package size={18} style={{ color: 'var(--color-primary)' }} />
          <h3 className="card-title" style={{ fontSize: '1rem', marginBottom: 0 }}>
            Form 1: Stock Register Summary
          </h3>
        </div>
        <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
          Calculated via backend API
        </span>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table className="summary-table">
          <thead>
            <tr>
              <th>Commodity</th>
              <th>Opening</th>
              <th>Received</th>
              <th>Total Available</th>
              <th>Consumed / Used</th>
              <th>Remaining Balance</th>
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
                      <span className="summary-value-danger" title="Remaining stock cannot be negative. Check opening balance or received quantity.">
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
