import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, setStoredToken } from '../api/client';
import type { AuthUser, OrgSettings } from '../api/types';

interface AuthContextValue {
  user: AuthUser | null;
  organisation: { id: string; name: string } | null;
  orgSettings: OrgSettings | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshMe: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [organisation, setOrganisation] = useState<{ id: string; name: string } | null>(null);
  const [orgSettings, setOrgSettings] = useState<OrgSettings | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshMe = useCallback(async () => {
    try {
      const data = await apiFetch<{
        user: AuthUser;
        organisation: { id: string; name: string };
        orgSettings: OrgSettings | null;
      }>('/api/auth/me');
      setUser(data.user);
      setOrganisation(data.organisation);
      setOrgSettings(data.orgSettings);
    } catch {
      setUser(null);
      setOrganisation(null);
      setOrgSettings(null);
      setStoredToken(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        json: { email, password },
      });
      setStoredToken(res.token);
      setUser(res.user);
      await refreshMe();
    },
    [refreshMe]
  );

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } finally {
      setStoredToken(null);
      setUser(null);
      setOrganisation(null);
      setOrgSettings(null);
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{ user, organisation, orgSettings, loading, login, logout, refreshMe }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
