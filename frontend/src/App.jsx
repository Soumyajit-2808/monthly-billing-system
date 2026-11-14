import React, { useState, useEffect } from 'react';
import { useAuth } from './context/AuthContext';
import { Header } from './components/layout/Header';
import { AlertBanner } from './components/layout/AlertBanner';
import { AuthModal } from './components/auth/AuthModal';
import { ProfileView } from './components/profile/ProfileView';
import { apiClient } from './api/client';
import { CheckCircle2, AlertCircle, Calculator, ShieldCheck } from 'lucide-react';

export function App() {
  const { isGuest, authNotice, setAuthNotice } = useAuth();
  const [currentView, setCurrentView] = useState('billing');
  const [backendHealth, setBackendHealth] = useState({ status: 'checking', message: 'Checking backend...' });
  const [showAuthModal, setShowAuthModal] = useState(false);

  useEffect(() => {
    // Probe backend via Vite proxy (/api/health) to verify proxy configuration
    apiClient('/api/health')
      .then((res) => {
        setBackendHealth({ status: 'connected', message: res.message || 'Connected to backend' });
      })
      .catch((err) => {
        setBackendHealth({
          status: 'error',
          message: err.message || 'Unable to reach backend via /api proxy',
        });
      });
  }, []);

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
            <strong>Guest Mode Active:</strong> You can calculate monthly usage and claim figures
            live using the backend calculation service without signing in. To save monthly records to your history
            or maintain an Anganwadi Centre profile, create an account or log in.
          </AlertBanner>
        )}

        {/* Tab View Content */}
        {currentView === 'billing' && (
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '1rem' }}>
              <div>
                <h2 className="card-title">Whole-Month Billing Data Entry</h2>
                <p className="card-subtitle">
                  Interactive whole-month spreadsheet grid, headcount categories, opening stock balances, and live backend calculations.
                </p>
              </div>
              <span className={`badge ${backendHealth.status === 'connected' ? 'badge-working' : 'badge-holiday'}`}>
                {backendHealth.status === 'connected' ? (
                  <>
                    <CheckCircle2 size={13} />
                    <span>Backend {backendHealth.message}</span>
                  </>
                ) : (
                  <>
                    <AlertCircle size={13} />
                    <span>{backendHealth.message}</span>
                  </>
                )}
              </span>
            </div>

            <div className="grid-2">
              <div style={{ background: '#f8fafc', padding: '1rem', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem', color: '#1e3a8a', fontWeight: 600 }}>
                  <Calculator size={18} />
                  <span>Stateless Live Calculation Engine</span>
                </div>
                <p style={{ fontSize: '0.875rem', color: '#475569' }}>
                  Ready for Phase 3: Form 1 & Form 2 figures are calculated directly via <code>POST /api/billing/guest-summary</code> and <code>GET /api/months/:id/summary</code> with zero frontend math duplication.
                </p>
              </div>

              <div style={{ background: '#f8fafc', padding: '1rem', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem', color: '#059669', fontWeight: 600 }}>
                  <ShieldCheck size={18} />
                  <span>Verified Worker Authentication</span>
                </div>
                <p style={{ fontSize: '0.875rem', color: '#475569' }}>
                  6-digit OTP email verification, secure session restoration, and Anganwadi Centre profile management are fully active.
                </p>
              </div>
            </div>
          </div>
        )}

        {currentView === 'history' && (
          <div className="card">
            <h3 className="card-title">Monthly History</h3>
            <p className="card-subtitle">
              Ready for upcoming Phase: Saved monthly records table, record counts, load into editor, and cascade deletion with confirmation.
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
