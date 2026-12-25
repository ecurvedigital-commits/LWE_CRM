import { z } from "zod";
import { boolQuery, channelEnum, optionalString } from "./common.js";

export const listConversationsSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
  channel: channelEnum.optional(),
  status: z.enum(["OPEN", "PENDING", "RESOLVED", "CLOSED", "ACTIVE"]).optional(),
  unread: boolQuery,
  assigned: optionalString, // "me" | "unassigned" | userId
  search: optionalString,
});

export const sendMessageSchema = z.object({
  body: z.string().trim().max(10000).default(""),
  kind: z.enum(["REPLY", "NOTE", "CALL_LOG"]).default("REPLY"),
  /** Email replies: recipient and subject (default: the conversation's). */
  to: z.preprocess((v) => (v === "" ? undefined : v), z.string().trim().toLowerCase().email().max(254).optional()),
  subject: z.string().trim().max(300).optional(),
});

/** The text of a message WhatsApp withheld, typed in by staff from the phone. */
export const messageContentSchema = z.object({ body: z.string().trim().min(1, "Type the message").max(4000) });

/** A new email to any address, from the inbox. Sent as multipart so files can be attached. */
export const composeEmailSchema = z.object({
  to: z.string().trim().toLowerCase().email().max(254),
  subject: z.string().trim().min(1, "Subject is required").max(300),
  body: z.string().trim().max(10000).default(""),
});

export const conversationStatusSchema = z.object({ status: z.enum(["OPEN", "PENDING", "RESOLVED", "CLOSED"]) });
export const conversationAssignSchema = z.object({ assignedToId: z.string().nullable() });
export const startConversationSchema = z.object({ leadId: z.string().min(1), channel: z.enum(["WHATSAPP", "GMAIL", "PHONE"]) });
export const linkLeadSchema = z.object({ leadId: z.string().min(1) });
