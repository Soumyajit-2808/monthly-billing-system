import { apiClient } from './client';

export const billingApi = {
  /**
   * Stateless preview calculation (used for Guest Mode and unsaved Authenticated months).
   * Does NOT insert any database records.
   * payload: { month, year, rate_status, opening_stock, daily_records }
   */
  async calculateGuestSummary(payload) {
    return apiClient('/api/billing/guest-summary', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * Live calculation for a saved month in database.
   */
  async calculateMonthSummary(monthId) {
    return apiClient(`/api/months/${monthId}/summary`);
  },
};
