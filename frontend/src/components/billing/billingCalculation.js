/**
 * Resolves the authoritative billing summary for the active workspace state.
 * - Saved SUBMITTED or LOCKED months MUST load their immutable snapshot-backed
 *   summary via calculateMonthSummary(monthId) rather than recalculating
 *   with active guest defaults.
 * - Unsaved guest calculations and editable DRAFT months use calculateGuestSummary(payload).
 */
export async function resolveCalculationSummary({
  billingApi,
  month,
  year,
  currentMonthId,
  monthStatus,
  rateStatus,
  openingStock,
  dailyRecords,
}) {
  if (currentMonthId && (monthStatus === 'SUBMITTED' || monthStatus === 'LOCKED')) {
    return billingApi.calculateMonthSummary(currentMonthId);
  }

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

  return billingApi.calculateGuestSummary(payload);
}
