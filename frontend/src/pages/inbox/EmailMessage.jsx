import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ChevronDown, FileText, MoreHorizontal, Trash2 } from "lucide-react";
import { Avatar, cx, Skeleton } from "../../components/ui";
import { MessageText } from "../../components/MessageText";
import { useToast } from "../../contexts/ToastContext";
import { api } from "../../services/api";
import { prepareEmail } from "../../utils/emailHtml";
import { fileSize, fmtDateTime, timeAgo } from "../../utils/format";

/** The email's own design. The frame cannot run scripts; it is only measured to give it the right height. */
function EmailFrame({ html, title }) {
  const ref = useRef(null);
  const [height, setHeight] = useState(60);
  const [showQuoted, setShowQuoted] = useState(false);
  const { srcDoc, hasQuoted } = useMemo(() => prepareEmail(html, showQuoted), [html, showQuoted]);
  const observer = useRef(null);
  useEffect(() => () => observer.current?.disconnect(), []);
  const onLoad = () => {
    const doc = ref.current?.contentDocument;
    if (!doc?.body) return;
    const measure = () => {
      const bar = doc.documentElement.scrollWidth > doc.documentElement.clientWidth ? 18 : 0;
      setHeight(Math.ceil(doc.body.getBoundingClientRect().height + doc.body.offsetTop) + bar + 2);
    };
    observer.current?.disconnect();
    observer.current = new ResizeObserver(measure);
    observer.current.observe(doc.body);
    measure();
  };
  return (
    <>
      <iframe ref={ref} title={title} srcDoc={srcDoc} onLoad={onLoad} sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" className="block w-full border-0 bg-white" style={{ height }} />
      {hasQuoted && (
        <button type="button" onClick={() => setShowQuoted((v) => !v)} aria-expanded={showQuoted} aria-label={showQuoted ? "Hide earlier email" : "Show earlier email"} title={showQuoted ? "Hide earlier email" : "Show earlier email"} className="mt-2 inline-flex rounded-full bg-slate-200 px-2 text-slate-600 hover:bg-slate-300">
          <MoreHorizontal className="h-4 w-4" />
        </button>
      )}
    </>
  );
}

const people = (list) => list.map((p) => p.name || p.address).join(", ");

/** One email of a thread, laid out like Gmail: sender, recipients, date, the original design and its files. */
export default function EmailMessage({ m, conv, startOpen, onDelete, renderAttachment }) {
  const toast = useToast();
  const [open, setOpen] = useState(startOpen);
  const [details, setDetails] = useState(false);
  const [email, setEmail] = useState(undefined); // undefined: not loaded yet, null: only the text is available
  const inbound = m.direction === "INBOUND";
  // Written in the CRM: the text here is the original. Everything else is read from the mailbox.
  const fromCrm = !inbound && (!!m.senderUserId || !!m.automationSource || !m.externalId);
  const needsLoad = open && !fromCrm && email === undefined;
  useEffect(() => {
    if (!needsLoad) return undefined;
    let live = true;
    api.get(`/conversations/${m.conversationId}/messages/${m.id}/email`).then((r) => { if (live) setEmail(r ?? null); }).catch(() => { if (live) setEmail(null); });
    return () => { live = false; };
  }, [needsLoad, m.conversationId, m.id]);

  const from = email?.from ?? (inbound ? { name: conv.contactName, address: conv.contactHandle } : { name: m.senderUser?.name ?? "LWE Patient Care", address: "" });
  const to = email?.to?.length ? email.to : inbound ? [{ name: "me", address: "" }] : [{ name: "", address: conv.contactHandle }];
  const stored = Array.isArray(m.attachments) ? m.attachments : [];
  // Files read from the mailbox can always be opened; stored entries only when they carry their own id.
  const files = stored.some((a) => a.documentId || a.providerMediaId) ? null : email?.attachments;
  const download = (i, name) => api.download(`/conversations/${m.conversationId}/messages/${m.id}/email/attachments/${i}`, undefined, name).catch((e) => toast.error(e));

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} aria-expanded="false" className="mb-2 flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-left hover:shadow-sm">
        <Avatar name={from.name || from.address} className="h-8 w-8" tone={inbound ? "amber" : "indigo"} />
        <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-slate-800">{from.name || from.address}</span><span className="block truncate text-xs text-slate-500">{m.body.replace(/\s+/g, " ").slice(0, 160)}</span></span>
        {m.status === "FAILED" && <AlertCircle className="h-4 w-4 text-rose-500" aria-label="Not delivered" />}
        <span className="shrink-0 text-xs text-slate-500">{timeAgo(m.createdAt)}</span>
      </button>
    );
  }
  return (
    <article className={cx("mb-3 rounded-xl border bg-white px-4 py-3.5", m.status === "FAILED" ? "border-rose-300" : "border-slate-200")}>
      <header className="flex items-start gap-3">
        <Avatar name={from.name || from.address} className="h-10 w-10" tone={inbound ? "amber" : "indigo"} />
        <div className="min-w-0 flex-1">
          <button type="button" onClick={() => setOpen(false)} aria-expanded="true" className="block max-w-full truncate text-left text-sm"><b className="text-slate-900">{from.name || from.address}</b>{from.name && from.address && <span className="text-xs text-slate-500"> &lt;{from.address}&gt;</span>}</button>
          <button type="button" onClick={() => setDetails((v) => !v)} aria-expanded={details} className="flex max-w-full items-center gap-1 text-xs text-slate-500 hover:text-slate-800"><span className="truncate">to {people(to)}</span><ChevronDown className="h-3 w-3 shrink-0" /></button>
        </div>
        <time className="shrink-0 text-xs text-slate-500" dateTime={m.createdAt}>{fmtDateTime(m.createdAt)}</time>
      </header>
      {details && (
        <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg border border-slate-200 p-3 text-xs text-slate-700">
          {[["from", [from]], ["to", to], ["cc", email?.cc ?? []]].filter(([, l]) => l.length).map(([k, l]) => <div key={k} className="contents"><dt className="text-right text-slate-500">{k}:</dt><dd className="break-words">{l.map((p) => (p.name && p.address ? `${p.name} <${p.address}>` : p.name || p.address)).join(", ")}</dd></div>)}
          <dt className="text-right text-slate-500">date:</dt><dd>{fmtDateTime(m.createdAt)}</dd>
          {(email?.subject || conv.subject) && <><dt className="text-right text-slate-500">subject:</dt><dd className="break-words">{email?.subject ?? conv.subject}</dd></>}
        </dl>
      )}
      <div className="mt-3 text-sm leading-relaxed text-slate-800 sm:pl-[52px]">
        {needsLoad ? <Skeleton className="h-24" /> : email?.html ? <EmailFrame html={email.html} title={`Email from ${from.name || from.address}`} /> : <MessageText body={m.body} />}
        {files ? files.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
            {files.map((f, i) => (
              <button key={i} type="button" onClick={() => download(i, f.name)} title={`Download ${f.name}`} className="flex max-w-60 items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-left text-xs hover:bg-slate-50">
                <FileText className="h-5 w-5 shrink-0 text-rose-500" /><span className="min-w-0"><span className="block truncate font-semibold">{f.name}</span><span className="text-slate-500">{fileSize(f.size)}</span></span>
              </button>
            ))}
          </div>
        ) : stored.map(renderAttachment)}
      </div>
      {m.status === "FAILED" && (
        <p className="mt-2 flex items-center gap-2 text-xs text-rose-600">Not delivered: {m.errorMessage}
          {onDelete && !inbound && <button type="button" onClick={() => onDelete(m)} className="inline-flex items-center gap-0.5 rounded px-1 font-semibold text-rose-700 hover:bg-rose-100"><Trash2 className="h-3 w-3" />Delete</button>}
        </p>
      )}
    </article>
  );
}
