import type { LeadStatus } from "@prisma/client";

/**
 * The patient journey as the AI assistant and its screens describe it. Each stage groups one or more of
 * the CRM's lead statuses, so existing leads, the pipeline board and reports keep working unchanged.
 */
export const PIPELINE_STAGES = [
  { key: "NEW", label: "New", statuses: ["NEW_LEAD"] },
  { key: "CONTACTED", label: "Contacted", statuses: ["CONTACTED", "REPORTS_PENDING"] },
  { key: "REPORTS_RECEIVED", label: "Reports Received", statuses: ["REPORTS_RECEIVED", "TP_PENDING"] },
  { key: "QUOTE_SENT", label: "Quote Sent", statuses: ["TP_SHARED"] },
  { key: "VISA_TRAVEL", label: "Visa/Travel", statuses: ["VIL_PENDING", "VIL_SHARED"] },
  { key: "ARRIVED", label: "Arrived", statuses: ["ARRIVAL"] },
  { key: "IN_TREATMENT", label: "In Treatment", statuses: ["TREATMENT_IN_PROGRESS"] },
  { key: "POST_CARE", label: "Post-care", statuses: ["TREATMENT_DONE"] },
  { key: "DORMANT", label: "Dormant", statuses: ["DORMANT"] },
  { key: "DEAD", label: "Dead", statuses: ["DEAD", "DROPPED", "INVALID"] },
  { key: "OPTED_OUT", label: "Opted Out", statuses: ["OPTED_OUT"] },
] as const satisfies readonly { key: string; label: string; statuses: readonly LeadStatus[] }[];

export type PipelineStageKey = (typeof PIPELINE_STAGES)[number]["key"];

const BY_STATUS = new Map<LeadStatus, (typeof PIPELINE_STAGES)[number]>(
  PIPELINE_STAGES.flatMap((stage) => stage.statuses.map((s) => [s as LeadStatus, stage] as const)),
);

/** The journey stage a lead status belongs to. Every status maps to exactly one stage. */
export function stageOf(status: LeadStatus) {
  const stage = BY_STATUS.get(status);
  if (!stage) throw new Error(`Lead status ${status} has no pipeline stage`);
  return stage;
}
