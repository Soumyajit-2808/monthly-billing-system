import React from 'react';
import { useLocale } from '../../context/LocaleContext';
import { partitionForm2IntoSections } from '../../utils/printCalculations';

export const Form2PrintView = ({
  month,
  year,
  rateStatus = 'CURRENT',
  dailyRecords,
  profile,
  form2Summary,
  form2Daily,
}) => {
  const { t, getMonthName, getDayShortName, formatDigits, formatCurrency, formatHeadcount } = useLocale();

  const {
    group1Rows,
    subtotalGroup1,
    group2Rows,
    subtotalGroup2,
    sundayRows,
    subtotalSunday,
    grandTotal,
  } = partitionForm2IntoSections(dailyRecords || [], form2Daily || []);

  // Reconcile with form2Summary from backend API if available
  const displayGrandTotal = {
    ...grandTotal,
    vegTotal: form2Summary?.vegetables ?? grandTotal.vegTotal,
    potatoTotal: form2Summary?.potato ?? grandTotal.potatoTotal,
    eggTotal: form2Summary?.egg ?? grandTotal.eggTotal,
    chatuTotal: form2Summary?.chatu ?? grandTotal.chatuTotal,
    dailyTotalClaim: form2Summary?.total ?? grandTotal.dailyTotalClaim,
  };

  const renderSectionRows = (rows) => {
    return rows.map((row) => {
      const isHoliday = row.status === 'HOLIDAY';
      const dayNum = Number(row.date.split('-')[2]);

      return (
        <tr key={row.date} className={isHoliday ? 'row-holiday' : ''}>
          <td className="text-center bold">{formatDigits(dayNum)}</td>
          <td className="text-center">{getDayShortName(row.day)}</td>
          <td className="text-center" style={{ fontSize: '7.5pt' }}>
            {isHoliday ? t('status_holiday') : t('status_working')}
          </td>

          {/* 6 Headcount Breakdown */}
          <td className="text-right">{formatHeadcount(row.pregnant)}</td>
          <td className="text-right">{formatHeadcount(row.lactating)}</td>
          <td className="text-right bold">{formatHeadcount(row.totalMothers)}</td>
          <td className="text-right">{formatHeadcount(row.boys6m3y)}</td>
          <td className="text-right">{formatHeadcount(row.girls6m3y)}</td>
          <td className="text-right">{formatHeadcount(row.boys3y6y)}</td>
          <td className="text-right">{formatHeadcount(row.girls3y6y)}</td>
          <td className="text-right bold">{formatHeadcount(row.totalChildren)}</td>
          <td className="text-right bold" style={{ backgroundColor: '#f1f5f9' }}>
            {formatHeadcount(row.totalBeneficiaries)}
          </td>

          {/* Commodity Costs */}
          <td className="text-right">{row.vegTotal > 0 ? formatCurrency(row.vegTotal) : '—'}</td>
          <td className="text-right">{row.potatoTotal > 0 ? formatCurrency(row.potatoTotal) : '—'}</td>
          <td className="text-right">{row.eggTotal > 0 ? formatCurrency(row.eggTotal) : '—'}</td>
          <td className="text-right">{row.chatuTotal > 0 ? formatCurrency(row.chatuTotal) : '—'}</td>
          <td className="text-right bold" style={{ backgroundColor: '#f8fafc' }}>
            {formatCurrency(row.dailyTotalClaim)}
          </td>
        </tr>
      );
    });
  };

  const renderSubtotalRow = (label, subtotal) => (
    <tr className="row-subtotal">
      <th colSpan={3} className="text-center bold">{label}</th>
      <th className="text-right">{formatHeadcount(subtotal.pregnant)}</th>
      <th className="text-right">{formatHeadcount(subtotal.lactating)}</th>
      <th className="text-right bold">{formatHeadcount(subtotal.totalMothers)}</th>
      <th className="text-right">{formatHeadcount(subtotal.boys6m3y)}</th>
      <th className="text-right">{formatHeadcount(subtotal.girls6m3y)}</th>
      <th className="text-right">{formatHeadcount(subtotal.boys3y6y)}</th>
      <th className="text-right">{formatHeadcount(subtotal.girls3y6y)}</th>
      <th className="text-right bold">{formatHeadcount(subtotal.totalChildren)}</th>
      <th className="text-right bold">{formatHeadcount(subtotal.totalBeneficiaries)}</th>

      <th className="text-right bold">{formatCurrency(subtotal.vegTotal)}</th>
      <th className="text-right bold">{formatCurrency(subtotal.potatoTotal)}</th>
      <th className="text-right bold">{formatCurrency(subtotal.eggTotal)}</th>
      <th className="text-right bold">{formatCurrency(subtotal.chatuTotal)}</th>
      <th className="text-right bold">{formatCurrency(subtotal.dailyTotalClaim)}</th>
    </tr>
  );

  return (
    <div className="printable-sheet" id="printable-form-2" lang="bn">
      {/* 1. Header Information */}
      <header className="print-header">
        <div className="print-title-box">
          <h1 className="print-main-title">{t('print_form2_title')}</h1>
          <p className="print-sub-title">{t('print_form2_subtitle')}</p>
        </div>

        <div className="print-meta-grid">
          <div className="meta-item">
            <span className="meta-label">{t('profile_centre_no')}:</span>{' '}
            <strong className="meta-val">{profile?.centre_no ? formatDigits(profile.centre_no) : '—'}</strong>
          </div>
          <div className="meta-item">
            <span className="meta-label">{t('profile_centre_name')}:</span>{' '}
            <strong className="meta-val">{profile?.centre_name || '—'}</strong>
          </div>
          <div className="meta-item">
            <span className="meta-label">{t('profile_project_name')}:</span>{' '}
            <span className="meta-val">{profile?.project_name || '—'}</span>
          </div>
          <div className="meta-item">
            <span className="meta-label">{t('profile_worker_name')}:</span>{' '}
            <span className="meta-val">{profile?.worker_name || '—'}</span>
          </div>
          <div className="meta-item">
            <span className="meta-label">{t('config_month')}:</span>{' '}
            <strong className="meta-val">{getMonthName(month)} {formatDigits(year)}</strong>
          </div>
          <div className="meta-item">
            <span className="meta-label">{t('config_rate_status')}:</span>{' '}
            <span className="meta-val">
              {rateStatus === 'CURRENT' ? t('config_rate_current') : t('config_rate_previous')}
            </span>
          </div>
        </div>
      </header>

      {/* 2. Main Three-Section Table */}
      <table className="print-table print-table-f2" aria-label="Form 2 Voucher Cost Claims Table">
        <thead>
          <tr>
            <th rowSpan={2} style={{ width: '38px' }}>{t('table_date')}</th>
            <th rowSpan={2} style={{ width: '42px' }}>{t('table_day')}</th>
            <th rowSpan={2} style={{ width: '40px' }}>{t('table_status')}</th>
            <th colSpan={9}>{t('table_headcount_header')}</th>
            <th colSpan={4}>{t('form2_title')} (₹)</th>
            <th rowSpan={2} style={{ width: '58px' }}>{t('print_claim_rs')}</th>
          </tr>
          <tr>
            {/* Mothers */}
            <th style={{ width: '28px' }} title={t('hc_pregnant')}>{t('hc_pregnant').slice(0, 5)}</th>
            <th style={{ width: '28px' }} title={t('hc_lactating')}>{t('hc_lactating').slice(0, 5)}</th>
            <th style={{ width: '30px' }} title={t('hc_mothers_total')}>{t('hc_mothers_total')}</th>

            {/* Children */}
            <th style={{ width: '28px' }} title="৬ মাস - ৩ বছর সাধারণ">৬-৩ সা:</th>
            <th style={{ width: '28px' }} title="৬ মাস - ৩ বছর অপুষ্ট">৬-৩ অপ:</th>
            <th style={{ width: '28px' }} title="৩ বছর - ৬ বছর সাধারণ">৩-৬ সা:</th>
            <th style={{ width: '28px' }} title="৩ বছর - ৬ বছর অপুষ্ট">৩-৬ অপ:</th>
            <th style={{ width: '30px' }} title={t('hc_children_total')}>{t('hc_children_total')}</th>
            <th style={{ width: '34px' }} title={t('hc_grand_total')}>{t('table_monthly_total')}</th>

            {/* Commodities */}
            <th style={{ width: '45px' }}>{t('form2_vegetables')}</th>
            <th style={{ width: '45px' }}>{t('form2_potato')}</th>
            <th style={{ width: '45px' }}>{t('form2_egg')}</th>
            <th style={{ width: '45px' }}>{t('form2_chatu')}</th>
          </tr>
        </thead>

        <tbody>
          {/* SECTION 1: Monday, Wednesday, Friday (Group 1) */}
          <tr className="section-header-row">
            <td colSpan={17} className="bold section-banner">
              ১. {t('print_sec_group1')} — (আলু + ডিম + ছাতু)
            </td>
          </tr>
          {renderSectionRows(group1Rows)}
          {renderSubtotalRow(t('print_sec_subtotal_g1'), subtotalGroup1)}

          {/* SECTION 2: Tuesday, Thursday, Saturday (Group 2) */}
          <tr className="section-header-row">
            <td colSpan={17} className="bold section-banner">
              ২. {t('print_sec_group2')} — (সবজি + আলু + ডিম)
            </td>
          </tr>
          {renderSectionRows(group2Rows)}
          {renderSubtotalRow(t('print_sec_subtotal_g2'), subtotalGroup2)}

          {/* SECTION 3: Sunday */}
          <tr className="section-header-row">
            <td colSpan={17} className="bold section-banner">
              ৩. {t('print_sec_sunday')}
            </td>
          </tr>
          {renderSectionRows(sundayRows)}
          {renderSubtotalRow(t('print_sec_subtotal_sun'), subtotalSunday)}
        </tbody>

        <tfoot>
          {/* SECTION 4: Monthly Grand Total Claim */}
          <tr className="row-grand-total">
            <th colSpan={3} className="text-center bold">{t('print_grand_total')}</th>
            <th className="text-right">{formatHeadcount(displayGrandTotal.pregnant)}</th>
            <th className="text-right">{formatHeadcount(displayGrandTotal.lactating)}</th>
            <th className="text-right bold">{formatHeadcount(displayGrandTotal.totalMothers)}</th>
            <th className="text-right">{formatHeadcount(displayGrandTotal.boys6m3y)}</th>
            <th className="text-right">{formatHeadcount(displayGrandTotal.girls6m3y)}</th>
            <th className="text-right">{formatHeadcount(displayGrandTotal.boys3y6y)}</th>
            <th className="text-right">{formatHeadcount(displayGrandTotal.girls3y6y)}</th>
            <th className="text-right bold">{formatHeadcount(displayGrandTotal.totalChildren)}</th>
            <th className="text-right bold">{formatHeadcount(displayGrandTotal.totalBeneficiaries)}</th>

            <th className="text-right bold">{formatCurrency(displayGrandTotal.vegTotal)}</th>
            <th className="text-right bold">{formatCurrency(displayGrandTotal.potatoTotal)}</th>
            <th className="text-right bold">{formatCurrency(displayGrandTotal.eggTotal)}</th>
            <th className="text-right bold">{formatCurrency(displayGrandTotal.chatuTotal)}</th>
            <th className="text-right bold" style={{ fontSize: '9pt', color: '#0f172a' }}>
              {formatCurrency(displayGrandTotal.dailyTotalClaim)}
            </th>
          </tr>
        </tfoot>
      </table>

      {/* 3. Footer: Financial Details & Signatures */}
      <footer className="print-footer">
        <div className="bank-details-box">
          <div className="bank-title">{t('print_bank_details')}:</div>
          <div className="bank-grid">
            <div>
              <span>{t('profile_account_no')}:</span>{' '}
              <strong>
                {profile?.bank_account_full
                  ? formatDigits(profile.bank_account_full)
                  : profile?.bank_account_no
                  ? formatDigits(profile.bank_account_no)
                  : profile?.bank_account_number
                  ? formatDigits(profile.bank_account_number)
                  : '—'}
              </strong>
            </div>
            <div>
              <span>{t('profile_bank_name')}:</span>{' '}
              <span>{profile?.bank_name || '—'}</span>
            </div>
            <div>
              <span>{t('profile_branch_name')}:</span>{' '}
              <span>{profile?.bank_branch || '—'}</span>
            </div>
            <div>
              <span>{t('profile_ifsc_code')}:</span>{' '}
              <strong style={{ letterSpacing: '0.5px' }}>{profile?.bank_ifsc || '—'}</strong>
            </div>
          </div>
        </div>

        <div className="signature-area">
          <div className="sig-block">
            <div className="sig-line"></div>
            <div className="sig-title">{t('print_worker_signature')}</div>
          </div>
          <div className="sig-block">
            <div className="sig-line"></div>
            <div className="sig-title">{t('print_date')}</div>
          </div>
        </div>
      </footer>
    </div>
  );
};
