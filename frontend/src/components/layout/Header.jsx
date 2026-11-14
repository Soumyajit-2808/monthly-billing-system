import React from 'react';
import { useAuth } from '../../context/AuthContext';
import { FileSpreadsheet, History, Building2, LogIn, LogOut, User } from 'lucide-react';

export const Header = ({ currentView, onViewChange, onOpenAuthModal }) => {
  const { isAuthenticated, isGuest, user, profile, logout } = useAuth();

  return (
    <header className="app-header">
      <div className="header-container">
        <div className="brand-section">
          <div className="brand-icon">
            <span>MB</span>
          </div>
          <div>
            <h1 className="brand-title">Monthly Billing System</h1>
            <p className="brand-subtitle">ICDS Anganwadi Centre Management</p>
          </div>
        </div>

        <nav className="nav-tabs" aria-label="Main Navigation">
          <button
            type="button"
            className={`nav-tab-btn ${currentView === 'billing' ? 'active' : ''}`}
            onClick={() => onViewChange('billing')}
          >
            <FileSpreadsheet size={16} />
            <span>Data Entry</span>
          </button>

          <button
            type="button"
            className={`nav-tab-btn ${currentView === 'history' ? 'active' : ''}`}
            onClick={() => onViewChange('history')}
          >
            <History size={16} />
            <span>Monthly History</span>
          </button>

          <button
            type="button"
            className={`nav-tab-btn ${currentView === 'profile' ? 'active' : ''}`}
            onClick={() => onViewChange('profile')}
          >
            <Building2 size={16} />
            <span>Centre Profile</span>
          </button>
        </nav>

        <div className="header-actions">
          {isGuest ? (
            <>
              <span className="badge badge-guest" title="Calculations are live. Create an account to save data permanently.">
                Guest Mode
              </span>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={onOpenAuthModal}
              >
                <LogIn size={15} />
                <span>Log In / Register</span>
              </button>
            </>
          ) : (
            <>
              <span className="badge badge-auth" title="Authenticated session">
                <User size={12} />
                <span>
                  {profile?.centre_no ? `Centre ${profile.centre_no}` : (user?.name || 'Worker')}
                </span>
              </span>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={logout}
                title="Log out of current session"
              >
                <LogOut size={15} />
                <span>Log Out</span>
              </button>
            </>
          )}
        </div>
      </div>
    </header>
  );
};
