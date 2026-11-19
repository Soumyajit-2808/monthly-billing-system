import React, { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useLocale } from '../../context/LocaleContext';
import { monthsApi } from '../../api/months.api';
import { billingApi } from '../../api/billing.api';
import { DeleteMonthModal } from './DeleteMonthModal';
import { PrintModal } from '../print/PrintModal';
import {
  History,
  Calendar,
  FileSpreadsheet,
  Trash2,
  ExternalLink,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  Loader2,
  Lock,
  Printer,
} from 'lucide-react';

export const HistoryView = ({ onOpenMonth, onOpenAuthModal, onMonthDeleted }) => {
  const { isAuthenticated, profile } = useAuth();
  const { t, formatDigits, formatQty, getMonthName } = useLocale();

  const [months, setMonths] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [printMonthData, setPrintMonthData] = useState(null);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [loadingPrintId, setLoadingPrintId] = useState(null);

  const handleOpenPrintForHistoricalMonth = async (m) => {
    setLoadingPrintId(m.id);
    try {
      const [res, summaryRes] = await Promise.all([
        monthsApi.getMonth(m.id),
        billingApi.calculateMonthSummary(m.id).catch(() => null),
      ]);

      if (res?.status === 'ok' && res.month) {
        setPrintMonthData({
          month: res.month.month,
          year: res.month.year,
          status: res.month.status || m.status || 'DRAFT',
          openingStock: {
            rice: res.month.opening_rice,
            dal: res.month.opening_dal,
            oil: res.month.opening_oil,
            salt: res.month.opening_salt,
          },
          dailyRecords: res.month.daily_records || [],
          form1Summary: summaryRes?.form1 || null,
          form2Summary: summaryRes?.form2 || null,
          form1Daily: summaryRes?.form1Daily || null,
          form2Daily: summaryRes?.form2Daily || null,
        });
        setShowPrintModal(true);
      } else {
        throw new Error(res?.message || 'Failed to load month details');
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err.message || 'Failed to load month data for printing',
      });
    } finally {
      setLoadingPrintId(null);
    }
  };

  const fetchMonths = useCallback(async () => {
    if (!isAuthenticated) {
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setError(null);
    try {
      const res = await monthsApi.listMonths();
      if (res?.status === 'ok' && Array.isArray(res.months)) {
        // Reverse chronological sorting: newest year/month first
        const sorted = [...res.months].sort((a, b) => {
          if (b.year !== a.year) return b.year - a.year;
          return b.month - a.month;
        });
        setMonths(sorted);
      } else {
        setError(res?.message || 'Failed to load billing history');
      }
    } catch (err) {
      setError(err.message || 'Failed to connect to billing service');
    } finally {
      setIsLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    fetchMonths();
  }, [fetchMonths]);

  // Format saved timestamp
  const formatSavedDate = (isoString) => {
    if (!isoString) return '—';
    try {
      const d = new Date(isoString);
      const day = formatDigits(d.getDate());
      const monthStr = getMonthName(d.getMonth() + 1);
      const year = formatDigits(d.getFullYear());
      const hours = formatDigits(String(d.getHours()).padStart(2, '0'));
      const mins = formatDigits(String(d.getMinutes()).padStart(2, '0'));
      return `${day} ${monthStr} ${year}, ${hours}:${mins}`;
    } catch {
      return isoString;
    }
  };

  // Handle month deletion confirmation
  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;

    setIsDeleting(true);
    setFeedback(null);
    try {
      const res = await monthsApi.deleteMonth(deleteTarget.id);
      if (res?.status === 'ok') {
        setFeedback({
          type: 'success',
          message: t('toast_delete_success', {
            month: getMonthName(deleteTarget.month),
            year: formatDigits(deleteTarget.year),
          }),
        });
        if (onMonthDeleted) {
          onMonthDeleted(deleteTarget.id, deleteTarget.month, deleteTarget.year);
        }
        setDeleteTarget(null);
        await fetchMonths();
      } else {
        setFeedback({
          type: 'error',
          message: res?.message || 'Failed to delete month',
        });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err.message || 'Failed to communicate with billing service',
      });
    } finally {
      setIsDeleting(false);
    }
  };

  // 1. Unauthenticated Guest State
  if (!isAuthenticated) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: '3rem 1.5rem' }}>
        <div
          style={{
            width: '56px',
            height: '56px',
            backgroundColor: 'var(--color-primary-light)',
            borderRadius: '50%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            margin: '0 auto 1.25rem',
          }}
        >
          <Lock size={28} style={{ color: 'var(--color-primary)' }} />
        </div>
        <h3 className="card-title" style={{ fontSize: '1.25rem', marginBottom: '0.5rem' }}>
          {t('history_title')}
        </h3>
        <p className="card-subtitle" style={{ maxWidth: '520px', margin: '0 auto 1.5rem' }}>
          {t('profile_guest_prompt_desc')}
        </p>
        <button
          type="button"
          className="btn btn-primary"
          onClick={onOpenAuthModal}
        >
          {t('nav_login')}
        </button>
      </div>
    );
  }

  return (
    <div>
      {/* View Header */}
      <div className="card" style={{ marginBottom: '1.25rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <History size={20} style={{ color: 'var(--color-primary)' }} />
              <h2 className="card-title" style={{ margin: 0 }}>
                {t('history_title')}
              </h2>
            </div>
            <p className="card-subtitle" style={{ margin: '0.25rem 0 0 0' }}>
              {t('history_subtitle')}
            </p>
          </div>

          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={fetchMonths}
            disabled={isLoading}
            title="Refresh history list"
          >
            <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
            <span>{t('profile_btn_reset')}</span>
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`alert-banner ${
            feedback.type === 'success'
              ? 'alert-info'
              : feedback.type === 'error'
              ? 'alert-danger'
              : 'alert-warning'
          }`}
          style={{ marginBottom: '1.25rem' }}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 size={18} style={{ color: 'var(--color-success)', flexShrink: 0 }} />
          ) : (
            <AlertCircle size={18} style={{ color: 'var(--color-danger)', flexShrink: 0 }} />
          )}
          <div style={{ flex: 1, fontSize: '0.875rem' }}>{feedback.message}</div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', fontWeight: 700 }}
          >
            &times;
          </button>
        </div>
      )}

      {/* Error State */}
      {error && (
        <div className="alert-banner alert-danger" style={{ marginBottom: '1.25rem' }}>
          <AlertCircle size={18} style={{ color: 'var(--color-danger)', flexShrink: 0 }} />
          <div style={{ flex: 1 }}>{error}</div>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={fetchMonths}
          >
            {t('profile_btn_reset')}
          </button>
        </div>
      )}

      {/* Loading State */}
      {isLoading && (
        <div className="card" style={{ textAlign: 'center', padding: '3rem 1.5rem' }}>
          <Loader2 size={32} className="animate-spin" style={{ color: 'var(--color-primary)', margin: '0 auto 1rem' }} />
          <p style={{ color: 'var(--color-text-muted)', fontSize: '0.9375rem' }}>
            {t('loading')}
          </p>
        </div>
      )}

      {/* Empty State */}
      {!isLoading && !error && months.length === 0 && (
        <div className="card" style={{ textAlign: 'center', padding: '3.5rem 1.5rem' }}>
          <div
            style={{
              width: '56px',
              height: '56px',
              backgroundColor: 'var(--color-background)',
              border: '1px solid var(--color-card-border)',
              borderRadius: '50%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              margin: '0 auto 1.25rem',
            }}
          >
            <FileSpreadsheet size={28} style={{ color: 'var(--color-text-muted)' }} />
          </div>
          <h3 className="card-title" style={{ fontSize: '1.125rem', marginBottom: '0.5rem' }}>
            {t('history_empty_title')}
          </h3>
          <p className="card-subtitle" style={{ maxWidth: '480px', margin: '0 auto 1.5rem' }}>
            {t('history_empty_desc')}
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onOpenMonth(new Date().getMonth() + 1, new Date().getFullYear())}
          >
            <FileSpreadsheet size={16} />
            <span>{t('nav_workspace')}</span>
          </button>
        </div>
      )}

      {/* Months Table / List */}
      {!isLoading && !error && months.length > 0 && (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <div style={{ padding: '1rem 1.25rem', borderBottom: '1px solid var(--color-card-border)', backgroundColor: '#fafbfc' }}>
            <span style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--color-text-muted)' }}>
              {t('history_total_saved_months', { count: formatDigits(months.length) })}
            </span>
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table className="summary-table" style={{ margin: 0 }}>
              <thead>
                <tr>
                  <th style={{ width: '22%' }}>{t('history_col_month')}</th>
                  <th style={{ width: '18%' }}>{t('history_col_last_saved')}</th>
                  <th style={{ width: '15%' }}>{t('history_col_working_days')}</th>
                  <th style={{ width: '27%' }}>{t('stock_panel_title')}</th>
                  <th style={{ width: '18%', textAlign: 'right' }}>{t('history_col_actions')}</th>
                </tr>
              </thead>
              <tbody>
                {months.map((m) => {
                  const monthName = getMonthName(m.month);
                  return (
                    <tr key={m.id}>
                      {/* Month & Year */}
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                          <Calendar size={16} style={{ color: 'var(--color-primary)' }} />
                          <div>
                            <strong style={{ fontSize: '0.9375rem', color: 'var(--color-text-main)', display: 'block' }}>
                              {monthName} {formatDigits(m.year)}
                            </strong>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.375rem', marginTop: '0.125rem' }}>
                              <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                                #{formatDigits(m.month)}
                              </span>
                              {m.status === 'LOCKED' ? (
                                <span className="badge badge-locked" style={{ fontSize: '0.6875rem', padding: '0.1rem 0.35rem' }}>
                                  <Lock size={10} />
                                  <span>{t('status_locked')}</span>
                                </span>
                              ) : m.status === 'SUBMITTED' ? (
                                <span className="badge badge-submitted" style={{ fontSize: '0.6875rem', padding: '0.1rem 0.35rem' }}>
                                  <CheckCircle2 size={10} />
                                  <span>{t('status_submitted')}</span>
                                </span>
                              ) : (
                                <span className="badge badge-draft" style={{ fontSize: '0.6875rem', padding: '0.1rem 0.35rem' }}>
                                  <FileSpreadsheet size={10} />
                                  <span>{t('status_draft')}</span>
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Saved Timestamp */}
                      <td style={{ fontSize: '0.8125rem', color: 'var(--color-text-muted)' }}>
                        {formatSavedDate(m.created_at)}
                      </td>

                      {/* Daily Record Count */}
                      <td>
                        <span className="badge badge-auth" style={{ fontSize: '0.75rem' }}>
                          {formatDigits(m.daily_record_count)}
                        </span>
                      </td>

                      {/* Opening Stock */}
                      <td>
                        <div style={{ fontSize: '0.75rem', lineHeight: '1.4', color: 'var(--color-text-main)' }}>
                          <span><strong>{t('stock_rice')}:</strong> {formatQty(m.opening_rice)} {t('unit_kg')}</span> |{' '}
                          <span><strong>{t('stock_dal')}:</strong> {formatQty(m.opening_dal)} {t('unit_kg')}</span>
                          <br />
                          <span><strong>{t('stock_oil')}:</strong> {formatQty(m.opening_oil)} {t('unit_ml')}</span> |{' '}
                          <span><strong>{t('stock_salt')}:</strong> {formatQty(m.opening_salt)} {t('unit_kg')}</span>
                        </div>
                      </td>

                      {/* Actions */}
                      <td>
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.4rem', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            onClick={() => handleOpenPrintForHistoricalMonth(m)}
                            disabled={loadingPrintId === m.id}
                            title={`${t('print_btn_preview')} - ${monthName} ${formatDigits(m.year)}`}
                            style={{ borderColor: 'var(--color-primary)', color: 'var(--color-primary)' }}
                          >
                            {loadingPrintId === m.id ? (
                              <Loader2 size={13} className="animate-spin" />
                            ) : (
                              <Printer size={13} />
                            )}
                            <span>{t('print_btn_preview')}</span>
                          </button>
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            onClick={() => onOpenMonth(m.month, m.year)}
                            title={`${t('history_btn_open')} ${monthName} ${formatDigits(m.year)}`}
                          >
                            <ExternalLink size={13} />
                            <span>{t('history_btn_open')}</span>
                          </button>
                          {(m.status === 'DRAFT' || !m.status) ? (
                            <button
                              type="button"
                              className="btn btn-outline btn-sm"
                              style={{ color: 'var(--color-danger)', borderColor: 'var(--color-danger-border)' }}
                              onClick={() => setDeleteTarget(m)}
                              title={`${t('history_btn_delete')} ${monthName} ${formatDigits(m.year)}`}
                            >
                              <Trash2 size={13} />
                              <span>{t('history_btn_delete')}</span>
                            </button>
                          ) : (
                            <span
                              className="badge badge-locked"
                              style={{ fontSize: '0.75rem', opacity: 0.7 }}
                              title={m.status === 'LOCKED' ? t('readonly_locked_notice') : t('readonly_submitted_notice')}
                            >
                              <Lock size={12} />
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <DeleteMonthModal
          isOpen={Boolean(deleteTarget)}
          onClose={() => setDeleteTarget(null)}
          month={deleteTarget.month}
          year={deleteTarget.year}
          dailyRecordCount={deleteTarget.daily_record_count}
          onConfirmDelete={handleConfirmDelete}
          isDeleting={isDeleting}
        />
      )}

      {/* Historical Month Printable View & PDF Modal */}
      {showPrintModal && printMonthData && (
        <PrintModal
          isOpen={showPrintModal}
          onClose={() => setShowPrintModal(false)}
          month={printMonthData.month}
          year={printMonthData.year}
          status={printMonthData.status || 'DRAFT'}
          rateStatus="CURRENT"
          openingStock={printMonthData.openingStock}
          dailyRecords={printMonthData.dailyRecords}
          profile={profile}
          form1Summary={printMonthData.form1Summary}
          form2Summary={printMonthData.form2Summary}
          form1Daily={printMonthData.form1Daily}
          form2Daily={printMonthData.form2Daily}
        />
      )}
    </div>
  );
};
