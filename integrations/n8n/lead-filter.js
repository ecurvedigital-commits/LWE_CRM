// Genuine-lead check for website / landing-page form submissions, run inside n8n before a lead is sent to LWE CRM.
// This file is the single source: build-workflow.mjs copies it into the n8n Code node, and the backend tests import it.
// No imports and no n8n globals here, so the same code runs in n8n, Node and the tests.
//
// It is deliberately cautious: patients write from many countries, in many languages and scripts, and often send a
// one-line message. Only clear signs of bots, spam or test entries reject a lead; anything unsure is let through.

const DISPOSABLE_DOMAINS = [
  "mailinator.com", "guerrillamail.com", "guerrillamail.info", "sharklasers.com", "10minutemail.com", "10minutemail.net",
  "tempmail.com", "temp-mail.org", "tempmail.net", "tempmailo.com", "yopmail.com", "yopmail.net", "trashmail.com",
  "getnada.com", "nada.email", "dispostable.com", "maildrop.cc", "mintemail.com", "throwawaymail.com", "fakeinbox.com",
  "mohmal.com", "emailondeck.com", "spamgourmet.com", "mailnesia.com", "moakt.com", "tmail.ws", "burnermail.io",
];

// Typical contact-form spam (SEO, marketing, crypto, gambling, adult). Each match adds 1 to the spam score.
const SPAM_PATTERNS = [
  /\bseo\b/i, /back ?links?/i, /guest ?post/i, /rank(ing)? (your|on) (website|google)/i, /first page of google/i,
  /web ?(site)? ?design(ing)? (services?|company|agency)/i, /website (development|redesign) (services?|company)/i,
  /digital marketing (services?|agency|company)/i, /increase (your )?(website )?traffic/i, /lead generation (services?|company)/i,
  /\bcrypto(currency)?\b/i, /\bbitcoin\b/i, /\bforex\b/i, /\bcasino\b/i, /\bbetting\b/i, /\bviagra\b/i, /\bcialis\b/i,
  /\bloan offer\b/i, /\bunsubscribe\b/i, /\bclick here\b/i, /\bbuy followers\b/i,
];

const TEST_NAMES = new Set(["test", "testing", "tester", "asdf", "asd", "qwerty", "abc", "abcd", "xyz", "demo", "dummy", "sample", "na", "n/a", "none", "null", "undefined", "aaa"]);
const TEST_MESSAGES = new Set(["test", "testing", "test message", "this is a test", "asdf", "qwerty", "hello test", "abc", "demo"]);
const HONEYPOT_FIELDS = ["_gotcha", "honeypot", "hp", "hp_field"];
const MIN_FILL_MS = 3000;

const str = (v, max = 2000) => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "");
const first = (body, keys, max) => { for (const k of keys) { const v = str(body[k], max); if (v) return v; } return ""; };

function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

function phoneProblem(phone) {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return "phone number has the wrong length";
  const last10 = digits.slice(-10);
  if (/^(\d)\1+$/.test(last10)) return "phone number is one repeated digit";
  if (["0123456789", "1234567890", "9876543210", "0987654321"].includes(last10)) return "phone number is a counting sequence";
  return "";
}

function emailProblem(email) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return "email address is not valid";
  const domain = email.split("@")[1].toLowerCase();
  if (DISPOSABLE_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) return "email is a throw-away address";
  return "";
}

/**
 * Checks one form submission. `body` is the form's fields (any common naming), `now` is the time in ms.
 * Returns { genuine, score, reasons, warnings, lead } where `lead` matches LWE CRM's /api/webhooks/website payload.
 */
export function checkLead(body, now = Date.now()) {
  const b = body && typeof body === "object" ? body : {};
  const reasons = [];
  const warnings = [];

  // 1. Bot traps: a hidden field a person never fills in, and a form sent faster than a person can type.
  if (HONEYPOT_FIELDS.some((f) => str(b[f]))) reasons.push("hidden anti-bot field was filled in");
  const started = Number(b.formStartedAt);
  if (Number.isFinite(started) && started > 0 && now - started < MIN_FILL_MS) reasons.push("form was sent in under 3 seconds");

  // 2. Read the fields, whatever the form calls them.
  const firstName = first(b, ["firstName", "first_name", "fname"], 60);
  const lastName = first(b, ["lastName", "last_name", "lname"], 60);
  let fullName = first(b, ["fullName", "full_name", "name", "your-name", "your_name", "patientName", "patient_name"], 120) || [firstName, lastName].filter(Boolean).join(" ");
  let email = first(b, ["email", "your-email", "your_email", "emailAddress", "email_address"], 200).toLowerCase();
  let phone = first(b, ["phone", "whatsapp", "mobile", "phoneNumber", "phone_number", "your-phone", "contact", "tel"], 50);
  const message = first(b, ["message", "enquiry", "inquiry", "your-message", "your_message", "comments", "details", "query"], 2000);
  const treatment = first(b, ["treatment", "service", "speciality", "specialty", "department"], 200);

  // 3. Contact details: a lead needs at least one way to reach the patient.
  if (email) { const p = emailProblem(email); if (p) { if (p.includes("throw-away")) reasons.push(p); else warnings.push(`${p}, removed`); email = p.includes("throw-away") ? email : ""; } }
  if (phone) { const p = phoneProblem(phone); if (p) { warnings.push(`${p}, removed`); phone = ""; } }
  if (!email && !phone) reasons.push("no valid phone number or email address");

  // 4. Names and messages that are clearly tests or spam.
  if (/https?:\/\/|www\./i.test(fullName)) reasons.push("name contains a web link");
  const nameKey = fullName.toLowerCase().replace(/[^\p{L}\s/]/gu, "").trim();
  if (fullName && (TEST_NAMES.has(nameKey) || /^(.)\1{2,}$/u.test(nameKey))) reasons.push("name looks like a test entry");
  if (TEST_MESSAGES.has(message.toLowerCase().replace(/[.!]+$/, ""))) reasons.push("message looks like a test entry");
  if (!fullName) { fullName = email ? email.split("@")[0].replace(/[._-]+/g, " ").slice(0, 120) : "Website visitor"; warnings.push("no name given"); }

  // 5. Spam score: links and spam phrases. Two or more points rejects the lead.
  const text = `${message} ${treatment}`;
  const links = (text.match(/https?:\/\/|www\./gi) || []).length;
  let score = links >= 2 ? 2 : links;
  for (const re of SPAM_PATTERNS) if (re.test(text)) score++;
  if (score >= 2) reasons.push(`message looks like spam (score ${score})`);

  // 6. A stable id, so the same person sending the same form twice in one day becomes one lead in the CRM.
  const day = new Date(now).toISOString().slice(0, 10);
  const formId = first(b, ["externalId", "submissionId", "submission_id", "entryId", "entry_id", "id"], 150);
  const externalId = formId ? `form-${formId}` : `n8n-${fnv1a([email, phone.replace(/\D/g, ""), message.toLowerCase(), day].join("|"))}`;

  const notes = [reasons.length ? "" : "Checked by n8n: genuine lead", ...warnings.map((w) => `Note: ${w}`), str(b.notes, 4000)].filter(Boolean).join("\n");
  const lead = {
    fullName,
    ...(email ? { email } : {}),
    ...(phone ? { phone } : {}),
    ...(str(b.country, 100) ? { country: str(b.country, 100) } : {}),
    ...(str(b.city, 100) ? { city: str(b.city, 100) } : {}),
    ...(treatment ? { treatment } : {}),
    ...(message ? { message } : {}),
    ...(first(b, ["pageUrl", "page_url", "page", "url", "referrer"], 500) ? { pageUrl: first(b, ["pageUrl", "page_url", "page", "url", "referrer"], 500) } : {}),
    ...(first(b, ["utmCampaign", "utm_campaign"], 200) ? { utmCampaign: first(b, ["utmCampaign", "utm_campaign"], 200) } : {}),
    notes,
    externalId,
  };
  return { genuine: reasons.length === 0, score, reasons, warnings, lead };
}
