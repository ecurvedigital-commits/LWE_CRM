import { z } from "zod";

export const idParam = z.object({ id: z.string().min(1) });
export const optionalString = z.preprocess((v) => (v === "" ? undefined : v), z.string().trim().optional());
export const nullableString = z.preprocess((v) => (v === "" ? null : v), z.string().trim().nullable().optional());
export const optionalDate = z.preprocess((v) => (v === "" || v === null ? undefined : v), z.coerce.date().optional());
export const nullableDate = z.preprocess((v) => (v === "" ? null : v), z.coerce.date().nullable().optional());
export const boolQuery = z.preprocess((v) => (v === "true" || v === "1" ? true : v === "false" || v === "0" ? false : v), z.boolean().optional());
export const channelEnum = z.enum(["WHATSAPP", "INSTAGRAM", "FACEBOOK", "GMAIL", "PHONE", "WEBSITE", "REFERRAL", "WALK_IN", "OTHER"]);
export const leadStatusEnum = z.enum([
  "NEW_LEAD", "CONTACTED", "REPORTS_PENDING", "REPORTS_RECEIVED", "TP_PENDING", "TP_SHARED",
  "VIL_PENDING", "VIL_SHARED", "ARRIVAL", "TREATMENT_IN_PROGRESS", "TREATMENT_DONE", "DROPPED", "INVALID",
  "DORMANT", "DEAD", "OPTED_OUT",
]);
export const csvList = <T extends z.ZodTypeAny>(item: T) =>
  z.preprocess((v) => (typeof v === "string" ? v.split(",").filter(Boolean) : v), z.array(item).optional());
