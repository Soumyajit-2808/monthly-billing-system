import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import {
  getAuthToken,
  setAuthToken,
  getStoredUser,
  setStoredUser,
  clearAuthSession,
} from '../api/client';
import { authApi } from '../api/auth.api';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [token, setTokenState] = useState(() => getAuthToken());
  const [user, setUserState] = useState(() => getStoredUser());
  const [isInitializing, setIsInitializing] = useState(true);
  const [authNotice, setAuthNotice] = useState(null);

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
  }, []);

  useEffect(() => {
    const handleAuthExpired = (event) => {
      logout();
      setAuthNotice(event.detail?.message || 'Your session has expired. Please log in again.');
    };

    window.addEventListener('auth:expired', handleAuthExpired);
    setIsInitializing(false);

    return () => {
      window.removeEventListener('auth:expired', handleAuthExpired);
    };
  }, [logout]);

  const value = {
    user,
    token,
    isAuthenticated: Boolean(token && user),
    isGuest: !Boolean(token && user),
    isInitializing,
    authNotice,
    setAuthNotice,
    login,
    logout,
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
