import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ChevronLeft, ChevronRight, Inbox, Loader2, Lock, RefreshCw, UserRound, X } from "lucide-react";
import { TONES } from "../../constants/crm";

export const cx = (...c) => c.filter(Boolean).join(" ");

// ───────────────────────── Buttons ─────────────────────────
const BTN = {
  primary: "bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-sm shadow-indigo-600/20 hover:from-indigo-700 hover:to-violet-700",
  solid: "bg-indigo-600 text-white hover:bg-indigo-700",
  secondary: "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:border-slate-300",
  ghost: "text-slate-600 hover:bg-slate-100",
  danger: "bg-rose-600 text-white hover:bg-rose-700",
  "danger-ghost": "text-rose-600 hover:bg-rose-50",
  success: "bg-emerald-600 text-white hover:bg-emerald-700",
};
const SIZE = { sm: "h-8 px-3 text-xs gap-1.5", md: "h-10 px-4 text-sm gap-2", lg: "h-11 px-5 text-sm gap-2", icon: "h-9 w-9 justify-center", "icon-sm": "h-8 w-8 justify-center" };

export function Button({ variant = "secondary", size = "md", loading, icon: Icon, className, children, disabled, ...rest }) {
  return (
    <button
      className={cx("inline-flex shrink-0 items-center rounded-lg font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 disabled:cursor-not-allowed disabled:opacity-50", BTN[variant], SIZE[size], className)}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : Icon ? <Icon className={size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4"} /> : null}
      {children}
    </button>
  );
}

// ───────────────────────── Layout ─────────────────────────
export function Card({ className, children, ...rest }) {
  return <div className={cx("rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]", className)} {...rest}>{children}</div>;
}
export function CardHeader({ title, subtitle, actions, className }) {
  return (
    <div className={cx("flex flex-wrap items-start justify-between gap-3 px-5 pt-5", className)}>
      <div className="min-w-0">
        <h3 className="text-[15px] font-bold text-slate-900">{title}</h3>
        {subtitle && <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, badges, actions }) {
  return (
    <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 sm:text-[26px]">{title}</h1>
          {badges}
        </div>
        {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

// ───────────────────────── Badges ─────────────────────────
export function Badge({ tone = "slate", children, dot, className }) {
  const t = TONES[tone] ?? TONES.slate;
  return (
    <span className={cx("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold", t.chip, className)}>
      {dot && <span className={cx("h-1.5 w-1.5 rounded-full", t.dot)} />}
      {children}
    </span>
  );
}

export function Avatar({ name, className, tone = "indigo" }) {
  const init = (name || "?").replace(/^Dr\.?\s*/i, "").split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join("").toUpperCase();
  const grads = { indigo: "from-indigo-500 to-violet-500", emerald: "from-emerald-500 to-teal-500", rose: "from-rose-500 to-pink-500", amber: "from-amber-500 to-orange-500", sky: "from-sky-500 to-blue-500" };
  return <span className={cx("inline-flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-xs font-bold text-white", grads[tone] ?? grads.indigo, className ?? "h-9 w-9")}>{/\p{L}/u.test(init) ? init : <UserRound className="h-1/2 w-1/2" aria-hidden="true" />}</span>;
}

// ───────────────────────── Forms ─────────────────────────
export function Field({ label, error, hint, required, children, className }) {
  return (
    <label className={cx("block", className)}>
      {label && <span className="mb-1.5 block text-xs font-semibold text-slate-700">{label}{required && <span className="text-rose-500"> *</span>}</span>}
      {children}
      {error ? <span className="mt-1 block text-xs font-medium text-rose-600">{error}</span> : hint ? <span className="mt-1 block text-xs text-slate-400">{hint}</span> : null}
    </label>
  );
}
const inputBase = "rounded-lg border bg-white px-3 text-sm text-slate-800 placeholder:text-slate-400 transition focus:outline-none focus:ring-2 focus:ring-indigo-500/25 disabled:bg-slate-50 disabled:text-slate-500";
const width = (c) => (/(^|\s)(w-|min-w-|flex-1)/.test(c || "") ? "" : "w-full");
export function Input({ className, invalid, icon: Icon, ...rest }) {
  if (Icon) {
    return (
      <div className="relative">
        <Icon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input className={cx(inputBase, "h-10 w-full pl-9", invalid ? "border-rose-300" : "border-slate-200 focus:border-indigo-400", className)} {...rest} />
      </div>
    );
  }
  return <input className={cx(inputBase, width(className), "h-10", invalid ? "border-rose-300" : "border-slate-200 focus:border-indigo-400", className)} {...rest} />;
}
export function Select({ className, invalid, children, ...rest }) {
  return (
    <select className={cx(inputBase, width(className), "h-10 cursor-pointer appearance-none bg-[url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%2364748b%22 stroke-width=%222.5%22><path d=%22M6 9l6 6 6-6%22/></svg>')] bg-[length:12px] bg-[right_12px_center] bg-no-repeat pr-9", invalid ? "border-rose-300" : "border-slate-200 focus:border-indigo-400", className)} {...rest}>
      {children}
    </select>
  );
}
export function Textarea({ className, invalid, ...rest }) {
  return <textarea className={cx(inputBase, width(className), "min-h-[88px] py-2.5", invalid ? "border-rose-300" : "border-slate-200 focus:border-indigo-400", className)} {...rest} />;
}
export function Checkbox({ label, className, ...rest }) {
  return (
    <label className={cx("inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700", className)}>
      <input type="checkbox" className="h-4 w-4 rounded border-slate-300 text-indigo-600 accent-indigo-600" {...rest} />
      {label}
    </label>
  );
}

// ───────────────────────── Overlays ─────────────────────────
export function Modal({ open, onClose, title, subtitle, children, footer, size = "md" }) {
  const titleId = useId();
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === "Escape" && onClose?.();
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [open, onClose]);
  if (!open) return null;
  const w = { sm: "max-w-md", md: "max-w-xl", lg: "max-w-3xl", xl: "max-w-5xl" }[size];
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 p-0 backdrop-blur-[2px] sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className={cx("flex max-h-[92vh] w-full flex-col rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl", w)}>
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-5 py-4">
          <div>
            <h2 id={titleId} className="text-base font-bold text-slate-900">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>}
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 px-5 py-3.5">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Drawer({ open, onClose, title, children, width = "max-w-2xl" }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === "Escape" && onClose?.();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/30" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <aside className={cx("flex h-full w-full flex-col bg-white shadow-2xl", width)} role="dialog" aria-modal="true">
        {title && (
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <div className="min-w-0 flex-1">{title}</div>
            <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100" aria-label="Close"><X className="h-5 w-5" /></button>
          </div>
        )}
        <div className="flex-1 overflow-y-auto">{children}</div>
      </aside>
    </div>,
    document.body,
  );
}

export function ConfirmDialog({ open, onClose, onConfirm, title = "Are you sure?", message, confirmLabel = "Confirm", danger, loading, children }) {
  return (
    <Modal open={open} onClose={onClose} title={title} size="sm" footer={<><Button onClick={onClose}>Cancel</Button><Button variant={danger ? "danger" : "solid"} loading={loading} onClick={onConfirm}>{confirmLabel}</Button></>}>
      <div className="flex gap-3">
        {danger && <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-rose-50"><AlertTriangle className="h-5 w-5 text-rose-600" /></span>}
        <div className="text-sm text-slate-600">{message}{children}</div>
      </div>
    </Modal>
  );
}

/** Simple popover menu anchored to a trigger. */
export function Menu({ trigger, children, align = "right", width = "w-56" }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => !ref.current?.contains(e.target) && setOpen(false);
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <span onClick={() => setOpen((o) => !o)}>{trigger}</span>
      {open && (
        <div className={cx("absolute z-30 mt-1.5 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-xl shadow-slate-900/10", width, align === "right" ? "right-0" : "left-0")} onClick={() => setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  );
}
export function MenuItem({ icon: Icon, children, danger, ...rest }) {
  return (
    <button className={cx("flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm disabled:opacity-40", danger ? "text-rose-600 hover:bg-rose-50" : "text-slate-700 hover:bg-slate-50")} {...rest}>
      {Icon && <Icon className="h-4 w-4 opacity-70" />}
      {children}
    </button>
  );
}

// ───────────────────────── Feedback states ─────────────────────────
export function Spinner({ className }) { return <Loader2 className={cx("h-5 w-5 animate-spin text-indigo-500", className)} />; }
export function FullPageSpinner() {
  return <div className="flex min-h-screen items-center justify-center bg-slate-50"><Spinner className="h-8 w-8" /></div>;
}
export function Skeleton({ className }) { return <div className={cx("animate-pulse rounded-lg bg-slate-100", className)} />; }

export function EmptyState({ icon: Icon = Inbox, title = "Nothing here yet", message, action, className }) {
  return (
    <div className={cx("flex flex-col items-center justify-center px-6 py-12 text-center", className)}>
      <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100"><Icon className="h-6 w-6 text-slate-400" /></span>
      <p className="text-sm font-semibold text-slate-800">{title}</p>
      {message && <p className="mt-1 max-w-sm text-sm text-slate-500">{message}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
export function ErrorState({ error, onRetry, className }) {
  return (
    <div className={cx("flex flex-col items-center justify-center px-6 py-10 text-center", className)}>
      <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-50"><AlertTriangle className="h-6 w-6 text-rose-500" /></span>
      <p className="text-sm font-semibold text-slate-800">Couldn't load this data</p>
      <p className="mt-1 max-w-md text-sm text-slate-500">{error?.message ?? "Unexpected error"}</p>
      {onRetry && <Button size="sm" className="mt-4" icon={RefreshCw} onClick={onRetry}>Try again</Button>}
    </div>
  );
}
export function Forbidden() {
  return <EmptyState icon={Lock} title="You don't have access to this page" message="Ask an administrator if you need this permission." className="min-h-[60vh]" />;
}

// ───────────────────────── Data display ─────────────────────────
export function Pagination({ meta, onPage, pageSize, onPageSize, label = "results" }) {
  if (!meta) return null;
  const { page, totalPages, total } = meta;
  const start = total ? (page - 1) * meta.pageSize + 1 : 0;
  const end = Math.min(page * meta.pageSize, total);
  const pages = [];
  for (let p = 1; p <= totalPages; p++) {
    if (p === 1 || p === totalPages || Math.abs(p - page) <= 2) pages.push(p);
    else if (pages[pages.length - 1] !== "…") pages.push("…");
  }
  return (
    <div className="flex flex-col items-center justify-between gap-3 px-4 py-3 text-sm text-slate-600 sm:flex-row">
      <span>Showing {start}–{end} of {total.toLocaleString("en-IN")} {label}</span>
      <div className="flex flex-wrap items-center gap-3">
        {onPageSize && (
          <label className="flex items-center gap-2 text-xs text-slate-500">Rows per page
            <Select className="h-8 w-20 text-xs" value={pageSize} onChange={(e) => onPageSize(Number(e.target.value))}>
              {[10, 25, 50, 100].map((n) => <option key={n}>{n}</option>)}
            </Select>
          </label>
        )}
        <div className="flex items-center gap-1">
          <button className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 disabled:opacity-40" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page"><ChevronLeft className="h-4 w-4" /></button>
          {pages.map((p, i) => p === "…" ? <span key={`e${i}`} className="px-1 text-slate-400">…</span> : (
            <button key={p} onClick={() => onPage(p)} className={cx("h-8 min-w-8 rounded-lg px-2 text-xs font-semibold", p === page ? "bg-indigo-600 text-white" : "text-slate-600 hover:bg-slate-100")}>{p}</button>
          ))}
          <button className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 disabled:opacity-40" disabled={page >= totalPages} onClick={() => onPage(page + 1)} aria-label="Next page"><ChevronRight className="h-4 w-4" /></button>
        </div>
      </div>
    </div>
  );
}

/** Mini bar sparkline like the reference KPI cards. */
export function BarSpark({ values = [], color = "#10B981", className }) {
  const max = Math.max(1, ...values);
  return (
    <div className={cx("flex h-9 items-end gap-[3px]", className)} aria-hidden>
      {values.map((v, i) => (
        <span key={i} className="dashboard-spark-bar w-[5px] rounded-full" style={{ height: `${Math.max(12, (v / max) * 100)}%`, background: color, opacity: i === values.length - 1 ? 1 : 0.45 + (0.5 * i) / values.length, animationDelay: `${i * 120}ms` }} />
      ))}
    </div>
  );
}

export function Tabs({ tabs, value, onChange, className }) {
  return (
    <div className={cx("inline-flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1", className)} role="tablist">
      {tabs.map((t) => (
        <button key={t.key} role="tab" aria-selected={value === t.key} onClick={() => onChange(t.key)}
          className={cx("inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition", value === t.key ? "bg-white text-indigo-700 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
          {t.icon && <t.icon className="h-3.5 w-3.5" />}{t.label}
          {t.count !== undefined && <span className={cx("rounded-full px-1.5 text-[10px]", value === t.key ? "bg-indigo-50" : "bg-slate-200")}>{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function StatCard({ icon: Icon, label, value, sub, tone = "indigo", onClick, active }) {
  const tones = {
    indigo: "from-indigo-50/80 to-white text-indigo-600 bg-indigo-100/70", amber: "from-amber-50/80 to-white text-amber-600 bg-amber-100/70",
    orange: "from-orange-50/80 to-white text-orange-600 bg-orange-100/70", blue: "from-blue-50/80 to-white text-blue-600 bg-blue-100/70",
    emerald: "from-emerald-50/80 to-white text-emerald-600 bg-emerald-100/70", rose: "from-rose-50/80 to-white text-rose-600 bg-rose-100/70",
    violet: "from-violet-50/80 to-white text-violet-600 bg-violet-100/70", lime: "from-lime-50/80 to-white text-lime-600 bg-lime-100/70",
    sky: "from-sky-50/80 to-white text-sky-600 bg-sky-100/70", slate: "from-slate-50 to-white text-slate-600 bg-slate-100",
  }[tone];
  const [grad, , iconText, iconBg] = [tones.split(" ").slice(0, 2).join(" "), null, tones.split(" ")[2], tones.split(" ")[3]];
  const Comp = onClick ? "button" : "div";
  return (
    <Comp onClick={onClick} className={cx("flex items-center gap-3.5 rounded-2xl border bg-gradient-to-br p-4 text-left transition", grad, active ? "border-indigo-300 ring-2 ring-indigo-500/15" : "border-slate-200/80", onClick && "hover:border-slate-300")}>
      {Icon && <span className={cx("flex h-11 w-11 shrink-0 items-center justify-center rounded-xl", iconBg, iconText)}><Icon className="h-5 w-5" /></span>}
      <span className="min-w-0">
        <span className="block truncate text-xs font-medium text-slate-500">{label}</span>
        <span className="mt-0.5 flex items-baseline gap-2">
          <span className="text-2xl font-extrabold tracking-tight text-slate-900">{value}</span>
          {sub}
        </span>
      </span>
    </Comp>
  );
}
