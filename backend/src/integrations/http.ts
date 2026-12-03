import { IntegrationError } from "./types.js";

/**
 * fetch() with timeout + exponential back-off on 429 / 5xx / network errors.
 * Provider error messages are surfaced; tokens are never logged.
 */
export async function providerFetch(url: string, init: RequestInit = {}, opts: { retries?: number; timeoutMs?: number } = {}) {
  const retries = opts.retries ?? 2;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 15000);
    try {
      const res = await fetch(url, { ...init, signal: controller.signal });
      const text = await res.text();
      let json: any = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text.slice(0, 500) }; }
      if (res.ok) return json;
      const message = json?.error?.message || json?.error_description || json?.error || `HTTP ${res.status}`;
      const retryable = res.status === 429 || res.status >= 500;
      lastErr = new IntegrationError(String(message), retryable, res.status);
      if (!retryable) throw lastErr;
    } catch (e) {
      if (e instanceof IntegrationError && !e.retryable) throw e;
      lastErr = e instanceof IntegrationError ? e : new IntegrationError(e instanceof Error ? `Network error: ${e.message}` : "Network error", true);
    } finally {
      clearTimeout(timer);
    }
    if (attempt < retries) await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
  }
  throw lastErr;
}
