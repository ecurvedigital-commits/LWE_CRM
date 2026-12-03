import { Badge } from "./ui";
import { ARRIVAL_STATUSES, CONNECTION_STATUS, PRIORITIES, STATUS_MAP } from "../constants/crm";

export function LeadStatusBadge({ status, long }) {
  const s = STATUS_MAP[status];
  if (!s) return null;
  return <Badge tone={s.tone}>{long ? s.label : s.short}</Badge>;
}
export function ArrivalStatusBadge({ status }) {
  const s = ARRIVAL_STATUSES.find((x) => x.key === status);
  return s ? <Badge tone={s.tone} dot>{s.label}</Badge> : null;
}
export function PriorityBadge({ priority }) {
  const p = PRIORITIES.find((x) => x.key === priority);
  return p ? <Badge tone={p.tone}>{p.label}</Badge> : null;
}
export function ConnectionBadge({ status }) {
  const c = CONNECTION_STATUS[status] ?? CONNECTION_STATUS.NOT_CONFIGURED;
  return <Badge tone={c.tone} dot>{c.label}</Badge>;
}
