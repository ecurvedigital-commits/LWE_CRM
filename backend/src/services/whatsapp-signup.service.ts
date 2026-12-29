import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { env } from "../config/env.js";
import { logger } from "../config/logger.js";
import { prisma } from "../config/prisma.js";
import { graphGet, graphPost, graphUrl } from "../integrations/meta.js";
import { isProtectedNumber as isProtected, subscribeWhatsAppAccount } from "../integrations/whatsapp.js";
import { providerFetch } from "../integrations/http.js";
import { sha256 } from "../utils/crypto.js";
import { ApiError } from "../utils/errors.js";
import { getCredentials, saveCredentials } from "./integration.service.js";

/**
 * WhatsApp Embedded Signup, including WhatsApp Business app coexistence: the business keeps using the
 * WhatsApp Business app on their phone (no logout, chats kept) while the CRM uses the Cloud API on the
 * same number. Onboarding is done by the business itself in Meta's popup (QR scan from the phone), either
 * from Settings or from a one-time link the CRM admin sends them.
 */

export const SIGNUP_LINK_TTL_HOURS = 72;

export type SignupMode = "coexistence" | "cloud_api";

export interface SignupResult {
  code: string;
  wabaId: string;
  phoneNumberId?: string;
  businessId?: string;
  mode: SignupMode;
}

/** Public, non-secret values the browser needs to open Meta's Embedded Signup popup. */
export async function getSignupConfig() {
  const { creds } = await getCredentials("WHATSAPP");
  const missing = [
    !creds.appId && "Meta App ID",
    !creds.embeddedSignupConfigId && "Embedded Signup configuration ID",
    !creds.appSecret && "Meta App Secret",
  ].filter(Boolean);
  if (missing.length) {
    throw new ApiError(503, `WhatsApp Connect with Meta is not set up yet. In Settings › Channels › WhatsApp, add: ${missing.join(", ")}.`, "NOT_CONFIGURED");
  }
  return { appId: creds.appId, configId: creds.embeddedSignupConfigId, graphVersion: env.META_GRAPH_VERSION };
}

// ───────────────────────── One-time client links ─────────────────────────

export async function createSignupLink(userId: string, allowReplace = false) {
  await getSignupConfig(); // fail early: a link is useless until the Meta app values are saved
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SIGNUP_LINK_TTL_HOURS * 3600_000);
  await prisma.$transaction([
    // Only the newest link works: older unused links are revoked.
    prisma.whatsAppSignupLink.updateMany({ where: { usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } }),
    prisma.whatsAppSignupLink.deleteMany({ where: { expiresAt: { lte: new Date(Date.now() - 30 * 86400_000) } } }),
    prisma.whatsAppSignupLink.create({ data: { tokenHash: sha256(token), createdById: userId, expiresAt, allowReplace } }),
  ]);
  return { token, expiresAt };
}

const INVALID_LINK = "This connection link is invalid, already used or expired. Ask your CRM administrator for a new link.";

async function findActiveLink(token: string) {
  if (!token || token.length > 128) return null;
  const link = await prisma.whatsAppSignupLink.findUnique({ where: { tokenHash: sha256(token) } });
  if (!link || link.usedAt || link.revokedAt || link.expiresAt <= new Date()) return null;
  return link;
}

export async function checkSignupLink(token: string) {
  const link = await findActiveLink(token);
  if (!link) throw new ApiError(410, INVALID_LINK, "LINK_INVALID");
  return { ...(await getSignupConfig()), expiresAt: link.expiresAt };
}

/** Completes signup from a client link. The link is claimed first so it cannot be used twice in parallel. */
export async function completeSignupViaLink(token: string, input: SignupResult) {
  const link = await findActiveLink(token);
  if (!link) throw new ApiError(410, INVALID_LINK, "LINK_INVALID");
  const claimed = await prisma.whatsAppSignupLink.updateMany({
    where: { id: link.id, usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
    data: { usedAt: new Date() },
  });
  if (claimed.count !== 1) throw new ApiError(410, INVALID_LINK, "LINK_INVALID");
  try {
    return { ...(await completeSignup(input, link.allowReplace)), createdById: link.createdById };
  } catch (e) {
    // Let the client retry with the same link if Meta or the network failed.
    await prisma.whatsAppSignupLink.updateMany({ where: { id: link.id, expiresAt: { gt: new Date() } }, data: { usedAt: null } });
    throw e;
  }
}

// ───────────────────────── Completing the signup ─────────────────────────

async function exchangeCode(code: string, appId: string, appSecret: string) {
  const url = new URL(graphUrl("oauth/access_token"));
  url.search = new URLSearchParams({ client_id: appId, client_secret: appSecret, code }).toString();
  try {
    const r = await providerFetch(url.toString(), {}, { retries: 0 });
    if (typeof r?.access_token !== "string") throw new Error("no token");
    return r.access_token as string;
  } catch {
    throw ApiError.badRequest("Meta did not accept the signup code. It may have expired: start Connect WhatsApp again.");
  }
}

const digits = (v: unknown) => String(v ?? "").replace(/\D/g, "");

/**
 * The CRM holds one WhatsApp number. Refuses to touch a protected number, and to replace a different connected
 * number unless an admin agreed. Runs before anything is changed at Meta or in the CRM.
 */
async function assertMayConnect(number: { id: string; display_phone_number?: string }, creds: Record<string, string>, allowReplace: boolean) {
  if (isProtected(number.display_phone_number)) {
    throw new ApiError(409, `${number.display_phone_number} is locked in the CRM (WHATSAPP_PROTECTED_NUMBERS), so it was not connected. Use another number.`, "NUMBER_PROTECTED");
  }
  if (!creds.phoneNumberId || creds.phoneNumberId === number.id) return;
  // Always ask Meta which number this is: the saved name can be out of date.
  const current: string | undefined = creds.accessToken
    ? await graphGet(`${encodeURIComponent(creds.phoneNumberId)}?fields=display_phone_number`, creds.accessToken).then((r) => r?.display_phone_number, () => undefined)
    : undefined;
  const row = current ? null : await prisma.channelConnection.findUnique({ where: { channel: "WHATSAPP" } });
  const known = current ?? (row?.accountId === creds.phoneNumberId ? row.displayName?.match(/\(([^()]*)\)$/)?.[1] : undefined);
  if (isProtected(known)) {
    throw new ApiError(409, `The CRM is connected to ${known}, which is locked (WHATSAPP_PROTECTED_NUMBERS). Test the new number on a separate copy of the CRM.`, "NUMBER_PROTECTED");
  }
  if (!digits(known) && env.WHATSAPP_PROTECTED_NUMBERS.split(",").some(digits)) {
    throw new ApiError(409, "The CRM could not check which WhatsApp number is connected now, so nothing was changed. Fix or disconnect that connection first.", "NUMBER_UNKNOWN");
  }
  if (!allowReplace) {
    throw new ApiError(409, `The CRM is already connected to ${known || "another WhatsApp number"}. Nothing was changed. An administrator must allow replacing it in Settings › Channels › WhatsApp.`, "ALREADY_CONNECTED");
  }
}

export async function completeSignup(input: SignupResult, allowReplace = false) {
  const { appId } = await getSignupConfig();
  const { creds } = await getCredentials("WHATSAPP");
  const accessToken = await exchangeCode(input.code, appId!, creds.appSecret!);

  // Never trust ids from the browser on their own: the number must belong to the WABA this token can manage.
  let numbers: { id: string; display_phone_number?: string; verified_name?: string; is_on_biz_app?: boolean }[];
  try {
    numbers = (await graphGet(`${encodeURIComponent(input.wabaId)}/phone_numbers?fields=id,display_phone_number,verified_name,is_on_biz_app`, accessToken))?.data ?? [];
  } catch (e) {
    throw ApiError.badRequest(`Could not read the WhatsApp Business account from Meta: ${(e as Error).message}`);
  }
  const number = input.phoneNumberId ? numbers.find((n) => n.id === input.phoneNumberId) : numbers.length === 1 ? numbers[0] : undefined;
  if (!number) {
    throw ApiError.badRequest(input.phoneNumberId
      ? "The WhatsApp number returned by Meta does not belong to the selected WhatsApp Business account."
      : "Meta did not say which WhatsApp number was connected. Start Connect WhatsApp again.");
  }

  await assertMayConnect(number, creds, allowReplace);
  // The popup also lets people pick an ordinary number: Meta, not the browser, says which kind this one is.
  const mode: SignupMode = number.is_on_biz_app === undefined ? input.mode : number.is_on_biz_app ? "coexistence" : "cloud_api";

  // Deliver this WABA's webhooks (messages, phone-app echoes, history) to our Meta app.
  try {
    await subscribeWhatsAppAccount(input.wabaId, accessToken, creds.verifyToken);
  } catch (e) {
    throw ApiError.badRequest(`Meta did not allow webhook subscription for this WhatsApp account: ${(e as Error).message}`);
  }

  const before = await prisma.channelConnection.findUnique({ where: { channel: "WHATSAPP" } });
  const result = await saveCredentials("WHATSAPP", { phoneNumberId: number.id, accessToken, wabaId: input.wabaId });
  if (!result.ok && before) {
    // Keep the previous connection working when the new one cannot be verified.
    const { credentialsEncrypted, status, lastError } = before;
    await prisma.channelConnection.update({ where: { channel: "WHATSAPP" }, data: { credentialsEncrypted, status, lastError } });
  }
  if (!result.ok) throw ApiError.badRequest(result.error ?? "WhatsApp connection could not be verified");

  const warnings: string[] = [];
  let historySync: "requested" | "failed" | "not_applicable" = "not_applicable";
  if (mode === "coexistence") {
    // Names saved in the phone's address book. Optional: chats work without them.
    await graphPost(`${number.id}/smb_app_data`, accessToken, { messaging_product: "whatsapp", sync_type: "smb_app_state_sync" })
      .catch(() => logger.warn({ phoneNumberId: number.id }, "WhatsApp contact sync request failed"));
    // Must be requested within 24 hours of onboarding. Meta only sends history the business chose to share.
    try {
      await graphPost(`${number.id}/smb_app_data`, accessToken, { messaging_product: "whatsapp", sync_type: "history" });
      historySync = "requested";
    } catch (e) {
      historySync = "failed";
      warnings.push(`Connected, but old chats could not be requested: ${(e as Error).message}`);
      logger.warn({ phoneNumberId: number.id }, "WhatsApp history sync request failed");
    }
  } else {
    warnings.push("This number was connected as a Cloud API number. If it shows as not registered, finish registration in WhatsApp Manager.");
  }

  const row = await prisma.channelConnection.findUniqueOrThrow({ where: { channel: "WHATSAPP" } });
  await prisma.channelConnection.update({
    where: { channel: "WHATSAPP" },
    data: {
      config: {
        ...((row.config ?? {}) as Record<string, unknown>),
        onboarding: mode,
        wabaId: input.wabaId,
        businessId: input.businessId ?? null,
        displayPhoneNumber: number.display_phone_number ?? null,
        connectedAt: new Date().toISOString(),
        historySync,
      } as Prisma.InputJsonValue,
    },
  });
  await prisma.integrationLog.create({
    data: {
      channel: "WHATSAPP", direction: "OUTBOUND", eventType: "embedded_signup.complete", status: "PROCESSED", processedAt: new Date(),
      payload: { wabaId: input.wabaId, phoneNumberId: number.id, mode, historySync },
      ...(warnings.length ? { error: warnings.join(" ").slice(0, 500) } : {}),
    },
  });
  return {
    ok: true,
    displayName: result.displayName ?? `${number.verified_name ?? "WhatsApp"} (${number.display_phone_number ?? number.id})`,
    phoneNumberId: number.id,
    wabaId: input.wabaId,
    mode,
    historySync,
    warnings,
  };
}
