import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../services/api";

/**
 * Minimal data-fetching hook: useApi("/leads", params, { enabled }).
 * Returns { data, meta, loading, error, reload, setData }.
 */
export function useApi(path, params, { enabled = true, keepPrevious = true } = {}) {
  const [state, setState] = useState({ data: null, meta: null, loading: enabled, error: null });
  const key = JSON.stringify([path, params]);
  const ctrl = useRef(null);

  const load = useCallback(async () => {
    if (!enabled || !path) return;
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    setState((s) => ({ ...s, loading: true, error: null, ...(keepPrevious ? {} : { data: null }) }));
    try {
      const r = await api.get(path, params, { signal: c.signal });
      if (c.signal.aborted) return;
      const hasMeta = r && typeof r === "object" && "meta" in r && "data" in r;
      setState({ data: hasMeta ? r.data : r, meta: hasMeta ? r.meta : null, loading: false, error: null });
    } catch (e) {
      if (e.name === "AbortError") return;
      setState((s) => ({ ...s, loading: false, error: e }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);

  useEffect(() => { load(); return () => ctrl.current?.abort(); }, [load]);
  const setData = useCallback((updater) => setState((s) => ({ ...s, data: typeof updater === "function" ? updater(s.data) : updater })), []);
  return { ...state, reload: load, setData };
}

export function useDebounce(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}
