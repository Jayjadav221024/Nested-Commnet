'use client';
import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { api, getToken, getStoredUser, persistSession, clearSession, ApiError } from '../lib/api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    // Re-hydrate session from localStorage on refresh, then re-validate the
    // token against the server so a revoked/expired token doesn't linger.
    const storedUser = getStoredUser();
    const token = getToken();
    if (storedUser && token) {
      setUser(storedUser);
      api
        .me()
        .catch(() => {
          clearSession();
          setUser(null);
        })
        .finally(() => setReady(true));
    } else {
      setReady(true);
    }
  }, []);

  const login = useCallback(async (username, password) => {
    const { token, user: u } = await api.login(username, password);
    persistSession(token, u);
    setUser(u);
    return u;
  }, []);

  const register = useCallback(async (username, password) => {
    const { token, user: u } = await api.register(username, password);
    persistSession(token, u);
    setUser(u);
    return u;
  }, []);

  const logout = useCallback(() => {
    clearSession();
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, ready, login, register, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

export { ApiError };
