import React, { useState, useEffect } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useLocale } from '../../context/LocaleContext';
import { AlertBanner } from '../layout/AlertBanner';
import { Building2, MapPin, Landmark, Save, RotateCcw, LogIn, CheckCircle2 } from 'lucide-react';

export const ProfileView = ({ onOpenAuthModal }) => {
  const { isAuthenticated, isGuest, profile, fetchProfile, updateProfileData } = useAuth();
  const { t, formatDigits } = useLocale();

  const [formData, setFormData] = useState({
    centre_name: '',
    centre_no: '',
    awc_code: '',
    worker_name: '',
    project_name: '',
    gram_panchayat: '',
    block: '',
    district: '',
    bank_account_number: '',
    bank_name: '',
    branch_name: '',
    ifsc_code: '',
  });

  const [initialData, setInitialData] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  // Populate form from auth profile or fetch
  useEffect(() => {
    if (!isAuthenticated) return;

    if (profile) {
      const data = {
        centre_name: profile.centre_name || '',
        centre_no: profile.centre_no || '',
        awc_code: profile.awc_code || '',
        worker_name: profile.worker_name || '',
        project_name: profile.project_name || '',
        gram_panchayat: profile.gram_panchayat || '',
        block: profile.block || '',
        district: profile.district || '',
        bank_account_number: profile.bank_account_number || '',
        bank_name: profile.bank_name || '',
        branch_name: profile.branch_name || '',
        ifsc_code: profile.ifsc_code || '',
      };
      setFormData(data);
      setInitialData(data);
    } else {
      setIsLoading(true);
      fetchProfile()
        .then((p) => {
          if (p) {
            const data = {
              centre_name: p.centre_name || '',
              centre_no: p.centre_no || '',
              awc_code: p.awc_code || '',
              worker_name: p.worker_name || '',
              project_name: p.project_name || '',
              gram_panchayat: p.gram_panchayat || '',
              block: p.block || '',
              district: p.district || '',
              bank_account_number: p.bank_account_number || '',
              bank_name: p.bank_name || '',
              branch_name: p.branch_name || '',
              ifsc_code: p.ifsc_code || '',
            };
            setFormData(data);
            setInitialData(data);
          }
        })
        .finally(() => setIsLoading(false));
    }
  }, [isAuthenticated, profile, fetchProfile]);

  const handleChange = (field, value) => {
    setFormData((prev) => ({
      ...prev,
      [field]: value,
    }));
    setSuccessMessage('');
    setErrorMessage('');
  };

  const handleReset = () => {
    if (initialData) {
      setFormData(initialData);
      setSuccessMessage('');
      setErrorMessage('');
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSuccessMessage('');
    setErrorMessage('');

    // Bank Account Number format validation (9 to 18 numeric digits if newly entered)
    const cleanAccount = (formData.bank_account_number || '').trim();
    if (
      cleanAccount &&
      !cleanAccount.includes('•') &&
      !cleanAccount.includes('X') &&
      !/^\d{9,18}$/.test(cleanAccount)
    ) {
      setErrorMessage(t('val_bank_account_format'));
      return;
    }

    // IFSC validation (standard Indian banking IFSC format: 4 letters, 0, 6 letters/digits)
    const cleanIfsc = (formData.ifsc_code || '').trim().toUpperCase();
    if (cleanIfsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(cleanIfsc)) {
      setErrorMessage(t('val_ifsc_format'));
      return;
    }

    setIsSaving(true);
    try {
      const payload = {
        ...formData,
        ifsc_code: cleanIfsc,
      };

      const res = await updateProfileData(payload);
      setSuccessMessage(t('profile_save_success'));
      setInitialData(payload);
    } catch (err) {
      setErrorMessage(err.message || 'Failed to save centre profile.');
    } finally {
      setIsSaving(false);
    }
  };

  if (isGuest) {
    return (
      <div className="card" style={{ maxWidth: '800px', margin: '0 auto' }}>
        <div style={{ textAlign: 'center', padding: '2rem 1rem' }}>
          <div style={{
            width: 56,
            height: 56,
            borderRadius: '50%',
            backgroundColor: 'var(--color-primary-light)',
            color: 'var(--color-primary)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            margin: '0 auto 1rem auto'
          }}>
            <Building2 size={28} />
          </div>
          <h2 className="card-title" style={{ fontSize: '1.25rem' }}>{t('profile_guest_prompt_title')}</h2>
          <p className="card-subtitle" style={{ maxWidth: '520px', margin: '0.5rem auto 1.5rem auto' }}>
            {t('profile_guest_prompt_desc')}
          </p>
          <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'center' }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={onOpenAuthModal}
            >
              <LogIn size={16} />
              <span>{t('nav_login')}</span>
            </button>
          </div>
          <p style={{ fontSize: '0.8125rem', color: 'var(--color-text-muted)', marginTop: '1.25rem' }}>
            {t('profile_guest_note')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="card" style={{ maxWidth: '1000px', margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1.5rem', borderBottom: '1px solid var(--color-card-border)', paddingBottom: '1rem' }}>
        <div>
          <h2 className="card-title">{t('profile_title')}</h2>
          <p className="card-subtitle" style={{ marginBottom: 0 }}>
            {t('profile_subtitle')}
          </p>
        </div>
        {initialData?.centre_no && (
          <span className="badge badge-working">
            <CheckCircle2 size={13} />
            <span>{t('profile_badge_centre_no', { no: formatDigits(initialData.centre_no) })}</span>
          </span>
        )}
      </div>

      {successMessage && (
        <AlertBanner type="info" message={successMessage} onDismiss={() => setSuccessMessage('')} />
      )}

      {errorMessage && (
        <AlertBanner type="danger" message={errorMessage} onDismiss={() => setErrorMessage('')} />
      )}

      {isLoading ? (
        <div style={{ textAlign: 'center', padding: '3rem 1rem', color: 'var(--color-text-muted)' }}>
          {t('loading')}
        </div>
      ) : (
        <form onSubmit={handleSubmit}>
          {/* SECTION 1: AWC DETAILS */}
          <div className="profile-section">
            <h3 className="profile-section-title">
              <Building2 size={18} />
              <span>{t('profile_sec_centre')}</span>
            </h3>

            <div className="grid-2">
              <div className="form-group">
                <label className="form-label" htmlFor="centre_name">
                  {t('profile_centre_name')}
                </label>
                <input
                  id="centre_name"
                  type="text"
                  className="form-input"
                  placeholder="e.g. Miradanga Centre"
                  value={formData.centre_name}
                  onChange={(e) => handleChange('centre_name', e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="centre_no">
                  {t('profile_centre_no')}
                </label>
                <input
                  id="centre_no"
                  type="text"
                  className="form-input"
                  placeholder="e.g. 236"
                  value={formData.centre_no}
                  onChange={(e) => handleChange('centre_no', e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="awc_code">
                  {t('profile_awc_code')}
                </label>
                <input
                  id="awc_code"
                  type="text"
                  className="form-input"
                  placeholder="e.g. 19338040813"
                  value={formData.awc_code}
                  onChange={(e) => handleChange('awc_code', e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="worker_name">
                  {t('profile_worker_name')}
                </label>
                <input
                  id="worker_name"
                  type="text"
                  className="form-input"
                  placeholder="e.g. Sumitra Dutta"
                  value={formData.worker_name}
                  onChange={(e) => handleChange('worker_name', e.target.value)}
                />
              </div>
            </div>
          </div>

          {/* SECTION 2: ADMINISTRATIVE HIERARCHY */}
          <div className="profile-section">
            <h3 className="profile-section-title">
              <MapPin size={18} />
              <span>{t('profile_sec_admin')}</span>
            </h3>

            <div className="grid-2">
              <div className="form-group">
                <label className="form-label" htmlFor="project_name">
                  {t('profile_project_name')}
                </label>
                <input
                  id="project_name"
                  type="text"
                  className="form-input"
                  placeholder="e.g. Balagarh ICDS Project"
                  value={formData.project_name}
                  onChange={(e) => handleChange('project_name', e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="gram_panchayat">
                  {t('profile_gram_panchayat')}
                </label>
                <input
                  id="gram_panchayat"
                  type="text"
                  className="form-input"
                  placeholder="e.g. Guptipara No. 1"
                  value={formData.gram_panchayat}
                  onChange={(e) => handleChange('gram_panchayat', e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="block">
                  {t('profile_block')}
                </label>
                <input
                  id="block"
                  type="text"
                  className="form-input"
                  placeholder="e.g. Balagarh"
                  value={formData.block}
                  onChange={(e) => handleChange('block', e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="district">
                  {t('profile_district')}
                </label>
                <input
                  id="district"
                  type="text"
                  className="form-input"
                  placeholder="e.g. Hooghly"
                  value={formData.district}
                  onChange={(e) => handleChange('district', e.target.value)}
                />
              </div>
            </div>
          </div>

          {/* SECTION 3: BANK DETAILS */}
          <div className="profile-section">
            <h3 className="profile-section-title">
              <Landmark size={18} />
              <span>{t('profile_sec_bank')}</span>
            </h3>

            <div className="grid-2">
              <div className="form-group">
                <label className="form-label" htmlFor="bank_name">
                  {t('profile_bank_name')}
                </label>
                <input
                  id="bank_name"
                  type="text"
                  className="form-input"
                  placeholder="e.g. State Bank of India"
                  value={formData.bank_name}
                  onChange={(e) => handleChange('bank_name', e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="branch_name">
                  {t('profile_branch_name')}
                </label>
                <input
                  id="branch_name"
                  type="text"
                  className="form-input"
                  placeholder="e.g. Jirat Branch"
                  value={formData.branch_name}
                  onChange={(e) => handleChange('branch_name', e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="bank_account_number">
                  {t('profile_account_no')}
                </label>
                <input
                  id="bank_account_number"
                  type="text"
                  className="form-input"
                  placeholder="e.g. 20248660625"
                  value={formData.bank_account_number}
                  onChange={(e) => handleChange('bank_account_number', e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="ifsc_code">
                  {t('profile_ifsc_code')}
                </label>
                <input
                  id="ifsc_code"
                  type="text"
                  className="form-input"
                  placeholder="e.g. SBIN0014090"
                  value={formData.ifsc_code}
                  onChange={(e) => handleChange('ifsc_code', e.target.value.toUpperCase())}
                  maxLength={11}
                />
                <span className="form-hint">{t('val_ifsc_format')}</span>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', marginTop: '1.5rem' }}>
            <button
              type="button"
              className="btn btn-outline"
              onClick={handleReset}
              disabled={isSaving}
            >
              <RotateCcw size={15} />
              <span>{t('profile_btn_reset')}</span>
            </button>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={isSaving}
            >
              <Save size={15} />
              <span>{isSaving ? t('profile_saving') : t('profile_btn_save')}</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
