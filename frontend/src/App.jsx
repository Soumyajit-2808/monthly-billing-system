import React, { useState, useEffect } from 'react';
import { useAuth } from './context/AuthContext';
import { useLocale } from './context/LocaleContext';
import { Header } from './components/layout/Header';
import { AlertBanner } from './components/layout/AlertBanner';
import { AuthModal } from './components/auth/AuthModal';
import { ResetPasswordConfirm } from './components/auth/ResetPasswordConfirm';
import { ProfileView } from './components/profile/ProfileView';
import { RatesWeightsView } from './components/rates/RatesWeightsView';
import { BillingWorkspace } from './components/billing/BillingWorkspace';
import { InventoryLedgerView } from './components/inventory/InventoryLedgerView';
import { HistoryView } from './components/history/HistoryView';
import { parseResetPasswordUrl, cleanResetUrlFromHistory, navigateToRoot } from './utils/urlRouting';

export function App() {
  const { isGuest, authNotice, setAuthNotice } = useAuth();
  const { t } = useLocale();

  // Detect /reset-password route and extract token purely from URL fragment
  const [resetToken, setResetToken] = useState(() => {
    if (typeof window !== 'undefined') {
      const { isResetUrl, token } = parseResetPasswordUrl(window.location);
      if (isResetUrl) {
        return token;
      }
    }
    return null;
  });

  const [currentView, setCurrentView] = useState(() => {
    if (typeof window !== 'undefined') {
      const { isResetUrl } = parseResetPasswordUrl(window.location);
      if (isResetUrl) {
        return 'reset-password';
      }
    }
    return 'billing';
  });

  // Clean sensitive fragment/query from browser history after mount (StrictMode-safe)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (currentView === 'reset-password') {
      cleanResetUrlFromHistory(window.history, window.location);
    }
  }, [currentView]);

  const [showAuthModal, setShowAuthModal] = useState(false);

  // Active month & year for navigation and history integration
  const today = new Date();
  const [activeMonth, setActiveMonth] = useState(today.getMonth() + 1);
  const [activeYear, setActiveYear] = useState(today.getFullYear());
  const [isBillingDirty, setIsBillingDirty] = useState(false);

  // Synchronize browser history navigation (back/forward) for /reset-password
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePopState = () => {
      const { isResetUrl, token } = parseResetPasswordUrl(window.location);
      if (isResetUrl) {
        cleanResetUrlFromHistory(window.history, window.location);
        setResetToken(token);
        setCurrentView('reset-password');
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Navigation tab change with unsaved changes protection
  const handleViewChange = (newView) => {
    if (newView === currentView) return;
    if (currentView === 'reset-password') {
      navigateToRoot(window.history);
      setResetToken(null);
    }
    if (isBillingDirty && currentView === 'billing') {
      const confirmLeave = window.confirm(t('unsaved_modal_desc'));
      if (!confirmLeave) return;
    }
    setCurrentView(newView);
  };

  // Open a saved month from History view
  const handleOpenMonthFromHistory = (month, year) => {
    if (currentView === 'reset-password') {
      navigateToRoot(window.history);
      setResetToken(null);
    }
    if (isBillingDirty && currentView === 'billing') {
      const confirmLeave = window.confirm(t('unsaved_modal_desc'));
      if (!confirmLeave) return;
    }
    setActiveMonth(month);
    setActiveYear(year);
    setCurrentView('billing');
  };

  return (
    <div className="app-shell">
      <Header
        currentView={currentView}
        onViewChange={handleViewChange}
        onOpenAuthModal={() => setShowAuthModal(true)}
      />

      <main className="main-content">
        {authNotice && (
          <AlertBanner
            type="warning"
            message={authNotice}
            onDismiss={() => setAuthNotice(null)}
          />
        )}

        {isGuest && (
          <AlertBanner type="info">
            <strong>{t('nav_guest_mode')}:</strong> {t('profile_guest_note')}
          </AlertBanner>
        )}

        {/* Tab View Content */}
        {currentView === 'billing' && (
          <BillingWorkspace
            onOpenAuthModal={() => setShowAuthModal(true)}
            activeMonth={activeMonth}
            activeYear={activeYear}
            onMonthYearChange={(m, y) => {
              setActiveMonth(m);
              setActiveYear(y);
            }}
            onDirtyChange={setIsBillingDirty}
            onNavigateToInventory={() => setCurrentView('inventory')}
          />
        )}

        {currentView === 'inventory' && (
          <InventoryLedgerView
            activeMonth={activeMonth}
            activeYear={activeYear}
            onMonthYearChange={(m, y) => {
              setActiveMonth(m);
              setActiveYear(y);
            }}
            onOpenAuthModal={() => setShowAuthModal(true)}
          />
        )}

        {currentView === 'history' && (
          <HistoryView
            onOpenMonth={handleOpenMonthFromHistory}
            onOpenAuthModal={() => setShowAuthModal(true)}
          />
        )}

        {currentView === 'rates' && (
          <RatesWeightsView onOpenAuthModal={() => setShowAuthModal(true)} />
        )}

        {currentView === 'profile' && (
          <ProfileView onOpenAuthModal={() => setShowAuthModal(true)} />
        )}

        {/* Password Reset Confirmation View */}
        {currentView === 'reset-password' && (
          <ResetPasswordConfirm
            token={resetToken}
            onSuccess={() => {
              navigateToRoot(window.history);
              setResetToken(null);
              setCurrentView('billing');
              setShowAuthModal(true);
            }}
            onNavigateHome={() => {
              navigateToRoot(window.history);
              setResetToken(null);
              setCurrentView('billing');
            }}
          />
        )}

        {/* Authentication Modal (Login / Register / OTP Verification) */}
        <AuthModal
          isOpen={showAuthModal}
          onClose={() => setShowAuthModal(false)}
        />
      </main>
    </div>
  );
}
