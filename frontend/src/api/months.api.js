import { apiClient } from './client.js';

export const monthsApi = {
  /**
   * List all saved months for the authenticated user.
   */
  async listMonths() {
    return apiClient('/api/months');
  },

  /**
   * Initialize a new saved month.
   * payload: { month, year, opening_rice, opening_dal, opening_oil, opening_salt, rate_status }
   */
  async createMonth(payload) {
    return apiClient('/api/months', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * Get a saved month with its daily records.
   */
  async getMonth(monthId) {
    return apiClient(`/api/months/${monthId}`);
  },

  /**
   * Update opening stock or rate status for a saved month.
   */
  async updateMonth(monthId, payload) {
    return apiClient(`/api/months/${monthId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  /**
   * Delete a saved month and all its daily records.
   */
  async deleteMonth(monthId) {
    return apiClient(`/api/months/${monthId}`, {
      method: 'DELETE',
    });
  },

  /**
   * Batch upsert 28-31 daily records atomically.
   */
  async saveBatchDailyRecords(monthId, dailyRecords) {
    return apiClient(`/api/months/${monthId}/daily-records/batch`, {
      method: 'PUT',
      body: JSON.stringify({ daily_records: dailyRecords }),
    });
  },

  /**
   * Submit a draft month (transitions DRAFT -> SUBMITTED).
   */
  async submitMonth(monthId) {
    return apiClient(`/api/months/${monthId}/submit`, {
      method: 'POST',
    });
  },

  /**
   * Retract a submitted month back to draft (transitions SUBMITTED -> DRAFT).
   * Requires a non-empty reason.
   */
  async retractMonth(monthId, reason) {
    return apiClient(`/api/months/${monthId}/retract`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  /**
   * Finalize and permanently lock a submitted month (transitions SUBMITTED -> LOCKED).
   */
  async finalizeMonth(monthId) {
    return apiClient(`/api/months/${monthId}/finalize`, {
      method: 'POST',
    });
  },
};
