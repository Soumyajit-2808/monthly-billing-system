import React, { useState } from 'react';
import { useAuth } from './context/AuthContext';
import { Header } from './components/layout/Header';
import { AlertBanner } from './components/layout/AlertBanner';
import { AuthModal } from './components/auth/AuthModal';
import { ProfileView } from './components/profile/ProfileView';
import { BillingWorkspace } from './components/billing/BillingWorkspace';

export function App() {
  const { isGuest, authNotice, setAuthNotice } = useAuth();
  const [currentView, setCurrentView] = useState('billing');
  const [showAuthModal, setShowAuthModal] = useState(false);

  return (
    <div className="app-shell">
      <Header
        currentView={currentView}
        onViewChange={setCurrentView}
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
            <strong>Guest Mode Active:</strong> You can enter whole-month data and calculate Form 1 & Form 2
            figures live using the backend calculation service without signing in. To save monthly records permanently
            or maintain an Anganwadi Centre profile, create an account or log in.
          </AlertBanner>
        )}

        {/* Tab View Content */}
        {currentView === 'billing' && (
          <BillingWorkspace onOpenAuthModal={() => setShowAuthModal(true)} />
        )}

        {currentView === 'history' && (
          <div className="card">
            <h3 className="card-title">Monthly History</h3>
            <p className="card-subtitle">
              Ready for Phase 4: Saved monthly records table, record counts, load into editor, and cascade deletion with confirmation.
            </p>
          </div>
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
