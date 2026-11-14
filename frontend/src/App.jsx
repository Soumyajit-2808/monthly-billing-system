import React, { useState, useEffect } from 'react';
import { useAuth } from './context/AuthContext';
import { Header } from './components/layout/Header';
import { AlertBanner } from './components/layout/AlertBanner';
import { apiClient } from './api/client';
import { CheckCircle2, AlertCircle, Sparkles, Database, ShieldCheck, Calculator } from 'lucide-react';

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

        {/* Phase 1 Shell & Foundation Status */}
        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '1rem' }}>
            <div>
              <h2 className="card-title">Milestone 2 — Frontend Foundation (Phase 1)</h2>
              <p className="card-subtitle">React + Vite application shell, API modules, and responsive CSS foundation</p>
            </div>
            <span className={`badge ${backendHealth.status === 'connected' ? 'badge-working' : 'badge-holiday'}`}>
              {backendHealth.status === 'connected' ? (
                <>
                  <CheckCircle2 size={13} />
                  <span>Proxy Active ({backendHealth.message})</span>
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
                <span>Zero Frontend Math Duplication</span>
              </div>
              <p style={{ fontSize: '0.875rem', color: '#475569' }}>
                All Form 1 and Form 2 calculations are strictly delegated to backend calculation APIs (<code>POST /api/billing/guest-summary</code> for preview and <code>GET /api/months/:id/summary</code> for saved records). Form 2 monetary claims only compute Vegetables, Potato, Egg, and Chatu.
              </p>
            </div>

            <div style={{ background: '#f8fafc', padding: '1rem', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem', color: '#059669', fontWeight: 600 }}>
                <ShieldCheck size={18} />
                <span>OTP Authentication Protocol</span>
              </div>
              <p style={{ fontSize: '0.875rem', color: '#475569' }}>
                The centralized API client in <code>api/client.js</code> and <code>api/auth.api.js</code> is wired to the backend 6-digit OTP verification workflow, session persistence, automatic 401 expiration dispatching, and logout cleanup.
              </p>
            </div>
          </div>
        </div>

        {/* Tab View Content Placeholder for Phase 2 */}
        {currentView === 'billing' && (
          <div className="card">
            <h3 className="card-title">Whole-Month Billing Data Entry</h3>
            <p className="card-subtitle">
              Ready for Phase 2: Month/Year selector, opening stock inputs, 28–31 day spreadsheet grid, live debounced summary cards, and negative stock warnings.
            </p>
          </div>
        )}

        {currentView === 'history' && (
          <div className="card">
            <h3 className="card-title">Monthly History</h3>
            <p className="card-subtitle">
              Ready for Phase 2: Saved monthly records table, record counts, load into editor, and cascade deletion with confirmation.
            </p>
          </div>
        )}

        {currentView === 'profile' && (
          <div className="card">
            <h3 className="card-title">Anganwadi Centre Profile</h3>
            <p className="card-subtitle">
              Ready for Phase 2: Centre No 236, worker name, project, GP, block, district, and bank IFSC details editor.
            </p>
          </div>
        )}

        {showAuthModal && (
          <div style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 50,
            padding: '1rem'
          }}>
            <div className="card" style={{ maxWidth: '420px', width: '100%', margin: 0 }}>
              <h3 className="card-title">Sign In / Register</h3>
              <p className="card-subtitle">Phase 2 will mount the interactive OTP-based login and registration forms here.</p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '1rem' }}>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setShowAuthModal(false)}
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
