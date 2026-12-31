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

/** Scripts used by one language, or by one far more often than the others. */
const SCRIPTS: [RegExp, (t: string) => string][] = [
  [/\p{Script=Devanagari}/gu, (t) => (/(?:^|\s)(?:आहे|आहेत|मला|नाही|काय|माझ्या|माझे|पाहिजे)(?=\s|$|[?.,!।])/u.test(t) ? "mr" : /(?:^|\s)(?:छ|हुन्छ|मलाई|छैन|तपाईं|गर्नु)(?=\s|$|[?.,!।])/u.test(t) ? "ne" : "hi")],
  [/\p{Script=Bengali}/gu, (t) => (/[ৰৱ]/u.test(t) ? "as" : "bn")],
  [/\p{Script=Arabic}/gu, (t) => (/[ٹڈڑںے]/u.test(t) ? "ur" : /[ڕڵێۆ]/u.test(t) ? "ku" : /[پچژگ]/u.test(t) ? "fa" : "ar")],
  [/\p{Script=Cyrillic}/gu, (t) => (/[їєґ]/iu.test(t) ? "uk" : /[әғқңұһ]/iu.test(t) ? "kk" : "ru")],
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/gu, () => "ja"],
  ...([["Gujarati", "gu"], ["Tamil", "ta"], ["Telugu", "te"], ["Kannada", "kn"], ["Malayalam", "ml"], ["Gurmukhi", "pa"], ["Oriya", "or"], ["Sinhala", "si"], ["Hebrew", "he"], ["Greek", "el"],
    ["Ethiopic", "am"], ["Thai", "th"], ["Khmer", "km"], ["Myanmar", "my"], ["Lao", "lo"], ["Hangul", "ko"], ["Han", "zh"], ["Georgian", "ka"], ["Armenian", "hy"], ["Thaana", "dv"]] as const)
    .map(([script, code]): [RegExp, () => string] => [new RegExp(`\\p{Script=${script}}`, "gu"), () => code]),
];
/** Words that only occur in Hinglish, and everyday English words. Words that exist in both are in neither list. */
const HINGLISH = new Set("mujhe muje mujhko mera meri mere hame hume humko hamara hamare aap aapka aapki aapke apka apki tum tumhara kya kab kaha kahan kaise kaisa kitna kitne kitni kyu kyun kyon kaun hai hain hun hoon tha thi hoga hogi honge raha rahi rahe chahiye chaiye chahie karna karo karwana karana karein krna batao bataye bataiye bata dena dijiye bhejo bhejiye baat madad dard ilaaj ilaj bimari dawa dawai kharcha paisa paise jaldi abhi aaj kal ka ki ke ko se liye mein aur nahi nahin haan acha accha theek thik wala wali beti beta pita mata papa mummy".split(" "));
const ENGLISH = new Set("the is are was were am and or for with what when where which who how why can could would should will please need want looking my your our you we they this that there have has had do does did not from about much many any some know tell send share get book help i im thanks thank cost price quote treatment surgery replacement tourist available details information interested".split(" "));

/**
 * The language a message is written in, worked out from its letters and most common words: other scripts, English and
 * Hinglish. Null when it cannot be told ("Hi", "ok", a name, or another language in Latin letters).
 */
export function detectTextLanguage(raw: string | null | undefined): string | null {
  const text = (raw ?? "").normalize("NFKC").replace(/https?:\S+|\S+@\S+|\[[^\]]*\]/g, " ").slice(0, 2000);
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (!letters) return null;
  for (const [re, code] of SCRIPTS) if ((text.match(re)?.length ?? 0) > letters / 3) return code(text);
  const words = text.toLowerCase().replace(/['’]/g, "").match(/\p{L}+/gu) ?? [];
  const share = (set: Set<string>) => words.filter((w) => set.has(w)).length;
  const [hindi, english] = [share(HINGLISH), share(ENGLISH)];
  if (hindi >= 2 && hindi >= english) return "hi-latn";
  return english >= 2 && english > hindi && english * 5 >= words.length ? "en" : null;
}
