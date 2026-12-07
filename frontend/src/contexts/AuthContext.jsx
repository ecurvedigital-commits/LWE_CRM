import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api, refreshSession, setAccessToken, setAuthLostHandler } from "../services/api";
import {
  disablePreviewMode,
  enablePreviewMode,
  isPreviewCredentials,
  isPreviewMode,
  PREVIEW_ADMIN_USER,
} from "../services/previewMock";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [status, setStatus] = useState("loading"); // loading | authenticated | anonymous

  // Restore the session from the httpOnly refresh cookie (or preview session) on page load.
  useEffect(() => {
    if (isPreviewMode()) {
      setUser(PREVIEW_ADMIN_USER);
      setStatus("authenticated");
      return;
    }
    let alive = true;
    // The server may be waking up (free hosting sleeps) or restarting after a deploy: keep trying for about
    // a minute instead of logging out. Only a real "not signed in" answer (401/403) shows the login page.
    (async () => {
      for (let attempt = 0; alive; attempt += 1) {
        try {
          const d = await refreshSession();
          if (alive) { setUser(d.user); setStatus("authenticated"); }
          return;
        } catch (e) {
          if (e?.status === 401 || e?.status === 403 || e?.status === 400 || attempt >= 12) { if (alive) setStatus("anonymous"); return; }
          await new Promise((r) => setTimeout(r, Math.min(2000 + attempt * 1500, 8000)));
        }
      }
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    setAuthLostHandler(() => { setUser(null); setStatus("anonymous"); });
  }, []);

  const login = useCallback(async (email, password) => {
    try {
      const d = await api.post("/auth/login", { email, password });
      disablePreviewMode();
      setAccessToken(d.accessToken);
      setUser(d.user);
      setStatus("authenticated");
      return d.user;
    } catch (err) {
      const noBackend = err?.status === 0 || err?.status === 404 || err?.code === "NETWORK" || err?.code === "ERROR";
      if (noBackend && isPreviewCredentials(email, password)) {
        enablePreviewMode();
        setUser(PREVIEW_ADMIN_USER);
        setStatus("authenticated");
        return PREVIEW_ADMIN_USER;
      }
      throw err;
    }
  }, []);

  const logout = useCallback(async () => {
    if (!isPreviewMode()) {
      try { await api.post("/auth/logout"); } catch { /* ignore */ }
    }
    disablePreviewMode();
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
