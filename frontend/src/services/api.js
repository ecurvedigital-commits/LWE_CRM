import { isPreviewMode, mockApiRequest } from "./previewMock";

/**
 * Central API client.
 * - Base URL from VITE_API_URL
 * - Access token kept in memory; refresh token is an httpOnly cookie
 * - Transparently refreshes once on 401 TOKEN_EXPIRED and retries
 */
export const API_URL = (import.meta.env.VITE_API_URL || "/api").replace(/\/$/, "");

let accessToken = null;
let refreshPromise = null;
let onAuthLost = () => {};

export const setAccessToken = (t) => { accessToken = t; };
export const getAccessToken = () => accessToken;
export const setAuthLostHandler = (fn) => { onAuthLost = fn; };

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// 502/503/504 come from the Netlify proxy when the API answers too slowly (restart after a deploy, cold
// database connection). Retry requests that are safe to repeat: reads, login and session refresh.
const GATEWAY_ERRORS = new Set([502, 503, 504]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function fetchWithGatewayRetry(url, init, retryable) {
  for (let attempt = 0; ; attempt += 1) {
    const res = await fetch(url, init);
    if (!retryable || attempt >= 2 || !GATEWAY_ERRORS.has(res.status)) return res;
    await sleep(1500 * (attempt + 1));
  }
}
const isRepeatable = (method, path) => method === "GET" || path.startsWith("/auth/login") || path.startsWith("/auth/refresh");

export async function refreshSession() {
  if (!refreshPromise) {
    refreshPromise = fetchWithGatewayRetry(`${API_URL}/auth/refresh`, { method: "POST", credentials: "include" }, true)
      .then(async (r) => {
        const json = await r.json().catch(() => null);
        if (!r.ok || !json?.success) throw new ApiError(r.status, json?.error?.code ?? "UNAUTHORIZED", json?.error?.message ?? "Session expired");
        setAccessToken(json.data.accessToken);
        return json.data;
      })
      .finally(() => { refreshPromise = null; });
  }
  return refreshPromise;
}

function buildUrl(path, params) {
  const url = `${API_URL}${path.startsWith("/") ? path : `/${path}`}`;
  if (!params) return url;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    qs.set(k, Array.isArray(v) ? v.join(",") : String(v));
  }
  const s = qs.toString();
  return s ? `${url}?${s}` : url;
}

async function request(method, path, { body, params, raw = false, retry = true, signal } = {}) {
  if (isPreviewMode() && !path.startsWith("/auth/login") && !path.startsWith("/auth/refresh")) {
    return mockApiRequest(method, path, { body, params });
  }
  const headers = {};
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  if (body !== undefined && !isForm) headers["Content-Type"] = "application/json";
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  let res;
  try {
    res = await fetchWithGatewayRetry(buildUrl(path, params), {
      method, headers, credentials: "include", signal,
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    }, isRepeatable(method, path));
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new ApiError(0, "NETWORK", "Cannot reach the server. Check your connection or that the API is running.");
  }

  if (res.status === 401 && retry && !path.startsWith("/auth/")) {
    try {
      await refreshSession();
      return request(method, path, { body, params, raw, retry: false, signal });
    } catch (e) {
      // Sign out only when the server says the session is gone, not when it is slow or restarting.
      if (e?.status !== 401 && e?.status !== 403) throw new ApiError(e?.status ?? 0, "NETWORK", "The server is taking too long to respond. Wait a few seconds and try again.");
      setAccessToken(null);
      onAuthLost();
    }
  }
  if (raw && res.ok) return res;
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.success) {
    const fallback = GATEWAY_ERRORS.has(res.status) ? "The server is taking too long to respond. Wait a few seconds and try again." : `Request failed (${res.status})`;
    throw new ApiError(res.status, json?.error?.code ?? "ERROR", json?.error?.message ?? fallback, json?.error?.details);
  }
  return json.meta ? { data: json.data, meta: json.meta } : json.data;
}

export const api = {
  get: (path, params, opts) => request("GET", path, { params, ...opts }),
  post: (path, body, opts) => request("POST", path, { body, ...opts }),
  put: (path, body, opts) => request("PUT", path, { body, ...opts }),
  patch: (path, body, opts) => request("PATCH", path, { body, ...opts }),
  del: (path, opts) => request("DELETE", path, opts),
  /** Downloads a file (CSV/XLSX export or patient document) using the auth header. */
  async download(path, params, fallbackName = "download") {
    const res = await request("GET", path, { params, raw: true });
    const blob = await res.blob();
    const cd = res.headers.get("content-disposition") || "";
    const name = decodeURIComponent((cd.match(/filename="?([^"]+)"?/) || [])[1] || fallbackName);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  },
  /** A protected file as a Blob (previews, images to draw on). */
  async blob(path, params) {
    const res = await request("GET", path, { params, raw: true });
    return res.blob();
  },
  /** Opens a protected file (PDF/image) in a new tab. */
  async open(path) {
    const win = window.open("", "_blank");
    const res = await request("GET", path, { params: { inline: 1 }, raw: true });
    const url = URL.createObjectURL(await res.blob());
    if (win) win.location.href = url; else window.location.href = url;
  },
};
