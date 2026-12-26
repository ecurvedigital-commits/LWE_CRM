import { resolve4, resolveMx } from "node:dns/promises";

const cache = new Map<string, { at: number; ok: boolean }>();
const TTL_MS = 60 * 60_000;
const missing = (e: unknown) => ["ENOTFOUND", "ENODATA"].includes((e as NodeJS.ErrnoException).code ?? "");

/**
 * False when the address's domain certainly takes no mail (it does not exist, or has no mail server), e.g. a CRM
 * login like admin@company-that-is-not-registered.com. A DNS failure counts as true: never block mail by mistake.
 */
export async function canReceiveMail(email: string) {
  const domain = email.split("@")[1]?.trim().toLowerCase();
  if (!domain) return false;
  const hit = cache.get(domain);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.ok;
  let ok: boolean;
  try {
    ok = (await resolveMx(domain)).some((r) => r.exchange && r.exchange !== ".");
  } catch (e) {
    if (!missing(e)) return true;
    // Without an MX record, mail goes to the domain's own address when it has one.
    try { ok = (await resolve4(domain)).length > 0; } catch (e2) { if (!missing(e2)) return true; ok = false; }
  }
  cache.set(domain, { at: Date.now(), ok });
  return ok;
}
