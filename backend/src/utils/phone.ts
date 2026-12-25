/** Normalises a phone number to a loose E.164 form (+<digits>). Returns null when unusable. */
export function normalizePhone(input?: string | null): string | null {
  if (!input) return null;
  let s = input.trim().replace(/[\s\-().]/g, "");
  if (s.startsWith("00")) s = "+" + s.slice(2);
  if (!s.startsWith("+")) s = "+" + s;
  const digits = s.slice(1);
  if (!/^\d{7,15}$/.test(digits)) return null;
  return "+" + digits;
}

export const normalizeEmail = (e?: string | null) => (e && e.trim() ? e.trim().toLowerCase() : null);

/** A contact without a known name is stored under the phone number: "+91 40 4296 1070" is not a real name. */
export const isRealName = (name: string | null | undefined): name is string => /\p{L}/u.test(name ?? "") && !/^WhatsApp user \w{1,4}$/.test(name ?? "");
