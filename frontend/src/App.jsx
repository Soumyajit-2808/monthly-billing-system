import React, { useState } from 'react';
import { useAuth } from './context/AuthContext';
import { useLocale } from './context/LocaleContext';
import { Header } from './components/layout/Header';
import { AlertBanner } from './components/layout/AlertBanner';
import { AuthModal } from './components/auth/AuthModal';
import { ProfileView } from './components/profile/ProfileView';
import { BillingWorkspace } from './components/billing/BillingWorkspace';
import { InventoryLedgerView } from './components/inventory/InventoryLedgerView';
import { HistoryView } from './components/history/HistoryView';

export function App() {
  const { isGuest, authNotice, setAuthNotice } = useAuth();
  const { t } = useLocale();
  const [currentView, setCurrentView] = useState('billing');
  const [showAuthModal, setShowAuthModal] = useState(false);

  // Active month & year for navigation and history integration
  const today = new Date();
  const [activeMonth, setActiveMonth] = useState(today.getMonth() + 1);
  const [activeYear, setActiveYear] = useState(today.getFullYear());
  const [isBillingDirty, setIsBillingDirty] = useState(false);

  // Navigation tab change with unsaved changes protection
  const handleViewChange = (newView) => {
    if (newView === currentView) return;
    if (isBillingDirty && currentView === 'billing') {
      const confirmLeave = window.confirm(t('unsaved_modal_desc'));
      if (!confirmLeave) return;
    }
    setCurrentView(newView);
  };

  // Open a saved month from History view
  const handleOpenMonthFromHistory = (month, year) => {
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

        {currentView === 'profile' && (
          <ProfileView onOpenAuthModal={() => setShowAuthModal(true)} />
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
