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
});

export const conversationStatusSchema = z.object({ status: z.enum(["OPEN", "PENDING", "RESOLVED", "CLOSED"]) });
export const conversationAssignSchema = z.object({ assignedToId: z.string().nullable() });
export const startConversationSchema = z.object({ leadId: z.string().min(1), channel: z.enum(["WHATSAPP", "GMAIL", "PHONE"]) });
export const linkLeadSchema = z.object({ leadId: z.string().min(1) });
