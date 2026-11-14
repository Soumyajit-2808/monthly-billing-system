import React from 'react';
import { formatCurrency } from '../../utils/formatters';
import { IndianRupee, Tag } from 'lucide-react';

export const Form2SummaryCard = ({ form2Summary, rateStatus = 'CURRENT' }) => {
  if (!form2Summary) return null;

  // Form 2 claims strictly: Vegetables, Potato, Egg, Chatu. (Dal belongs to Form 1 only!)
  const items = [
    { label: 'Vegetables (শাকসবজি)', value: form2Summary.vegetables },
    { label: 'Potato (আলু)', value: form2Summary.potato },
    { label: 'Egg (ডিম)', value: form2Summary.egg },
    { label: 'Chatu (ছাতু)', value: form2Summary.chatu },
  ];

  const grandTotal = form2Summary.total ?? 0;

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <IndianRupee size={18} style={{ color: 'var(--color-primary)' }} />
          <h3 className="card-title" style={{ fontSize: '1rem', marginBottom: 0 }}>
            Form 2: Monetary Claim Summary
          </h3>
        </div>
        <span className="badge badge-guest" style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
          <Tag size={11} />
          <span>{rateStatus} RATES</span>
        </span>
      </div>

      <table className="summary-table">
        <thead>
          <tr>
            <th>Expense Category</th>
            <th style={{ textAlign: 'right' }}>Claim Amount</th>
          </tr>
        </thead>
        <tbody>
          {items.map(({ label, value }) => (
            <tr key={label}>
              <td style={{ fontWeight: 600 }}>{label}</td>
              <td style={{ textAlign: 'right', fontWeight: 600, color: 'var(--color-text-main)' }}>
                {formatCurrency(value)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="form2-total-box">
        <div>
          <span style={{ fontSize: '0.8125rem', opacity: 0.9, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            Total Monetary Claim (মোট বিল)
          </span>
          <div style={{ fontSize: '0.75rem', opacity: 0.8 }}>
            (Veg + Potato + Egg + Chatu)
          </div>
        </div>
        <div style={{ fontSize: '1.5rem', fontWeight: 800 }}>
          {formatCurrency(grandTotal)}
        </div>
      </div>
    </div>
  );
};
