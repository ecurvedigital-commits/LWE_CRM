import type { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { conversationForLead } from "../services/followup-message.service.js";
import { prisma } from "../config/prisma.js";
import { can } from "../middleware/auth.js";
import { removeFile } from "../middleware/upload.js";
import type { AuthUser } from "../models/types.js";
import { realtime } from "../realtime/socket.js";
import { audit } from "../services/audit.service.js";
import { storeUploadedFiles } from "../services/document.service.js";
import { isConnected, placeTwilioCall, sendViaChannel } from "../services/integration.service.js";
import { getLeadForUser, logActivity } from "../services/lead.service.js";
import { notify } from "../services/notification.service.js";
import { logger } from "../config/logger.js";
import { emailAttachment } from "../integrations/email-content.js";
import { emailContent, emailSource } from "../services/email-content.service.js";
import { sendAttachment } from "../utils/download.js";
import { WITHHELD_MESSAGE } from "../integrations/meta.js";
import { getAdapter } from "../integrations/registry.js";
import { ApiError } from "../utils/errors.js";
import { isRealName } from "../utils/phone.js";
import { skipTake } from "../utils/pagination.js";
import { created, ok, paginationMeta } from "../utils/response.js";

/** Users without leads.read.all see conversations assigned to them, unassigned ones, and those on their leads. */
export function conversationScope(user: AuthUser): Prisma.ConversationWhereInput {
  if (can(user, "leads.read.all")) return {};
  return { OR: [{ assignedToId: user.id }, { assignedToId: null }, { lead: { ownerId: user.id } }] };
}

/**
 * Every email that passed the filter (lastInboundAt is set) shows, imported ones and hospital replies included.
 * Threads stored before the filter existed stay out of the lists and counts unless they have a lead or the team
 * wrote in them; importing old emails again brings back the genuine ones. Nothing is deleted.
 */
const HIDE_GMAIL_NON_LEADS: Prisma.ConversationWhereInput = {
  NOT: { channel: "GMAIL", leadId: null, lastInboundAt: null, messages: { none: { direction: "OUTBOUND" } } },
};

const convInclude = {
  assignedTo: { select: { id: true, name: true } },
  patient: { select: { id: true, code: true, fullName: true, country: true, phone: true, whatsappNumber: true, email: true } },
  lead: { select: { id: true, code: true, status: true, ownerId: true, treatment: { select: { name: true } } } },
} satisfies Prisma.ConversationInclude;

/** Chats stored under a number show the patient's name when the CRM knows it. */
const withName = <T extends { contactName: string | null; patient: { fullName: string } | null }>(c: T): T =>
  !isRealName(c.contactName) && isRealName(c.patient?.fullName) ? { ...c, contactName: c.patient!.fullName } : c;

export async function getConversation(user: AuthUser, id: string) {
  const conv = await prisma.conversation.findFirst({ where: { id, ...conversationScope(user) }, include: convInclude });
  if (!conv) throw ApiError.notFound("Conversation");
  return withName(conv);
}

export async function list(req: Request, res: Response) {
  const q = res.locals.query;
  const and: Prisma.ConversationWhereInput[] = [conversationScope(req.user!), HIDE_GMAIL_NON_LEADS];
  if (q.channel) and.push({ channel: q.channel });
  if (q.status === "ACTIVE") and.push({ status: { in: ["OPEN", "PENDING"] } });
  else if (q.status) and.push({ status: q.status });
  if (q.unread) and.push({ unreadCount: { gt: 0 } });
  if (q.assigned === "me") and.push({ assignedToId: req.user!.id });
  else if (q.assigned === "unassigned") and.push({ assignedToId: null });
  else if (q.assigned) and.push({ assignedToId: q.assigned });
  if (q.search) {
    and.push({
      OR: [
        { contactName: { contains: q.search, mode: "insensitive" } },
        { contactHandle: { contains: q.search, mode: "insensitive" } },
        { subject: { contains: q.search, mode: "insensitive" } },
        { lastMessagePreview: { contains: q.search, mode: "insensitive" } },
        { patient: { fullName: { contains: q.search, mode: "insensitive" } } },
      ],
    });
  }
  // Unread chats come first on every page, however old they are; inside each group the newest activity is on top.
  const part = (unreadCount: Prisma.IntFilter) => ({ AND: [...and, { unreadCount }] });
  const [unread, read] = [part({ gt: 0 }), part({ lte: 0 })];
  const find = (where: Prisma.ConversationWhereInput, skip: number, take: number) =>
    prisma.conversation.findMany({ where, orderBy: [{ lastMessageAt: "desc" }, { id: "desc" }], include: convInclude, skip, take });
  const [unreadTotal, readTotal] = await Promise.all([prisma.conversation.count({ where: unread }), prisma.conversation.count({ where: read })]);
  const total = unreadTotal + readTotal;
  const { skip, take } = skipTake(q.page, q.pageSize);
  const top = skip < unreadTotal ? await find(unread, skip, take) : [];
  const rows = top.length < take ? [...top, ...await find(read, Math.max(0, skip - unreadTotal), take - top.length)] : top;
  ok(res, rows.map(withName), paginationMeta(q.page, q.pageSize, total));
}

export async function counts(req: Request, res: Response) {
  const scope: Prisma.ConversationWhereInput = { AND: [conversationScope(req.user!), HIDE_GMAIL_NON_LEADS] };
  const [byChannel, unread, mine, unassigned] = await Promise.all([
    prisma.conversation.groupBy({ by: ["channel"], where: { ...scope, status: { in: ["OPEN", "PENDING"] } }, _count: { _all: true }, _sum: { unreadCount: true } }),
    prisma.conversation.count({ where: { ...scope, unreadCount: { gt: 0 } } }),
    prisma.conversation.count({ where: { ...scope, assignedToId: req.user!.id, status: { in: ["OPEN", "PENDING"] } } }),
    prisma.conversation.count({ where: { ...scope, assignedToId: null, status: { in: ["OPEN", "PENDING"] } } }),
  ]);
  ok(res, {
    unreadConversations: unread, mine, unassigned,
    channels: Object.fromEntries(byChannel.map((c) => [c.channel, { open: c._count._all, unread: c._sum.unreadCount ?? 0 }])),
  });
}

export async function getOne(req: Request, res: Response) {
  const conv = await getConversation(req.user!, req.params.id as string);
  const connected = getAdapter(conv.channel)?.send ? await isConnected(conv.channel) : conv.channel === "PHONE";
  ok(res, { ...conv, channelConnected: connected, ...(conv.channel === "PHONE" ? { callEnabled: await isConnected("PHONE") } : {}) });
}

export async function messages(req: Request, res: Response) {
  const conv = await getConversation(req.user!, req.params.id as string);
  const before = req.query.before ? new Date(String(req.query.before)) : undefined;
  const rows = await prisma.message.findMany({
    where: { conversationId: conv.id, ...(before ? { createdAt: { lt: before } } : {}) },
    orderBy: { createdAt: "desc" },
    take: 100,
    omit: { email: true }, // loaded per email when it is opened
    include: { senderUser: { select: { id: true, name: true } } },
  });
  if (conv.unreadCount > 0) {
    await prisma.$transaction([
      prisma.message.updateMany({ where: { conversationId: conv.id, direction: "INBOUND", readAt: null }, data: { readAt: new Date() } }),
      prisma.conversation.update({ where: { id: conv.id }, data: { unreadCount: 0 } }),
    ]);
    realtime.conversationEvent("conversation:updated", { id: conv.id, assignedToId: conv.assignedToId, leadOwnerId: conv.lead?.ownerId }, { read: true });
  }
  ok(res, rows.reverse());
}

export async function sendMessage(req: Request, res: Response) {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  try {
    const conv = await getConversation(req.user!, req.params.id as string);
    const { body, kind, to, subject } = res.locals.body as { body: string; kind: "REPLY" | "NOTE" | "CALL_LOG"; to?: string; subject?: string };
    if (!body && !files.length) throw ApiError.badRequest("Message cannot be empty");
    if (kind === "REPLY" && files.length && !["WHATSAPP", "GMAIL", "FACEBOOK", "INSTAGRAM", "PHONE"].includes(conv.channel)) {
      throw ApiError.badRequest("Attachments cannot be sent on this channel. Attach files to an internal note instead.");
    }
    if (kind === "REPLY" && conv.channel === "WHATSAPP" && files.length > 1) throw ApiError.badRequest("WhatsApp supports one media attachment per message");

    let attachments: { name: string; mimeType: string; size: number; documentId: string }[] | undefined;
    if (files.length) {
      if (!conv.patientId) throw ApiError.badRequest("Link this conversation to a patient before attaching files");
      if (!can(req.user, "documents.write")) throw ApiError.forbidden("You cannot upload documents");
      const docs = await storeUploadedFiles(files, { patientId: conv.patientId, leadId: conv.leadId, type: "OTHER", userId: req.user!.id });
      attachments = docs.map((d) => ({ name: d.fileName, mimeType: d.mimeType, size: d.sizeBytes, documentId: d.id }));
    }

    let message;
    if (kind === "NOTE" || (kind === "REPLY" && conv.channel === "PHONE") || kind === "CALL_LOG") {
      const isNote = kind === "NOTE";
      message = await prisma.message.create({
        data: {
          conversationId: conv.id, direction: "OUTBOUND", kind: isNote ? "INTERNAL_NOTE" : "CALL_LOG", body: body || "(attachment)",
          attachments: attachments as Prisma.InputJsonValue | undefined, status: "LOGGED", senderUserId: req.user!.id,
        },
      });
    } else {
      message = await sendViaChannel(
        req.user!,
        conv.id,
        body,
        files.map((f) => ({ path: f.path, name: f.originalname, mimeType: f.mimetype, size: f.size })),
        attachments as Prisma.InputJsonValue | undefined,
        conv.channel === "GMAIL" ? { to, subject } : undefined,
      );
      // The recipient / subject typed for this email become the conversation's for the next reply.
      if (conv.channel === "GMAIL" && message.status !== "FAILED" && ((to && to !== conv.contactHandle) || (subject && subject !== conv.subject))) {
        await prisma.conversation.update({ where: { id: conv.id }, data: { ...(to ? { contactHandle: to } : {}), ...(subject ? { subject } : {}) } });
      }
    }

    const isCustomerFacing = message.kind !== "INTERNAL_NOTE";
    await prisma.conversation.update({
      where: { id: conv.id },
      data: { ...(isCustomerFacing ? { lastMessageAt: new Date(), lastMessagePreview: message.body.slice(0, 160) } : {}), ...(conv.assignedToId ? {} : { assignedToId: req.user!.id }) },
    });
    if (conv.leadId && isCustomerFacing && message.status !== "FAILED") {
      const lead = await prisma.lead.findUnique({ where: { id: conv.leadId }, select: { firstResponseAt: true, status: true } });
      await prisma.lead.update({ where: { id: conv.leadId }, data: { ...(lead && !lead.firstResponseAt ? { firstResponseAt: new Date() } : {}), ...(lead?.status === "NEW_LEAD" ? { status: "CONTACTED", statusChangedAt: new Date() } : {}) } });
      await logActivity(prisma, conv.leadId, req.user!.id, message.kind === "CALL_LOG" ? "CALL" : "MESSAGE", message.kind === "CALL_LOG" ? `Call logged: ${message.body.slice(0, 120)}` : `Replied via ${conv.channel.toLowerCase()}`, lead?.status === "NEW_LEAD" ? { fromStatus: "NEW_LEAD", toStatus: "CONTACTED" } : {});
    }
    realtime.conversationEvent("message:new", { id: conv.id, assignedToId: conv.assignedToId ?? req.user!.id, leadOwnerId: conv.lead?.ownerId }, { messageId: message.id });
    created(res, message);
  } catch (e) {
    // Never leave orphaned uploads on disk when the request fails.
    for (const f of files) {
      const kept = await prisma.patientDocument.findUnique({ where: { storageKey: f.filename } });
      if (!kept) removeFile(f.filename);
    }
    throw e;
  }
}

/**
 * A new email from the inbox to any address. The conversation is linked to the patient with that email (and
 * their open lead) when there is one; the email is then sent like any reply.
 */
export async function composeEmail(req: Request, res: Response) {
  const { to, subject, body } = res.locals.body as { to: string; subject: string; body: string };
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (!body && !files.length) throw ApiError.badRequest("Write a message or attach a file");
  const patient = await prisma.patient.findFirst({ where: { email: { equals: to, mode: "insensitive" } }, select: { id: true, fullName: true } });
  if (files.length && !patient) {
    for (const f of files) removeFile(f.filename);
    throw ApiError.badRequest("Attachments can only be sent to a patient already in the CRM (they are saved to the patient's documents)");
  }
  const lead = patient
    ? await prisma.lead.findFirst({ where: { patientId: patient.id, deletedAt: null }, orderBy: { createdAt: "desc" }, select: { id: true, ownerId: true } })
    : null;
  const conv = await prisma.conversation.create({
    data: {
      channel: "GMAIL", externalThreadId: `new:${to}:${Date.now().toString(36)}`, patientId: patient?.id ?? null, leadId: lead?.id ?? null,
      contactName: patient?.fullName ?? to, contactHandle: to, subject, assignedToId: req.user!.id,
    },
  });
  req.params.id = conv.id;
  res.locals.body = { body, kind: "REPLY", to, subject };
  try {
    await sendMessage(req, res);
  } catch (e) {
    await prisma.conversation.delete({ where: { id: conv.id } }).catch(() => undefined); // nothing was sent: no empty thread
    throw e;
  }
}

export async function retryMessage(req: Request, res: Response) {
  const conv = await getConversation(req.user!, req.params.id as string);
  const msg = await prisma.message.findFirst({ where: { id: req.params.messageId as string, conversationId: conv.id, status: "FAILED", direction: "OUTBOUND" } });
  if (!msg) throw ApiError.notFound("Failed message");
  await prisma.message.delete({ where: { id: msg.id } });
  created(res, await sendViaChannel(req.user!, conv.id, msg.body));
}

/**
 * Deletes outbound messages that were never delivered (status FAILED): one message, or all of them in
 * the thread when no message id is given. Received and delivered messages go through deleteMessage.
 */
export async function deleteFailedMessages(req: Request, res: Response) {
  const conv = await getConversation(req.user!, req.params.id as string);
  const messageId = req.params.messageId as string | undefined;
  const where: Prisma.MessageWhereInput = { conversationId: conv.id, direction: "OUTBOUND", status: "FAILED", ...(messageId ? { id: messageId } : {}) };
  const failed = await prisma.message.findMany({ where, select: { id: true, body: true, errorMessage: true } });
  if (messageId && !failed.length) throw ApiError.notFound("Failed message");
  if (failed.length) {
    await prisma.message.deleteMany({ where: { id: { in: failed.map((m) => m.id) } } });
    const last = await prisma.message.findFirst({ where: { conversationId: conv.id, kind: { not: "SYSTEM" } }, orderBy: { createdAt: "desc" }, select: { body: true, createdAt: true } });
    await prisma.conversation.update({ where: { id: conv.id }, data: last ? { lastMessagePreview: last.body.slice(0, 160), lastMessageAt: last.createdAt } : { lastMessagePreview: null } });
    await audit(req, "conversation.failed_messages.delete", "Conversation", conv.id, { count: failed.length, messages: failed.map((m) => ({ id: m.id, preview: m.body.slice(0, 80), error: m.errorMessage?.slice(0, 120) ?? null })) });
    realtime.conversationEvent("conversation:updated", { id: conv.id, assignedToId: conv.assignedToId, leadOwnerId: conv.lead?.ownerId }, { messageStatus: true });
  }
  ok(res, { deleted: failed.length });
}

/** Left in place of a deleted message. Not in [brackets]: imports fill in bracketed placeholders with the original text. */
export const DELETED_MESSAGE = "Message deleted from CRM";

/**
 * Deletes one message from the CRM only; the other person's copy is not affected. Undelivered messages are removed
 * completely. For the rest the content is erased but the row stays, because its provider id stops the next channel
 * sync or a repeated webhook from bringing the message back.
 */
export async function deleteMessage(req: Request, res: Response) {
  const conv = await getConversation(req.user!, req.params.id as string);
  const m = await prisma.message.findFirst({ where: { id: req.params.messageId as string, conversationId: conv.id }, select: { id: true, direction: true, status: true, kind: true, body: true, createdAt: true } });
  if (!m) throw ApiError.notFound("Message");
  if (m.direction === "OUTBOUND" && m.status === "FAILED") return deleteFailedMessages(req, res);
  if (!can(req.user, "leads.delete")) throw ApiError.forbidden("Only admins and directors can delete messages");
  if (["SYSTEM", "CALL_LOG", "EMAIL"].includes(m.kind)) throw ApiError.badRequest("Emails, call logs and system entries cannot be deleted");
  if (m.body !== DELETED_MESSAGE) {
    await prisma.$transaction([
      prisma.message.update({ where: { id: m.id }, data: { body: DELETED_MESSAGE, attachments: Prisma.DbNull, email: Prisma.DbNull, ...(m.kind === "MEDIA" ? { kind: "TEXT" as const } : {}) } }),
      prisma.aiAnalysis.updateMany({ where: { messageId: m.id }, data: { summary: DELETED_MESSAGE } }),
    ]);
    const last = await prisma.message.findFirst({ where: { conversationId: conv.id, kind: { not: "SYSTEM" } }, orderBy: { createdAt: "desc" }, select: { id: true } });
    if (last?.id === m.id || conv.lastMessagePreview === m.body.slice(0, 160)) await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessagePreview: DELETED_MESSAGE } });
    // The deleted text is deliberately not copied into the audit log.
    await audit(req, "conversation.message.delete", "Message", m.id, { conversationId: conv.id, direction: m.direction, kind: m.kind, sentAt: m.createdAt.toISOString() });
    realtime.conversationEvent("conversation:updated", { id: conv.id, assignedToId: conv.assignedToId, leadOwnerId: conv.lead?.ownerId }, { messageStatus: true });
  }
  ok(res, { deleted: 1 });
}

async function emailMessage(req: Request) {
  const conv = await getConversation(req.user!, req.params.id as string);
  const m = conv.channel === "GMAIL" ? await prisma.message.findFirst({ where: { id: req.params.messageId as string, conversationId: conv.id, kind: "EMAIL" } }) : null;
  if (!m) throw ApiError.notFound("Email");
  return m;
}

/** The original email for display. null when only the stored text is available. */
export async function emailOriginal(req: Request, res: Response) {
  const m = await emailMessage(req);
  ok(res, await emailContent(m).catch((e) => { logger.warn({ messageId: m.id, error: (e as Error).message }, "Original email could not be read"); return null; }));
}

export async function emailFile(req: Request, res: Response) {
  const m = await emailMessage(req);
  const source = await emailSource(m).catch(() => { throw new ApiError(502, "The mailbox could not be reached. Try again.", "MAILBOX_UNAVAILABLE"); });
  const file = source && (await emailAttachment(source, Number(req.params.index)));
  if (!file) throw ApiError.notFound("Attachment");
  sendAttachment(res, file.bytes, file.name, file.mimeType);
}

/** Fills in a message whose content WhatsApp withheld, with its text, its file or both. Messages that arrived with their content cannot be changed. */
export async function fillMessageContent(req: Request, res: Response) {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  try {
    await fillContent(req, res, files);
  } catch (e) {
    files.forEach((f) => removeFile(f.filename));
    throw e;
  }
}

async function fillContent(req: Request, res: Response, files: Express.Multer.File[]) {
  const conv = await getConversation(req.user!, req.params.id as string);
  const text = (res.locals.body as { body: string }).body;
  if (!text && !files.length) throw new ApiError(422, "Type the message or add its file", "VALIDATION_ERROR");
  const m = await prisma.message.findFirst({ where: { id: req.params.messageId as string, conversationId: conv.id } });
  if (!m) throw ApiError.notFound("Message");
  if (!WITHHELD_MESSAGE.test(m.body)) throw ApiError.badRequest("Only a message WhatsApp did not share can be filled in");
  let attachments: Prisma.InputJsonValue | undefined;
  if (files.length) {
    if (!conv.patientId) throw ApiError.badRequest("Link this conversation to a patient before attaching files");
    if (!can(req.user, "documents.write")) throw ApiError.forbidden("You cannot upload documents");
    const docs = await storeUploadedFiles(files, { patientId: conv.patientId, leadId: conv.leadId, type: "OTHER", userId: req.user!.id });
    attachments = docs.map((d) => ({ name: d.fileName, mimeType: d.mimeType, size: d.sizeBytes, documentId: d.id }));
  }
  const mime = files[0]?.mimetype ?? "";
  const body = text || `[${/^(image|video|audio)\//.exec(mime)?.[1] ?? "document"}]`;
  const updated = await prisma.message.update({ where: { id: m.id }, data: { body, ...(attachments ? { attachments, kind: "MEDIA" } : {}) }, include: { senderUser: { select: { id: true, name: true } } } });
  if (conv.lastMessagePreview === m.body.slice(0, 160)) await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessagePreview: body.slice(0, 160) } });
  await audit(req, "conversation.message.fill", "Message", m.id, { conversationId: conv.id });
  realtime.conversationEvent("conversation:updated", { id: conv.id, assignedToId: conv.assignedToId, leadOwnerId: conv.lead?.ownerId }, { messageStatus: true });
  ok(res, updated);
}

export async function call(req: Request, res: Response) {
  const conv = await getConversation(req.user!, req.params.id as string);
  const message = await placeTwilioCall(req.user!, conv.id);
  if (conv.leadId && message.status !== "FAILED") {
    await logActivity(prisma, conv.leadId, req.user!.id, "CALL", `Started a Twilio call with ${conv.contactName}`, { metadata: { conversationId: conv.id } });
  }
  realtime.conversationEvent("message:new", { id: conv.id, assignedToId: conv.assignedToId ?? req.user!.id, leadOwnerId: conv.lead?.ownerId }, { messageId: message.id });
  created(res, message);
}

export async function retryCall(req: Request, res: Response) {
  const conv = await getConversation(req.user!, req.params.id as string);
  const message = await placeTwilioCall(req.user!, conv.id, req.params.messageId as string);
  realtime.conversationEvent("message:new", { id: conv.id, assignedToId: conv.assignedToId ?? req.user!.id, leadOwnerId: conv.lead?.ownerId }, { messageId: message.id });
  created(res, message);
}

export async function setStatus(req: Request, res: Response) {
  const conv = await getConversation(req.user!, req.params.id as string);
  const updated = await prisma.conversation.update({ where: { id: conv.id }, data: { status: res.locals.body.status }, include: convInclude });
  realtime.conversationEvent("conversation:updated", { id: conv.id, assignedToId: conv.assignedToId, leadOwnerId: conv.lead?.ownerId }, { status: updated.status });
  ok(res, updated);
}

export async function assign(req: Request, res: Response) {
  const conv = await getConversation(req.user!, req.params.id as string);
  const { assignedToId } = res.locals.body;
  if (assignedToId && !(await prisma.user.findFirst({ where: { id: assignedToId, isActive: true } }))) throw ApiError.badRequest("Selected employee does not exist");
  const updated = await prisma.conversation.update({ where: { id: conv.id }, data: { assignedToId }, include: convInclude });
  await prisma.message.create({ data: { conversationId: conv.id, direction: "OUTBOUND", kind: "SYSTEM", status: "LOGGED", body: `${req.user!.name} assigned this conversation to ${updated.assignedTo?.name ?? "nobody"}`, senderUserId: req.user!.id } });
  realtime.conversationEvent("conversation:updated", { id: conv.id, assignedToId: assignedToId ?? null, leadOwnerId: conv.lead?.ownerId }, { assignedToId });
  if (assignedToId && assignedToId !== req.user!.id) await notify(assignedToId, { type: "conversation.assigned", title: "Conversation assigned to you", body: `${conv.contactName} (${conv.channel.toLowerCase()})`, link: `/inbox?c=${conv.id}` });
  await audit(req, "conversation.assign", "Conversation", conv.id, { assignedToId });
  ok(res, updated);
}

export async function linkLead(req: Request, res: Response) {
  const conv = await getConversation(req.user!, req.params.id as string);
  const lead = await getLeadForUser(req.user!, res.locals.body.leadId);
  const updated = await prisma.conversation.update({ where: { id: conv.id }, data: { leadId: lead.id, patientId: lead.patientId }, include: convInclude });
  ok(res, updated);
}

/** Opens (or reuses) a conversation with a lead's patient on WhatsApp, Gmail or Phone. */
export async function start(req: Request, res: Response) {
  const { leadId, channel } = res.locals.body;
  const lead = await getLeadForUser(req.user!, leadId);
  const before = await prisma.conversation.count({ where: { channel, leadId: lead.id } });
  const conv = await conversationForLead(lead, channel, req.user!.id);
  ok(res, conv, undefined, before ? 200 : 201);
}
