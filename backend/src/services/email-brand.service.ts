import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { renderBrandedEmail, webUrl, type EmailBlocks, type EmailBrand, type EmailLogo } from "../integrations/branded-email.js";
import { BRAND_LOGO_NAME, type InlineImage, type OutboundAttachment } from "../integrations/types.js";
import { getAutomationSettings, type AutomationConfig } from "./automation/settings.js";

/** Puts the company's layout, contact details and logo around the emails sent to patients and partners. */

/** backend/assets: the same place seen from src/services and dist/services. */
const assets = new URL("../../assets/", import.meta.url);
const LOGOS = {
  full: { file: "email-logo.png", width: 234, height: 83 },
  icon: { file: "email-icon.png", width: 83, height: 83 },
};
const cache = new Map<string, Buffer | null>();

/** Reads a logo file once; null (also remembered) when it is not there. */
function logoFile(name: string) {
  if (!cache.has(name)) {
    let data: Buffer | null = null;
    try { data = fs.readFileSync(fileURLToPath(new URL(name, assets))); } catch { /* the drawn initials are used */ }
    cache.set(name, data);
  }
  return cache.get(name)!;
}

export function emailBrand(cfg: Pick<AutomationConfig, "brand" | "accounts">, mailbox?: string): EmailBrand {
  const b = cfg.brand;
  return {
    name: b.name || cfg.accounts.companyLegalName || "LWE",
    phone: b.phone, whatsapp: b.whatsapp, website: b.website, hours: b.supportHours,
    email: b.email || mailbox || "",
    address: b.address || cfg.accounts.companyAddress,
  };
}

const LOGO_CID = "lwe-brand-logo@crm";

/** The logo to place in an email as `cid:…`; no cid when the file is missing. */
export function emailLogo(kind: keyof typeof LOGOS): { cid?: string; inlineImages: InlineImage[] } {
  const file = logoFile(LOGOS[kind].file);
  return file ? { cid: LOGO_CID, inlineImages: [{ cid: LOGO_CID, filename: BRAND_LOGO_NAME, contentType: "image/png", content: file }] } : { inlineImages: [] };
}

export async function brandedEmail(p: {
  text: string;
  subject: string | null;
  /** Starts a new thread, so it gets the full layout; replies get the light one. */
  fresh: boolean;
  files?: Pick<OutboundAttachment, "name">[];
  blocks?: EmailBlocks;
  mailbox?: string;
}): Promise<{ html: string; inlineImages: InlineImage[] }> {
  const cfg = await getAutomationSettings();
  const reply = !p.fresh || /^re:/i.test(p.subject ?? "");
  const compact = reply && !p.files?.length && !p.blocks?.highlights?.length && !webUrl(p.blocks?.cta?.url);
  const kind = LOGOS[compact ? "icon" : "full"];
  const { cid, inlineImages } = emailLogo(compact ? "icon" : "full");
  const logo: EmailLogo = cid ? { cid, width: kind.width, height: kind.height } : { url: cfg.brand.logoUrl };
  return {
    html: renderBrandedEmail({
      ...p.blocks, text: p.text, subject: p.subject ?? undefined, brand: emailBrand(cfg, p.mailbox), logo, compact,
      ...(p.files?.length ? { attachmentNote: `Attached: ${p.files.map((f) => f.name).join(", ")}` } : {}),
    }),
    inlineImages,
  };
}
