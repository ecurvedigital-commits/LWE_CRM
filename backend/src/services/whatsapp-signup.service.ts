import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { env } from "../config/env.js";
import { logger } from "../config/logger.js";
import { prisma } from "../config/prisma.js";
import { graphGet, graphPost, graphUrl } from "../integrations/meta.js";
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

export async function createSignupLink(userId: string) {
  await getSignupConfig(); // fail early: a link is useless until the Meta app values are saved
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SIGNUP_LINK_TTL_HOURS * 3600_000);
  await prisma.$transaction([
    // Only the newest link works: older unused links are revoked.
    prisma.whatsAppSignupLink.updateMany({ where: { usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } }),
    prisma.whatsAppSignupLink.deleteMany({ where: { expiresAt: { lte: new Date(Date.now() - 30 * 86400_000) } } }),
    prisma.whatsAppSignupLink.create({ data: { tokenHash: sha256(token), createdById: userId, expiresAt } }),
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
    return { ...(await completeSignup(input)), createdById: link.createdById };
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

export async function completeSignup(input: SignupResult) {
  const { appId } = await getSignupConfig();
  const { creds } = await getCredentials("WHATSAPP");
  const accessToken = await exchangeCode(input.code, appId!, creds.appSecret!);

  // Never trust ids from the browser on their own: the number must belong to the WABA this token can manage.
  let numbers: { id: string; display_phone_number?: string; verified_name?: string }[];
  try {
    numbers = (await graphGet(`${encodeURIComponent(input.wabaId)}/phone_numbers?fields=id,display_phone_number,verified_name`, accessToken))?.data ?? [];
  } catch (e) {
    throw ApiError.badRequest(`Could not read the WhatsApp Business account from Meta: ${(e as Error).message}`);
  }
  const number = input.phoneNumberId ? numbers.find((n) => n.id === input.phoneNumberId) : numbers.length === 1 ? numbers[0] : undefined;
  if (!number) {
    throw ApiError.badRequest(input.phoneNumberId
      ? "The WhatsApp number returned by Meta does not belong to the selected WhatsApp Business account."
      : "Meta did not say which WhatsApp number was connected. Start Connect WhatsApp again.");
  }

  // Deliver this WABA's webhooks (messages, phone-app echoes, history) to our Meta app.
  try {
    await graphPost(`${encodeURIComponent(input.wabaId)}/subscribed_apps`, accessToken, {});
  } catch (e) {
    throw ApiError.badRequest(`Meta did not allow webhook subscription for this WhatsApp account: ${(e as Error).message}`);
  }

  const result = await saveCredentials("WHATSAPP", { phoneNumberId: number.id, accessToken, wabaId: input.wabaId });
  if (!result.ok) throw ApiError.badRequest(result.error ?? "WhatsApp connection could not be verified");

  const warnings: string[] = [];
  let historySync: "requested" | "failed" | "not_applicable" = "not_applicable";
  if (input.mode === "coexistence") {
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
        onboarding: input.mode,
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
      payload: { wabaId: input.wabaId, phoneNumberId: number.id, mode: input.mode, historySync },
      ...(warnings.length ? { error: warnings.join(" ").slice(0, 500) } : {}),
    },
  });
  return {
    ok: true,
    displayName: result.displayName ?? `${number.verified_name ?? "WhatsApp"} (${number.display_phone_number ?? number.id})`,
    phoneNumberId: number.id,
    wabaId: input.wabaId,
    mode: input.mode,
    historySync,
    warnings,
  };
}
