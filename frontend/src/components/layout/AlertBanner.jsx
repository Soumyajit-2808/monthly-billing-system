import React from 'react';
import { Info, AlertTriangle, AlertCircle, X } from 'lucide-react';

export const AlertBanner = ({ type = 'info', message, onDismiss, children }) => {
  if (!message && !children) return null;

  const iconMap = {
    info: <Info size={18} className="alert-icon" />,
    warning: <AlertTriangle size={18} className="alert-icon" />,
    danger: <AlertCircle size={18} className="alert-icon" />,
  };

  return (
    <div className={`alert-banner alert-${type}`} role="alert">
      {iconMap[type] || iconMap.info}
      <div style={{ flex: 1 }}>
        {message && <span>{message}</span>}
        {children}
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit' }}
          aria-label="Dismiss banner"
        >
          <X size={16} />
        </button>
      )}
    </div>
  );
};
