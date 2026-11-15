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
}) => {
  const { t, getMonthName, getDayShortName, formatDigits, formatQty, formatHeadcount } = useLocale();

  const rows = mergeForm1DailyRows(dailyRecords || [], form1Daily || []);

  // Monthly aggregated totals
  const totalMothers = rows.reduce((sum, r) => sum + r.mothers, 0);
  const totalChildren = rows.reduce((sum, r) => sum + r.children, 0);
  const totalBeneficiaries = rows.reduce((sum, r) => sum + r.totalBeneficiaries, 0);

  const totalRiceRec = rows.reduce((sum, r) => sum + r.riceReceived, 0);
  const totalRiceUsed = form1Summary?.rice?.used ?? rows.reduce((sum, r) => sum + r.riceUsed, 0);
  const finalRiceBalance = form1Summary?.rice?.remaining ?? (rows.length > 0 ? rows[rows.length - 1].riceBalance : 0);

  const totalDalRec = rows.reduce((sum, r) => sum + r.dalReceived, 0);
  const totalDalUsed = form1Summary?.dal?.used ?? rows.reduce((sum, r) => sum + r.dalUsed, 0);
  const finalDalBalance = form1Summary?.dal?.remaining ?? (rows.length > 0 ? rows[rows.length - 1].dalBalance : 0);

  const totalOilRec = rows.reduce((sum, r) => sum + r.oilReceived, 0);
  const totalOilUsed = form1Summary?.oil?.used ?? rows.reduce((sum, r) => sum + r.oilUsed, 0);
  const finalOilBalance = form1Summary?.oil?.remaining ?? (rows.length > 0 ? rows[rows.length - 1].oilBalance : 0);

  const totalSaltRec = rows.reduce((sum, r) => sum + r.saltReceived, 0);
  const totalSaltUsed = form1Summary?.salt?.used ?? rows.reduce((sum, r) => sum + r.saltUsed, 0);
  const finalSaltBalance = form1Summary?.salt?.remaining ?? (rows.length > 0 ? rows[rows.length - 1].saltBalance : 0);

  const hasDeficit = finalRiceBalance < 0 || finalDalBalance < 0 || finalOilBalance < 0 || finalSaltBalance < 0;

  return (
    <div className="printable-sheet" id="printable-form-1" lang="bn">
      {/* 1. Header Information */}
      <header className="print-header">
        <div className="print-title-box">
          <h1 className="print-main-title">{t('print_form1_title')}</h1>
          <p className="print-sub-title">{t('print_form1_subtitle')}</p>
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
            <span className="meta-label">{t('profile_gram_panchayat')}:</span>{' '}
            <span className="meta-val">{profile?.gram_panchayat || '—'}</span>
          </div>
        </div>
      </header>

      {/* 2. Opening Stock Summary Box */}
      <section className="print-opening-stock-box" aria-label="Opening Stock Summary">
        <div className="stock-title">{t('print_opening_stock')}:</div>
        <div className="stock-item">
          <span>{t('stock_rice')}:</span>{' '}
          <strong>{formatQty(openingStock?.rice || 0, 3)} {t('unit_kg')}</strong>
        </div>
        <div className="stock-item">
          <span>{t('stock_dal')}:</span>{' '}
          <strong>{formatQty(openingStock?.dal || 0, 3)} {t('unit_kg')}</strong>
        </div>
        <div className="stock-item">
          <span>{t('stock_oil')}:</span>{' '}
          <strong>{formatDigits(Math.round(openingStock?.oil || 0))} {t('unit_ml')}</strong>
        </div>
        <div className="stock-item">
          <span>{t('stock_salt')}:</span>{' '}
          <strong>{formatQty(openingStock?.salt || 0, 3)} {t('unit_kg')}</strong>
        </div>
      </section>

      {/* 3. Daily Records Table */}
      <table className="print-table print-table-f1" aria-label="Form 1 Commodity Stock Register Table">
        <thead>
          <tr>
            <th rowSpan={2} style={{ width: '40px' }}>{t('table_date')}</th>
            <th rowSpan={2} style={{ width: '42px' }}>{t('table_day')}</th>
            <th colSpan={3}>{t('table_headcount_header')}</th>
            <th colSpan={3}>{t('stock_rice')} ({t('unit_kg')})</th>
            <th colSpan={3}>{t('stock_dal')} ({t('unit_kg')})</th>
            <th colSpan={3}>{t('stock_oil')} ({t('unit_ml')})</th>
            <th colSpan={3}>{t('stock_salt')} ({t('unit_kg')})</th>
          </tr>
          <tr>
            {/* Beneficiaries */}
            <th style={{ width: '30px' }} title={t('hc_mothers_total')}>{t('hc_mothers_total')}</th>
            <th style={{ width: '30px' }} title={t('hc_children_total')}>{t('hc_children_total')}</th>
            <th style={{ width: '34px' }} title={t('hc_grand_total')}>{t('table_monthly_total')}</th>

            {/* Rice */}
            <th style={{ width: '36px' }}>{t('print_received')}</th>
            <th style={{ width: '36px' }}>{t('print_used')}</th>
            <th style={{ width: '42px' }}>{t('print_balance')}</th>

            {/* Dal */}
            <th style={{ width: '36px' }}>{t('print_received')}</th>
            <th style={{ width: '36px' }}>{t('print_used')}</th>
            <th style={{ width: '42px' }}>{t('print_balance')}</th>

            {/* Oil (ml) */}
            <th style={{ width: '36px' }}>{t('print_received')}</th>
            <th style={{ width: '36px' }}>{t('print_used')}</th>
            <th style={{ width: '42px' }}>{t('print_balance')}</th>

            {/* Salt */}
            <th style={{ width: '36px' }}>{t('print_received')}</th>
            <th style={{ width: '36px' }}>{t('print_used')}</th>
            <th style={{ width: '42px' }}>{t('print_balance')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const isHoliday = row.status === 'HOLIDAY';
            const dayNum = Number(row.date.split('-')[2]);

            return (
              <tr key={row.date} className={isHoliday ? 'row-holiday' : ''}>
                <td className="text-center bold">{formatDigits(dayNum)}</td>
                <td className="text-center">{getDayShortName(row.day)}</td>

                {/* Headcount */}
                <td className="text-right">{formatHeadcount(row.mothers)}</td>
                <td className="text-right">{formatHeadcount(row.children)}</td>
                <td className="text-right bold">{formatHeadcount(row.totalBeneficiaries)}</td>

                {/* Rice */}
                <td className="text-right">{row.riceReceived > 0 ? formatQty(row.riceReceived, 3) : '—'}</td>
                <td className="text-right">{row.riceUsed > 0 ? formatQty(row.riceUsed, 3) : '0'}</td>
                <td className={`text-right bold ${row.riceBalance < 0 ? 'text-danger' : ''}`}>
                  {formatQty(row.riceBalance, 3)}
                </td>

                {/* Dal */}
                <td className="text-right">{row.dalReceived > 0 ? formatQty(row.dalReceived, 3) : '—'}</td>
                <td className="text-right">{row.dalUsed > 0 ? formatQty(row.dalUsed, 3) : '0'}</td>
                <td className={`text-right bold ${row.dalBalance < 0 ? 'text-danger' : ''}`}>
                  {formatQty(row.dalBalance, 3)}
                </td>

                {/* Oil (ml) */}
                <td className="text-right">{row.oilReceived > 0 ? formatDigits(row.oilReceived) : '—'}</td>
                <td className="text-right">{row.oilUsed > 0 ? formatDigits(row.oilUsed) : '0'}</td>
                <td className={`text-right bold ${row.oilBalance < 0 ? 'text-danger' : ''}`}>
                  {formatDigits(row.oilBalance)}
                </td>

                {/* Salt */}
                <td className="text-right">{row.saltReceived > 0 ? formatQty(row.saltReceived, 3) : '—'}</td>
                <td className="text-right">{row.saltUsed > 0 ? formatQty(row.saltUsed, 3) : '0'}</td>
                <td className={`text-right bold ${row.saltBalance < 0 ? 'text-danger' : ''}`}>
                  {formatQty(row.saltBalance, 3)}
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="row-total">
            <th colSpan={2} className="text-center">{t('table_monthly_total')}</th>
            <th className="text-right">{formatHeadcount(totalMothers)}</th>
            <th className="text-right">{formatHeadcount(totalChildren)}</th>
            <th className="text-right bold">{formatHeadcount(totalBeneficiaries)}</th>

            {/* Rice Totals */}
            <th className="text-right">{formatQty(totalRiceRec, 3)}</th>
            <th className="text-right">{formatQty(totalRiceUsed, 3)}</th>
            <th className={`text-right bold ${finalRiceBalance < 0 ? 'text-danger' : ''}`}>
              {formatQty(finalRiceBalance, 3)}
            </th>

            {/* Dal Totals */}
            <th className="text-right">{formatQty(totalDalRec, 3)}</th>
            <th className="text-right">{formatQty(totalDalUsed, 3)}</th>
            <th className={`text-right bold ${finalDalBalance < 0 ? 'text-danger' : ''}`}>
              {formatQty(finalDalBalance, 3)}
            </th>

            {/* Oil Totals */}
            <th className="text-right">{formatDigits(totalOilRec)}</th>
            <th className="text-right">{formatDigits(totalOilUsed)}</th>
            <th className={`text-right bold ${finalOilBalance < 0 ? 'text-danger' : ''}`}>
              {formatDigits(finalOilBalance)}
            </th>

            {/* Salt Totals */}
            <th className="text-right">{formatQty(totalSaltRec, 3)}</th>
            <th className="text-right">{formatQty(totalSaltUsed, 3)}</th>
            <th className={`text-right bold ${finalSaltBalance < 0 ? 'text-danger' : ''}`}>
              {formatQty(finalSaltBalance, 3)}
            </th>
          </tr>
        </tfoot>
      </table>

      {/* 4. Stock Reconciliation & Signatures Footer */}
      <footer className="print-footer">
        <div className="closing-balance-summary">
          <div className="closing-title">{t('print_closing_balance')}:</div>
          <div className="closing-grid">
            <span className={finalRiceBalance < 0 ? 'text-danger' : ''}>
              {t('stock_rice')}: <strong>{formatQty(finalRiceBalance, 3)} {t('unit_kg')}</strong>
            </span>
            <span className={finalDalBalance < 0 ? 'text-danger' : ''}>
              {t('stock_dal')}: <strong>{formatQty(finalDalBalance, 3)} {t('unit_kg')}</strong>
            </span>
            <span className={finalOilBalance < 0 ? 'text-danger' : ''}>
              {t('stock_oil')}: <strong>{formatDigits(finalOilBalance)} {t('unit_ml')}</strong>
            </span>
            <span className={finalSaltBalance < 0 ? 'text-danger' : ''}>
              {t('stock_salt')}: <strong>{formatQty(finalSaltBalance, 3)} {t('unit_kg')}</strong>
            </span>
          </div>
          {hasDeficit && (
            <div className="deficit-notice">
              * {t('form1_status_deficit')} ({t('warning_stock_deficit_note') || 'মজুত ঘাটতি পরিলক্ষিত হয়েছে'})
            </div>
          )}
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
