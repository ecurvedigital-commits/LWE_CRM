import { useState } from "react";
import { Link } from "react-router-dom";
import { CheckCircle2, ClipboardList, Clock } from "lucide-react";
import { Badge, Button, Card, cx, EmptyState, ErrorState, PageHeader, Select, Skeleton, Tabs } from "../../components/ui";
import { useAuth } from "../../contexts/AuthContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { fmtDateTime } from "../../utils/format";

const COLUMNS = [
  { key: "URGENT", label: "Urgent", tone: "rose" },
  { key: "HIGH", label: "High", tone: "orange" },
  { key: "MEDIUM", label: "Medium", tone: "amber" },
  { key: "LOW", label: "Low", tone: "slate" },
];
const label = (s) => (s ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ") : "");

export default function AiTasksPage() {
  const { can } = useAuth();
  const toast = useToast();
  const [mine, setMine] = useState("true");
  const [source, setSource] = useState("");
  const { data, loading, error, reload, setData } = useApi("/ai/tasks", { mine, source: source || undefined });

  const setPriority = async (t, priority) => {
    setData((rows) => rows.map((r) => (r.id === t.id ? { ...r, priority } : r)));
    try { await api.patch(`/ai/tasks/${t.id}`, { priority }); } catch (e) { toast.error(e); reload(); }
  };
  const complete = async (t) => {
    try { await api.patch(`/followups/${t.id}/complete`, { outcome: "Done (task board)" }); setData((rows) => rows.filter((r) => r.id !== t.id)); toast.success("Task completed."); } catch (e) { toast.error(e); }
  };

  return (
    <div>
      <PageHeader title="Task board" subtitle="Tasks created by staff, the AI and onboarding plans: collect reports, send quote, visa letter, airport pickup and more." />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Tabs value={mine} onChange={setMine} tabs={[{ key: "true", label: "My tasks" }, { key: "false", label: "Everyone I can see" }]} />
        <Tabs value={source} onChange={setSource} tabs={[{ key: "", label: "All sources" }, { key: "AI", label: "AI" }, { key: "MANUAL", label: "Staff" }]} />
      </div>
      {loading && !data && <Skeleton className="h-72" />}
      {error && <Card><ErrorState error={error} onRetry={reload} /></Card>}
      {data && !data.length && <Card><EmptyState icon={ClipboardList} title="No open tasks" /></Card>}
      {data?.length > 0 && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          {COLUMNS.map((col) => {
            const rows = data.filter((t) => t.priority === col.key);
            return (
              <div key={col.key} className="rounded-2xl bg-slate-100/70 p-3">
                <p className="mb-2 flex items-center justify-between px-1 text-sm font-bold text-slate-700">{col.label}<Badge tone={col.tone}>{rows.length}</Badge></p>
                <div className="space-y-2">
                  {rows.map((t) => {
                    const overdue = new Date(t.dueAt) < new Date();
                    return (
                      <Card key={t.id} className="p-3">
                        <p className="text-sm font-semibold text-slate-800">{t.title ?? t.notes ?? label(t.type)}</p>
                        <Link to={`/leads/${t.lead.id}`} className="text-xs text-indigo-600">{t.lead.patient.fullName} · {t.lead.code}</Link>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1">
                          {t.category && <Badge tone="sky">{label(t.category)}</Badge>}
                          {t.source !== "MANUAL" && <Badge tone="violet">{t.source === "AI" ? "AI" : "Rule"}</Badge>}
                        </div>
                        <p className={cx("mt-1.5 flex items-center gap-1 text-xs", overdue ? "font-semibold text-rose-600" : "text-slate-500")}><Clock className="h-3 w-3" />{fmtDateTime(t.dueAt)} · {t.assignedTo?.name ?? "Unassigned"}</p>
                        {can("ai.review") && (
                          <div className="mt-2 flex items-center gap-1">
                            <Select className="h-8 text-xs" value={t.priority} onChange={(e) => setPriority(t, e.target.value)}>{COLUMNS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</Select>
                            {can("followups.manage") && <Button size="sm" variant="success" icon={CheckCircle2} onClick={() => complete(t)}>Done</Button>}
                          </div>
                        )}
                      </Card>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
