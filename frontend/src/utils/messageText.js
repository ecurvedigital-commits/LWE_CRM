const ORIGINAL = /^\s*-{2,}\s*(original message|forwarded message)\s*-{2,}\s*$/i;
const QUOTED = /^\s*>/;

/** Where the "On <date>, <name> wrote:" line(s) directly above a quote start; mail apps wrap it over up to 4 lines. */
function attributionStart(lines, quoteAt) {
  let end = quoteAt - 1;
  while (end >= 0 && !lines[end].trim()) end--;
  if (end < 0 || !/:\s*$/.test(lines[end])) return quoteAt;
  for (let i = end; i >= 0 && i > end - 4 && lines[i].trim(); i--) {
    if (/^\s*on\s.*\d/i.test(lines[i])) return i;
  }
  return /<[^>\s]+@[^>\s]+>[^:]*:\s*$/.test(lines[end]) ? end : quoteAt;
}

/** Splits an email into what was written and the earlier emails it quotes, without the ">" marks. */
export function splitQuoted(body) {
  const lines = String(body ?? "").replace(/\r\n?/g, "\n").split("\n");
  const parts = [];
  const add = (quoted, from, to) => {
    const text = lines.slice(from, to).map((l) => (quoted ? l.replace(/^\s*(?:>\s?)+/, "") : l)).join("\n").replace(/^\s*\n|\s+$/g, "");
    if (text.trim()) parts.push({ quoted, text });
  };
  let start = 0;
  let i = 0;
  while (i < lines.length) {
    if (ORIGINAL.test(lines[i])) {
      add(false, start, i);
      add(true, i, lines.length);
      return parts;
    }
    if (!QUOTED.test(lines[i])) { i++; continue; }
    const from = Math.max(start, attributionStart(lines, i));
    let end = i;
    // Blank lines inside a quote belong to it.
    for (let j = i; j < lines.length && (QUOTED.test(lines[j]) || !lines[j].trim()); j++) if (QUOTED.test(lines[j])) end = j;
    add(false, start, from);
    add(true, from, end + 1);
    start = end + 1;
    i = start;
  }
  add(false, start, lines.length);
  return parts;
}

/** Splits text into plain, *bold* and link pieces (WhatsApp and plain-text email formatting). */
export function inlineTokens(text) {
  const out = [];
  const re = /(https?:\/\/[^\s<>]*[^\s<>.,!?;:)\]'"])|(?<![\p{L}\p{N}*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\p{L}\p{N}*])/gu;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push({ type: "text", value: text.slice(last, m.index) });
    out.push(m[1] ? { type: "link", value: m[1] } : { type: "bold", value: m[2] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ type: "text", value: text.slice(last) });
  return out;
}

const FILE_LABEL = { image: "📷 Photo", video: "🎥 Video", audio: "🎤 Voice message", document: "📄 Document", sticker: "Sticker" };
const FILE_PLACEHOLDER = /^\[(image|video|audio|document|sticker)\]$/;

/** "[image]": a file sent without a caption. The file itself is shown, so this text is not. */
export const isFilePlaceholder = (body) => FILE_PLACEHOLDER.test(body ?? "");

/** The one-line preview in the chat list. */
export function previewText(body) {
  const file = FILE_PLACEHOLDER.exec(body ?? "");
  if (file) return FILE_LABEL[file[1]];
  if (/^\[(Unsupported message|Message hidden by WhatsApp)/.test(body ?? "")) return "Message not shared by WhatsApp";
  return body;
}
