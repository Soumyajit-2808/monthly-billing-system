import { apiClient } from './client';

export const holidaysApi = {
  /**
   * Fetch official holidays for a given year and month.
   */
  async getHolidays(year, month) {
    return apiClient(`/api/holidays?year=${year}&month=${month}`);
  },
};
