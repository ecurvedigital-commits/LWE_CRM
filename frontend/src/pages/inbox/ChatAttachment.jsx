import { useEffect, useRef, useState } from "react";
import { Download, FileText, Play, RotateCw } from "lucide-react";
import { Button, Modal, Skeleton } from "../../components/ui";
import { api } from "../../services/api";
import { fileSize } from "../../utils/format";

export const isImage = (a) => a.mimeType?.startsWith("image/") || /\.(jpe?g|png|gif|webp|heic)$/i.test(a.name || "") || a.name === "image" || a.name === "sticker";
export const isVideo = (a) => a.mimeType?.startsWith("video/") || /\.(mp4|mov|webm)$/i.test(a.name || "") || a.name === "video";
export const isAudio = (a) => a.mimeType?.startsWith("audio/") || /\.(mp3|ogg|m4a|wav|weba)$/i.test(a.name || "") || a.name === "audio";
const isPdf = (a) => a.mimeType === "application/pdf" || /\.pdf$/i.test(a.name || "");
const isText = (a) => a.mimeType?.split(";")[0] === "text/plain";

const LABEL = { image: "Photo", video: "Video", audio: "Voice message", document: "Document", sticker: "Sticker" };
const label = (a) => LABEL[a.name] ?? a.name ?? "File";

/** What a file is, from its name or else its type: shown on the file card. */
const KINDS = [
  ["PDF", "bg-rose-600", /\.pdf$|application\/pdf/i],
  ["DOC", "bg-blue-600", /\.(docx?|rtf|odt)$|msword|wordprocessingml|\/rtf|opendocument\.text/i],
  ["XLS", "bg-emerald-600", /\.(xlsx?|csv|ods)$|ms-excel|spreadsheetml|\/csv|opendocument\.spreadsheet/i],
  ["PPT", "bg-orange-600", /\.pptx?$|powerpoint|presentationml/i],
  ["ZIP", "bg-amber-600", /\.(zip|rar|7z|tar|gz)$|zip|rar|7z|x-tar/i],
  ["DICOM", "bg-violet-600", /\.dcm$|dicom/i],
  ["TXT", "bg-slate-600", /\.(txt|log)$|text\/plain/i],
  ["IMAGE", "bg-sky-600", /^image\/|\.(heic|heif|tiff?|bmp|svg)$/i],
  ["VIDEO", "bg-slate-700", /^video\//i],
  ["AUDIO", "bg-indigo-600", /^audio\//i],
];
const kindOf = (a) => KINDS.find(([, , re]) => re.test(a.name ?? "")) ?? KINDS.find(([, , re]) => re.test(a.mimeType ?? "")) ?? ["FILE", "bg-slate-500"];

/** Where the CRM serves this file from (login required), or null when it only has a public link. */
function protectedPath(a, channel, externalId) {
  if (a.documentId) return `/documents/${a.documentId}/download`;
  if (channel === "GMAIL" && a.providerMessageId && a.providerMediaId) return `/channels/gmail/messages/${encodeURIComponent(a.providerMessageId)}/attachments/${encodeURIComponent(a.providerMediaId)}`;
  if (channel === "WHATSAPP" && a.providerMediaId && externalId) return `/channels/whatsapp/messages/${encodeURIComponent(externalId)}/media/${encodeURIComponent(a.providerMediaId)}`;
  return null;
}

/** A file in a chat: photos and voice notes show in place, videos play in place, PDFs open in a new tab. */
export function ChatAttachment({ a, channel, externalId, toast }) {
  const path = protectedPath(a, channel, externalId);
  const image = isImage(a);
  const video = !image && isVideo(a);
  const audio = !image && !video && isAudio(a);
  const boxRef = useRef(null);
  const [wanted, setWanted] = useState(false);
  const [src, setSrc] = useState(path ? null : a.url ?? null);
  const [error, setError] = useState(null);
  const [broken, setBroken] = useState(false);
  const [large, setLarge] = useState(false);

  // Photos and voice notes load when scrolled into view; videos only when asked for.
  useEffect(() => {
    if (!path || !(image || audio) || !boxRef.current) return undefined;
    const seen = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { setWanted(true); seen.disconnect(); } }, { rootMargin: "200px" });
    seen.observe(boxRef.current);
    return () => seen.disconnect();
  }, [path, image, audio]);

  useEffect(() => {
    if (!wanted || !path) return undefined;
    let url;
    let gone = false;
    api.blob(path).then((b) => {
      if (gone) return;
      url = URL.createObjectURL(b.type && b.type !== "application/octet-stream" ? b : new Blob([b], { type: a.mimeType || b.type }));
      setSrc(url);
    }).catch((e) => { if (!gone) setError(e?.message || "This file could not be loaded."); });
    return () => { gone = true; if (url) URL.revokeObjectURL(url); };
  }, [wanted, path, a.mimeType]);

  const retry = () => { setError(null); setWanted(false); setTimeout(() => setWanted(true)); };
  const download = () => (path ? api.download(path, undefined, a.name) : Promise.resolve(window.open(a.url, "_blank", "noopener"))).catch((e) => toast.error(e));
  const openFile = async () => {
    if (!path || !(isPdf(a) || isText(a))) return download();
    const win = window.open("", "_blank");
    try {
      // The type is fixed here, so a file can never run as a web page inside the CRM.
      const url = URL.createObjectURL(new Blob([await api.blob(path)], { type: isPdf(a) ? "application/pdf" : "text/plain;charset=utf-8" }));
      if (win) win.location.href = url; else window.location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) { win?.close(); toast.error(e); }
    return undefined;
  };

  if (error) {
    return (
      <div className="mt-2 rounded-lg bg-black/5 px-3 py-2 text-xs">
        <p className="font-semibold">{label(a)} could not be opened</p>
        <p className="mt-0.5 opacity-80">{error}</p>
        <button type="button" onClick={retry} className="mt-1.5 inline-flex items-center gap-1 font-semibold underline"><RotateCw className="h-3 w-3" />Try again</button>
      </div>
    );
  }
  if (image && !broken && (path || a.url)) {
    return (
      <div ref={boxRef} className="mt-1.5">
        {!src ? <Skeleton className="h-44 w-56 max-w-full rounded-lg" /> : (
          <button type="button" onClick={() => setLarge(true)} aria-label={`Open ${label(a)}`} className="block overflow-hidden rounded-lg">
            <img src={src} alt={label(a)} onError={() => setBroken(true)} className="max-h-72 w-auto max-w-full rounded-lg object-contain" />
          </button>
        )}
        <Modal open={large} onClose={() => setLarge(false)} title={label(a)} size="xl" footer={<Button icon={Download} onClick={download}>Download</Button>}>
          <img src={src ?? undefined} alt={label(a)} className="mx-auto max-h-[70vh] w-auto max-w-full object-contain" />
        </Modal>
      </div>
    );
  }
  if (video && !broken && (path || a.url)) {
    return src
      ? <video controls autoPlay={!!path} src={src} onError={() => setBroken(true)} className="mt-1.5 max-h-72 w-full rounded-lg bg-black" />
      : (
        <button type="button" onClick={() => setWanted(true)} disabled={wanted} className="mt-1.5 flex h-32 w-56 max-w-full flex-col items-center justify-center gap-2 rounded-lg bg-slate-800 text-xs font-semibold text-white hover:bg-slate-700">
          <Play className="h-7 w-7" />{wanted ? "Loading video…" : "Play video"}
        </button>
      );
  }
  if (audio && !broken && (path || a.url)) {
    return <div ref={boxRef} className="mt-1.5">{src ? <audio controls src={src} onError={() => setBroken(true)} className="w-64 max-w-full" /> : <Skeleton className="h-12 w-64 max-w-full rounded-full" />}</div>;
  }
  if (!path && !a.url) {
    return <p className="mt-1.5 flex items-center gap-2 rounded-lg bg-black/5 px-2.5 py-2 text-xs"><FileText className="h-5 w-5 shrink-0" /><span className="min-w-0"><b className="block truncate">{label(a)}</b>This file was not shared with the CRM. Open the chat on the phone to see it.</span></p>;
  }
  const [kind, tone] = kindOf(a);
  return (
    <button type="button" onClick={openFile} className="mt-1.5 flex w-72 max-w-full items-center gap-2.5 rounded-lg bg-black/5 px-2.5 py-2 text-left text-xs font-semibold hover:bg-black/10">
      <span className={`flex h-9 w-11 shrink-0 items-center justify-center rounded-md text-[10px] font-bold text-white ${tone}`}>{kind}</span>
      <span className="min-w-0 flex-1"><span className="block truncate">{label(a)}</span>{a.size ? <span className="font-normal opacity-70">{fileSize(a.size)}</span> : null}</span>
      <span className="shrink-0 underline">{path && (isPdf(a) || isText(a)) ? "Open" : "Download"}</span>
    </button>
  );
}
