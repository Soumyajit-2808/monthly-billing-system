import React from 'react';
import { useLocale } from '../../context/LocaleContext';
import { IndianRupee, Tag } from 'lucide-react';

export const Form2SummaryCard = ({ form2Summary, rateStatus = 'CURRENT' }) => {
  const { t, formatCurrency } = useLocale();

  if (!form2Summary) return null;

  // Form 2 claims strictly: Vegetables, Potato, Egg, Chatu. (Dal belongs to Form 1 only!)
  const items = [
    { label: t('form2_vegetables'), value: form2Summary.vegetables },
    { label: t('form2_potato'), value: form2Summary.potato },
    { label: t('form2_egg'), value: form2Summary.egg },
    { label: t('form2_chatu'), value: form2Summary.chatu },
  ];

  const grandTotal = form2Summary.total ?? 0;

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <IndianRupee size={18} style={{ color: 'var(--color-primary)' }} />
          <h3 className="card-title" style={{ fontSize: '1rem', marginBottom: 0 }}>
            {t('form2_title')}
          </h3>
        </div>
        <span className="badge badge-guest" style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
          <Tag size={11} />
          <span>{rateStatus === 'PREVIOUS' ? t('config_rate_previous') : t('config_rate_active_badge')}</span>
        </span>
      </div>

      <table className="summary-table">
        <thead>
          <tr>
            <th>{t('form2_subtitle')}</th>
            <th style={{ textAlign: 'right' }}>{t('form2_grand_total_claim')}</th>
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
            {t('form2_grand_total_claim')}
          </span>
          <div style={{ fontSize: '0.75rem', opacity: 0.8 }}>
            ({t('form2_vegetables')} + {t('form2_potato')} + {t('form2_egg')} + {t('form2_chatu')})
          </div>
        </div>
        <div style={{ fontSize: '1.5rem', fontWeight: 800 }}>
          {formatCurrency(grandTotal)}
        </div>
      </div>
    </div>
  );
};
