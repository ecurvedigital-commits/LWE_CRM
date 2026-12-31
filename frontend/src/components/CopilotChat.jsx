import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ArrowLeft, Bot, Check, CheckCircle2, History, MessageSquarePlus, Paperclip, Send, Trash2, X, XCircle } from "lucide-react";
import { ACCEPT, DesignCard, PendingFiles, SentFile } from "./copilot/ChatFiles";
import { ConfirmDialog, cx, Spinner } from "./ui";
import { timeAgo } from "../utils/format";
import { api } from "../services/api";
import { useAuth } from "../contexts/AuthContext";

/**
 * CRM Assistant: a floating chat for staff. Questions are answered from CRM data; changes Claude proposes appear
 * as a card and happen only after "Confirm". All rules (permissions, what it may change) are enforced on the server.
 */

const SUGGESTIONS = [
  "Aaj ke follow-ups dikhao",
  "Is hafte kitne naye leads aaye, channel wise?",
  "Mere overdue follow-ups kaun se hain?",
  "Unassigned naye leads dikhao",
  "OPD closure notice ki image banao",
  "Kaunse WhatsApp templates hain?",
];
const MAX_FILES = 5;

// Inline formatting: [text](/relative-link) and **bold**. Only links inside the CRM are made clickable.
function Inline({ text, onNavigate }) {
  const parts = [];
  const re = /\[([^\]]+)\]\((\/[^)\s]*)\)|\*\*([^*]+)\*\*/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    if (m[1] && m[2] && !m[2].startsWith("//")) {
      parts.push(<Link key={m.index} to={m[2]} onClick={onNavigate} className="font-semibold text-indigo-600 underline-offset-2 hover:underline">{m[1]}</Link>);
    } else if (m[3]) {
      parts.push(<strong key={m.index} className="font-semibold">{m[3]}</strong>);
    } else {
      parts.push(m[0]);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function RichText({ text, onNavigate }) {
  const lines = text.split("\n");
  const out = [];
  let list = [];
  const flush = () => {
    if (list.length) out.push(<ul key={`ul${out.length}`} className="my-1 list-disc space-y-0.5 pl-5">{list}</ul>);
    list = [];
  };
  lines.forEach((line, i) => {
    const bullet = line.match(/^\s*(?:[-*•]|\d+\.)\s+(.*)$/);
    if (bullet) { list.push(<li key={i}><Inline text={bullet[1]} onNavigate={onNavigate} /></li>); return; }
    flush();
    if (line.trim()) out.push(<p key={i} className="my-1"><Inline text={line} onNavigate={onNavigate} /></p>);
  });
  flush();
  return <div className="text-sm leading-relaxed">{out}</div>;
}

function ActionNote({ item, onNavigate }) {
  const tone = item.status === "done" ? "border-emerald-200 bg-emerald-50 text-emerald-800" : item.status === "failed" ? "border-rose-200 bg-rose-50 text-rose-800" : "border-slate-200 bg-slate-50 text-slate-600";
  const Icon = item.status === "done" ? CheckCircle2 : XCircle;
  const label = item.status === "done" ? "Done" : item.status === "failed" ? "Failed" : "Cancelled";
  return (
    <div className={cx("rounded-xl border px-3 py-2 text-xs", tone)}>
      <p className="flex items-center gap-1.5 font-bold"><Icon className="h-3.5 w-3.5" />{label}</p>
      <p className="mt-0.5 whitespace-pre-line">{item.summary}</p>
      {item.error && <p className="mt-1 font-semibold">{item.error}</p>}
      {item.link && <Link to={item.link} onClick={onNavigate} className="mt-1 inline-block font-semibold underline">Open</Link>}
    </div>
  );
}

const errorMessage = (e) =>
  e?.code === "AI_NOT_CONFIGURED"
    ? "The assistant is not connected yet. An admin needs to add the Claude API key in Settings › AI Assistant."
    : e?.message || "Something went wrong. Try again.";

export default function CopilotChat() {
  // Over an open conversation the button shrinks to its icon, so it does not cover the reply box.
  const { pathname, search } = useLocation();
  const inbox = /^\/inbox(\/|$)/.test(pathname); // full screen: the composer is at the very bottom
  const small = inbox || new URLSearchParams(search).has("c");
  const { user, can } = useAuth();
  const storeKey = `lwe.copilot.${user?.id}`;
  const [open, setOpen] = useState(false);
  const [chat, setChat] = useState(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [optimistic, setOptimistic] = useState(null);
  const [history, setHistory] = useState(null); // null = panel closed; { chats, nextCursor, loading, error }
  const [confirm, setConfirm] = useState(null); // { kind: "leave" | "delete" | "clear", chat? }
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [files, setFiles] = useState([]); // chosen for the next message: { key, id?, name, mimeType, uploading }
  const fileInputRef = useRef(null);
  const endRef = useRef(null);
  const inputRef = useRef(null);
  const historyRef = useRef(null);

  // Reopen the last chat of this user.
  useEffect(() => {
    if (!open || chat) return;
    let id = null;
    try { id = localStorage.getItem(storeKey); } catch { /* storage blocked */ }
    if (!id) return;
    api.get(`/copilot/chats/${id}`).then(setChat).catch(() => { try { localStorage.removeItem(storeKey); } catch { /* ignore */ } });
  }, [open, chat, storeKey]);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [chat, optimistic, busy, open]);
  useEffect(() => { if (open) inputRef.current?.focus(); }, [open]);
  useEffect(() => { if (history && !history.loading) historyRef.current?.focus(); }, [history]);

  if (!can("ai.chat")) return null;

  const remember = (c) => {
    setChat(c);
    try { localStorage.setItem(storeKey, c.id); } catch { /* storage blocked */ }
  };

  /** Uploads chosen or pasted files right away, so sending the message is quick. */
  const addFiles = async (list) => {
    const picked = Array.from(list ?? []).slice(0, Math.max(0, MAX_FILES - files.length));
    if (!picked.length) { if (list?.length) setError(`At most ${MAX_FILES} files per message`); return; }
    setError("");
    const entries = picked.map((f) => ({ key: `${Date.now()}-${Math.random()}`, name: f.name || "pasted-image.png", mimeType: f.type, uploading: true }));
    setFiles((cur) => [...cur, ...entries]);
    await Promise.all(picked.map(async (f, i) => {
      const form = new FormData();
      form.append("files", f, entries[i].name);
      if (chat?.id) form.append("chatId", chat.id);
      try {
        const [saved] = await api.post("/copilot/files", form);
        setFiles((cur) => cur.map((x) => (x.key === entries[i].key ? { ...x, ...saved, key: x.key, uploading: false } : x)));
      } catch (e) {
        setFiles((cur) => cur.filter((x) => x.key !== entries[i].key));
        setError(`${entries[i].name}: ${errorMessage(e)}`);
      }
    }));
  };
  const uploading = files.some((f) => f.uploading);

  const send = async (message) => {
    const m = (message ?? text).trim();
    const ready = message === undefined ? files.filter((f) => f.id && !f.uploading) : [];
    if ((!m && !ready.length) || busy || (message === undefined && uploading)) return;
    setText("");
    setFiles([]);
    setError("");
    setOptimistic(m || ready.map((f) => f.name).join(", "));
    setBusy(true);
    try {
      remember(await api.post("/copilot/chat", { message: m, ...(chat?.id ? { chatId: chat.id } : {}), ...(ready.length ? { fileIds: ready.map((f) => f.id) } : {}) }));
    } catch (e) {
      setError(errorMessage(e));
      setText(m);
      setFiles(ready);
    } finally {
      setOptimistic(null);
      setBusy(false);
    }
  };

  const resolve = async (approve) => {
    if (!chat || busy) return;
    setError("");
    setBusy(true);
    try { remember(await api.post(`/copilot/chats/${chat.id}/confirm`, { approve })); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };

  const forget = () => { try { localStorage.removeItem(storeKey); } catch { /* ignore */ } };

  /** Starts an empty chat. The previous chat stays in history. */
  const startFresh = () => {
    setChat(null);
    setFiles([]);
    setError("");
    setText("");
    setHistory(null);
    forget();
    setTimeout(() => inputRef.current?.focus(), 0);
  };
  const newChat = () => (chat?.pending ? setConfirm({ kind: "leave", then: startFresh }) : startFresh());

  const loadHistory = async (cursor) => {
    setHistory((h) => ({ chats: cursor ? h?.chats ?? [] : [], nextCursor: h?.nextCursor ?? null, loading: true, error: "" }));
    try {
      const r = await api.get("/copilot/chats", { limit: 20, ...(cursor ? { cursor } : {}) });
      setHistory((h) => ({ chats: [...(cursor ? h?.chats ?? [] : []), ...r.data], nextCursor: r.meta?.nextCursor ?? null, loading: false, error: "" }));
    } catch (e) {
      setHistory((h) => ({ ...(h ?? { chats: [] }), loading: false, error: errorMessage(e) }));
    }
  };
  const openChat = async (c) => {
    const go = async () => {
      setError("");
      try { remember(await api.get(`/copilot/chats/${c.id}`)); setHistory(null); } catch (e) { setHistory((h) => ({ ...h, error: errorMessage(e) })); }
    };
    if (chat?.pending && chat.id !== c.id) setConfirm({ kind: "leave", then: go });
    else await go();
  };
  const runConfirm = async () => {
    const c = confirm;
    setConfirmBusy(true);
    try {
      if (c.kind === "leave") { setConfirm(null); await c.then(); return; }
      if (c.kind === "delete") {
        await api.del(`/copilot/chats/${c.chat.id}`);
        setHistory((h) => ({ ...h, chats: h.chats.filter((x) => x.id !== c.chat.id) }));
        if (chat?.id === c.chat.id) { setChat(null); forget(); }
      }
      if (c.kind === "clear") {
        await api.del("/copilot/chats");
        setHistory({ chats: [], nextCursor: null, loading: false, error: "" });
        startFresh();
      }
      setConfirm(null);
    } catch (e) {
      setHistory((h) => (h ? { ...h, error: errorMessage(e) } : h));
      setConfirm(null);
    } finally { setConfirmBusy(false); }
  };

  const close = () => { setOpen(false); setHistory(null); };
  /** A design finished saving: show it as ready without reloading the chat. */
  const designReady = (saved) => setChat((c) => (c ? { ...c, items: c.items.map((it) => (it.role === "design" && it.file?.id === saved.id ? { ...it, file: { ...it.file, ...saved } } : it)) } : c));
  const items = chat?.items ?? [];

  return (
    <>
      {!open && (
        <button onClick={() => setOpen(true)} aria-label="Open CRM Assistant"
          className={cx("fixed z-40 flex items-center gap-2 rounded-full bg-indigo-600 font-bold text-white shadow-lg shadow-indigo-600/30 transition hover:bg-indigo-700", inbox ? "bottom-1 right-3 h-10 w-10 justify-center" : small ? "bottom-4 right-4 h-11 w-11 justify-center" : "bottom-5 right-5 h-14 px-5")}>
          <Bot className="h-5 w-5" />{!small && <span className="hidden sm:inline">Ask CRM</span>}
        </button>
      )}
      {open && (
        <div role="dialog" aria-label="CRM Assistant"
          className="fixed inset-x-0 bottom-0 z-50 flex h-[85vh] flex-col overflow-hidden rounded-t-2xl border border-slate-200 bg-white shadow-2xl sm:inset-x-auto sm:bottom-5 sm:right-5 sm:h-[640px] sm:max-h-[calc(100vh-40px)] sm:w-[420px] sm:rounded-2xl">
          <div className="flex items-center gap-2 border-b border-slate-100 bg-indigo-600 px-4 py-3 text-white">
            <Bot className="h-5 w-5" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold">CRM Assistant</p>
              <p className="truncate text-[11px] text-indigo-100">Ask anything about your leads, or tell it what to do</p>
            </div>
            <button onClick={() => (history ? setHistory(null) : loadHistory())} title="Chat history" aria-label="Chat history" aria-expanded={!!history} className={cx("rounded-lg p-1.5 hover:bg-white/15", history && "bg-white/20")}><History className="h-4 w-4" /></button>
            <button onClick={newChat} title="New chat" aria-label="New chat" className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-semibold hover:bg-white/15"><MessageSquarePlus className="h-4 w-4" /><span className="hidden sm:inline">New chat</span></button>
            <button onClick={close} title="Close" aria-label="Close" className="rounded-lg p-1.5 hover:bg-white/15"><X className="h-4 w-4" /></button>
          </div>

          {history && (
            <div ref={historyRef} tabIndex={-1} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setHistory(null))}
              className="flex flex-1 flex-col overflow-hidden outline-none" aria-label="Chat history">
              <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2">
                <button onClick={() => setHistory(null)} className="flex items-center gap-1 text-sm font-semibold text-slate-600 hover:text-slate-900"><ArrowLeft className="h-4 w-4" />Back to chat</button>
                {history.chats.length > 0 && <button onClick={() => setConfirm({ kind: "clear" })} className="rounded-lg px-2 py-1 text-xs font-semibold text-rose-600 hover:bg-rose-50">Clear history</button>}
              </div>
              <ul className="flex-1 divide-y divide-slate-100 overflow-y-auto">
                {history.chats.map((c) => (
                  <li key={c.id} className={cx("flex items-center gap-2 px-4 py-2.5", chat?.id === c.id && "bg-indigo-50")}>
                    <button onClick={() => openChat(c)} className="min-w-0 flex-1 text-left" aria-current={chat?.id === c.id ? "true" : undefined}>
                      <span className="block truncate text-sm font-semibold text-slate-800">{c.title || "New chat"}</span>
                      <span className="block text-[11px] text-slate-500">{timeAgo(c.updatedAt)}</span>
                    </button>
                    <button onClick={() => setConfirm({ kind: "delete", chat: c })} aria-label={`Delete chat ${c.title || ""}`} title="Delete chat" className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"><Trash2 className="h-4 w-4" /></button>
                  </li>
                ))}
              </ul>
              {!history.loading && !history.chats.length && !history.error && <p className="flex-1 px-4 py-10 text-center text-sm text-slate-500">No previous chats</p>}
              {history.loading && <div className="flex justify-center py-4"><Spinner /></div>}
              {history.error && <p className="mx-4 mb-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{history.error}</p>}
              {history.nextCursor && !history.loading && <button onClick={() => loadHistory(history.nextCursor)} className="m-3 rounded-xl border border-slate-200 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">Load more</button>}
            </div>
          )}

          <div className={cx("flex-1 space-y-3 overflow-y-auto px-4 py-4", history && "hidden")}>
            {!items.length && !optimistic && (
              <div className="pt-4 text-center">
                <p className="text-sm font-semibold text-slate-800">Hello{user?.name ? `, ${user.name.split(" ")[0]}` : ""}! Kya madad karun?</p>
                <p className="mt-1 text-xs text-slate-500">Hindi, English ya Hinglish mein likhein. Image, PDF ya document bhi bhej sakte hain (📎). Koi bhi change karne se pehle main aapse confirm karwaunga.</p>
                <div className="mt-4 flex flex-col gap-2">
                  {SUGGESTIONS.map((s) => (
                    <button key={s} onClick={() => send(s)} disabled={busy} className="rounded-xl border border-slate-200 px-3 py-2 text-left text-sm text-slate-700 hover:border-indigo-300 hover:bg-indigo-50">{s}</button>
                  ))}
                </div>
              </div>
            )}
            {items.map((it, i) =>
              it.role === "action" ? <ActionNote key={i} item={it} onNavigate={close} />
                : it.role === "file" ? <div key={i} className="flex justify-end"><SentFile file={it.file} /></div>
                : it.role === "design" ? <div key={i} className="flex"><DesignCard file={it.file} onReady={designReady} /></div>
                : it.role === "user" ? (
                  <div key={i} className="flex justify-end"><div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-indigo-600 px-3.5 py-2 text-sm text-white">{it.text}</div></div>
                ) : (
                  <div key={i} className="flex"><div className="max-w-[90%] rounded-2xl rounded-bl-md bg-slate-100 px-3.5 py-2 text-slate-800"><RichText text={it.text} onNavigate={close} /></div></div>
                ))}
            {optimistic && <div className="flex justify-end"><div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-indigo-600/80 px-3.5 py-2 text-sm text-white">{optimistic}</div></div>}
            {busy && (
              <div className="flex"><div className="flex items-center gap-1 rounded-2xl rounded-bl-md bg-slate-100 px-3.5 py-3">
                {[0, 150, 300].map((d) => <span key={d} className="h-2 w-2 animate-bounce rounded-full bg-slate-400" style={{ animationDelay: `${d}ms` }} />)}
              </div></div>
            )}
            {chat?.pending && !busy && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
                <p className="text-xs font-bold uppercase tracking-wide text-amber-700">{chat.pending.tool === "send_message" ? "Confirm: this message goes to the patient" : "Confirm this change"}</p>
                <p className="mt-1 whitespace-pre-line text-sm text-slate-800">{chat.pending.summary}</p>
                <div className="mt-3 flex gap-2">
                  <button onClick={() => resolve(true)} className="flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-emerald-700"><Check className="h-4 w-4" />Confirm</button>
                  <button onClick={() => resolve(false)} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
                </div>
              </div>
            )}
            {error && <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
            <div ref={endRef} />
          </div>

          <div className={cx("border-t border-slate-100", history && "hidden")}
            onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); addFiles(e.dataTransfer.files); }}>
            <PendingFiles files={files} onRemove={(key) => setFiles((cur) => cur.filter((f) => f.key !== key))} />
            <form onSubmit={(e) => { e.preventDefault(); send(); }} className="flex items-end gap-2 p-3">
              <input ref={fileInputRef} type="file" multiple accept={ACCEPT} className="hidden" aria-label="Attach files"
                onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
              <button type="button" onClick={() => fileInputRef.current?.click()} disabled={busy || files.length >= MAX_FILES} title="Attach image, PDF or document" aria-label="Attach file"
                className="flex h-[42px] w-[42px] items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40"><Paperclip className="h-4 w-4" /></button>
              <textarea ref={inputRef} value={text} onChange={(e) => setText(e.target.value)} rows={1} maxLength={4000}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
                onPaste={(e) => { const pasted = Array.from(e.clipboardData?.files ?? []); if (pasted.length) { e.preventDefault(); addFiles(pasted); } }}
                placeholder={chat?.pending ? "Confirm / Cancel karein, ya kuch aur likhein…" : files.length ? "File ke baare mein likhein (optional)…" : "Kuch bhi poochhein ya likhein…"}
                className="max-h-32 min-h-[42px] flex-1 resize-none rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100" />
              <button type="submit" disabled={busy || uploading || (!text.trim() && !files.some((f) => f.id))} aria-label="Send"
                className="flex h-[42px] w-[42px] items-center justify-center rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40"><Send className="h-4 w-4" /></button>
            </form>
          </div>
        </div>
      )}
      <ConfirmDialog open={!!confirm} onClose={() => setConfirm(null)} onConfirm={runConfirm} loading={confirmBusy} danger={confirm?.kind !== "leave"}
        title={confirm?.kind === "clear" ? "Clear history?" : confirm?.kind === "delete" ? "Delete this chat?" : "Leave this chat?"}
        message={confirm?.kind === "clear" ? "Delete all your assistant chats? This cannot be undone. Changes the assistant already made in the CRM stay."
          : confirm?.kind === "delete" ? `"${confirm.chat?.title || "New chat"}" will be deleted. This cannot be undone.`
          : "The pending action will not be carried out."}
        confirmLabel={confirm?.kind === "clear" ? "Delete all" : confirm?.kind === "delete" ? "Delete" : "Leave"} />
    </>
  );
}
