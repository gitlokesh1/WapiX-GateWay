import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, TOKEN_KEY, type Tenant, type User } from '../api/client';

interface AuthState {
  user: User | null;
  tenant: Tenant | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<User>;
  register: (email: string, password: string, businessName: string) => Promise<User>;
  logout: () => void;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!localStorage.getItem(TOKEN_KEY)) { setUser(null); setTenant(null); return; }
    try {
      const me = await api.me();
      setUser(me.user);
      setTenant(me.tenant);
    } catch (err) {
      // Only an auth rejection ends the session. A transient failure
      // (backend waking up, network blip) must not destroy a valid token
      // or kick a logged-in user out mid-flow (e.g. after webhook save).
      if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
        localStorage.removeItem(TOKEN_KEY);
        // /api/auth/me is exempt from the client's 401 redirect, so flag
        // the expiry here — otherwise an expired token on first load
        // lands on /login with no explanation.
        sessionStorage.setItem('wapix_expired', '1');
        if (window.location.pathname.startsWith('/app') || window.location.pathname.startsWith('/admin')) {
          sessionStorage.setItem('wapix_from', window.location.pathname + window.location.search);
        }
        setUser(null);
        setTenant(null);
      }
    }
  }, []);

  useEffect(() => {
    refresh().finally(() => setLoading(false));
  }, [refresh]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await api.login(email, password);
    localStorage.setItem(TOKEN_KEY, res.token);
    setUser(res.user);
    setTenant(res.tenant);
    return res.user;
  }, []);

  const register = useCallback(async (email: string, password: string, businessName: string) => {
    const res = await api.register(email, password, businessName);
    localStorage.setItem(TOKEN_KEY, res.token);
    setUser(res.user);
    setTenant(res.tenant);
    return res.user;
  }, []);

  const logout = useCallback(() => {
    localStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem('wapix_expired');
    sessionStorage.removeItem('wapix_from');
    setUser(null);
    setTenant(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, tenant, loading, login, register, logout, refresh }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
