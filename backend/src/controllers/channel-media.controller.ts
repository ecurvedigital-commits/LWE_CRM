import type { Request, Response } from "express";
import { getCredentials } from "../services/integration.service.js";
import { prisma } from "../config/prisma.js";
import { fetchGmailAttachment } from "../integrations/gmail.js";
import { fetchWhatsAppMedia } from "../integrations/whatsapp.js";
import { conversationScope } from "./conversation.controller.js";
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

function sendAttachment(res: Response, body: Buffer, name: string, mimeType?: string) {
  const validMime = mimeType && /^[\w.+-]+\/[\w.+-]+$/.test(mimeType) ? mimeType : "application/octet-stream";
  res.setHeader("Content-Type", validMime);
  res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(name.replace(/[\r\n]/g, "_"))}`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  res.send(body);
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
  const { creds } = await getCredentials("WHATSAPP");
  const file = await fetchWhatsAppMedia(creds, mediaId);
  sendAttachment(res, file.buffer, attachment.name ?? "whatsapp-media", attachment.mimeType ?? file.mimeType);
}
