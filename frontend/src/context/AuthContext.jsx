import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import {
  getAuthToken,
  setAuthToken,
  getStoredUser,
  setStoredUser,
  clearAuthSession,
} from '../api/client';
import { profileApi } from '../api/profile.api';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [token, setTokenState] = useState(() => getAuthToken());
  const [user, setUserState] = useState(() => getStoredUser());
  const [profile, setProfile] = useState(null);
  const [isInitializing, setIsInitializing] = useState(true);
  const [authNotice, setAuthNotice] = useState(null);

  const fetchProfile = useCallback(async () => {
    try {
      const data = await profileApi.getProfile();
      if (data && data.profile) {
        setProfile(data.profile);
      }
      return data?.profile;
    } catch (err) {
      // 401 is handled automatically by apiClient dispatching auth:expired
      console.warn('Could not fetch user profile:', err.message);
      return null;
    }
  }, []);

  const login = useCallback((newToken, newUser) => {
    setAuthToken(newToken);
    setStoredUser(newUser);
    setTokenState(newToken);
    setUserState(newUser);
    setAuthNotice(null);
  }, []);

  const logout = useCallback(() => {
    clearAuthSession();
    setTokenState(null);
    setUserState(null);
    setProfile(null);
  }, []);

  /**
   * Updates the authentication session with a fresh JWT token (e.g., after password change)
   * without clearing the user data or forcing a logout.
   * Returns true if persisted to storage, or false if storage persistence failed.
   */
  const updateToken = useCallback((newToken) => {
    if (!newToken) return false;
    const persisted = setAuthToken(newToken);
    setTokenState(newToken);
    return persisted;
  }, []);

  // Restore and verify session on initial load
  useEffect(() => {
    const handleAuthExpired = (event) => {
      logout();
      setAuthNotice(event.detail?.message || 'Your session has expired. Please log in again.');
    };

    window.addEventListener('auth:expired', handleAuthExpired);

    if (token) {
      fetchProfile().finally(() => {
        setIsInitializing(false);
      });
    } else {
      setIsInitializing(false);
    }

    return () => {
      window.removeEventListener('auth:expired', handleAuthExpired);
    };
  }, [token, fetchProfile, logout]);

  const updateProfileData = useCallback(async (newProfileData) => {
    const res = await profileApi.updateProfile(newProfileData);
    if (res && res.profile) {
      setProfile(res.profile);
    }
    return res;
  }, []);

  const value = {
    user,
    token,
    profile,
    isAuthenticated: Boolean(token && user),
    isGuest: !Boolean(token && user),
    isInitializing,
    authNotice,
    setAuthNotice,
    login,
    logout,
    updateToken,
    fetchProfile,
    updateProfileData,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

