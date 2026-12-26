/**
 * Language codes for patient messages: ISO 639-1 ("bn", "mr"), plus "-latn" when the patient types a language in
 * Latin letters that is normally written in its own script (Hinglish is "hi-latn").
 */
const CODES = ["en", "hi", "bn", "mr", "gu", "ta", "te", "kn", "ml", "pa", "or", "as", "ur", "ne", "si", "ar", "fa", "ps", "ku", "he", "tr", "az", "uz", "kk", "ky", "tk", "tg", "ru", "uk", "fr", "es", "pt", "de", "it", "nl", "pl", "ro", "el", "sw", "am", "so", "ha", "yo", "ig", "rw", "ln", "mg", "zu", "af", "id", "ms", "th", "vi", "km", "my", "lo", "tl", "zh", "ja", "ko", "mn", "ka", "hy", "dv"];
const names = new Intl.DisplayNames(["en"], { type: "language" });
/** Names people use that differ from the ones Node knows ("Bangla"). */
const BY_NAME = new Map([...CODES.map((c): [string, string] => [names.of(c)!.toLowerCase(), c]), ["bengali", "bn"], ["farsi", "fa"], ["burmese", "my"], ["filipino", "tl"]]);
/** Languages normally not written in Latin letters. */
const OWN_SCRIPT = new Set(["hi", "bn", "mr", "gu", "ta", "te", "kn", "ml", "pa", "or", "as", "ur", "ne", "si", "ar", "fa", "ps", "he", "ru", "uk", "el", "am", "th", "km", "my", "lo", "zh", "ja", "ko", "ka", "hy", "dv"]);

/** "Bengali", "BN", "bn-IN" → "bn"; null when it is not a language. */
export function languageCode(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim().toLowerCase().replace(/_/g, "-");
  if (!v) return null;
  if (v === "hinglish") return "hi-latn";
  const byName = BY_NAME.get(v);
  if (byName) return byName;
  const m = /^([a-z]{2,3})(-[a-z0-9]+)*$/.exec(v);
  if (!m) return null;
  return v.includes("-latn") ? `${m[1]}-latn` : m[1];
}

export function languageLabel(code: string) {
  const c = languageCode(code) ?? "en";
  if (c === "hi-latn") return "Hinglish";
  const base = c.split("-")[0];
  let name = base;
  if (base === "bn") name = "Bengali";
  else try { name = names.of(base) ?? base; } catch { /* unknown code: show it as it is */ }
  return c.endsWith("-latn") ? `${name} (Latin letters)` : name;
}

/** Adds "-latn" when recent messages in such a language use only Latin letters. */
export function withScript(code: string, recentTexts: string[]) {
  if (!OWN_SCRIPT.has(code)) return code;
  const text = recentTexts.join(" ").replace(/https?:\S+|\S+@\S+|\[[^\]]*\]/g, "");
  return /\p{Script=Latin}/u.test(text) && !/[^\P{L}\p{Script=Latin}]/u.test(text) ? `${code}-latn` : code;
}
