import { z } from "zod";
import { optionalString } from "./common.js";

const type = z.enum(["CALL", "WHATSAPP", "EMAIL", "MEETING", "VIDEO_CALL", "OTHER"]);
export const listFollowUpsSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  bucket: z.enum(["today", "upcoming", "overdue", "completed", "cancelled", "pending", "all"]).default("today"),
  assignedToId: optionalString,
  leadId: optionalString,
  search: optionalString,
  type: type.optional(),
});
/** Channels a follow-up message can be sent through automatically. */
export const AUTO_SEND_CHANNELS = ["WHATSAPP", "GMAIL", "INSTAGRAM", "FACEBOOK"] as const;
const sendChannel = z.enum(AUTO_SEND_CHANNELS);
const message = z.string().trim().max(4000);
const dueAt = z.coerce.date({ invalid_type_error: "Choose a valid date and time" });

export const createFollowUpSchema = z.object({
  leadId: z.string().min(1, "Lead is required"),
  /** One follow-up… */
  dueAt: dueAt.optional(),
  /** …or several at once, each optionally with its own message (max 30). */
  schedule: z.array(z.object({ dueAt, message: message.optional() })).min(1).max(30).optional(),
  type: type.default("CALL"),
  notes: z.string().trim().max(2000).optional(),
  assignedToId: z.string().nullable().optional(),
  autoSend: z.boolean().default(false),
  sendChannel: sendChannel.optional(),
  /** Default message, used for every date that has no message of its own. */
  message: message.optional(),
})
  .refine((d) => d.dueAt || d.schedule?.length, { message: "Choose at least one date and time", path: ["dueAt"] })
  .refine((d) => !d.autoSend || d.sendChannel, { message: "Choose the channel to send the message through", path: ["sendChannel"] })
  .refine((d) => !d.autoSend || (d.schedule ?? [{ message: undefined }]).every((s) => (s.message || d.message)?.trim()), { message: "Write the message to send", path: ["message"] });

export const updateFollowUpSchema = z.object({
  dueAt: z.coerce.date().optional(),
  type: type.optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  assignedToId: z.string().nullable().optional(),
  autoSend: z.boolean().optional(),
  sendChannel: sendChannel.nullable().optional(),
  message: message.nullable().optional(),
});
export const completeFollowUpSchema = z.object({
  outcome: z.string().trim().max(2000).optional(),
  next: z.object({ dueAt: z.coerce.date(), type: type.default("CALL"), notes: z.string().trim().max(2000).optional() }).optional(),
});
