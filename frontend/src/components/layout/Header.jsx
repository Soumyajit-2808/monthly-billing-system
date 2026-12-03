import React, { useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useLocale } from '../../context/LocaleContext';
import { FileSpreadsheet, Boxes, History, Building2, SlidersHorizontal, LogIn, LogOut, User, Globe, Hash, Menu, X } from 'lucide-react';

export const Header = ({ currentView, onViewChange, onOpenAuthModal }) => {
  const { isAuthenticated, isGuest, user, profile, logout } = useAuth();
  const { language, setLanguage, digitPreference, setDigitPreference, t, formatDigits } = useLocale();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  return (
    <header className="app-header">
      <div className="mobile-only">
        <div className="header-mobile-bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0 }}>
            <div className="brand-icon" style={{ width: '32px', height: '32px', fontSize: '0.8rem', flexShrink: 0 }}>
              <span>MB</span>
            </div>
            <span style={{ fontWeight: 700, fontSize: '0.95rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {t('app_title')}
            </span>
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-nav-drawer"
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            style={{ padding: '0.4rem 0.65rem', minWidth: '44px', minHeight: '44px' }}
          >
            {mobileMenuOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>

        {mobileMenuOpen && (
          <div id="mobile-nav-drawer" className="header-mobile-drawer">
            <nav aria-label="Mobile Navigation" style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
              {[
                { id: 'billing', label: t('nav_workspace') },
                { id: 'inventory', label: t('nav_inventory') },
                { id: 'history', label: t('nav_history') },
                { id: 'rates', label: t('nav_rates_weights') },
                { id: 'profile', label: t('nav_profile') },
              ].map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`nav-tab-btn ${currentView === item.id ? 'active' : ''}`}
                  onClick={() => {
                    onViewChange(item.id);
                    setMobileMenuOpen(false);
                  }}
                >
                  <span>{item.label}</span>
                </button>
              ))}
            </nav>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setLanguage(language === 'en' ? 'bn' : 'en')}
              >
                <Globe size={16} />
                <span>{language === 'en' ? 'বাংলা' : 'English'}</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setDigitPreference(digitPreference === 'en' ? 'bn' : 'en')}
              >
                <Hash size={16} />
                <span>{digitPreference === 'en' ? '০-৯' : '0-9'}</span>
              </button>
              {isAuthenticated ? (
                <button type="button" className="btn btn-secondary" onClick={logout}>
                  <LogOut size={16} />
                  <span>{t('nav_logout')}</span>
                </button>
              ) : (
                <button type="button" className="btn btn-primary" onClick={onOpenAuthModal}>
                  <LogIn size={16} />
                  <span>{t('nav_login')}</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="header-container desktop-only">
        {/* Brand */}
        <div className="brand-section">
          <div className="brand-icon">
            <span>MB</span>
          </div>
          <div>
            <h1 className="brand-title">{t('app_title')}</h1>
            <p className="brand-subtitle">{t('app_subtitle')}</p>
          </div>
        </div>

        {/* Main Navigation Tabs */}
        <nav className="nav-tabs" aria-label="Main Navigation">
          <button
            type="button"
            className={`nav-tab-btn ${currentView === 'billing' ? 'active' : ''}`}
            onClick={() => onViewChange('billing')}
          >
            <FileSpreadsheet size={16} />
            <span>{t('nav_workspace')}</span>
          </button>

          <button
            type="button"
            className={`nav-tab-btn ${currentView === 'inventory' ? 'active' : ''}`}
            onClick={() => onViewChange('inventory')}
          >
            <Boxes size={16} />
            <span>{t('nav_inventory')}</span>
          </button>

          <button
            type="button"
            className={`nav-tab-btn ${currentView === 'history' ? 'active' : ''}`}
            onClick={() => onViewChange('history')}
          >
            <History size={16} />
            <span>{t('nav_history')}</span>
          </button>

          <button
            type="button"
            className={`nav-tab-btn ${currentView === 'rates' ? 'active' : ''}`}
            onClick={() => onViewChange('rates')}
          >
            <SlidersHorizontal size={16} />
            <span>{t('nav_rates')}</span>
          </button>
          <button
            type="button"
            className={`nav-tab-btn ${currentView === 'profile' ? 'active' : ''}`}
            onClick={() => onViewChange('profile')}
          >
            <Building2 size={16} />
            <span>{t('nav_profile')}</span>
          </button>
        </nav>

        {/* Selectors & User Actions */}
        <div className="header-actions">
          {/* Dual Independent Selectors: Language & Digits */}
          <div className="locale-switchers">
            {/* Interface Language: বাংলা | English */}
            <div className="segmented-control" role="group" aria-label={t('lang_switcher_label')}>
              <button
                type="button"
                className={`segmented-btn ${language === 'bn' ? 'active' : ''}`}
                onClick={() => setLanguage('bn')}
                title="বাংলা ইন্টারফেস"
              >
                বাংলা
              </button>
              <button
                type="button"
                className={`segmented-btn ${language === 'en' ? 'active' : ''}`}
                onClick={() => setLanguage('en')}
                title="English Interface"
              >
                English
              </button>
            </div>

            {/* Digit Preference: ০১২৩ | 0123 */}
            <div className="segmented-control" role="group" aria-label={t('digit_switcher_label')}>
              <button
                type="button"
                className={`segmented-btn ${digitPreference === 'bn' ? 'active' : ''}`}
                onClick={() => setDigitPreference('bn')}
                title="বাংলা সংখ্যা (০১২৩)"
              >
                ০১২৩
              </button>
              <button
                type="button"
                className={`segmented-btn ${digitPreference === 'en' ? 'active' : ''}`}
                onClick={() => setDigitPreference('en')}
                title="English Digits (0123)"
              >
                0123
              </button>
            </div>
          </div>

          {/* User Auth Section */}
          {isGuest ? (
            <>
              <span className="badge badge-guest" title="Calculations are live. Create an account to save data permanently.">
                {t('nav_guest_mode')}
              </span>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={onOpenAuthModal}
              >
                <LogIn size={15} />
                <span>{t('nav_login')}</span>
              </button>
            </>
          ) : (
            <>
              <span className="badge badge-auth" title="Authenticated session">
                <User size={12} />
                <span>
                  {profile?.centre_no
                    ? t('profile_badge_centre_no', { no: formatDigits(profile.centre_no) })
                    : (user?.name || 'Worker')}
                </span>
              </span>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={logout}
                title="Log out of current session"
              >
                <LogOut size={15} />
                <span>{t('nav_logout')}</span>
              </button>
            </>
          )}
        </div>
      </div>
    </header>
  );
};
