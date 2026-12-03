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
export const createFollowUpSchema = z.object({
  leadId: z.string().min(1, "Lead is required"),
  dueAt: z.coerce.date({ invalid_type_error: "Choose a valid date and time" }),
  type: type.default("CALL"),
  notes: z.string().trim().max(2000).optional(),
  assignedToId: z.string().nullable().optional(),
});
export const updateFollowUpSchema = z.object({
  dueAt: z.coerce.date().optional(),
  type: type.optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  assignedToId: z.string().nullable().optional(),
});
export const completeFollowUpSchema = z.object({
  outcome: z.string().trim().max(2000).optional(),
  next: z.object({ dueAt: z.coerce.date(), type: type.default("CALL"), notes: z.string().trim().max(2000).optional() }).optional(),
});
