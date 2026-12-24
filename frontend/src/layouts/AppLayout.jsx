import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  BarChart3, Bell, BookOpen, Bot, Building2, ClipboardList, FileText, PauseCircle, PlayCircle, Sparkles, CalendarClock, ChevronsLeft, ChevronsRight, Columns3, HelpCircle, Inbox, LayoutDashboard,
  LogOut, Menu as MenuIcon, Workflow, PlaneLanding, Plus, Search, Settings, UserRound, Users, X,
  Wallet,
} from "lucide-react";
import { BrandLockup } from "../components/Brand";
import { ChannelIcon } from "../components/ChannelIcon";
import { Avatar, Button, cx, Menu, MenuItem } from "../components/ui";
import { LeadStatusBadge } from "../components/StatusBadge";
import { useAuth } from "../contexts/AuthContext";
import { useRealtime } from "../contexts/RealtimeContext";
import { useDebounce } from "../hooks/useApi";
import { api, API_URL } from "../services/api";
import { timeAgo } from "../utils/format";
import LeadFormModal from "../pages/leads/LeadFormModal";
import CopilotChat from "../components/CopilotChat";

const MAIN = [
  { to: "/dashboard", label: "Overview", icon: LayoutDashboard, perms: ["dashboard.read"] },
  { to: "/inbox", label: "Unified Inbox", icon: Inbox, perms: ["inbox.read"], badge: "inbox" },
];
const CHANNELS = [
  { to: "/whatsapp", label: "WhatsApp", channel: "WHATSAPP" },
  { to: "/instagram", label: "Instagram", channel: "INSTAGRAM" },
  { to: "/facebook", label: "Meta / Facebook", channel: "FACEBOOK" },
  { to: "/gmail", label: "Gmail", channel: "GMAIL" },
  { to: "/phone-leads", label: "Phone Leads", channel: "PHONE" },
];
const CRM = [
  { to: "/leads", label: "Manage Leads", icon: Users, perms: ["leads.read.all", "leads.read.own"] },
  { to: "/follow-ups", label: "Follow-ups", icon: CalendarClock, perms: ["followups.manage"], badge: "followups" },
  { to: "/pipeline", label: "Patient Pipeline", icon: Columns3, perms: ["leads.read.all", "leads.read.own"] },
  { to: "/arrivals", label: "Patient Arrivals", icon: PlaneLanding, perms: ["arrivals.read"] },
  { to: "/hospitals", label: "Hospitals & Doctors", icon: Building2, perms: ["hospitals.read"] },
  { to: "/accounts", label: "Accounts", icon: Wallet, perms: ["accounts.read"] },
  { to: "/reports", label: "Reports & Analytics", icon: BarChart3, perms: ["reports.read"] },
];

const AI = [
  { to: "/ai", label: "AI Dashboard", icon: Sparkles, perms: ["ai.read"] },
  { to: "/ai-inbox", label: "AI Inbox", icon: Bot, perms: ["ai.read"], badge: "aiDrafts" },
  { to: "/tasks", label: "Task Board", icon: ClipboardList, perms: ["ai.read"] },
  { to: "/ai-templates", label: "Templates", icon: FileText, perms: ["ai.read"] },
  { to: "/automations", label: "Automations", icon: Workflow, perms: ["automation.read"], badge: "approvals" },
];

const dotFor = (status) => ({ CONNECTED: "bg-emerald-500", ERROR: "bg-rose-500", PENDING: "bg-amber-400" }[status] ?? "bg-slate-300");

function NavItem({ item, collapsed, badge, onNavigate }) {
  return (
    <NavLink
      to={item.to}
      onClick={onNavigate}
      title={collapsed ? item.label : undefined}
      className={({ isActive }) => cx(
        "group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors",
        collapsed && "justify-center px-2",
        isActive ? "bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-md shadow-indigo-600/25" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900",
      )}
    >
      {({ isActive }) => (
        <>
          {item.channel ? (
            <span className={cx("flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border", isActive ? "border-white/30 bg-white" : "border-slate-200 bg-white")}><ChannelIcon channel={item.channel} className="h-4 w-4" /></span>
          ) : <item.icon className="h-[18px] w-[18px] shrink-0" />}
          {!collapsed && <span className="flex-1 truncate">{item.label}</span>}
          {!collapsed && item.dot && <span className={cx("h-2 w-2 rounded-full", item.dot)} title={item.dotTitle} />}
          {!collapsed && badge > 0 && <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-bold", isActive ? "bg-white/20 text-white" : "bg-indigo-50 text-indigo-600")}>{badge > 99 ? "99+" : badge}</span>}
        </>
      )}
    </NavLink>
  );
}

function Sidebar({ collapsed, setCollapsed, mobileOpen, setMobileOpen, followUpsDue, aiDrafts, approvals }) {
  const { user, can, logout } = useAuth();
  const { channels, inboxCounts, connected } = useRealtime();
  const navigate = useNavigate();
  // Phone leads are logged manually (no telephony provider needed), so Phone always counts as active.
  const status = { ...Object.fromEntries((channels ?? []).map((c) => [c.channel, c.status])), PHONE: "CONNECTED" };
  const close = () => setMobileOpen(false);
  const badges = { inbox: inboxCounts?.unreadConversations, followups: followUpsDue, aiDrafts, approvals };
  const connectedCount = Object.values(status).filter((s) => s === "CONNECTED").length;

  const body = (
    <div className="flex h-full flex-col">
      <div className={cx("flex items-center justify-between px-4 pb-4 pt-5", collapsed && "justify-center px-2")}>
        <Link to="/dashboard" onClick={close}><BrandLockup collapsed={collapsed} /></Link>
        <button className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 lg:hidden" onClick={close} aria-label="Close menu"><X className="h-5 w-5" /></button>
      </div>
      {!collapsed && <p className="-mt-2 mb-2 px-5 text-[10px] font-semibold uppercase tracking-wider text-slate-300">Workspace v3.0</p>}

      <nav className="flex-1 space-y-1 overflow-y-auto px-3 pb-4" aria-label="Main">
        {MAIN.filter((i) => can(...i.perms)).map((i) => <NavItem key={i.to} item={i} collapsed={collapsed} badge={badges[i.badge]} onNavigate={close} />)}

        {!collapsed ? <p className="px-3 pb-1 pt-4 text-[10px] font-bold uppercase tracking-wider text-slate-400">Patient CRM</p> : <div className="my-3 border-t border-slate-100" />}
        {CRM.filter((i) => can(...i.perms)).map((i) => <NavItem key={i.to} item={i} collapsed={collapsed} badge={badges[i.badge]} onNavigate={close} />)}

        {(can("ai.read") || can("automation.read")) && (
          <>
            {!collapsed ? <p className="px-3 pb-1 pt-4 text-[10px] font-bold uppercase tracking-wider text-slate-400">AI Assistant</p> : <div className="my-3 border-t border-slate-100" />}
            {AI.filter((i) => can(...i.perms)).map((i) => <NavItem key={i.to} item={i} collapsed={collapsed} badge={badges[i.badge]} onNavigate={close} />)}
          </>
        )}

        {can("inbox.read") && (
          <>
            {!collapsed ? <p className="px-3 pb-1 pt-4 text-[10px] font-bold uppercase tracking-wider text-slate-400">Connected Channels</p> : <div className="my-3 border-t border-slate-100" />}
            {CHANNELS.map((i) => (
              <NavItem key={i.to} item={{ ...i, dot: dotFor(status[i.channel]), dotTitle: status[i.channel] === "CONNECTED" ? "Connected" : "Not connected" }} collapsed={collapsed} badge={inboxCounts?.channels?.[i.channel]?.unread} onNavigate={close} />
            ))}
          </>
        )}

        <div className="my-3 border-t border-slate-100" />
        <NavItem item={{ to: "/settings", label: "Settings", icon: Settings }} collapsed={collapsed} onNavigate={close} />

        {!collapsed && (
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-500">
              <span>Channel health</span>
              <span className={cx("flex items-center gap-1 normal-case tracking-normal", connected ? "text-emerald-600" : "text-slate-400")}><span className={cx("h-1.5 w-1.5 rounded-full", connected ? "bg-emerald-500" : "bg-slate-300")} />{connected ? "Live" : "Offline"}</span>
            </div>
            <p className="mt-1 text-xs text-slate-500">{connectedCount} of {CHANNELS.length} channels connected</p>
          </div>
        )}
      </nav>

      <div className={cx("flex items-center gap-2.5 border-t border-slate-100 p-3", collapsed && "flex-col")}>
        <Avatar name={user?.name} />
        {!collapsed && (
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold text-slate-900">{user?.name}</p>
            <p className="truncate text-xs text-slate-500">{user?.role?.name}</p>
          </div>
        )}
        <button onClick={async () => { await logout(); navigate("/login"); }} className="rounded-lg p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600" title="Sign out" aria-label="Sign out"><LogOut className="h-4 w-4" /></button>
      </div>
      <button onClick={() => setCollapsed(!collapsed)} className="hidden items-center justify-center gap-2 border-t border-slate-100 py-2.5 text-xs font-semibold text-slate-400 hover:text-slate-700 lg:flex" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
        {collapsed ? <ChevronsRight className="h-4 w-4" /> : <><ChevronsLeft className="h-4 w-4" />Collapse</>}
      </button>
    </div>
  );

  return (
    <>
      <aside className={cx("fixed inset-y-0 left-0 z-30 hidden border-r border-slate-200 bg-white transition-[width] lg:block", collapsed ? "w-[76px]" : "w-64")}>{body}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 lg:hidden" onClick={close}>
          <aside className="h-full w-72 bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>{body}</aside>
        </div>
      )}
    </>
  );
}

function GlobalSearch() {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [res, setRes] = useState(null);
  const dq = useDebounce(q, 250);
  const navigate = useNavigate();
  const ref = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    if (dq.trim().length < 2) { setRes(null); return; }
    api.get("/search", { q: dq }).then(setRes).catch(() => setRes(null));
  }, [dq]);
  useEffect(() => {
    const onDown = (e) => !ref.current?.contains(e.target) && setOpen(false);
    const onKey = (e) => { if (e.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) { e.preventDefault(); inputRef.current?.focus(); } };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, []);
  const go = (path) => { setOpen(false); setQ(""); navigate(path); };

  return (
    <div className="relative w-full max-w-md" ref={ref}>
      <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
      <input
        ref={inputRef} value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
        placeholder="Search patient (name, phone, email, lead ID)…" aria-label="Search"
        className="h-11 w-full rounded-xl border border-slate-200 bg-white pl-10 pr-10 text-sm placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
      />
      <kbd className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded border border-slate-200 px-1.5 text-[10px] text-slate-400 sm:block">/</kbd>
      {open && res && (
        <div className="absolute left-0 right-0 z-40 mt-2 max-h-[70vh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-2 shadow-xl">
          {!res.leads.length && !res.conversations.length && <p className="p-3 text-sm text-slate-500">No matches for “{dq}”.</p>}
          {res.leads.length > 0 && <p className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Leads</p>}
          {res.leads.map((l) => (
            <button key={l.id} onClick={() => go(`/leads/${l.id}`)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-slate-50">
              <ChannelIcon channel={l.channel} />
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-slate-800">{l.patient.fullName}</span><span className="text-xs text-slate-500">{l.code} · {l.patient.country ?? "—"}</span></span>
              <LeadStatusBadge status={l.status} />
            </button>
          ))}
          {res.conversations.length > 0 && <p className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Conversations</p>}
          {res.conversations.map((c) => (
            <button key={c.id} onClick={() => go(`/inbox?c=${c.id}`)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-slate-50">
              <ChannelIcon channel={c.channel} />
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-slate-800">{c.contactName}</span><span className="block truncate text-xs text-slate-500">{c.lastMessagePreview}</span></span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Global AI pause (admins): stops every AI reply, automatic follow-up and status change at once. */
function AiPauseButton() {
  const [s, setS] = useState(null);
  const [busy, setBusy] = useState(false);
  const location = useLocation();
  useEffect(() => { api.get("/ai/settings").then(setS).catch(() => {}); }, [location.pathname]);
  if (!s) return null;
  const toggle = async () => {
    if (!s.globalPause && !window.confirm("Pause the AI? No AI replies, automatic follow-ups or status changes will happen until you resume.")) return;
    setBusy(true);
    try { setS(await api.patch("/ai/settings", { globalPause: !s.globalPause })); } catch { /* the settings page shows errors */ } finally { setBusy(false); }
  };
  return (
    <button onClick={toggle} disabled={busy} title={s.globalPause ? "AI paused – click to resume" : s.dryRun ? "AI running in dry-run (nothing is sent) – click to pause" : "AI running – click to pause"}
      className={cx("hidden h-10 items-center gap-1.5 rounded-xl border px-3 text-xs font-bold sm:flex", s.globalPause ? "border-rose-200 bg-rose-50 text-rose-700" : s.dryRun ? "border-amber-200 bg-amber-50 text-amber-700" : "border-emerald-200 bg-emerald-50 text-emerald-700")}>
      {s.globalPause ? <PlayCircle className="h-4 w-4" /> : <PauseCircle className="h-4 w-4" />}
      {s.globalPause ? "AI paused" : s.dryRun ? "AI · dry-run" : "AI live"}
    </button>
  );
}

function NotificationBell() {
  const { notifications, markAllRead } = useRealtime();
  const navigate = useNavigate();
  return (
    <Menu width="w-80" trigger={
      <button className="relative flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100" aria-label="Notifications">
        <Bell className="h-5 w-5" />
        {notifications.unread > 0 && <span className="absolute right-1.5 top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">{notifications.unread > 9 ? "9+" : notifications.unread}</span>}
      </button>
    }>
      <div className="flex items-center justify-between px-3.5 py-2">
        <p className="text-sm font-bold text-slate-900">Notifications</p>
        {notifications.unread > 0 && <button className="text-xs font-semibold text-indigo-600" onClick={markAllRead}>Mark all read</button>}
      </div>
      <div className="max-h-96 overflow-y-auto">
        {!notifications.items.length && <p className="px-3.5 py-6 text-center text-sm text-slate-500">You're all caught up.</p>}
        {notifications.items.map((n) => (
          <button key={n.id} onClick={() => n.link && navigate(n.link)} className={cx("block w-full border-t border-slate-50 px-3.5 py-2.5 text-left hover:bg-slate-50", !n.readAt && "bg-indigo-50/40")}>
            <p className="text-sm font-semibold text-slate-800">{n.title}</p>
            {n.body && <p className="truncate text-xs text-slate-500">{n.body}</p>}
            <p className="mt-0.5 text-[11px] text-slate-400">{timeAgo(n.createdAt)}</p>
          </button>
        ))}
      </div>
    </Menu>
  );
}

export default function AppLayout() {
  const { user, can, logout } = useAuth();
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem("lwe.sidebar") === "1"; } catch { return false; } });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [quickAdd, setQuickAdd] = useState(false);
  const [followUpsDue, setFollowUpsDue] = useState(0);
  const [aiDrafts, setAiDrafts] = useState(0);
  const [approvals, setApprovals] = useState(0);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => { try { localStorage.setItem("lwe.sidebar", collapsed ? "1" : "0"); } catch { /* ignore */ } }, [collapsed]);
  useEffect(() => {
    if (!can("followups.manage")) return;
    api.get("/followups/counts", { assignedToId: "me" }).then((c) => setFollowUpsDue(c.today + c.overdue)).catch(() => {});
  }, [can, location.pathname]);
  useEffect(() => {
    if (!can("ai.read")) return;
    api.get("/ai/drafts", { status: "PENDING", pageSize: 1 }).then((r) => setAiDrafts(r.meta?.total ?? 0)).catch(() => {});
  }, [can, location.pathname]);
  useEffect(() => {
    if (!can("automation.approve")) return;
    api.get("/automations/approvals", { status: "PENDING", pageSize: 1 }).then((r) => setApprovals(r.meta?.total ?? 0)).catch(() => {});
  }, [can, location.pathname]);

  return (
    <div className="min-h-screen bg-slate-50/80">
      <Sidebar collapsed={collapsed} setCollapsed={setCollapsed} mobileOpen={mobileOpen} setMobileOpen={setMobileOpen} followUpsDue={followUpsDue} aiDrafts={aiDrafts} approvals={approvals} />
      <div className={cx("transition-[padding]", collapsed ? "lg:pl-[76px]" : "lg:pl-64")}>
        <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/90 backdrop-blur">
          <div className="flex h-[68px] items-center gap-3 px-4 sm:px-6">
            <button className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu"><MenuIcon className="h-5 w-5" /></button>
            <GlobalSearch />
            <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
              {can("leads.create") && <Button variant="primary" icon={Plus} onClick={() => setQuickAdd(true)} className="hidden sm:inline-flex">Quick Add Lead</Button>}
              {can("leads.create") && <Button variant="primary" size="icon" icon={Plus} onClick={() => setQuickAdd(true)} className="sm:hidden" aria-label="Quick add lead" />}
              {can("ai.manage") && <AiPauseButton />}
              <NotificationBell />
              <Menu width="w-60" trigger={<button className="hidden h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 sm:flex" aria-label="Help"><HelpCircle className="h-5 w-5" /></button>}>
                <MenuItem icon={BookOpen} onClick={() => window.open(`${API_URL}/docs`, "_blank", "noopener")}>API documentation</MenuItem>
                <MenuItem icon={Search} disabled>Press “/” to search</MenuItem>
              </Menu>
              <Menu trigger={
                <button className="flex items-center gap-2 rounded-xl py-1 pl-1 pr-2 hover:bg-slate-100">
                  <Avatar name={user?.name} />
                  <span className="hidden text-left md:block"><span className="block text-sm font-bold text-slate-900">{user?.name}</span><span className="block text-[11px] text-slate-500">{user?.role?.name}</span></span>
                </button>
              }>
                <div className="border-b border-slate-100 px-3.5 py-2.5"><p className="text-sm font-semibold text-slate-900">{user?.name}</p><p className="truncate text-xs text-slate-500">{user?.email}</p></div>
                <MenuItem icon={UserRound} onClick={() => navigate("/settings")}>Profile & password</MenuItem>
                <MenuItem icon={LogOut} danger onClick={async () => { await logout(); navigate("/login"); }}>Sign out</MenuItem>
              </Menu>
            </div>
          </div>
        </header>
        {/* Extra bottom space when the floating "Ask CRM" button is shown, so it never covers pagination or buttons at the end of a page. */}
        <main className={cx("mx-auto w-full max-w-[1600px] px-4 pt-6 sm:px-6 lg:px-8", can("ai.chat") ? "pb-24" : "pb-6")}>
          <Outlet />
        </main>
      </div>
      <LeadFormModal open={quickAdd} onClose={() => setQuickAdd(false)} onSaved={(lead) => { setQuickAdd(false); navigate(`/leads/${lead.id}`); }} />
      <CopilotChat />
    </div>
  );
}
