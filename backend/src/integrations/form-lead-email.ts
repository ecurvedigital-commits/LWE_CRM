/**
 * Website enquiry forms that email each submission (often from the inbox to itself) instead of calling
 * POST /api/webhooks/website. Such an email is recognised by its subject, e.g.
 *   "🚨 [New Lead] Ahmed - Knee Replacement Surgery (International)"
 * and its "Label: value" lines are read into a website lead. Nothing in the email is treated as an instruction.
 */

import { isAutomatedAddress, isPersonalMailbox } from "./email-filter.js";

export interface FormLead {
  fullName: string;
  email?: string;
  phone?: string;
  country?: string;
  city?: string;
  enquiry?: string;
  notes?: string;
  externalRef: string;
  /** Lead source name when it is known to be an ad ("Google Ads"). */
  sourceName?: string;
  /** The form email itself, shown in the Gmail inbox next to the lead. */
  source?: { subject?: string | null; body: string; timestamp: Date | string };
}

const SUBJECT = /\[\s*new\s+(?:lead|enquiry|inquiry)\s*\]|^\W*new\s+(?:lead|enquiry|inquiry)\b|new\s+patient\s+consultation\s+request/i;

export const isFormLeadSubject = (subject?: string | null) => !!subject && SUBJECT.test(subject);

// Subjects used by common form plugins (Contact Form 7, Elementor, WPForms, Google Ads lead forms…). Too general to
// prove anything alone: the email must also carry the visitor's name and contact details.
const LOOSE_SUBJECT = /\b(form\s+(submission|entry|response)|new\s+(entry|message|submission|contact|booking|appointment|callback|query|request|patient)|(website|web|contact|online|landing\s*page|quote|callback|appointment)\s+(form|enquiry|inquiry|lead|request|query)|enquiry\s+(from|form)|inquiry\s+(from|form)|lead\s+(form|from)|google\s+ads\s+lead|you\s+have\s+a\s+new\s+lead)\b/i;

/** The CRM's own alert emails carry a lead's name and phone and can land in the inbox it reads: never a new lead. */
const isOwnAlert = (subject: string | null | undefined, text: string) => /\bLWE CRM\b/i.test(subject ?? "") || /\bLead no\.\s*:/i.test(text.replace(/\*/g, ""));

/** "Google Ads" when the enquiry carries a Google Ads click id, ad tags or says so; otherwise undefined. */
export function adSourceName(...texts: (string | null | undefined)[]) {
  const t = texts.filter(Boolean).join("\n");
  return /[?&](gclid|gbraid|wbraid|gad_source)=|\bgclid\s*[:=]\s*\S|\bgoogle[\s_-]*(ads|adwords)\b|utm_source\s*[=:]\s*google\b[\s\S]{0,200}utm_medium\s*[=:]\s*(cpc|ppc|paid)|utm_medium\s*[=:]\s*(cpc|ppc|paid)[\s\S]{0,200}utm_source\s*[=:]\s*google\b/i.test(t) ? "Google Ads" : undefined;
}

type Field = "name" | "firstName" | "lastName" | "email" | "phone" | "whatsapp" | "country" | "city" | "treatment" | "message" | "date" | "age" | "gender";

// Order matters: the first pattern that matches a label wins.
const LABELS: [Field, RegExp][] = [
  ["email", /^(e-?mail|email\s*(address|id)?|your\s*e-?mail)$/],
  ["whatsapp", /^(whats\s*app|whatsapp\s*(no|number|num)?)$/],
  ["phone", /^(phone|mobile|mob|cell|tel|telephone|contact|contact\s*(no|number|num)|phone\s*(no|number|num)|mobile\s*(no|number|num)|your\s*(phone|mobile)(\s*number)?)$/],
  ["firstName", /^first\s*name$/],
  ["lastName", /^(last\s*name|surname)$/],
  ["name", /^(name|full\s*name|patient(\s*'?s)?\s*name|your\s*name|patient)$/],
  ["country", /^(country|nationality|country\s*of\s*residence|your\s*country)$/],
  ["city", /^(city|town|state)$/],
  ["treatment", /^(treatment|treatment\s*(required|needed|type|interested(\s*in)?)|speciality|specialty|procedure|surgery|department|service|condition|medical\s*condition|interested\s*in|enquiry\s*for|inquiry\s*for|disease)$/],
  ["message", /^(message|your\s*message|enquiry|inquiry|query|details|comments?|description|requirement|medical\s*(history|details|report)|notes?|additional\s*(info|information|details))$/],
  ["date", /^(date|preferred\s*date|travel\s*date|date\s*of\s*travel)$/],
  ["age", /^age$/],
  ["gender", /^(gender|sex)$/],
];

const normLabel = (s: string) => s.toLowerCase().replace(/[*_:#\-–—•]+$/g, "").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();

function fieldOf(label: string): Field | null {
  const n = normLabel(label);
  if (!n || n.length > 40) return null;
  for (const [f, re] of LABELS) if (re.test(n)) return f;
  return null;
}

const clean = (v?: string) => {
  const s = v?.replace(/\s+/g, " ").replace(/^[\s:\-–—|*]+|[\s|*]+$/g, "").trim();
  return s && !/^(n\/?a|none|null|undefined|-+)$/i.test(s) ? s : undefined;
};

/** Reads "Label: value" (also "Label - value", "Label | value", "Label<TAB>value" and label/value on two lines). */
export function parseFields(body: string) {
  const out: Partial<Record<Field, string>> = {};
  const lines = body.replace(/\r/g, "").split("\n").map((l) => l.replace(/^[\s>*•-]+/, "").trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const m = line.match(/^([^:\t|]{1,40}?)\s*(?::|\t|\|| - | – )\s*(.*)$/);
    if (m) {
      const f = fieldOf(m[1]);
      if (f) {
        let value = m[2];
        // Label alone on its line, value on the next (table rows converted to text).
        if (!clean(value) && lines[i + 1] && !fieldOf(lines[i + 1].split(/[:\t|]/)[0])) value = lines[++i];
        // A message can run over several lines until the next label.
        if (f === "message") {
          const more: string[] = [];
          while (lines[i + 1] !== undefined && !(lines[i + 1].match(/^([^:\t|]{1,40}?)\s*(?::|\t|\|)/) && fieldOf(lines[i + 1].split(/[:\t|]/)[0]))) {
            if (/^(--|sent from|this e-?mail was sent)/i.test(lines[i + 1])) break;
            more.push(lines[++i]);
          }
          value = [value, ...more].join("\n").trim();
        }
        const v = f === "message" ? value.replace(/\n{3,}/g, "\n\n").trim() || undefined : clean(value);
        if (v && !out[f]) out[f] = v.slice(0, f === "message" ? 3000 : 200);
        continue;
      }
    }
    // A label on its own line ("Name") followed by the value.
    const f = fieldOf(line);
    if (f && lines[i + 1] && !fieldOf(lines[i + 1])) {
      const v = clean(lines[i + 1]);
      if (v && !out[f]) { out[f] = v.slice(0, 200); i++; }
    }
  }
  return out;
}

/** "🚨 [New Lead] Ahmed - Knee Replacement (International)" → name "Ahmed", treatment "Knee Replacement", tag "International". */
export function parseSubject(subject: string) {
  const rest = subject.replace(/^.*?\[\s*new\s+(?:lead|enquiry|inquiry)\s*\]\s*/i, "").replace(/^\W*new\s+(?:lead|enquiry|inquiry)\s*[:\-–]?\s*/i, "").trim();
  const tag = rest.match(/\(([^()]*)\)\s*$/)?.[1]?.trim() || undefined;
  const noTag = rest.replace(/\s*\([^()]*\)\s*$/, "").trim();
  const [name, ...treatment] = noTag.split(/\s+[-–—|]\s+/);
  return { name: clean(name), treatment: clean(treatment.join(" - ")), tag };
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE = /(\+?\d[\d\s().-]{7,18}\d)/;

/**
 * A form email without the "[New Lead]" subject: sent by a machine (or the inbox itself), naming the visitor and a
 * way to reach them. A person or partner writing in keeps their email as an ordinary message.
 */
function looksLikeForm(m: { subject?: string | null; ownAddress: string; fromEmail?: string; bulk?: boolean; replyTo?: string | null }, f: Partial<Record<Field, string>>) {
  if (!m.fromEmail || m.bulk || /^\s*(re|fwd?):/i.test(m.subject ?? "")) return false;
  const own = m.ownAddress.toLowerCase();
  const from = m.fromEmail.toLowerCase();
  const email = f.email?.match(EMAIL_RE)?.[0]?.toLowerCase();
  const reachable = (!!email && email !== own) || PHONE_RE.test(f.phone ?? f.whatsapp ?? "");
  if (!(f.name || f.firstName) || !reachable) return false;
  const loose = LOOSE_SUBJECT.test(m.subject ?? "");
  const byMachine = from === own || isAutomatedAddress(from) || (!isPersonalMailbox(from) && (loose || (!!email && m.replyTo?.toLowerCase() === email)));
  // Receipts and account mail also print a name and an email: ask for a form-like subject or an enquiry field.
  return byMachine && (loose || !!(f.message || f.treatment));
}

/**
 * Turns a website-form email into a lead. `ownAddress` is the inbox itself: it is never taken as the patient's
 * email. Returns null when the email is not a form submission or names no patient.
 */
export function parseFormLeadEmail(m: { subject?: string | null; text: string; messageId: string; replyTo?: string | null; ownAddress: string; fromEmail?: string; bulk?: boolean }): FormLead | null {
  if (isOwnAlert(m.subject, m.text)) return null;
  const marked = isFormLeadSubject(m.subject);
  const f = parseFields(m.text);
  if (!marked && !looksLikeForm(m, f)) return null;
  const s = marked ? parseSubject(m.subject ?? "") : { name: undefined, treatment: undefined, tag: undefined };
  const own = m.ownAddress.toLowerCase();

  const fullName = clean([f.firstName, f.lastName].filter(Boolean).join(" ")) || f.name || s.name;
  if (!fullName || fullName.length < 2) return null;

  const emailCandidates = [f.email, m.replyTo, m.text.match(EMAIL_RE)?.[0]].map((e) => e?.match(EMAIL_RE)?.[0]?.toLowerCase());
  const email = emailCandidates.find((e) => e && e !== own);
  const phoneRaw = f.phone || f.whatsapp || undefined;
  const phone = phoneRaw?.match(PHONE_RE)?.[1]?.replace(/[\s().-]/g, "") || undefined;
  const whatsapp = f.whatsapp?.match(PHONE_RE)?.[1]?.replace(/[\s().-]/g, "");
  const treatment = f.treatment || s.treatment;

  const enquiry = [treatment ? `Treatment: ${treatment}` : "", f.message ?? ""].filter(Boolean).join("\n") || undefined;
  const notes = [
    "Received by email from the website form",
    m.subject ? `Subject: ${m.subject.trim()}` : "",
    s.tag ? `Form: ${s.tag}` : "",
    f.date ? `Preferred / travel date: ${f.date}` : "",
    f.age ? `Age: ${f.age}` : "",
    f.gender ? `Gender: ${f.gender}` : "",
    whatsapp && whatsapp !== phone ? `WhatsApp: ${whatsapp}` : "",
  ].filter(Boolean).join("\n");

  return {
    fullName: fullName.slice(0, 120),
    ...(email ? { email } : {}),
    ...(phone ? { phone } : {}),
    ...(f.country ? { country: f.country.slice(0, 100) } : {}),
    ...(f.city ? { city: f.city.slice(0, 100) } : {}),
    ...(enquiry ? { enquiry: enquiry.slice(0, 2000) } : {}),
    notes,
    externalRef: `email:${m.messageId}`.slice(0, 190),
    ...(adSourceName(m.subject, m.text) ? { sourceName: "Google Ads" } : {}),
  };
}
