import React from 'react';
import { useLocale } from '../../context/LocaleContext';
import { mergeForm1DailyRows } from '../../utils/printCalculations';

export const Form1PrintView = ({
  month,
  year,
  openingStock,
  dailyRecords,
  profile,
  form1Summary,
  form1Daily,
  status = 'DRAFT',
}) => {
  const { t, getMonthName, formatDigits, formatQty, formatHeadcount } = useLocale();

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

  const resolveUnit = (key, fallback) => {
    const val = t(key);
    return !val || val === key ? fallback : val;
  };

  const unitKg = resolveUnit('unit_kg', 'কেজি');
  const unitMl = resolveUnit('unit_ml', 'মিলি');

  const centreName = cleanField(profile?.centre_name);
  const centreNo = cleanField(profile?.centre_no);
  const projectName = cleanField(profile?.project_name);
  const gramPanchayat = cleanField(profile?.gram_panchayat);
  const workerName = cleanField(profile?.worker_name);

  const rows = mergeForm1DailyRows(dailyRecords || [], form1Daily || [], openingStock);

  // Monthly aggregated totals
  const totalMothers = rows.reduce((sum, r) => sum + r.mothers, 0);
  const totalChildren = rows.reduce((sum, r) => sum + r.children, 0);

  const totalRiceRec = rows.reduce((sum, r) => sum + (r.riceReceived > 0 ? r.riceReceived : 0), 0);
  const totalRiceSignedLoan = rows.reduce((sum, r) => sum + (r.riceReceived < 0 ? Math.abs(r.riceReceived) : 0), 0);
  const totalRiceLoan = rows.reduce((sum, r) => sum + (r.riceLoan || 0), 0);
  const totalRiceUsed = (form1Summary?.rice?.used ?? rows.reduce((sum, r) => sum + r.riceUsed, 0)) + totalRiceLoan + totalRiceSignedLoan;
  const finalRiceBalance = totalRiceLoan > 0
    ? (rows.length > 0 ? rows[rows.length - 1].riceBalance : 0)
    : (form1Summary?.rice?.remaining ?? (rows.length > 0 ? rows[rows.length - 1].riceBalance : 0));

  const totalDalRec = rows.reduce((sum, r) => sum + (r.dalReceived > 0 ? r.dalReceived : 0), 0);
  const totalDalSignedLoan = rows.reduce((sum, r) => sum + (r.dalReceived < 0 ? Math.abs(r.dalReceived) : 0), 0);
  const totalDalLoan = rows.reduce((sum, r) => sum + (r.dalLoan || 0), 0);
  const totalDalUsed = (form1Summary?.dal?.used ?? rows.reduce((sum, r) => sum + r.dalUsed, 0)) + totalDalLoan + totalDalSignedLoan;
  const finalDalBalance = totalDalLoan > 0
    ? (rows.length > 0 ? rows[rows.length - 1].dalBalance : 0)
    : (form1Summary?.dal?.remaining ?? (rows.length > 0 ? rows[rows.length - 1].dalBalance : 0));

  const totalOilRec = rows.reduce((sum, r) => sum + (r.oilReceived > 0 ? r.oilReceived : 0), 0);
  const totalOilSignedLoan = rows.reduce((sum, r) => sum + (r.oilReceived < 0 ? Math.abs(r.oilReceived) : 0), 0);
  const totalOilLoan = rows.reduce((sum, r) => sum + (r.oilLoan || 0), 0);
  const totalOilUsed = (form1Summary?.oil?.used ?? rows.reduce((sum, r) => sum + r.oilUsed, 0)) + totalOilLoan + totalOilSignedLoan;
  const finalOilBalance = totalOilLoan > 0
    ? (rows.length > 0 ? rows[rows.length - 1].oilBalance : 0)
    : (form1Summary?.oil?.remaining ?? (rows.length > 0 ? rows[rows.length - 1].oilBalance : 0));

  const totalSaltRec = rows.reduce((sum, r) => sum + (r.saltReceived > 0 ? r.saltReceived : 0), 0);
  const totalSaltSignedLoan = rows.reduce((sum, r) => sum + (r.saltReceived < 0 ? Math.abs(r.saltReceived) : 0), 0);
  const totalSaltLoan = rows.reduce((sum, r) => sum + (r.saltLoan || 0), 0);
  const totalSaltUsed = (form1Summary?.salt?.used ?? rows.reduce((sum, r) => sum + (r.saltUsed || 0), 0)) + totalSaltLoan + totalSaltSignedLoan;
  const finalSaltBalance = totalSaltLoan > 0
    ? (rows.length > 0 ? (rows[rows.length - 1].saltBalance || 0) : 0)
    : (form1Summary?.salt?.remaining ?? (rows.length > 0 ? (rows[rows.length - 1].saltBalance || 0) : 0));

  const hasDeficit = finalRiceBalance < 0 || finalDalBalance < 0 || finalOilBalance < 0 || finalSaltBalance < 0;

  return (
    <div className="printable-sheet print-landscape-sheet" id="printable-form-1" lang="bn">
      {status === 'DRAFT' && (
        <div className="print-watermark" aria-hidden="true">
          {t('watermark_draft')}
        </div>
      )}
      <style>{`
        @page {
          size: A4 landscape;
          margin: 6mm;
        }
      `}</style>

      {/* 1. Header Information */}
      <header className="f1-header">
        <div className="f1-title-block">
          <h1 className="f1-main-title">অঙ্গনওয়াড়ী কেন্দ্র স্তরে মাসিক প্রাপ্তি ও খরচের হিসাব রেজিষ্টার</h1>
          <p className="f1-sub-title">ফরম ১ — খাদ্যসামগ্রীর মাসিক মজুত খতিয়ান (চাল, মসুর ডাল, সরিষার তেল ও নুন)</p>
        </div>

        <div className="f1-meta-grid">
          <div className="f1-meta-item">
            <span className="f1-meta-label">কেন্দ্রের নামঃ</span>{' '}
            <strong>{centreName || '—'}</strong>
          </div>
          <div className="f1-meta-item">
            <span className="f1-meta-label">আঃ কেন্দ্র নংঃ</span>{' '}
            <strong>{centreNo ? formatDigits(centreNo) : '—'}</strong>
          </div>
          <div className="f1-meta-item">
            <span className="f1-meta-label">প্রকল্পঃ</span>{' '}
            <span>{projectName || '—'}</span>
          </div>
          <div className="f1-meta-item">
            <span className="f1-meta-label">গ্রাম পঞ্চায়েতঃ</span>{' '}
            <span>{gramPanchayat || '—'}</span>
          </div>
          <div className="f1-meta-item">
            <span className="f1-meta-label">মাস ও বছরঃ</span>{' '}
            <strong>{getMonthName(month)} {formatDigits(year)}</strong>
          </div>
          <div className="f1-meta-item">
            <span className="f1-meta-label">কর্মীর নামঃ</span>{' '}
            <span>{workerName || '—'}</span>
          </div>
        </div>
      </header>

      {/* 2. Opening Stock Summary Box */}
      <section className="f1-opening-bar" aria-label="মাসিক প্রারম্ভিক মজুত">
        <div className="f1-opening-title">মাসিক প্রারম্ভিক মজুত (Opening Stock):</div>
        <div className="f1-opening-items">
          <span className="f1-op-item">
            চাল: <strong>{formatQty(openingStock?.rice || 0, 3)} {unitKg}</strong>
          </span>
          <span className="f1-op-item">
            মসুর ডাল: <strong>{formatQty(openingStock?.dal || 0, 3)} {unitKg}</strong>
          </span>
          <span className="f1-op-item">
            সরিষার তেল: <strong>{formatDigits(Math.round(openingStock?.oil || 0))} {unitMl}</strong>
          </span>
          <span className="f1-op-item">
            নুন: <strong>{formatQty(openingStock?.salt || 0, 3)} {unitKg}</strong>
          </span>
        </div>
      </section>

      {/* 3. 13-Column Commodity Stock Table */}
      <table className="f1-table" aria-label="Form 1 Monthly Commodity Stock Register Table">
        <thead>
          <tr className="f1-thead-lvl1">
            <th rowSpan={2} style={{ width: '11mm' }}>তারিখ</th>
            <th colSpan={4} style={{ width: '58mm' }}>POSHAN Tracker অনুযায়ী উপস্থিতি</th>
            <th colSpan={2} style={{ width: '52mm' }}>পণ্য ১ (চাল - কেজি)</th>
            <th colSpan={2} style={{ width: '52mm' }}>পণ্য ২ (মসুর ডাল - কেজি)</th>
            <th colSpan={2} style={{ width: '52mm' }}>পণ্য ৩ (সরিষার তেল - মিলি)</th>
            <th colSpan={2} style={{ width: '52mm' }}>পণ্য ৪ (নুন - কেজি)</th>
          </tr>
          <tr className="f1-thead-lvl2">
            <th style={{ width: '14mm' }} title="Morning Snacks (6M-6Y)">প্রাতঃরাশ<br />(৬ম-৬ব)</th>
            <th style={{ width: '15mm' }} title="HCM (6M-6Y)">গরম রান্না<br />(৬ম-৬ব)</th>
            <th style={{ width: '15mm' }} title="HCM Mothers">গর্ভবতী ও<br />প্রসূতি মা</th>
            <th style={{ width: '14mm' }} title="THR (SAM+SUW)">THR<br />(SAM+SUW)</th>

            <th style={{ width: '26mm' }}>মজুত (সেদিনের প্রাপ্তিসহ)</th>
            <th style={{ width: '26mm' }}>ব্যয় (অন্য AWC-তে ঋণসহ)</th>

            <th style={{ width: '26mm' }}>মজুত (সেদিনের প্রাপ্তিসহ)</th>
            <th style={{ width: '26mm' }}>ব্যয় (অন্য AWC-তে ঋণসহ)</th>

            <th style={{ width: '26mm' }}>মজুত (সেদিনের প্রাপ্তিসহ)</th>
            <th style={{ width: '26mm' }}>ব্যয় (অন্য AWC-তে ঋণসহ)</th>

            <th style={{ width: '26mm' }}>মজুত (সেদিনের প্রাপ্তিসহ)</th>
            <th style={{ width: '26mm' }}>ব্যয় (অন্য AWC-তে ঋণসহ)</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const dayNum = Number(row.date.split('-')[2]);
            const isSunday = row.day === 0;
            const isHoliday = row.status === 'HOLIDAY';

            if (isHoliday && isSunday) {
              return (
                <tr key={row.date} className="f1-row-holiday f1-row-sunday">
                  <td className="text-center font-bold">{formatDigits(dayNum)}</td>
                  <td colSpan={4} className="f1-cell-sunday text-center font-bold">
                    S U N D A Y
                  </td>
                  <td className={`text-right font-bold ${row.riceBalance < 0 ? 'text-danger' : ''}`}>
                    {formatQty(row.riceBalance, 3)}
                  </td>
                  <td className="text-center text-muted">—</td>

                  <td className={`text-right font-bold ${row.dalBalance < 0 ? 'text-danger' : ''}`}>
                    {formatQty(row.dalBalance, 3)}
                  </td>
                  <td className="text-center text-muted">—</td>

                  <td className={`text-right font-bold ${row.oilBalance < 0 ? 'text-danger' : ''}`}>
                    {formatDigits(row.oilBalance)}
                  </td>
                  <td className="text-center text-muted">—</td>

                  <td className={`text-right font-bold ${row.saltBalance < 0 ? 'text-danger' : ''}`}>
                    {formatQty(row.saltBalance, 3)}
                  </td>
                  <td className="text-center text-muted">—</td>
                </tr>
              );
            }

            if (isHoliday) {
              const holidayLabel = row.holidayOccasion || t('status_holiday') || 'Holiday';
              return (
                <tr key={row.date} className="f1-row-holiday f1-row-gazetted">
                  <td className="text-center font-bold">{formatDigits(dayNum)}</td>
                  <td colSpan={4} className="f1-cell-holiday text-center font-bold" title={holidayLabel}>
                    {holidayLabel}
                  </td>
                  <td className={`text-right font-bold ${row.riceBalance < 0 ? 'text-danger' : ''}`}>
                    {formatQty(row.riceBalance, 3)}
                  </td>
                  <td className="text-center text-muted">—</td>

                  <td className={`text-right font-bold ${row.dalBalance < 0 ? 'text-danger' : ''}`}>
                    {formatQty(row.dalBalance, 3)}
                  </td>
                  <td className="text-center text-muted">—</td>

                  <td className={`text-right font-bold ${row.oilBalance < 0 ? 'text-danger' : ''}`}>
                    {formatDigits(row.oilBalance)}
                  </td>
                  <td className="text-center text-muted">—</td>

                  <td className={`text-right font-bold ${row.saltBalance < 0 ? 'text-danger' : ''}`}>
                    {formatQty(row.saltBalance, 3)}
                  </td>
                  <td className="text-center text-muted">—</td>
                </tr>
              );
            }

            return (
              <tr key={row.date} className={isSunday ? 'f1-row-working-sunday' : ''}>
                <td className="text-center font-bold">{formatDigits(dayNum)}</td>

                <td className="text-center text-muted">—</td>
                <td className="text-right">{formatHeadcount(row.children)}</td>
                <td className="text-right">{formatHeadcount(row.mothers)}</td>
                <td className="text-center text-muted">—</td>

                <td className={`text-right font-bold ${row.riceBalance < 0 ? 'text-danger' : ''}`}>
                  {formatQty(row.riceBalance, 3)}
                </td>
                <td className="text-right">
                  {(row.riceTotalUsed ?? row.riceUsed) > 0 ? formatQty(row.riceTotalUsed ?? row.riceUsed, 3) : '0'}
                </td>

                <td className={`text-right font-bold ${row.dalBalance < 0 ? 'text-danger' : ''}`}>
                  {formatQty(row.dalBalance, 3)}
                </td>
                <td className="text-right">
                  {(row.dalTotalUsed ?? row.dalUsed) > 0 ? formatQty(row.dalTotalUsed ?? row.dalUsed, 3) : '0'}
                </td>

                <td className={`text-right font-bold ${row.oilBalance < 0 ? 'text-danger' : ''}`}>
                  {formatDigits(row.oilBalance)}
                </td>
                <td className="text-right">
                  {(row.oilTotalUsed ?? row.oilUsed) > 0 ? formatDigits(row.oilTotalUsed ?? row.oilUsed) : '0'}
                </td>

                <td className={`text-right font-bold ${row.saltBalance < 0 ? 'text-danger' : ''}`}>
                  {formatQty(row.saltBalance, 3)}
                </td>
                <td className="text-right">
                  {(row.saltTotalUsed ?? row.saltUsed) > 0 ? formatQty(row.saltTotalUsed ?? row.saltUsed, 3) : '0'}
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="f1-total-row">
            <th className="text-center font-bold">মোট</th>
            <th className="text-center text-muted">—</th>
            <th className="text-right font-bold">{formatHeadcount(totalChildren)}</th>
            <th className="text-right font-bold">{formatHeadcount(totalMothers)}</th>
            <th className="text-center text-muted">—</th>

            <th className={`text-right font-bold ${finalRiceBalance < 0 ? 'text-danger' : ''}`}>
              {formatQty(finalRiceBalance, 3)}
            </th>
            <th className="text-right font-bold">{formatQty(totalRiceUsed, 3)}</th>

            <th className={`text-right font-bold ${finalDalBalance < 0 ? 'text-danger' : ''}`}>
              {formatQty(finalDalBalance, 3)}
            </th>
            <th className="text-right font-bold">{formatQty(totalDalUsed, 3)}</th>

            <th className={`text-right font-bold ${finalOilBalance < 0 ? 'text-danger' : ''}`}>
              {formatDigits(finalOilBalance)}
            </th>
            <th className="text-right font-bold">{formatDigits(totalOilUsed)}</th>

            <th className={`text-right font-bold ${finalSaltBalance < 0 ? 'text-danger' : ''}`}>
              {formatQty(finalSaltBalance, 3)}
            </th>
            <th className="text-right font-bold">{formatQty(totalSaltUsed, 3)}</th>
          </tr>
        </tfoot>
      </table>

      {/* 4. Closing Balance & Signatures Footer */}
      <footer className="f1-footer">
        <div className="f1-closing-summary">
          {(totalRiceRec > 0 || totalDalRec > 0 || totalOilRec > 0 || totalSaltRec > 0) && (
            <div
              className="f1-receipts-summary"
              style={{ marginBottom: '1.2mm', display: 'flex', flexWrap: 'wrap', gap: '6mm', alignItems: 'baseline' }}
            >
              <span className="f1-closing-title">মাসে মোট প্রাপ্তি (Total Receipts):</span>
              <span>
                চাল: <strong>+{formatQty(totalRiceRec, 3)} {unitKg}</strong>
              </span>
              <span>
                মসুর ডাল: <strong>+{formatQty(totalDalRec, 3)} {unitKg}</strong>
              </span>
              <span>
                সরিষার তেল: <strong>+{formatDigits(totalOilRec)} {unitMl}</strong>
              </span>
              <span>
                নুন: <strong>+{formatQty(totalSaltRec, 3)} {unitKg}</strong>
              </span>
            </div>
          )}
          <div className="f1-closing-title">মাসান্তে চূড়ান্ত অবশিষ্ট মজুত (Closing Balance):</div>
          <div className="f1-closing-grid">
            <span className={finalRiceBalance < 0 ? 'text-danger' : ''}>
              চাল: <strong>{formatQty(finalRiceBalance, 3)} {unitKg}</strong>
            </span>
            <span className={finalDalBalance < 0 ? 'text-danger' : ''}>
              মসুর ডাল: <strong>{formatQty(finalDalBalance, 3)} {unitKg}</strong>
            </span>
            <span className={finalOilBalance < 0 ? 'text-danger' : ''}>
              সরিষার তেল: <strong>{formatDigits(finalOilBalance)} {unitMl}</strong>
            </span>
            <span className={finalSaltBalance < 0 ? 'text-danger' : ''}>
              নুন: <strong>{formatQty(finalSaltBalance, 3)} {unitKg}</strong>
            </span>
          </div>
          {hasDeficit && (
            <div className="f1-deficit-notice">
              * {t('form1_status_deficit') || 'মজুত ঘাটতি'} ({t('warning_stock_deficit_note') || 'মজুত ঘাটতি পরিলক্ষিত হয়েছে'})
            </div>
          )}
        </div>

        <div className="f1-signature-area">
          <div className="f1-sig-block">
            <div className="f1-sig-line"></div>
            <div className="f1-sig-title">পরিদর্শিকা / সুপারভাইজারের স্বাক্ষর</div>
          </div>
          <div className="f1-sig-block">
            <div className="f1-sig-line"></div>
            <div className="f1-sig-title">অঙ্গনওয়াড়ী কর্মীর স্বাক্ষর ও তারিখ</div>
          </div>
        </div>
      </footer>
    </div>
  );
};
