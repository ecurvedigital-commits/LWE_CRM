import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Building2, CalendarClock, Clock, Stethoscope } from "lucide-react";
import { BrandLockup } from "../../components/Brand";
import { Spinner } from "../../components/ui";
import { api } from "../../services/api";
import { fmtDate, fmtInr } from "../../utils/format";

/** Read-only treatment plan a patient opens from the link the team sends. No login; only patient-safe fields. */
export default function PlanViewPage() {
  const { token } = useParams();
  const [state, setState] = useState({ loading: true, plan: null, error: null });
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    document.title = "Your treatment plan";
    api.get(`/public/plans/${encodeURIComponent(token)}`).then((plan) => setState({ loading: false, plan, error: null })).catch((error) => setState({ loading: false, plan: null, error }));
    return () => meta.remove();
  }, [token]);

  const p = state.plan;
  const expired = p?.validUntil && new Date(p.validUntil) < new Date();
  return (
    <div className="min-h-screen bg-slate-50 px-4 py-8">
      <div className="mx-auto max-w-2xl">
        <div className="mb-6"><BrandLockup /></div>
        {state.loading && <div className="flex justify-center py-24"><Spinner className="h-7 w-7" /></div>}
        {state.error && (
          <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
            <p className="text-lg font-bold text-slate-900">This link is not available</p>
            <p className="mt-1 text-sm text-slate-600">It may have been replaced by a newer plan. Please ask your coordinator to send the link again.</p>
          </div>
        )}
        {p && (
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <div>
              <p className="text-sm text-slate-500">Treatment plan · {p.leadCode}</p>
              <h1 className="mt-1 text-2xl font-extrabold text-slate-900">Hello {p.patientFirstName}</h1>
              {p.treatment && <p className="mt-1 text-slate-700">{p.treatment}</p>}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {p.hospital && <Info icon={Building2} label="Hospital" value={`${p.hospital.name}${p.hospital.city ? `, ${p.hospital.city}` : ""}`} />}
              {p.doctor && <Info icon={Stethoscope} label="Doctor" value={`${p.doctor.name}${p.doctor.specialization ? ` · ${p.doctor.specialization}` : ""}`} />}
              {p.durationDays != null && <Info icon={Clock} label="Expected stay" value={`${p.durationDays} days`} />}
              {p.validUntil && <Info icon={CalendarClock} label={expired ? "Expired on" : "Valid until"} value={fmtDate(p.validUntil)} />}
            </div>
            {p.estimatedCostInr != null && (
              <div className="rounded-xl bg-indigo-50 p-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-indigo-700">Estimated cost</p>
                <p className="mt-1 text-2xl font-extrabold text-indigo-900">{fmtInr(Number(p.estimatedCostInr), { compact: false })}</p>
                <p className="mt-1 text-xs text-indigo-800">An estimate from the hospital. The final amount depends on the doctor's assessment.</p>
              </div>
            )}
            {p.details && <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700">{p.details}</div>}
            {expired && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">This plan has expired. Please ask your coordinator for an updated plan.</p>}
            <p className="border-t border-slate-100 pt-4 text-xs text-slate-500">This page is for planning only and is not medical advice. Reply to your coordinator on WhatsApp or email with any questions.</p>
          </div>
        )}
      </div>
    </div>
  );
}

function Info({ icon: Icon, label, value }) {
  return (
    <div className="flex items-start gap-3 rounded-xl border border-slate-100 p-3">
      <Icon className="mt-0.5 h-4 w-4 text-indigo-500" />
      <div><p className="text-xs text-slate-500">{label}</p><p className="text-sm font-semibold text-slate-800">{value}</p></div>
    </div>
  );
}
