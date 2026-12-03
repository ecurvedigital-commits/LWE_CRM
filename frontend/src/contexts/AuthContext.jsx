import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api, refreshSession, setAccessToken, setAuthLostHandler } from "../services/api";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [status, setStatus] = useState("loading"); // loading | authenticated | anonymous

  // Restore the session from the httpOnly refresh cookie on page load.
  useEffect(() => {
    let alive = true;
    refreshSession()
      .then((d) => { if (alive) { setUser(d.user); setStatus("authenticated"); } })
      .catch(() => { if (alive) setStatus("anonymous"); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    setAuthLostHandler(() => { setUser(null); setStatus("anonymous"); });
  }, []);

  const login = useCallback(async (email, password) => {
    const d = await api.post("/auth/login", { email, password });
    setAccessToken(d.accessToken);
    setUser(d.user);
    setStatus("authenticated");
    return d.user;
  }, []);

  const logout = useCallback(async () => {
    try { await api.post("/auth/logout"); } catch { /* ignore */ }
    setAccessToken(null);
    setUser(null);
    setStatus("anonymous");
  }, []);

  const refreshUser = useCallback(async () => setUser(await api.get("/auth/me")), []);

  const value = useMemo(() => {
    const perms = new Set(user?.permissions ?? []);
    return {
      user, status, login, logout, refreshUser,
      can: (...p) => p.some((x) => perms.has(x)),
    };
  }, [user, status, login, logout, refreshUser]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
