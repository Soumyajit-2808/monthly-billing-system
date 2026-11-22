import { apiClient } from './client.js';

/**
 * Frontend API client for Milestone 8A & 7B Inventory operations.
 * Consumes authoritative backend read APIs and audited stored-procedure mutation endpoints.
 */
export const inventoryApi = {
  /**
   * GET /api/months/:monthId/inventory/events
   * Retrieve immutable inventory event history for the given month in deterministic chronological order.
   */
  async getMonthEvents(monthId) {
    return apiClient(`/api/months/${monthId}/inventory/events`);
  },

  /**
   * GET /api/inventory/liabilities
   * Retrieve borrowed stock liabilities for authenticated user.
   * Supports optional query parameters:
   * - status: 'active' | 'outstanding' | 'partial' | 'settled' | 'all'
   * - monthId: integer ID of originating month
   */
  async getLiabilities(params = {}) {
    const query = new URLSearchParams();
    if (params.status) {
      query.set('status', params.status);
    }
    if (params.monthId) {
      query.set('monthId', params.monthId);
    }
    const queryString = query.toString();
    const endpoint = queryString ? `/api/inventory/liabilities?${queryString}` : '/api/inventory/liabilities';
    return apiClient(endpoint);
  },

  /**
   * POST /api/months/:monthId/inventory/borrowed-inflows
   * Record borrowed stock received from an external AWC or lender.
   * payload: { event_date, commodity, quantity, unit, lender, notes }
   */
  async recordBorrowedInflow(monthId, payload) {
    return apiClient(`/api/months/${monthId}/inventory/borrowed-inflows`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * POST /api/months/:monthId/inventory/repayments
   * Record physical repayment of borrowed stock.
   * payload: { event_date, borrowing_event_id, quantity, recipient, notes }
   */
  async recordBorrowedRepayment(monthId, payload) {
    return apiClient(`/api/months/${monthId}/inventory/repayments`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * POST /api/months/:monthId/inventory/repayment-reversals
   * Reverse an erroneous repayment event.
   * payload: { event_date, target_repayment_id, quantity, notes }
   */
  async recordRepaymentReversal(monthId, payload) {
    return apiClient(`/api/months/${monthId}/inventory/repayment-reversals`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * POST /api/months/:monthId/inventory/physical-adjustments
   * Record physical audit adjustments (surplus or loss/spoilage).
   * payload: { event_date, commodity, quantity, unit, incident_type, reason }
   */
  async recordPhysicalAdjustment(monthId, payload) {
    return apiClient(`/api/months/${monthId}/inventory/physical-adjustments`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
