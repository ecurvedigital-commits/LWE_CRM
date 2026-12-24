import { useEffect, useRef, useState } from "react";
import { Download, FileText, ImageIcon, Loader2, Paperclip, X } from "lucide-react";
import { api } from "../../services/api";
import { canvasToBlob, drawDesign, loadImage } from "./designs";

const isImage = (f) => /^image\//.test(f?.mimeType ?? "");
export const ACCEPT = "image/jpeg,image/png,image/webp,image/gif,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,video/mp4,audio/mpeg,audio/mp4";

/** A protected image as an object URL (revoked on unmount). */
function useFileUrl(id, enabled) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    if (!enabled || !id) return undefined;
    let alive = true;
    let made = null;
    api.blob(`/copilot/files/${id}`).then((b) => { if (alive) { made = URL.createObjectURL(b); setUrl(made); } }).catch(() => {});
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [id, enabled]);
  return url;
}

/** A file the user sent in the chat: image thumbnail or a file chip. Click opens it. */
export function SentFile({ file }) {
  const url = useFileUrl(file.id, isImage(file) && !file.missing);
  if (file.missing) return <span className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-slate-300 px-3 py-2 text-xs text-slate-500"><Paperclip className="h-3.5 w-3.5" />{file.name} (deleted)</span>;
  return (
    <button type="button" onClick={() => api.open(`/copilot/files/${file.id}`)} title={file.name}
      className="overflow-hidden rounded-xl border border-indigo-200 bg-white text-left text-xs text-slate-700 hover:border-indigo-400">
      {url ? <img src={url} alt={file.name} className="max-h-40 max-w-[220px] object-cover" />
        : <span className="flex items-center gap-1.5 px-3 py-2">{isImage(file) ? <ImageIcon className="h-4 w-4 text-indigo-500" /> : <FileText className="h-4 w-4 text-indigo-500" />}<span className="max-w-[180px] truncate">{file.name}</span></span>}
    </button>
  );
}

/** Ids being uploaded right now, so a re-render (or React StrictMode) never uploads the same design twice. */
const rendering = new Set();

/**
 * A design the assistant made. It is drawn here from its spec; the first time, the PNG is uploaded so it can be sent
 * to patients. "Download" saves the PNG.
 */
export function DesignCard({ file, onReady }) {
  const [url, setUrl] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(!file.ready);
  const blobRef = useRef(null);
  const spec = file.spec;

  useEffect(() => {
    if (file.missing || !spec) return undefined;
    let alive = true;
    let made = null;
    (async () => {
      try {
        const background = spec.backgroundFile ? await loadImage(await api.blob(`/copilot/files/${spec.backgroundFile}`)) : undefined;
        await document.fonts?.ready;
        const blob = await canvasToBlob(drawDesign(spec, { background }));
        if (!alive) return;
        blobRef.current = blob;
        made = URL.createObjectURL(blob);
        setUrl(made);
        if (!file.ready && !rendering.has(file.id)) {
          rendering.add(file.id);
          const form = new FormData();
          form.append("file", blob, file.name || "design.png");
          try {
            const saved = await api.post(`/copilot/files/${file.id}/render`, form);
            onReady?.(saved);
          } finally { rendering.delete(file.id); }
        }
        if (alive) setSaving(false);
      } catch (e) {
        if (alive) { setError(e?.message || "The design could not be created"); setSaving(false); }
      }
    })();
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
    // Drawn once per design; `ready` changing after the upload must not redraw it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.id]);

  const download = () => {
    if (!blobRef.current) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blobRef.current);
    a.download = file.name || "design.png";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  if (file.missing) return <p className="rounded-xl border border-dashed border-slate-300 px-3 py-2 text-xs text-slate-500">Design deleted</p>;
  return (
    <div className="max-w-[90%] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      {url ? <img src={url} alt={spec?.headline || "Design"} className="w-full" />
        : <div className="flex h-40 w-64 items-center justify-center bg-slate-50 text-xs text-slate-500">{error || <Loader2 className="h-5 w-5 animate-spin" />}</div>}
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <span className="truncate text-xs text-slate-500">{saving ? "Saving design…" : error ? <span className="text-rose-600">{error}</span> : "Design ready · can be sent to patients"}</span>
        <button type="button" onClick={download} disabled={!url} className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"><Download className="h-3.5 w-3.5" />Download</button>
      </div>
    </div>
  );
}

/** Files chosen in the composer, before the message is sent. */
export function PendingFiles({ files, onRemove }) {
  if (!files.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5 px-3 pt-2">
      {files.map((f) => (
        <span key={f.key} className="inline-flex max-w-[200px] items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 py-1 pl-2 pr-1 text-xs text-slate-700">
          {f.uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : isImage(f) ? <ImageIcon className="h-3.5 w-3.5" /> : <FileText className="h-3.5 w-3.5" />}
          <span className="truncate">{f.name}</span>
          <button type="button" onClick={() => onRemove(f.key)} aria-label={`Remove ${f.name}`} className="rounded p-0.5 hover:bg-slate-200"><X className="h-3 w-3" /></button>
        </span>
      ))}
    </div>
  );
}
