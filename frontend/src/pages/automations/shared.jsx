import { Badge } from "../../components/ui";
import { humanize } from "./labels";

const RUN_TONES = { SUCCESS: "emerald", DRY_RUN: "sky", SKIPPED: "slate", FAILED: "rose", PARTIAL: "amber", PENDING_APPROVAL: "violet" };
const RUN_LABELS = { SUCCESS: "Done", DRY_RUN: "Dry run", SKIPPED: "Skipped", FAILED: "Failed", PARTIAL: "Partly done", PENDING_APPROVAL: "Waiting for approval" };
export function RunStatusBadge({ status }) {
  return <Badge tone={RUN_TONES[status] ?? "slate"} dot>{RUN_LABELS[status] ?? humanize(status)}</Badge>;
}

const JOB_TONES = { QUEUED: "sky", RUNNING: "indigo", SUCCEEDED: "emerald", FAILED: "rose", NEEDS_REVIEW: "amber", CANCELLED: "slate" };
export function JobStatusBadge({ status }) {
  return <Badge tone={JOB_TONES[status] ?? "slate"}>{status === "NEEDS_REVIEW" ? "Needs review" : humanize(status)}</Badge>;
}
