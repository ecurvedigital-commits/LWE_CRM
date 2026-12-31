import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertCircle, ArrowLeft, CalendarClock, Check, CheckCheck, Clock, Lock, MessageSquare, Paperclip, PenSquare, PhoneCall, RotateCw, Search, Send, Sparkles, StickyNote, Trash2, UserRound, X } from "lucide-react";
import { Avatar, Badge, Button, Card, ConfirmDialog, cx, EmptyState, ErrorState, Field, Input, Modal, Select, Skeleton, Tabs, Textarea } from "../../components/ui";
import { ChannelIcon } from "../../components/ChannelIcon";
import { ChatAttachment, isAudio, isImage } from "./ChatAttachment";
import EmailMessage from "./EmailMessage";
import { MessageText } from "../../components/MessageText";
import { LeadStatusBadge } from "../../components/StatusBadge";
import { CHANNELS, DASHBOARD_CHANNELS } from "../../constants/crm";
import { useAuth } from "../../contexts/AuthContext";
import { useRealtime, useRealtimeEvent } from "../../contexts/RealtimeContext";
import { useToast } from "../../contexts/ToastContext";
import ReplySuggestions from "../automations/ReplySuggestions";
import { useApi, useDebounce } from "../../hooks/useApi";
import { useLookups } from "../../hooks/useLookups";
import { api } from "../../services/api";
import { isFilePlaceholder, previewText } from "../../utils/messageText";
import { customerDisplayName, fmtDate, fmtDateTime, fmtTime, isPlaceholderName, timeAgo } from "../../utils/format";
import { FollowUpModal } from "../leads/LeadActions";

/** Meta only delivers free text within 24 hours of the patient's last message. */
const outside24h = (lastInboundAt) => !!lastInboundAt && Date.now() - new Date(lastInboundAt).getTime() > 24 * 3600_000;

const STATUS_TONE = { OPEN: "emerald", PENDING: "amber", RESOLVED: "slate", CLOSED: "gray" };

/** A new email to any address: recipient, subject and message, sent from the connected Gmail inbox. */
function ComposeEmailModal({ open, onClose, onSent }) {
  const toast = useToast();
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [files, setFiles] = useState([]);
  const [sending, setSending] = useState(false);
  const fileRef = useRef(null);
  useEffect(() => { if (open) { setTo(""); setSubject(""); setBody(""); setFiles([]); } }, [open]);
  const validTo = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to.trim());
  const send = async () => {
    const fd = new FormData();
    fd.append("to", to.trim());
    fd.append("subject", subject.trim());
    fd.append("body", body.trim());
    files.forEach((f) => fd.append("files", f));
    setSending(true);
    try {
      const m = await api.post("/conversations/email", fd);
      if (m.status === "FAILED") toast.error(`Email not delivered: ${m.errorMessage}`);
      else toast.success("Email sent.");
      onSent(m.conversationId);
    } catch (e) { toast.error(e); } finally { setSending(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="New email" subtitle="Sent from the connected Gmail inbox." footer={(
      <>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" icon={Send} loading={sending} disabled={!validTo || !subject.trim() || (!body.trim() && !files.length)} onClick={send}>Send email</Button>
      </>
    )}>
      <div className="space-y-3">
        <Field label="To (client email)" required><Input type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="patient@example.com" autoFocus /></Field>
        <Field label="Subject" required><Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Your treatment enquiry" maxLength={300} /></Field>
        <Field label="Message" required><Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={9} placeholder="Write your email…" /></Field>
        <div>
          <input ref={fileRef} type="file" multiple hidden onChange={(e) => { setFiles((fs) => [...fs, ...e.target.files].slice(0, 5)); e.target.value = ""; }} />
          <Button size="sm" variant="ghost" icon={Paperclip} onClick={() => fileRef.current?.click()}>Attach files</Button>
          <span className="ml-2 text-xs text-slate-400">Only for clients already in the CRM (saved to their documents).</span>
          {files.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {files.map((f, i) => <span key={i} className="flex items-center gap-1 rounded-lg bg-slate-100 px-2 py-1 text-xs">{f.name}<button onClick={() => setFiles((fs) => fs.filter((_, j) => j !== i))} aria-label="Remove"><X className="h-3 w-3" /></button></span>)}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

const hasName = (name) => /\p{L}/u.test(name ?? "") && !isPlaceholderName(name);
/** The contact's real name, else the number or address to reach them. */
const contactLabel = (c) => customerDisplayName({ name: c.contactName, whatsapp: c.channel === "WHATSAPP" ? c.contactHandle : c.patient?.whatsappNumber, phone: c.patient?.phone, email: c.patient?.email }, c.contactName || c.contactHandle || "Unknown");
const sameContact = (a, b) => a === b || ((a ?? "").replace(/\D/g, "").length > 6 && a.replace(/\D/g, "") === (b ?? "").replace(/\D/g, ""));
/** Must match DELETED_MESSAGE in the backend's conversation controller. */
const isDeleted = (m) => m.body === "Message deleted from CRM";
const isWithheld = (body) => /^\[(Unsupported message|Message hidden by WhatsApp)[^\]\n]*\]$/.test(body ?? "");

/** Names a contact WhatsApp sent without a profile name (or corrects one). Saved on the patient, so it shows everywhere. */
function NameModal({ conv, onClose, onSaved }) {
  const toast = useToast();
  const [name, setName] = useState(hasName(conv.contactName) ? conv.contactName : "");
  const [saving, setSaving] = useState(false);
  const valid = hasName(name) && name.trim().length >= 2;
  const save = async (e) => {
    e.preventDefault();
    if (!valid) return;
    setSaving(true);
    try {
      const p = await api.put(`/patients/${conv.patient.id}`, { fullName: name.trim() });
      toast.success("Name saved.");
      onSaved(p.fullName);
    } catch (err) { toast.error(err); } finally { setSaving(false); }
  };
  return (
    <Modal open onClose={onClose} title="Contact name" subtitle={conv.contactHandle} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} disabled={!valid} onClick={save}>Save</Button></>}>
      <form onSubmit={save}><Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus /></Field></form>
    </Modal>
  );
}

function ConversationList({ channel, filterChannel = "", selectedId, onSelect, refreshKey }) {
  // "All" is the default: imported earlier chats are filed as resolved and must still be visible.
  const [filter, setFilter] = useState("everything");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const search = useDebounce(q, 300);
  const { inboxCounts } = useRealtime();
  const { can } = useAuth();
  const [composing, setComposing] = useState(false);
  useEffect(() => { setPage(1); }, [filter, filterChannel, search]);
  const params = { channel: channel ?? filterChannel, search, page, pageSize: 100, _r: refreshKey, ...(filter === "unread" ? { unread: true } : filter === "mine" ? { assigned: "me" } : filter === "unassigned" ? { assigned: "unassigned" } : filter === "resolved" ? { status: "RESOLVED" } : filter === "all" ? { status: "ACTIVE" } : {}) };
  const { data, meta, loading, error, reload } = useApi("/conversations", params);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-2.5 border-b border-slate-100 p-3">
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1"><Input icon={Search} placeholder="Search conversations…" value={q} onChange={(e) => setQ(e.target.value)} className="h-9" /></div>
          {(!channel || channel === "GMAIL") && can("inbox.reply") && <Button size="sm" variant="primary" icon={PenSquare} onClick={() => setComposing(true)} title="Write a new email">Compose</Button>}
        </div>
        <ComposeEmailModal open={composing} onClose={() => setComposing(false)} onSent={(cid) => { setComposing(false); reload(); if (cid) onSelect(cid); }} />
        <Tabs value={filter} onChange={setFilter} className="w-full" tabs={[
          { key: "everything", label: "All" }, { key: "all", label: "Active" }, { key: "unread", label: "Unread", count: channel ? undefined : inboxCounts?.unreadConversations },
          { key: "mine", label: "Mine" }, { key: "unassigned", label: "Unassigned" }, { key: "resolved", label: "Resolved" },
        ]} />
      </div>
      {/* On a phone the round CRM Assistant button floats over the end of the list. */}
      <div className="min-h-0 flex-1 overflow-y-auto pb-14 scroll-thin lg:pb-0">
        {loading && !data ? <div className="space-y-2 p-3">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
          : error ? <ErrorState error={error} onRetry={reload} />
          : !data?.length ? <EmptyState icon={MessageSquare} title="No conversations" message={channel ? `No ${CHANNELS[channel].label} conversations match.` : "Conversations from connected channels will appear here."} />
          : data.map((c) => (
            <button key={c.id} onClick={() => onSelect(c.id)} className={cx("flex w-full items-start gap-3 border-b border-slate-50 px-3 py-3 text-left transition", selectedId === c.id ? "bg-indigo-50/70 shadow-[inset_3px_0_0_#4F46E5]" : c.unreadCount ? "bg-emerald-50/50 hover:bg-emerald-50" : "hover:bg-slate-50")}>
              <span className="relative">
                <Avatar name={contactLabel(c)} className="h-10 w-10" tone={c.channel === "WHATSAPP" ? "emerald" : c.channel === "INSTAGRAM" ? "rose" : c.channel === "GMAIL" ? "amber" : "indigo"} />
                <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border-2 border-white bg-white"><ChannelIcon channel={c.channel} className="h-3.5 w-3.5" /></span>
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2">
                  <span className={cx("truncate text-sm", c.unreadCount ? "font-extrabold text-slate-900" : "font-semibold text-slate-700")}>{contactLabel(c)}</span>
                  <span className={cx("shrink-0 text-[11px]", c.unreadCount ? "font-bold text-indigo-600" : "text-slate-400")}>{timeAgo(c.lastMessageAt)}</span>
                </span>
                {!hasName(c.contactName) && <span className="block text-[11px] font-semibold text-amber-700">No name yet</span>}
                {c.subject && <span className="block truncate text-xs font-semibold text-slate-600">{c.subject}</span>}
                <span className="flex items-center justify-between gap-2">
                  <span className={cx("truncate text-xs", c.unreadCount ? "font-semibold text-slate-700" : "text-slate-500")}>{previewText(c.lastMessagePreview)}</span>
                  {c.unreadCount > 0 && <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-indigo-600 px-1.5 text-[10px] font-bold text-white">{c.unreadCount}</span>}
                </span>
                <span className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-400">{c.assignedTo ? <><UserRound className="h-3 w-3" />{c.assignedTo.name}</> : "Unassigned"}{c.lead && <> · {c.lead.code}</>}</span>
              </span>
            </button>
          ))}
        {meta && meta.totalPages > 1 && (
          <div className="flex items-center justify-between gap-2 border-t border-slate-100 p-3 text-xs text-slate-500">
            <span>{(meta.page - 1) * meta.pageSize + 1}–{Math.min(meta.page * meta.pageSize, meta.total)} of {meta.total}</span>
            <span className="flex gap-1.5">
              <Button size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
              <Button size="sm" disabled={page >= meta.totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

/** "Read with AI" on a patient's attachment: files it in documents and proposes details for approval. Voice notes are not transcribed. */
function ReadWithAi({ m, index, a, toast }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/conversations/${m.conversationId}/messages/${m.id}/ai-parse`, { index });
      if (r.transcribed === false) toast.info(r.note);
      else toast.success(r.approvals?.length ? `Saved to documents · ${r.approvals.length} suggestion(s) waiting for approval.` : "Saved to documents · nothing to suggest.");
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return (
    <button type="button" onClick={run} disabled={busy} className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:underline disabled:opacity-50">
      <Sparkles className="h-3 w-3" />{busy ? "Reading…" : isAudio(a) ? "Transcribe" : "Read with AI"}
    </button>
  );
}

/** WhatsApp withheld this message: say why, open the chat in WhatsApp, and let staff add its text or file. */
function WithheldMessage({ m, phone, canFill, onFilled }) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [file, setFile] = useState(null);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef(null);
  const { can } = useAuth();
  const save = async () => {
    setSaving(true);
    const fd = new FormData();
    fd.append("body", text.trim());
    if (file) fd.append("files", file);
    try { onFilled(await api.patch(`/conversations/${m.conversationId}/messages/${m.id}/content`, fd)); toast.success("Message saved."); }
    catch (e) { toast.error(e); setSaving(false); }
  };
  const digits = /^\+?\d/.test(phone ?? "") ? phone.replace(/\D/g, "") : "";
  return (
    <div>
      <p className="flex items-start gap-1.5"><AlertCircle className="mt-1 h-3.5 w-3.5 shrink-0 text-amber-600" /><span>{m.body.slice(1, -1)}</span></p>
      {editing ? (
        <div className="mt-2 space-y-2">
          <Textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} placeholder="Copy the message from WhatsApp" aria-label="Message text" autoFocus />
          {file && <p className="flex items-center gap-1 text-xs"><span className="truncate">{file.name}</span><button type="button" onClick={() => setFile(null)} aria-label="Remove file"><X className="h-3 w-3" /></button></p>}
          <input ref={fileRef} type="file" hidden onChange={(e) => { setFile(e.target.files?.[0] ?? null); e.target.value = ""; }} />
          <div className="flex flex-wrap gap-2"><Button size="sm" variant="solid" loading={saving} disabled={!text.trim() && !file} onClick={save}>Save</Button>{can("documents.write") && <Button size="sm" icon={Paperclip} onClick={() => fileRef.current?.click()}>Add file</Button>}<Button size="sm" onClick={() => setEditing(false)}>Cancel</Button></div>
        </div>
      ) : (
        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold text-indigo-700">
          {digits && <a href={`https://wa.me/${digits}`} target="_blank" rel="noopener noreferrer" className="hover:underline">Open in WhatsApp</a>}
          {canFill && <button type="button" onClick={() => setEditing(true)} className="hover:underline">Add its text or file</button>}
        </div>
      )}
    </div>
  );
}

function MessageBubble({ m, channel, phone, onDelete, onRemove, onFilled }) {
  const toast = useToast();
  const { can } = useAuth();
  if (m.kind === "SYSTEM") return <p className="my-3 text-center text-xs text-slate-400">{m.body} · {fmtTime(m.createdAt)}</p>;
  const inbound = m.direction === "INBOUND";
  const note = m.kind === "INTERNAL_NOTE";
  const call = m.kind === "CALL_LOG";
  const statusIcon = { SENT: <Check className="h-3 w-3" />, DELIVERED: <CheckCheck className="h-3 w-3" />, READ: <CheckCheck className="h-3 w-3 text-sky-500" />, QUEUED: <Clock className="h-3 w-3" />, FAILED: <AlertCircle className="h-3 w-3 text-rose-500" /> }[m.status];
  return (
    <div className={cx("mb-2 flex", inbound ? "justify-start" : "justify-end")}>
      <div className={cx("max-w-[85%]", !inbound && "items-end text-right")}>
        <div className={cx("rounded-2xl px-3 py-2 text-left text-sm leading-relaxed",
          note ? "border border-amber-200 bg-amber-50 text-amber-900" : call ? "border border-violet-200 bg-violet-50 text-violet-900"
            : inbound ? "rounded-tl-md border border-slate-200 bg-white text-slate-800" : m.status === "FAILED" ? "rounded-tr-md border border-rose-200 bg-rose-50 text-rose-900" : "rounded-tr-md bg-indigo-600 text-white")}>
          {(note || call) && <p className="mb-1 flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide opacity-70">{note ? <><Lock className="h-3 w-3" />Internal note</> : <><PhoneCall className="h-3 w-3" />Call log</>}</p>}
          {inbound && channel === "WHATSAPP" && isWithheld(m.body) ? <WithheldMessage m={m} phone={phone} canFill={can("inbox.reply")} onFilled={onFilled} /> : isDeleted(m) ? <p className="italic opacity-70">{m.body}</p> : !(m.attachments?.length && isFilePlaceholder(m.body)) && <MessageText body={m.body} />}
          {Array.isArray(m.attachments) && m.attachments.map((a, i) => (
            <div key={i}>
              <ChatAttachment a={a} channel={channel} externalId={m.externalId} toast={toast} />
              {inbound && can("ai.review") && a.providerMediaId && ["WHATSAPP", "GMAIL"].includes(channel) && (isImage(a) || isAudio(a) || a.mimeType === "application/pdf") && <ReadWithAi m={m} index={i} a={a} toast={toast} />}
            </div>
          ))}
        </div>
        <p className={cx("mt-1 flex items-center gap-1 text-[11px] text-slate-400", !inbound && "justify-end")}>
          {!inbound && m.senderUser && <span>{m.senderUser.name} ·</span>}
          {fmtTime(m.createdAt)}{!inbound && !note && !call && statusIcon}
          {channel === "GMAIL" && inbound && <span>· email</span>}
          {onRemove && !call && m.kind !== "EMAIL" && m.status !== "FAILED" && !isDeleted(m) && <button type="button" onClick={() => onRemove(m)} className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600" aria-label="Delete message from CRM" title="Delete from CRM"><Trash2 className="h-3 w-3" /></button>}
        </p>
        {m.status === "FAILED" && (
          <p className="flex items-center justify-end gap-2 text-[11px] text-rose-600">
            <span>Not delivered: {m.errorMessage}</span>
            {onDelete && !inbound && <button type="button" onClick={() => onDelete(m)} className="inline-flex items-center gap-0.5 rounded px-1 font-semibold text-rose-700 hover:bg-rose-100" aria-label="Delete this failed message"><Trash2 className="h-3 w-3" />Delete</button>}
          </p>
        )}
      </div>
    </div>
  );
}

function Thread({ id, onBack, onChanged }) {
  const { can } = useAuth();
  const toast = useToast();
  const { users = [] } = useLookups("users");
  const [refreshKey, setRefreshKey] = useState(0);
  const { data: conv, error, reload, setData: setConv } = useApi(`/conversations/${id}`, { _r: refreshKey });
  const { data: messages, loading, setData: setMessages } = useApi(`/conversations/${id}/messages`, { _r: refreshKey });
  const [mode, setMode] = useState("REPLY");
  const [text, setText] = useState("");
  const [files, setFiles] = useState([]);
  const [sending, setSending] = useState(false);
  const [calling, setCalling] = useState(false);
  const [followUp, setFollowUp] = useState(false);
  const [emailTo, setEmailTo] = useState("");
  const [emailSubject, setEmailSubject] = useState("");
  const [subjectEdited, setSubjectEdited] = useState(false);
  const [editHead, setEditHead] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const endRef = useRef(null);
  const fileRef = useRef(null);

  const [naming, setNaming] = useState(false);
  useEffect(() => { setMode("REPLY"); setText(""); setFiles([]); setNaming(false); setEditHead(false); }, [id]);
  // Email replies go to the conversation's address with its subject unless the user changes them.
  useEffect(() => { setEmailTo(conv?.contactHandle ?? ""); setEmailSubject(conv?.subject ?? ""); setSubjectEdited(false); }, [conv?.id, conv?.contactHandle, conv?.subject]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [messages]);
  // Loading the messages marks them read: refresh the list and badges, so the chat leaves the unread ones on top.
  const newest = messages?.at(-1)?.id;
  useEffect(() => { if (newest) onChanged(); }, [newest, onChanged]);
  useRealtimeEvent(["message:new", "conversation:updated"], (p) => { if (p.conversationId === id) setRefreshKey((k) => k + 1); });

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!conv) return <div className="p-6"><Skeleton className="h-full min-h-[300px]" /></div>;

  const replyBlocked = mode === "REPLY" && !conv.channelConnected;
  const isEmailReply = conv.channel === "GMAIL" && mode === "REPLY";
  const shownName = contactLabel(conv);
  const subtitle = [sameContact(shownName, conv.contactHandle) ? null : conv.contactHandle, conv.subject].filter(Boolean).join(" · ");
  const send = async () => {
    if (!text.trim() && !files.length) return;
    const fd = new FormData();
    fd.append("body", text.trim());
    fd.append("kind", mode);
    if (isEmailReply) {
      if (emailTo.trim() && emailTo.trim().toLowerCase() !== (conv.contactHandle ?? "").toLowerCase()) fd.append("to", emailTo.trim());
      if (subjectEdited && emailSubject.trim()) fd.append("subject", emailSubject.trim());
    }
    files.forEach((f) => fd.append("files", f));
    setSending(true);
    try {
      const m = await api.post(`/conversations/${id}/messages`, fd);
      setMessages((ms) => [...(ms ?? []), m]);
      setText(""); setFiles([]);
      if (m.status === "FAILED") toast.error(`Message not delivered: ${m.errorMessage}`);
      onChanged();
    } catch (e) { toast.error(e); } finally { setSending(false); }
  };
  const update = async (path, body, msg) => {
    try { const r = await api[path.endsWith("status") ? "patch" : "post"](`/conversations/${id}/${path}`, body); setConv((c) => ({ ...c, ...r })); toast.success(msg); onChanged(); setRefreshKey((k) => k + 1); }
    catch (e) { toast.error(e); }
  };
  const deleteFailed = async () => {
    const target = confirmDelete;
    setConfirmDelete(null);
    try {
      const r = await api.del(target?.one ? `/conversations/${id}/messages/${target.one.id}` : `/conversations/${id}/messages/failed`);
      toast.success(target?.remove ? "Message deleted from CRM." : r.deleted === 1 ? "Failed message deleted." : `${r.deleted} failed messages deleted.`);
      setRefreshKey((k) => k + 1);
      onChanged?.();
    } catch (e) { toast.error(e); }
  };
  const retry = async (mid) => { try { await api.post(`/conversations/${id}/messages/${mid}/retry`); setRefreshKey((k) => k + 1); } catch (e) { toast.error(e); } };
  const retryCall = async (mid) => {
    setCalling(true);
    try {
      const m = await api.post(`/conversations/${id}/calls/${mid}/retry`);
      setMessages((ms) => [...(ms ?? []), m]);
      if (m.status === "FAILED") toast.error(`Call failed: ${m.errorMessage}`);
      else toast.success("Twilio is calling your phone. Answer to connect to the patient.");
      onChanged();
    } catch (e) { toast.error(e); } finally { setCalling(false); }
  };
  const startCall = async () => {
    setCalling(true);
    try {
      const m = await api.post(`/conversations/${id}/calls`);
      setMessages((ms) => [...(ms ?? []), m]);
      if (m.status === "FAILED") toast.error(`Call failed: ${m.errorMessage}`);
      else toast.success("Twilio is calling your phone. Answer to connect to the patient.");
      onChanged();
    } catch (e) { toast.error(e); } finally { setCalling(false); }
  };
  const failedMessages = (messages ?? []).filter((m) => m.status === "FAILED" && m.kind !== "CALL_LOG");
  const failedCalls = (messages ?? []).filter((m) => m.status === "FAILED" && m.kind === "CALL_LOG" && m.direction === "OUTBOUND");

  return (
    <div className="@container h-full min-h-0">
    {naming && <NameModal conv={conv} onClose={() => setNaming(false)} onSaved={(name) => { setNaming(false); setConv((c) => ({ ...c, contactName: name, patient: { ...c.patient, fullName: name } })); onChanged(); }} />}
    <div className="grid h-full min-h-0 grid-cols-1 @min-[900px]:grid-cols-[minmax(0,1fr)_290px]">
      <div className="flex min-h-0 flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-100 px-3 py-1.5 @min-[640px]:flex-nowrap">
          <button className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden" onClick={onBack} aria-label="Back"><ArrowLeft className="h-5 w-5" /></button>
          <Avatar name={shownName} className="h-8 w-8" />
          {/* On a narrow screen the name gets the first line and the actions the second. */}
          <div className="min-w-0 grow basis-[60%] @min-[640px]:min-w-40 @min-[640px]:basis-0">
            <div className="flex min-w-0 items-center gap-1.5 text-sm font-bold text-slate-900"><span className="truncate" title={shownName}>{shownName}</span><ChannelIcon channel={conv.channel} className="h-4 w-4 shrink-0" />
              {conv.patient && can("patients.write") && (hasName(conv.contactName)
                ? <button type="button" onClick={() => setNaming(true)} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Edit name" title="Edit name"><PenSquare className="h-3.5 w-3.5" /></button>
                : <button type="button" onClick={() => setNaming(true)} className="shrink-0 rounded-md bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100">Add name</button>)}
              {subtitle && <span className="hidden min-w-0 truncate text-xs font-normal text-slate-500 @min-[520px]:inline" title={subtitle}>{subtitle}</span>}
            </div>
          </div>
          {conv.lead && (
            <div className="hidden min-w-0 shrink items-center gap-1.5 overflow-x-auto whitespace-nowrap scroll-thin @min-[760px]:flex">
              <Link to={`/leads/${conv.lead.id}`} className="rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100" title="Open the lead">{conv.lead.code}</Link>
              <LeadStatusBadge status={conv.lead.status} />
              {conv.lead.treatment?.name && <span className="hidden max-w-44 truncate @min-[1000px]:inline-block rounded-full border border-slate-200 px-2 py-0.5 text-xs text-slate-600">{conv.lead.treatment.name}</span>}
            </div>
          )}
          <Select className="h-8! w-28 text-xs" value={conv.status} onChange={(e) => update("status", { status: e.target.value }, "Conversation status updated.")} disabled={!can("inbox.reply")} aria-label="Status">
            {["OPEN", "PENDING", "RESOLVED", "CLOSED"].map((s) => <option key={s} value={s}>{s.charAt(0) + s.slice(1).toLowerCase()}</option>)}
          </Select>
          {conv.channel === "PHONE" && conv.callEnabled && can("inbox.reply") ? (
            <Button size="sm" icon={PhoneCall} loading={calling} title="Call this patient through Twilio" onClick={startCall}>Call patient</Button>
          ) : conv.patient?.phone ? (
            // No Twilio: open the device's dialer (Windows Phone Link, a softphone, or the phone app on mobile).
            <a href={`tel:${conv.patient.phone}`} title={`Call ${conv.patient.phone}`} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"><PhoneCall className="h-3.5 w-3.5" />Call patient</a>
          ) : null}
          {can("inbox.assign") && (
            <Select className="h-8! w-32 text-xs" value={conv.assignedToId ?? ""} onChange={(e) => update("assign", { assignedToId: e.target.value || null }, "Conversation reassigned.")} aria-label="Assignee">
              <option value="">Unassigned</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </Select>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50/60 px-3 py-2 scroll-thin">
          {conv.channel === "GMAIL" && conv.subject && <h2 className="mb-4 break-words text-xl text-slate-900">{conv.subject}</h2>}
          {conv.isDemo && <p className="mb-4 rounded-lg bg-amber-50 px-3 py-2 text-center text-xs text-amber-700">Demo conversation – sample data, not received from a real account.</p>}
          {loading && !messages ? <Skeleton className="h-40" /> : !messages?.length ? <EmptyState icon={MessageSquare} title="No messages yet" message="Start the conversation below." /> : messages.map((m, i) => (
            <div key={m.id}>
              {conv.channel !== "GMAIL" && (i === 0 || fmtDate(m.createdAt) !== fmtDate(messages[i - 1].createdAt)) && <p className="my-2.5 text-center text-[11px] font-semibold text-slate-400">{fmtDate(m.createdAt, { weekday: "short" })}</p>}
              {conv.channel === "GMAIL" && m.kind === "EMAIL" ? <EmailMessage m={m} conv={conv} startOpen={i === messages.length - 1 || (m.direction === "INBOUND" && !m.readAt)} onDelete={can("inbox.reply") ? (msg) => setConfirmDelete({ one: msg }) : undefined}
                renderAttachment={(a, n) => <div key={n}><ChatAttachment a={a} channel="GMAIL" externalId={m.externalId} toast={toast} />{m.direction === "INBOUND" && can("ai.review") && a.providerMediaId && (isImage(a) || a.mimeType === "application/pdf") && <ReadWithAi m={m} index={n} a={a} toast={toast} />}</div>} />
              : <MessageBubble m={m} channel={conv.channel} phone={conv.patient?.phone ?? conv.contactHandle} onFilled={(u) => { setMessages((ms) => ms.map((x) => (x.id === u.id ? { ...x, ...u } : x))); onChanged(); }} onDelete={can("inbox.reply") ? (msg) => setConfirmDelete({ one: msg }) : undefined} onRemove={can("inbox.reply") && can("leads.delete") ? (msg) => setConfirmDelete({ one: msg, remove: true }) : undefined} />}
            </div>
          ))}
          {failedMessages.length > 0 && can("inbox.reply") && (
            <div className="flex flex-wrap justify-end gap-1">
              <Button size="sm" variant="ghost" icon={RotateCw} onClick={() => retry(failedMessages[failedMessages.length - 1].id)}>Retry last failed message</Button>
              <Button size="sm" variant="danger-ghost" icon={Trash2} onClick={() => setConfirmDelete({ all: true })}>Delete {failedMessages.length === 1 ? "failed message" : `all ${failedMessages.length} failed`}</Button>
            </div>
          )}
          {failedCalls.length > 0 && can("inbox.reply") && <div className="text-right"><Button size="sm" variant="ghost" icon={RotateCw} loading={calling} disabled={!conv.callEnabled} onClick={() => retryCall(failedCalls[failedCalls.length - 1].id)}>Retry last failed call</Button></div>}
          <div ref={endRef} />
          <ConfirmDialog open={!!confirmDelete} danger confirmLabel="Delete" onClose={() => setConfirmDelete(null)} onConfirm={deleteFailed}
            title={confirmDelete?.remove ? "Delete this message from the CRM?" : confirmDelete?.one ? "Delete this failed message?" : `Delete ${failedMessages.length === 1 ? "the failed message" : `all ${failedMessages.length} failed messages`}?`}
            message={confirmDelete?.remove ? "Its text and files are removed from this chat for the whole team and cannot be restored. It is not deleted from the other person's phone." : "It was never delivered to the patient, so they will not notice anything. It is removed from this chat; a record stays in the audit log."} />
        </div>

        {can("inbox.reply") && (
          <div className="shrink-0 border-t border-slate-100 bg-white px-3 py-1.5">
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <Tabs value={mode} onChange={setMode} tabs={[
                { key: "REPLY", label: conv.channel === "PHONE" ? "Log call" : conv.channel === "FACEBOOK" ? "Reply on Messenger" : `Reply via ${CHANNELS[conv.channel]?.label}`, icon: conv.channel === "PHONE" ? PhoneCall : Send },
                { key: "NOTE", label: "Internal note", icon: StickyNote },
              ]} />
              {conv.lead && can("followups.manage") && <Button size="sm" variant="ghost" icon={CalendarClock} onClick={() => setFollowUp(true)}>Schedule follow-up</Button>}
              {isEmailReply && !replyBlocked && !editHead && emailTo && (
                <button type="button" onClick={() => setEditHead(true)} title="Change the recipient or subject" className="flex min-w-0 flex-1 items-center gap-1 text-left text-xs text-slate-500 hover:text-slate-800"><span className="truncate">To {emailTo}{emailSubject ? ` · ${emailSubject}` : ""}</span><PenSquare className="h-3 w-3 shrink-0" /></button>
              )}
            </div>
            {replyBlocked ? (
              <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{CHANNELS[conv.channel]?.longLabel ?? CHANNELS[conv.channel]?.label} is not connected, so replies can't be sent from the CRM yet. {can("channels.manage") ? <Link to="/settings?tab=channels" className="font-semibold underline">Connect it in Settings</Link> : "Ask an admin to connect it."} – or switch to <button className="font-semibold underline" onClick={() => setMode("NOTE")}>Internal note</button>.</span>
              </div>
            ) : (
              <>
                {files.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {files.map((f, i) => <span key={i} className="flex items-center gap-1 rounded-lg bg-slate-100 px-2 py-1 text-xs">{f.name}<button onClick={() => setFiles((fs) => fs.filter((_, j) => j !== i))} aria-label="Remove"><X className="h-3 w-3" /></button></span>)}
                  </div>
                )}
                {isEmailReply && (editHead || !emailTo) && (
                  <div className="mb-2 grid gap-2 sm:grid-cols-2">
                    <label className="flex items-center gap-2 rounded-lg border border-slate-200 px-2.5"><span className="text-xs font-semibold text-slate-500">To</span>
                      <input type="email" value={emailTo} onChange={(e) => { setEmailTo(e.target.value); setEditHead(true); }} placeholder="client@example.com" className="h-9 min-w-0 flex-1 bg-transparent text-sm focus:outline-none" aria-label="To" /></label>
                    <label className="flex items-center gap-2 rounded-lg border border-slate-200 px-2.5"><span className="text-xs font-semibold text-slate-500">Subject</span>
                      <input value={emailSubject} onChange={(e) => { setEmailSubject(e.target.value); setSubjectEdited(true); }} placeholder="Subject" maxLength={300} className="h-9 min-w-0 flex-1 bg-transparent text-sm focus:outline-none" aria-label="Subject" /></label>
                  </div>
                )}
                {mode === "REPLY" && ["WHATSAPP", "INSTAGRAM", "FACEBOOK"].includes(conv.channel) && outside24h(conv.lastInboundAt) && (
                  <p className="mb-2 flex items-start gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800"><AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />The patient last wrote more than 24 hours ago. {conv.channel === "WHATSAPP" ? "WhatsApp only delivers an approved template now; a free-text reply may fail." : "Meta may not deliver a free-text reply now."}</p>
                )}
                {conv.channel === "WHATSAPP" && files.length > 0 && <p className="mb-1 text-xs text-slate-500">WhatsApp supports one image or document per message.</p>}
                <Textarea value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
                  placeholder={mode === "NOTE" ? "Write an internal note (only your team sees this)…" : conv.channel === "PHONE" ? "Summarise the call…" : "Type a message…"}
                  className={cx("max-h-40 min-h-[44px]! w-full resize-none field-sizing-content", mode === "NOTE" && "border-amber-200 bg-amber-50/40")} rows={1} />
                {/* Room on the right for the round CRM Assistant button; with the side panel open that button sits over the panel. */}
                <div className="mt-1 flex flex-wrap items-center gap-2 pr-12 @min-[900px]:pr-0">
                  {(mode === "NOTE" || ["WHATSAPP", "GMAIL", "FACEBOOK", "INSTAGRAM", "PHONE"].includes(conv.channel)) && can("documents.write") && (
                    <>
                      <input ref={fileRef} type="file" multiple hidden onChange={(e) => { setFiles((fs) => [...fs, ...e.target.files].slice(0, 5)); e.target.value = ""; }} />
                      <Button size="icon" variant="ghost" icon={Paperclip} onClick={() => fileRef.current?.click()} aria-label="Attach files" title="Attach files (saved to patient documents)" />
                    </>
                  )}
                  {mode === "REPLY" && conv.lead && can("ai.review") && <ReplySuggestions conversationId={conv.id} onPick={setText} />}
                  <Button className="ml-auto" variant={mode === "NOTE" ? "solid" : "primary"} size="icon" icon={Send} loading={sending} onClick={send} disabled={!text.trim() && !files.length} aria-label="Send" title="Send (Enter). Shift + Enter starts a new line." />
                </div>
              </>
            )}
          </div>
        )}
      </div>

      <aside className="hidden min-h-0 overflow-y-auto border-l border-slate-100 p-4 scroll-thin @min-[900px]:block">
        <div className="text-center">
          <Avatar name={shownName} className="mx-auto h-14 w-14 text-base" />
          <p className="mt-2 font-bold text-slate-900">{shownName}</p>
          <p className="text-xs text-slate-500">{conv.patient?.country ?? ""}</p>
          <Badge tone={STATUS_TONE[conv.status]} className="mt-2">{conv.status.toLowerCase()}</Badge>
        </div>
        <dl className="mt-5 space-y-3 text-sm">
          <div><dt className="text-[11px] font-semibold uppercase text-slate-400">Phone</dt><dd>{conv.patient?.phone ? <a className="text-blue-600 hover:underline" href={`tel:${conv.patient.phone}`}>{conv.patient.phone}</a> : "—"}</dd></div>
          <div><dt className="text-[11px] font-semibold uppercase text-slate-400">Email</dt><dd className="break-all">{conv.patient?.email ?? "—"}</dd></div>
          <div><dt className="text-[11px] font-semibold uppercase text-slate-400">Assigned to</dt><dd>{conv.assignedTo?.name ?? "Unassigned"}</dd></div>
        </dl>
        {conv.lead ? (
          <div className="mt-5 rounded-xl border border-slate-200 p-3">
            <p className="text-[11px] font-semibold uppercase text-slate-400">Linked lead</p>
            <Link to={`/leads/${conv.lead.id}`} className="mt-1 block font-bold text-indigo-700 hover:underline">{conv.lead.code}</Link>
            <div className="mt-1.5"><LeadStatusBadge status={conv.lead.status} /></div>
            <p className="mt-1.5 text-xs text-slate-500">{conv.lead.treatment?.name ?? "Treatment not set"}</p>
          </div>
        ) : <p className="mt-5 rounded-xl bg-slate-50 p-3 text-xs text-slate-500">Not linked to a lead yet.</p>}
        <p className="mt-4 text-xs text-slate-400">Conversation started {fmtDateTime(conv.createdAt)}</p>
      </aside>
      {conv.lead && <FollowUpModal open={followUp} lead={{ id: conv.lead.id, ownerId: conv.lead.ownerId, patient: { fullName: conv.patient?.fullName } }} onClose={() => setFollowUp(false)} onSaved={() => setFollowUp(false)} />}
    </div>
    </div>
  );
}

/**
 * Unified inbox. When `channel` is given the list is locked to that channel (used by channel pages, as a card of the
 * given `height`). Without a height it fills the space it is in, edge to edge.
 */
export function InboxWorkspace({ channel, filterChannel, height }) {
  const [params, setParams] = useSearchParams();
  const selected = params.get("c");
  const [refreshKey, setRefreshKey] = useState(0);
  const { reloadInbox } = useRealtime();
  const select = (cid) => setParams((p) => { const n = new URLSearchParams(p); cid ? n.set("c", cid) : n.delete("c"); return n; });
  useRealtimeEvent(["conversation:new", "message:new", "conversation:updated"], () => setRefreshKey((k) => k + 1), { debounce: 700 });
  const changed = useMemo(() => () => { setRefreshKey((k) => k + 1); reloadInbox(); }, [reloadInbox]);
  const Frame = height ? Card : "div";

  return (
    <Frame className={cx("grid overflow-hidden", height ? cx("min-h-[560px] lg:grid-cols-[320px_minmax(0,1fr)]", height) : "min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] bg-white lg:grid-cols-[290px_minmax(0,1fr)] xl:grid-cols-[310px_minmax(0,1fr)]")}>
      <div className={cx("min-h-0 border-r border-slate-100", selected && "hidden lg:block")}>
        <ConversationList channel={channel} filterChannel={filterChannel} selectedId={selected} onSelect={select} refreshKey={refreshKey} />
      </div>
      <div className={cx("min-h-0", !selected && "hidden lg:block")}>
        {selected ? <Thread key={selected} id={selected} onBack={() => select(null)} onChanged={changed} /> : <EmptyState icon={MessageSquare} title="Select a conversation" message="Choose a conversation on the left to read and reply." className="h-full" />}
      </div>
    </Frame>
  );
}

export default function InboxPage() {
  const { channels, inboxCounts } = useRealtime();
  const [params] = useSearchParams();
  const [chan, setChan] = useState("");
  const connected = channels.filter((c) => c.status === "CONNECTED").length;
  const pill = "flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-semibold transition";
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-white">
      {/* On a phone an open chat needs the whole screen; the filters belong to the list. */}
      <div className={cx("shrink-0 items-center gap-3 border-b border-slate-200 px-3 py-1.5", params.get("c") ? "hidden lg:flex" : "flex")}>
        <h1 className="shrink-0 text-base font-extrabold tracking-tight text-slate-900">Inbox</h1>
        <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto scroll-thin" role="group" aria-label="Channel">
          <button type="button" aria-pressed={!chan} onClick={() => setChan("")} title="All channels" className={cx(pill, !chan ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-200 text-slate-600 hover:bg-slate-50")}>All</button>
          {DASHBOARD_CHANNELS.map((c) => {
            // Phone leads are logged by hand, so there is nothing to connect.
            const live = c === "PHONE" || channels.find((x) => x.channel === c)?.status === "CONNECTED";
            const unread = inboxCounts?.channels?.[c]?.unread ?? 0;
            const about = `${CHANNELS[c].label}: ${live ? "live" : "pending setup"}${unread ? `, ${unread} unread` : ""}`;
            return (
              <button key={c} type="button" aria-pressed={chan === c} aria-label={about} title={about} onClick={() => setChan(chan === c ? "" : c)} className={cx(pill, chan === c ? "border-indigo-300 bg-indigo-50 text-indigo-700" : "border-slate-200 text-slate-600 hover:bg-slate-50")}>
                <ChannelIcon channel={c} className="h-3.5 w-3.5" /><span className="hidden xl:inline">{CHANNELS[c].label}</span>
                <span className={cx("h-1.5 w-1.5 rounded-full", live ? "bg-emerald-500" : "bg-slate-300")} />
                {unread > 0 && <span className="rounded-full bg-indigo-600 px-1.5 text-[10px] font-bold leading-4 text-white">{unread}</span>}
              </button>
            );
          })}
        </div>
      </div>
      {connected === 0 && (
        <p className="shrink-0 truncate border-b border-amber-200 bg-amber-50 px-3 py-1 text-xs text-amber-800" title="No channel is connected, so no new messages are received. Internal notes and call logs still work.">
          No channel is connected, so no new messages are received. <Link to="/settings?tab=channels" className="font-semibold underline">Connect channels</Link>
        </p>
      )}
      <InboxWorkspace filterChannel={chan} />
    </div>
  );
}
