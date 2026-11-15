import React, { useState, useEffect } from 'react';
import { useLocale } from '../../context/LocaleContext';
import { billingApi } from '../../api/billing.api';
import { profileApi } from '../../api/profile.api';
import { Form1PrintView } from './Form1PrintView';
import { Form2PrintView } from './Form2PrintView';
import { Printer, X, FileText, ArrowLeft, Loader2 } from 'lucide-react';

export const PrintModal = ({
  isOpen,
  onClose,
  initialForm = 1,
  month,
  year,
  rateStatus = 'CURRENT',
  openingStock,
  dailyRecords,
  profile,
  form1Summary: initialForm1Summary,
  form2Summary: initialForm2Summary,
  form1Daily: initialForm1Daily,
  form2Daily: initialForm2Daily,
}) => {
  const { t, language, setLanguage, digitPreference, setDigitPreference } = useLocale();
  const [activeFormTab, setActiveFormTab] = useState(initialForm); // 1 | 2
  const [revealedBankAccount, setRevealedBankAccount] = useState(null);

  // Dedicated Just-In-Time retrieval of full bank account strictly for Form 2 PDF generation
  useEffect(() => {
    let isMounted = true;
    if (isOpen && activeFormTab === 2) {
      profileApi
        .getBankAccount()
        .then((res) => {
          if (isMounted && res?.status === 'ok' && res.bank_account_number) {
            setRevealedBankAccount(res.bank_account_number);
          }
        })
        .catch((err) => {
          console.warn('Could not fetch full bank account for Form 2:', err.message);
        });
    }

    return () => {
      isMounted = false;
      // Immediately clear decrypted value from state on close, tab switch, or unmount
      setRevealedBankAccount(null);
    };
  }, [isOpen, activeFormTab]);

  const [calculationData, setCalculationData] = useState({
    form1Summary: initialForm1Summary || null,
    form2Summary: initialForm2Summary || null,
    form1Daily: initialForm1Daily || null,
    form2Daily: initialForm2Daily || null,
    loading: (!initialForm1Daily || !initialForm2Daily) && Boolean(isOpen),
  });

  useEffect(() => {
    if (isOpen) {
      document.body.classList.add('print-modal-open');
      return () => {
        document.body.classList.remove('print-modal-open');
      };
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    if (initialForm1Daily && initialForm2Daily) {
      setCalculationData({
        form1Summary: initialForm1Summary,
        form2Summary: initialForm2Summary,
        form1Daily: initialForm1Daily,
        form2Daily: initialForm2Daily,
        loading: false,
      });
      return;
    }

    let isMounted = true;
    async function fetchAuthoritativeCalculation() {
      try {
        const payload = {
          month: Number(month),
          year: Number(year),
          rate_status: rateStatus,
          opening_stock: {
            rice: Number(openingStock?.rice || 0),
            dal: Number(openingStock?.dal || 0),
            oil: Number(openingStock?.oil || 0),
            salt: Number(openingStock?.salt || 0),
          },
          daily_records: (dailyRecords || []).map((r) => ({
            date: r.date,
            status: r.status,
            pregnant_mothers: Number(r.pregnant_mothers || 0),
            lactating_mothers: Number(r.lactating_mothers || 0),
            boys_6m_3y: Number(r.boys_6m_3y || 0),
            girls_6m_3y: Number(r.girls_6m_3y || 0),
            boys_3y_6y: Number(r.boys_3y_6y || 0),
            girls_3y_6y: Number(r.girls_3y_6y || 0),
            rice_received: Number(r.rice_received || 0),
            dal_received: Number(r.dal_received || 0),
            oil_received: Number(r.oil_received || 0),
            salt_received: Number(r.salt_received || 0),
          })),
        };

        const summary = await billingApi.calculateGuestSummary(payload);
        if (isMounted && summary?.status === 'ok') {
          setCalculationData({
            form1Summary: summary.form1,
            form2Summary: summary.form2,
            form1Daily: summary.form1Daily,
            form2Daily: summary.form2Daily,
            loading: false,
          });
        }
      } catch (err) {
        console.error('Failed to load authoritative calculation for print view:', err);
        if (isMounted) {
          setCalculationData((prev) => ({ ...prev, loading: false }));
        }
      }
    }

    fetchAuthoritativeCalculation();

    return () => {
      isMounted = false;
    };
  }, [
    isOpen,
    initialForm1Daily,
    initialForm2Daily,
    initialForm1Summary,
    initialForm2Summary,
    month,
    year,
    rateStatus,
    openingStock,
    dailyRecords,
  ]);

  if (!isOpen) return null;

  const handlePrint = () => {
    window.print();
  };

  return (
    <div className="print-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="print-modal-heading">
      <div className="print-modal-container">
        {/* Top Control Bar (Screen Only - Hidden in Print) */}
        <div className="print-control-bar no-print">
          <div className="print-control-left">
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={onClose}
              title="Close Preview"
            >
              <ArrowLeft size={16} />
              <span>{t('delete_modal_btn_cancel')}</span>
            </button>

            {/* Form Tabs */}
            <div className="segmented-control" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={activeFormTab === 1}
                className={`segmented-btn ${activeFormTab === 1 ? 'active' : ''}`}
                onClick={() => setActiveFormTab(1)}
              >
                <FileText size={14} />
                <span>{t('print_form1_tab')}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeFormTab === 2}
                className={`segmented-btn ${activeFormTab === 2 ? 'active' : ''}`}
                onClick={() => setActiveFormTab(2)}
              >
                <FileText size={14} />
                <span>{t('print_form2_tab')}</span>
              </button>
            </div>
          </div>

          <div className="print-control-right">
            {/* Quick Locale Selectors */}
            <div className="segmented-control" role="group" aria-label="Language">
              <button
                type="button"
                className={`segmented-btn ${language === 'bn' ? 'active' : ''}`}
                onClick={() => setLanguage('bn')}
              >
                বাংলা
              </button>
              <button
                type="button"
                className={`segmented-btn ${language === 'en' ? 'active' : ''}`}
                onClick={() => setLanguage('en')}
              >
                English
              </button>
            </div>

            <div className="segmented-control" role="group" aria-label="Digits">
              <button
                type="button"
                className={`segmented-btn ${digitPreference === 'bn' ? 'active' : ''}`}
                onClick={() => setDigitPreference('bn')}
              >
                ০১২৩
              </button>
              <button
                type="button"
                className={`segmented-btn ${digitPreference === 'en' ? 'active' : ''}`}
                onClick={() => setDigitPreference('en')}
              >
                0123
              </button>
            </div>

            {/* Print Action Button */}
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={handlePrint}
              style={{ padding: '0.45rem 1rem', fontWeight: 600 }}
              title="Print to printer or Save as PDF"
            >
              <Printer size={16} />
              <span>{t('print_btn_print')}</span>
            </button>

            <button
              type="button"
              className="btn btn-icon btn-sm"
              onClick={onClose}
              aria-label="Close"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Scrollable Document Preview Area */}
        <div className="print-preview-viewport">
          <div className="print-paper-wrapper">
            {calculationData.loading ? (
              <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', padding: '4rem', gap: '0.5rem' }}>
                <Loader2 size={24} className="animate-spin" />
                <span>{t('loading')}</span>
              </div>
            ) : activeFormTab === 1 ? (
              <Form1PrintView
                month={month}
                year={year}
                openingStock={openingStock}
                dailyRecords={dailyRecords}
                profile={profile}
                form1Summary={calculationData.form1Summary}
                form1Daily={calculationData.form1Daily}
              />
            ) : (
              <Form2PrintView
                month={month}
                year={year}
                rateStatus={rateStatus}
                dailyRecords={dailyRecords}
                profile={{
                  ...profile,
                  bank_account_full: revealedBankAccount || profile?.bank_account_full || profile?.bank_account_number,
                }}
                form2Summary={calculationData.form2Summary}
                form2Daily={calculationData.form2Daily}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
