import React, { useState } from 'react';
import { Zap, Check, X } from 'lucide-react';

export const QuickFillBar = ({ isOpen, onClose, onApplyQuickFill, onClearHeadcounts }) => {
  const [counts, setCounts] = useState({
    pregnant_mothers: 2,
    lactating_mothers: 2,
    boys_6m_3y: 7,
    girls_6m_3y: 4,
    boys_3y_6y: 2,
    girls_3y_6y: 3,
  });

  if (!isOpen) return null;

  const handleApply = () => {
    onApplyQuickFill(counts);
    onClose();
  };

  return (
    <div className="quick-fill-box">
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
        <Zap size={18} style={{ color: 'var(--color-primary)' }} />
        <strong style={{ fontSize: '0.875rem' }}>Quick-Fill Typical Daily Headcounts (Working Days Only):</strong>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
          <label style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Preg:</label>
          <input
            type="number"
            min="0"
            style={{ width: '45px', padding: '0.2rem', textAlign: 'center', borderRadius: '4px', border: '1px solid #cbd5e1' }}
            value={counts.pregnant_mothers}
            onChange={(e) => setCounts({ ...counts, pregnant_mothers: Math.max(0, parseInt(e.target.value) || 0) })}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
          <label style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Lact:</label>
          <input
            type="number"
            min="0"
            style={{ width: '45px', padding: '0.2rem', textAlign: 'center', borderRadius: '4px', border: '1px solid #cbd5e1' }}
            value={counts.lactating_mothers}
            onChange={(e) => setCounts({ ...counts, lactating_mothers: Math.max(0, parseInt(e.target.value) || 0) })}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
          <label style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>B 6m-3y:</label>
          <input
            type="number"
            min="0"
            style={{ width: '45px', padding: '0.2rem', textAlign: 'center', borderRadius: '4px', border: '1px solid #cbd5e1' }}
            value={counts.boys_6m_3y}
            onChange={(e) => setCounts({ ...counts, boys_6m_3y: Math.max(0, parseInt(e.target.value) || 0) })}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
          <label style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>G 6m-3y:</label>
          <input
            type="number"
            min="0"
            style={{ width: '45px', padding: '0.2rem', textAlign: 'center', borderRadius: '4px', border: '1px solid #cbd5e1' }}
            value={counts.girls_6m_3y}
            onChange={(e) => setCounts({ ...counts, girls_6m_3y: Math.max(0, parseInt(e.target.value) || 0) })}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
          <label style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>B 3y-6y:</label>
          <input
            type="number"
            min="0"
            style={{ width: '45px', padding: '0.2rem', textAlign: 'center', borderRadius: '4px', border: '1px solid #cbd5e1' }}
            value={counts.boys_3y_6y}
            onChange={(e) => setCounts({ ...counts, boys_3y_6y: Math.max(0, parseInt(e.target.value) || 0) })}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
          <label style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>G 3y-6y:</label>
          <input
            type="number"
            min="0"
            style={{ width: '45px', padding: '0.2rem', textAlign: 'center', borderRadius: '4px', border: '1px solid #cbd5e1' }}
            value={counts.girls_3y_6y}
            onChange={(e) => setCounts({ ...counts, girls_3y_6y: Math.max(0, parseInt(e.target.value) || 0) })}
          />
        </div>

        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={handleApply}
          title="Fill all working days with these numbers"
        >
          <Check size={14} />
          <span>Apply</span>
        </button>

        <button
          type="button"
          className="btn btn-outline btn-sm"
          onClick={onClearHeadcounts}
          title="Reset all headcounts to 0"
        >
          Clear
        </button>

        <button
          type="button"
          onClick={onClose}
          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-text-muted)', padding: '0.25rem' }}
          aria-label="Close quick fill"
        >
          <X size={16} />
        </button>
      </div>
    </div>
  );
};
