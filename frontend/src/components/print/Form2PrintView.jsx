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
  status = 'DRAFT',
}) => {
  const { t, formatDigits, formatCurrency, formatHeadcount } = useLocale();

  const cleanField = (val) => {
    if (typeof val === 'string') {
      const trimmed = val.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    if (val !== null && val !== undefined) {
      return String(val).trim() || null;
    }
    return null;
  };

  const projectName = cleanField(profile?.project_name);
  const district = cleanField(profile?.district);
  const centreNo = cleanField(profile?.centre_no);
  const gramPanchayat = cleanField(profile?.gram_panchayat);
  const workerName = cleanField(profile?.worker_name);

  const {
    group1Rows,
    subtotalGroup1,
    group2Rows,
    subtotalGroup2,
    grandTotal,
    rateSummary,
  } = partitionForm2IntoSections(dailyRecords || [], form2Daily || []);

  // Reconcile with form2Summary from backend API if available
  const displayGrandTotal = {
    ...grandTotal,
    chatuTotal: form2Summary?.chatu ?? grandTotal.chatuTotal,
    vegTotal: form2Summary?.vegetables ?? grandTotal.vegTotal,
    eggTotal: form2Summary?.egg ?? grandTotal.eggTotal,
    potatoTotal: form2Summary?.potato ?? grandTotal.potatoTotal,
    othersTotal: 0,
    dailyTotalClaim: form2Summary?.total ?? grandTotal.dailyTotalClaim,
  };

  const daysInMonth = new Date(Number(year), Number(month), 0).getDate();
  const yrShort = Number(year) % 100;
  const startDateStr = `${formatDigits(1)}.${formatDigits(Number(month))}.${formatDigits(yrShort)}`;
  const endDateStr = `${formatDigits(daysInMonth)}.${formatDigits(Number(month))}.${formatDigits(yrShort)}`;
  const totalClaimDays = rateSummary?.totalDays ?? (group1Rows.length + group2Rows.length);
  const totalBeneficiariesCount = rateSummary?.totalBeneficiaries ?? displayGrandTotal.totalBeneficiaries;

  const formatDateShort = (dateStr) => {
    if (!dateStr) return '';
    const parts = dateStr.split('-');
    if (parts.length !== 3) return dateStr;
    const d = Number(parts[2]);
    const m = Number(parts[1]);
    const y = Number(parts[0]) % 100;
    return `${formatDigits(d)}.${formatDigits(m)}.${formatDigits(y)}`;
  };

  const renderSectionRows = (rows) => {
    return rows.map((row) => {
      return (
        <tr key={row.date}>
          <td className="text-center font-bold">{formatDateShort(row.date)}</td>

          {/* Mothers */}
          <td className="text-right">{formatHeadcount(row.pregnant)}</td>
          <td className="text-right">{formatHeadcount(row.lactating)}</td>
          <td className="text-right font-bold">{formatHeadcount(row.totalMothers)}</td>

          {/* Children Breakdown */}
          <td className="text-right">{formatHeadcount(row.boys6m3y)}</td>
          <td className="text-right">{formatHeadcount(row.girls6m3y)}</td>
          <td className="text-right">{formatHeadcount(row.boys3y6y)}</td>
          <td className="text-right">{formatHeadcount(row.girls3y6y)}</td>

          {/* Total Children & Beneficiaries */}
          <td className="text-right font-bold">{formatHeadcount(row.totalChildren)}</td>
          <td className="text-right font-bold bg-muted">{formatHeadcount(row.totalBeneficiaries)}</td>

          {/* Commodity Amounts (Physical order: Chatu, Veg, Egg, Potato, Others, Total) */}
          <td className="text-right">{row.chatuTotal > 0 ? formatCurrency(row.chatuTotal) : '—'}</td>
          <td className="text-right">{row.vegTotal > 0 ? formatCurrency(row.vegTotal) : '—'}</td>
          <td className="text-right">{row.eggTotal > 0 ? formatCurrency(row.eggTotal) : '—'}</td>
          <td className="text-right">{row.potatoTotal > 0 ? formatCurrency(row.potatoTotal) : '—'}</td>
          <td className="text-center text-muted">—</td>
          <td className="text-right font-bold bg-highlight">{formatCurrency(row.dailyTotalClaim)}</td>
        </tr>
      );
    });
  };

  const renderSubtotalRow = (daysCount, subtotal, isGroup1) => (
    <tr className="f2-subtotal-row">
      <td className="text-center font-bold">
        {t('table_total_days') || 'মোট দিন'} {formatDigits(daysCount)}
      </td>
      <td className="text-right">{formatHeadcount(subtotal.pregnant)}</td>
      <td className="text-right">{formatHeadcount(subtotal.lactating)}</td>
      <td className="text-right font-bold">{formatHeadcount(subtotal.totalMothers)}</td>

      <td className="text-right">{formatHeadcount(subtotal.boys6m3y)}</td>
      <td className="text-right">{formatHeadcount(subtotal.girls6m3y)}</td>
      <td className="text-right">{formatHeadcount(subtotal.boys3y6y)}</td>
      <td className="text-right">{formatHeadcount(subtotal.girls3y6y)}</td>

      <td className="text-right font-bold">{formatHeadcount(subtotal.totalChildren)}</td>
      <td className="text-right font-bold bg-muted">{formatHeadcount(subtotal.totalBeneficiaries)}</td>

      <td className="text-right font-bold">{isGroup1 ? formatCurrency(subtotal.chatuTotal) : '—'}</td>
      <td className="text-right font-bold">{!isGroup1 ? formatCurrency(subtotal.vegTotal) : '—'}</td>
      <td className="text-right font-bold">{formatCurrency(subtotal.eggTotal)}</td>
      <td className="text-right font-bold">{formatCurrency(subtotal.potatoTotal)}</td>
      <td className="text-center text-muted font-bold">—</td>
      <td className="text-right font-bold bg-highlight">{formatCurrency(subtotal.dailyTotalClaim)}</td>
    </tr>
  );

  return (
    <div className="printable-sheet print-portrait-sheet" id="printable-form-2" lang="bn">
      {status === 'DRAFT' && (
        <div className="print-watermark" aria-hidden="true">
          {t('watermark_draft')}
        </div>
      )}
      <style>{`
        @page {
          size: A4 portrait;
          margin: 6mm;
        }
      `}</style>

      {/* 1. Header Information */}
      <header className="f2-header">
        <div className="f2-top-meta">
          <span>S. V. No.- ________</span>
          <span>গ্রাম পঞ্চায়েতঃ {gramPanchayat || '________________'}</span>
          <span>আঃ কেন্দ্র নং- {centreNo ? formatDigits(centreNo) : '________'}</span>
          <span>বিল নং- ________</span>
        </div>

        <div className="f2-title-block">
          <div className="f2-voucher-title" style={{ fontSize: '7.5pt', fontWeight: 700, color: '#334155', marginBottom: '1mm' }}>
            মাসিক প্রাত্যহিক খরচের ভাউচার (ফরম ২) / MONTHLY CONTINGENT VOUCHER (FORM 2)
          </div>
          <h1 className="f2-main-title">মাননীয় শিশু বিকাশ প্রকল্প আধিকারিক সমীপেষু</h1>
          <p className="f2-sub-title">
            {projectName ? `${projectName}, ` : '________________, '}
            {district || '________________'}
          </p>
          <div>
            <span className="f2-subject-pill">বিষয়-সব্জী, ডিম খরচ প্রাপ্তির আবেদন</span>
          </div>
        </div>
      </header>

      {/* 2. Declaration Paragraph */}
      <section className="f2-declaration" aria-label="Official Declaration">
        <div className="f2-declaration-text">
          মহাশয় / মহাশয়া,
          <br />
          আমার কেন্দ্রে {formatDigits(year)} সালের {startDateStr} হইতে {endDateStr} পর্যন্ত {formatDigits(totalClaimDays)} দিনের মোট {formatDigits(totalBeneficiariesCount)} জনের সব্জী এবং ডিম বাবদ প্রাত্যহিক খরচের হিসাব দেখন হইল। উক্ত খাদ্য বাবদ মোট {formatCurrency(displayGrandTotal.dailyTotalClaim)} টাকা আমি ব্যক্তিগত খাতে খরচ করিয়াছি। খরচের বিবরণ অপর পৃষ্ঠায় দেওয়া হইল। উক্ত টাকা আমাকে দেওয়া হউক।
        </div>
        <div className="f2-declaration-aside">
          <div>আপাততঃ কিস্তিতে-</div>
          <div style={{ marginTop: '3px' }}>
            অঙ্গনওয়াড়ী কর্মীঃ {workerName || '________________'}
          </div>
        </div>
      </section>

      {/* 3. Rate and Attendance Summary Box */}
      <section className="f2-rate-summary-box" aria-label="Rate and Schedule Summary">
        <div className="f2-rate-guidelines">
          <div className="font-bold" style={{ marginBottom: '2px' }}>সরকারী আদেশে প্রাত্যহিক খরচের নির্দেশ</div>
          <div>• গর্ভবতী ও প্রসূতি মা দৈনিক মাথা পিছু</div>
          <div>• অপুষ্ট শিশু (৩য় ও ৪র্থ ধাপ)</div>
          <div>• অন্যান্য শিশু</div>
        </div>

        <div className="f2-rate-table-container">
          <table className="f2-rate-table">
            <thead>
              <tr>
                <th>বার</th>
                <th>মোট দিন</th>
                <th>মোট গর্ভবতী ও প্রসূতি মা</th>
                <th>মোট শিশু (6M-6Y)</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="font-bold text-center">সোম, বুধ, শুক্র</td>
                <td className="text-center">{formatDigits(rateSummary?.group1?.days ?? group1Rows.length)}</td>
                <td className="text-center">{formatHeadcount(rateSummary?.group1?.mothers ?? subtotalGroup1.totalMothers)}</td>
                <td className="text-center">{formatHeadcount(rateSummary?.group1?.children ?? subtotalGroup1.totalChildren)}</td>
              </tr>
              <tr>
                <td className="font-bold text-center">মঙ্গল, বৃহঃ, শনি</td>
                <td className="text-center">{formatDigits(rateSummary?.group2?.days ?? group2Rows.length)}</td>
                <td className="text-center">{formatHeadcount(rateSummary?.group2?.mothers ?? subtotalGroup2.totalMothers)}</td>
                <td className="text-center">{formatHeadcount(rateSummary?.group2?.children ?? subtotalGroup2.totalChildren)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* 4. Main 16-Column Voucher Table */}
      <table className="f2-table" aria-label="Form 2 Main Voucher Table">
        <thead>
          <tr>
            <th rowSpan={2} style={{ width: '13mm' }}>তারিখ</th>
            <th colSpan={3}>গর্ভবতী ও প্রসূতি মা</th>
            <th colSpan={2}>৬ মাস - ৩ বছর</th>
            <th colSpan={2}>৩ বছর - ৬ বছর</th>
            <th rowSpan={2} style={{ width: '8.5mm' }}>মোট শিশু</th>
            <th rowSpan={2} style={{ width: '9.5mm' }}>মোট সংখ্যা মা+শিশু</th>
            <th colSpan={5}>খাদ্যসামগ্রী ক্রয় বাবদ খরচের বিবরণ (₹)</th>
            <th rowSpan={2} style={{ width: '18mm' }}>মোট টাকা</th>
          </tr>
          <tr>
            {/* Mothers breakdown */}
            <th style={{ width: '7mm' }}>গর্ভবতী</th>
            <th style={{ width: '7mm' }}>প্রসূতি</th>
            <th style={{ width: '7.5mm' }}>মোট মা</th>

            {/* Children breakdown */}
            <th style={{ width: '7mm' }}>বালক</th>
            <th style={{ width: '7mm' }}>বালিকা</th>
            <th style={{ width: '7mm' }}>বালক</th>
            <th style={{ width: '7mm' }}>বালিকা</th>

            {/* Commodities (Physical order) */}
            <th style={{ width: '13.5mm' }}>ছাতু</th>
            <th style={{ width: '12.5mm' }}>সব্জী</th>
            <th style={{ width: '14mm' }}>ডিম</th>
            <th style={{ width: '13mm' }}>আলু</th>
            <th style={{ width: '10mm' }}>অন্যান্য</th>
          </tr>
        </thead>

        <tbody>
          {/* SECTION 1: Monday, Wednesday, Friday (Group 1) */}
          {renderSectionRows(group1Rows)}
          {renderSubtotalRow(rateSummary?.group1?.days ?? group1Rows.length, subtotalGroup1, true)}

          {/* SECTION 2: Tuesday, Thursday, Saturday and Working Sundays (Group 2) */}
          {renderSectionRows(group2Rows)}
          {renderSubtotalRow(rateSummary?.group2?.days ?? group2Rows.length, subtotalGroup2, false)}
        </tbody>

        <tfoot>
          <tr className="f2-grand-total-row">
            <th className="text-center font-bold">মোট</th>
            <th className="text-right">{formatHeadcount(displayGrandTotal.pregnant)}</th>
            <th className="text-right">{formatHeadcount(displayGrandTotal.lactating)}</th>
            <th className="text-right font-bold">{formatHeadcount(displayGrandTotal.totalMothers)}</th>

            <th className="text-right">{formatHeadcount(displayGrandTotal.boys6m3y)}</th>
            <th className="text-right">{formatHeadcount(displayGrandTotal.girls6m3y)}</th>
            <th className="text-right">{formatHeadcount(displayGrandTotal.boys3y6y)}</th>
            <th className="text-right">{formatHeadcount(displayGrandTotal.girls3y6y)}</th>

            <th className="text-right font-bold">{formatHeadcount(displayGrandTotal.totalChildren)}</th>
            <th className="text-right font-bold bg-muted">{formatHeadcount(displayGrandTotal.totalBeneficiaries)}</th>

            <th className="text-right font-bold">{formatCurrency(displayGrandTotal.chatuTotal)}</th>
            <th className="text-right font-bold">{formatCurrency(displayGrandTotal.vegTotal)}</th>
            <th className="text-right font-bold">{formatCurrency(displayGrandTotal.eggTotal)}</th>
            <th className="text-right font-bold">{formatCurrency(displayGrandTotal.potatoTotal)}</th>
            <th className="text-center text-muted font-bold">—</th>
            <th className="text-right font-bold bg-highlight" style={{ fontSize: '7.5pt' }}>
              {formatCurrency(displayGrandTotal.dailyTotalClaim)}
            </th>
          </tr>
        </tfoot>
      </table>

      {/* 5. Footer: Tripartite Verification and Passing Order */}
      <footer className="f2-footer">
        <div className="f2-footer-col f2-col-supervisor">
          <div className="font-bold">Certified that:-</div>
          <ol style={{ paddingLeft: '11px', margin: '1px 0' }}>
            <li>The Claim was not drawn before.</li>
            <li>The amount claimed in this bill is consistant with the expense admissibility as per G.O. and all items purchased are entered in the purchase Register. All Records have been checked and found correct.</li>
            <li>The bill may be passed for payment of Rs.- ___________</li>
          </ol>
          <div style={{ marginTop: '2px' }}>(Rupees ____________________________________________)</div>
          <div className="f2-sig-space" style={{ marginTop: '10px' }}>
            <div className="f2-sig-line"></div>
            <div className="font-bold text-center">SUPERVISOR</div>
          </div>
        </div>

        <div className="f2-footer-col f2-col-cdpo">
          <div className="font-bold">Passed for payment of Rs.- ____________________</div>
          <div style={{ margin: '2px 0' }}>
            (Rupees- __________________________________________________________________________-only)
          </div>
          <div className="f2-sig-space" style={{ marginTop: '14px', textAlign: 'center' }}>
            <div className="font-bold">Child Development Project Officer,</div>
            <div>{projectName ? `${projectName}, ` : '________________, '}</div>
            <div>{district || '________________'}</div>
          </div>
        </div>

        <div className="f2-footer-col f2-col-aww">
          <div className="font-bold">মোট টাকা- {formatCurrency(displayGrandTotal.dailyTotalClaim)}</div>
          <div style={{ margin: '2px 0' }}>(Rupees _____________________________________)</div>
          <div style={{ marginTop: '4px' }}>________________________ বুঝিয়া পাইলাম</div>
          <div className="f2-sig-space" style={{ marginTop: '14px', textAlign: 'center' }}>
            <div className="f2-sig-line"></div>
            <div className="font-bold">অঙ্গনওয়াড়ী কর্মীর সহি</div>
          </div>
        </div>
      </footer>
    </div>
  );
};
