import { apiClient } from './client';

export const profileApi = {
  /**
   * Retrieve the authenticated user's Anganwadi Centre profile.
   */
  async getProfile() {
    return apiClient('/api/users/profile');
  },

  /**
   * Update the Anganwadi Centre profile details.
   */
  async updateProfile(profileData) {
    return apiClient('/api/users/profile', {
      method: 'PUT',
      body: JSON.stringify(profileData),
    });
  },

  /**
   * Dedicated authenticated operation to retrieve decrypted bank account number
   * strictly for authorized Form 2 reimbursement PDF generation.
   */
  async getBankAccount() {
    return apiClient('/api/users/profile/bank-account');
  },
};
