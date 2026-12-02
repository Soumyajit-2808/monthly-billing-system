import { apiClient } from './client.js';

export const ratesConfigApi = {
  /**
   * Fetches the active persistent Form 1 weights, Form 2 rates, and recent change history.
   */
  async getRatesConfig() {
    return apiClient('/api/rates-config');
  },

  /**
   * Saves updated Form 1 weights and Form 2 rates with optimistic concurrency (expected_version).
   */
  async saveRatesConfig(payload) {
    return apiClient('/api/rates-config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },
};
