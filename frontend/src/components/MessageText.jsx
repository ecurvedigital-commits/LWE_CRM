import { useMemo, useState } from "react";
import { inlineTokens, splitQuoted } from "../utils/messageText";

function Inline({ text }) {
  return inlineTokens(text).map((t, i) => {
    if (t.type === "bold") return <strong key={i}>{t.value}</strong>;
    if (t.type === "link") return <a key={i} href={t.value} target="_blank" rel="noopener noreferrer" className="break-all underline">{t.value}</a>;
    return t.value;
  });
}

function Quote({ text, startOpen }) {
  const [open, setOpen] = useState(startOpen);
  return (
    <div className="my-1.5">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="text-xs font-semibold underline opacity-75 hover:opacity-100">
        {open ? "Hide earlier email" : "Show earlier email"}
      </button>
      {open && <div className="mt-1 whitespace-pre-wrap break-words border-l-2 border-current/30 pl-3 opacity-80"><Inline text={text} /></div>}
    </div>
  );
}

/** A message as people expect to read it: *bold*, clickable links, and quoted earlier emails folded away. */
export function MessageText({ body }) {
  const parts = useMemo(() => splitQuoted(body), [body]);
  const onlyQuote = parts.every((p) => p.quoted);
  return parts.map((p, i) => (p.quoted
    ? <Quote key={i} text={p.text} startOpen={onlyQuote} />
    : <p key={i} className="whitespace-pre-wrap break-words"><Inline text={p.text} /></p>));
}
