import type { ChannelAdapter } from "./types.js";

/** Leads posted to the CRM by the website form and by Google Ads lead forms. The keys are the CRM's own; there is no provider to ask. */
export const websiteAdapter: ChannelAdapter = {
  channel: "WEBSITE",
  label: "Website forms and Google Ads lead forms",
  webhookPath: "/api/webhooks/website",
  docsUrl: "https://support.google.com/google-ads/answer/9423234",
  credentialFields: [
    { key: "webhookSecret", label: "Website form key", secret: true, envVar: "WEBSITE_WEBHOOK_SECRET", optional: true },
    { key: "googleAdsKey", label: "Google Ads key", secret: true, envVar: "GOOGLE_ADS_WEBHOOK_KEY", optional: true },
  ],
  isComplete: (c) => !!(c.webhookSecret || c.googleAdsKey),
  async verify(c) {
    return { ok: true, displayName: [c.webhookSecret && "Website forms", c.googleAdsKey && "Google Ads"].filter(Boolean).join(" + ") };
  },
};

/** Field names used by common form builders (Contact Form 7, WPForms, Elementor, plain HTML), mapped to ours. */
const FIELD_NAMES: Record<string, string> = {
  name: "name", fullname: "fullName", patientname: "name", contactname: "name",
  email: "email", emailaddress: "email", mail: "email",
  phone: "phone", phonenumber: "phone", mobile: "phone", mobilenumber: "phone", tel: "phone", telephone: "phone", contactnumber: "phone",
  whatsapp: "whatsapp", whatsappnumber: "whatsapp",
  country: "country", city: "city", treatment: "treatment", service: "treatment",
  message: "message", comment: "message", comments: "message", enquiry: "enquiry", inquiry: "enquiry", query: "enquiry",
  pageurl: "pageUrl", utmcampaign: "utmCampaign",
};

/** A posted form with its fields renamed to the ones the website webhook reads. Names that already match win. */
export function normalizeFormFields(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  const out: Record<string, unknown> = {};
  const own = new Set(["fullName", "name", "email", "phone", "whatsapp", "country", "city", "treatment", "enquiry", "message", "notes", "pageUrl", "utmCampaign", "externalId"]);
  const entries = Object.entries(body as Record<string, unknown>);
  for (const [k, v] of entries) if (own.has(k) && v !== "" && v != null) out[k] = typeof v === "number" ? String(v) : v;
  const parts: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (own.has(k) || (typeof v !== "string" && typeof v !== "number") || !String(v).trim()) continue;
    const plain = k.toLowerCase().replace(/^your[-_ ]/, "").replace(/[^a-z]/g, "");
    if (plain === "firstname" || plain === "lastname") parts[plain] = String(v).trim();
    const to = FIELD_NAMES[plain];
    if (to && out[to] === undefined) out[to] = String(v);
  }
  const joined = [parts.firstname, parts.lastname].filter(Boolean).join(" ");
  if (joined && !out.name && !out.fullName) out.name = joined;
  return out;
}
