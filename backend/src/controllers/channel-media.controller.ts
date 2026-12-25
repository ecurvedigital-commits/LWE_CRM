import type { Request, Response } from "express";
import { getCredentials } from "../services/integration.service.js";
import { logger } from "../config/logger.js";
import { prisma } from "../config/prisma.js";
import { fetchGmailAttachment } from "../integrations/gmail.js";
import { loadWhatsAppMedia } from "../services/whatsapp-media.service.js";
import { conversationScope } from "./conversation.controller.js";
import { sendAttachment } from "../utils/download.js";
import { ApiError } from "../utils/errors.js";

type ProviderAttachment = {
  name?: string;
  mimeType?: string;
  providerMediaId?: string;
  providerMessageId?: string;
};

async function findMessage(req: Request, channel: "GMAIL" | "WHATSAPP") {
  const messageId = String(req.params.messageId ?? "");
  const message = await prisma.message.findFirst({
    where: { externalId: messageId, conversation: { channel, ...conversationScope(req.user!) } },
    select: { attachments: true },
  });
  if (!message) throw ApiError.notFound("Message attachment");
  return message.attachments as ProviderAttachment[] | null;
}

export async function gmailAttachment(req: Request, res: Response) {
  const messageId = String(req.params.messageId ?? "");
  const attachmentId = String(req.params.attachmentId ?? "");
  const attachments = await findMessage(req, "GMAIL");
  const attachment = attachments?.find((item) => item.providerMessageId === messageId && item.providerMediaId === attachmentId);
  if (!attachment) throw ApiError.notFound("Message attachment");
  const { creds } = await getCredentials("GMAIL");
  const bytes = await fetchGmailAttachment(creds, messageId, attachmentId);
  sendAttachment(res, bytes, attachment.name ?? "gmail-attachment", attachment.mimeType);
}

export async function whatsAppAttachment(req: Request, res: Response) {
  const messageId = String(req.params.messageId ?? "");
  const mediaId = String(req.params.mediaId ?? "");
  const attachments = await findMessage(req, "WHATSAPP");
  const attachment = attachments?.find((item) => item.providerMediaId === mediaId);
  if (!attachment) throw ApiError.notFound("Message attachment");
  const file = await loadWhatsAppMedia(mediaId).catch((e: Error) => {
    logger.warn({ error: e.message }, "WhatsApp media could not be loaded");
    throw ApiError.badRequest("WhatsApp did not give this file. It keeps files for only 7 days; older ones can be opened in WhatsApp on the phone.");
  });
  sendAttachment(res, file.buffer, attachment.name ?? "whatsapp-media", attachment.mimeType ?? file.mimeType);
}
