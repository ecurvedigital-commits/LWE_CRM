import { useEffect, useState } from "react";
import { api } from "../services/api";

// Small session cache for catalogues used by forms and filters.
const cache = new Map();
export function invalidateLookups(key) { key ? cache.delete(key) : cache.clear(); }

function load(key, path) {
  if (!cache.has(key)) cache.set(key, api.get(path).catch((e) => { cache.delete(key); throw e; }));
  return cache.get(key);
}

const PATHS = { sources: "/lead-sources", treatments: "/treatments", campaigns: "/campaigns", users: "/users", countries: "/countries", hospitals: "/hospitals?pageSize=200&status=ACTIVE" };

/** useLookups("sources", "treatments", …) → { sources: [], treatments: [], … } */
export function useLookups(...keys) {
  const [data, setData] = useState({});
  const sig = keys.join(",");
  useEffect(() => {
    let alive = true;
    sig.split(",").forEach((k) => {
      load(k, PATHS[k]).then((r) => alive && setData((d) => ({ ...d, [k]: r?.data ?? r }))).catch(() => alive && setData((d) => ({ ...d, [k]: [] })));
    });
    return () => { alive = false; };
  }, [sig]);
  return data;
}
