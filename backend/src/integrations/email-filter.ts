/**
 * Decides whether an email is automated (notifications, newsletters, receipts, auto-acknowledgements) rather
 * than a person writing to the team. Automated mail must not open conversations or leads in the CRM.
 * Website-form emails ("[New Lead] …") are recognised before this check and are never dropped by it.
 */

// Local parts used by machines, not people: noreply@, notifications@, mailer-daemon@ …
const AUTOMATED_LOCAL = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|dont[-_.]?reply|mailer[-_.]?daemon|postmaster|bounces?|notifications?|notify|alerts?|newsletters?|news|updates?|digest|marketing|promotions?|offers?|deals|automated|auto[-_.]?(reply|confirm|mailer)|system|daemon|calendar[-_.]?notification|accounts?[-_.]?(security|noreply)|security[-_.]?(alert|noreply)|requests?\d*|ticket(s|ing)?|billing|invoices?|receipts?|survey)(\b|[-_.+])/i;
const AUTOMATED_LOCAL_ANYWHERE = /no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer[-_.]?daemon|bounce/i;

// Senders whose mail is always platform notifications for this inbox.
const AUTOMATED_DOMAINS = [
  "google.com", "accounts.google.com", "youtube.com", "facebookmail.com", "meta.com", "instagram.com",
  "linkedin.com", "twitter.com", "x.com", "microsoft.com", "microsoftonline.com", "apple.com",
  "amazon.com", "amazonses.com", "paypal.com", "razorpay.com", "stripe.com", "github.com", "atlassian.com", "slack.com",
  "zoom.us", "hubspot.com", "mailchimp.com", "sendgrid.net", "mailgun.org", "godaddy.com", "hostinger.com", "wordpress.com",
  "canva.com", "quora.com", "pinterest.com", "naukri.com", "indeed.com", "justdial.com", "indiamart.com", "truecaller.com",
  "whatsapp.com", "metricool.com", "notion.so", "figma.com", "anthropic.com", "openai.com",
];

const AUTOMATED_NAME = /\b(no[- ]?reply|do not reply|notifications?|alerts?|newsletter|billing|digest)\b/i;

const AUTOMATED_SUBJECT = /^(\s*(automatic reply|auto[- ]?reply|out of (the )?office|undeliverable|delivery status notification|mail delivery (failed|subsystem)|returned mail|read:|accepted:|declined:|invitation:|updated invitation|security alert|sign[- ]?in|new sign[- ]?in|verify your|verification code|your (otp|code|verification|account|order|invoice|receipt|subscription|payment|password)|password reset|reset your password|welcome to|thank you for (your (request|enquiry|inquiry|order|registration|submission|application|interest|purchase|payment|subscription)|registering|subscribing|submitting|contacting|choosing)|thanks for (registering|subscribing|signing)|confirm your|account (recovered|recovery|update|alert)|weekly|monthly|daily|newsletter|webinar|offer|sale\b|% off|invoice|receipt|order (confirmation|#|no))|.*\b(otp|one[- ]time password|verification code|unsubscribe)\b)/i;

// Phrases automated mail carries in its first lines; checked only above the quoted part of a reply.
const AUTOMATED_BODY = /(do not reply to this (e-?mail|message)|please do not reply|this (is an|e-?mail is) (automated|auto-?generated|system[- ]generated)|this is a system[- ]generated|this mailbox is not monitored|you (are )?receiv(ed|ing) this (e-?mail|message) because|to unsubscribe|unsubscribe (here|from)|manage (your )?(email )?preferences|view (this e-?mail )?in (your )?browser|keep track of your google account|privacy policy\s*\|\s*terms|©\s*20\d\d)/i;

export interface EmailForFilter {
  fromEmail: string;
  fromName?: string | null;
  subject?: string | null;
  body?: string | null;
  /** Reads one header (case-insensitive); undefined when absent. */
  header?: (name: string) => string | undefined;
  /** Gmail label ids (Gmail API only), e.g. CATEGORY_PROMOTIONS. */
  labels?: string[];
}

// Personal mailbox providers: a patient's own address there is never judged by its keywords alone.
const PERSONAL_DOMAINS = /^(gmail|googlemail|yahoo(\.co)?|ymail|rocketmail|hotmail|outlook|live|msn|icloud|me|mac|aol|proton(mail)?|pm|zoho|gmx|mail|yandex|rediffmail|inbox)\.[a-z.]{2,6}$/;

/** gmail.com, yahoo.com…: a person's own mailbox, not a hospital, agency or company address. */
export const isPersonalMailbox = (email: string) => PERSONAL_DOMAINS.test(email.trim().toLowerCase().split("@")[1] ?? "");

export function isAutomatedAddress(email: string) {
  const e = email.trim().toLowerCase();
  const [local = "", domain = ""] = e.split("@");
  if (!domain) return true;
  if (AUTOMATED_LOCAL_ANYWHERE.test(local)) return true;
  if (PERSONAL_DOMAINS.test(domain)) return false;
  if (AUTOMATED_LOCAL.test(local)) return true;
  return AUTOMATED_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

/** The reply the person wrote, without the quoted earlier message. */
function ownText(body: string) {
  const cut = body.search(/^\s*(on .{5,120} wrote:|-{2,}\s*original message|from:\s.+@|>)/im);
  return (cut > 0 ? body.slice(0, cut) : body).slice(0, 4000);
}

/** Returns the reason the email is automated, or null when a person wrote it. */
export function automatedReason(m: EmailForFilter): string | null {
  if (isAutomatedAddress(m.fromEmail)) return "automated sender address";
  const h = (n: string) => m.header?.(n)?.toString().trim();
  const labels = m.labels ?? [];
  if (h("list-unsubscribe") || h("list-id") || h("list-post")) return "mailing list";
  const precedence = h("precedence")?.toLowerCase();
  if (precedence && /bulk|junk|list|auto/.test(precedence)) return "bulk precedence";
  const autoSubmitted = h("auto-submitted")?.toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") return "auto-submitted";
  if (h("x-autoreply") || h("x-autorespond") || h("x-auto-response-suppress") || h("x-mailgun-sid") || h("x-mc-user") || h("x-sg-eid") || h("x-campaign") || h("x-campaignid")) return "bulk mail service";
  // A person's own mailbox, or a reply to a mail we sent: words like "offer", "invoice" or "monthly" prove nothing.
  if (labels.includes("SPAM")) return "spam";
  if (isPersonalMailbox(m.fromEmail) || h("in-reply-to")) return null;
  // Updates and Forums hold plenty of real mail (forms, hospitals, agencies), so only these two tabs count.
  if (labels.some((l) => l === "CATEGORY_PROMOTIONS" || l === "CATEGORY_SOCIAL")) return "Gmail category";
  if (m.fromName && AUTOMATED_NAME.test(m.fromName)) return "automated sender name";
  if (m.subject && AUTOMATED_SUBJECT.test(m.subject)) return "automated subject";
  if (m.body && AUTOMATED_BODY.test(ownText(m.body))) return "automated content";
  return null;
}

export const isAutomatedEmail = (m: EmailForFilter) => automatedReason(m) !== null;

/**
 * Website forms often send from the inbox itself or from wordpress@ / noreply@, with the visitor in Reply-To.
 * Returns that visitor, or null when Reply-To names nobody a person could be reached at.
 */
export function formVisitor(m: { fromEmail: string; replyTo?: { name?: string | null; email?: string | null } | null; ownAddress: string; bulk?: boolean }) {
  const email = m.replyTo?.email?.trim().toLowerCase();
  const from = m.fromEmail.toLowerCase();
  const own = m.ownAddress.toLowerCase();
  if (!email || m.bulk || email === own || email === from || !isPersonalMailbox(email)) return null;
  return from === own || isAutomatedAddress(from) || /^(wordpress|website|web|forms?|contact|enquir(y|ies)|inquir(y|ies)|leads?)@/.test(from) ? { email, name: m.replyTo?.name?.trim() || email } : null;
}

/** The CRM's own mail to the owner or staff (lead alerts, daily report): never shown as a conversation. */
export const isStaffMailSubject = (subject?: string | null) => /^(LWE CRM (alert|report)\b|Good morning [–-] today at LWE|End of day [–-] LWE summary)/i.test(subject?.trim() ?? "");
