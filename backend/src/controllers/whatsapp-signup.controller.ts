import type { Request, Response } from "express";
import { z } from "zod";
import { audit } from "../services/audit.service.js";
import { checkSignupLink, completeSignup, completeSignupViaLink, createSignupLink, getSignupConfig } from "../services/whatsapp-signup.service.js";
import { ok } from "../utils/response.js";

const metaId = z.string().trim().regex(/^\d{1,32}$/, "Invalid Meta ID");

export const completeSchema = z.object({
  code: z.string().min(1).max(4096),
  wabaId: metaId,
  phoneNumberId: metaId.optional(),
  businessId: metaId.optional(),
  mode: z.enum(["coexistence", "cloud_api"]).default("coexistence"),
});

/** Only signed-in admins may agree to replace a connected number; the public link carries its own setting. */
const replaceExisting = z.boolean().default(false);
export const adminCompleteSchema = completeSchema.extend({ replaceExisting });
export const createLinkSchema = z.object({ replaceExisting });

const token = z.string().min(20).max(128);
export const linkCheckSchema = z.object({ token });
export const linkCompleteSchema = completeSchema.extend({ token });

export async function config(_req: Request, res: Response) {
  ok(res, await getSignupConfig());
}

export async function complete(req: Request, res: Response) {
  const { replaceExisting: allowReplace, ...input } = res.locals.body as z.infer<typeof adminCompleteSchema>;
  const result = await completeSignup(input, allowReplace);
  await audit(req, "channel.whatsapp.embedded_signup", "ChannelConnection", "WHATSAPP", { wabaId: result.wabaId, phoneNumberId: result.phoneNumberId, mode: result.mode, via: "settings" });
  ok(res, result);
}

export async function createLink(req: Request, res: Response) {
  const { replaceExisting: allowReplace } = res.locals.body as z.infer<typeof createLinkSchema>;
  const link = await createSignupLink(req.user!.id, allowReplace);
  await audit(req, "channel.whatsapp.signup_link.create", "WhatsAppSignupLink", null, { expiresAt: link.expiresAt, allowReplace });
  ok(res, link);
}

/** Public: the client's browser checks its link before showing the Connect button. */
export async function checkLink(_req: Request, res: Response) {
  ok(res, await checkSignupLink(res.locals.body.token));
}

/** Public: the client finished Meta's popup. The token, not a CRM login, authorises this one connection. */
export async function completeLink(req: Request, res: Response) {
  const { token: linkToken, ...input } = res.locals.body as z.infer<typeof linkCompleteSchema>;
  const { createdById, ...result } = await completeSignupViaLink(linkToken, input);
  await audit({ ...req, user: { id: createdById } } as unknown as Request, "channel.whatsapp.embedded_signup", "ChannelConnection", "WHATSAPP", { wabaId: result.wabaId, phoneNumberId: result.phoneNumberId, mode: result.mode, via: "client_link" });
  ok(res, { ok: true, displayName: result.displayName, historySync: result.historySync, warnings: result.warnings });
}
