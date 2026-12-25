const QUOTE = ".gmail_quote_container, .gmail_quote, blockquote[type=cite], .yahoo_quoted, .moz-cite-prefix";
const OUTLOOK_QUOTE = "#appendonsend, #divRplyFwdMsg, #x_divRplyFwdMsg";

/** Removes the element and everything after it (Outlook puts the earlier email beside the reply, not inside a block). */
function removeFrom(el) {
  while (el.nextSibling) el.nextSibling.remove();
  el.remove();
}

/**
 * Prepares an email's HTML for a sandboxed frame: nothing that can run, navigate or submit is kept, links open in a
 * new tab, and earlier quoted emails are left out unless asked for (Gmail's "…").
 */
export function prepareEmail(html, showQuoted) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, iframe, frame, object, embed, form, input, button, textarea, select, base, link, meta, svg, noscript").forEach((el) => {
    if (el.tagName === "FORM") el.replaceWith(...el.childNodes); else el.remove();
  });
  doc.querySelectorAll("*").forEach((el) => {
    for (const { name, value } of [...el.attributes]) {
      if (/^on/i.test(name) || (/^(href|src|action|background|xlink:href)$/i.test(name) && /^\s*(javascript|vbscript|data:text)/i.test(value))) el.removeAttribute(name);
    }
  });
  doc.querySelectorAll("a[href]").forEach((a) => { a.target = "_blank"; a.rel = "noopener noreferrer"; });

  const visible = (body) => !!body.textContent.trim() || !!body.querySelector("img");
  const short = doc.body.cloneNode(true);
  short.querySelectorAll(QUOTE).forEach((el) => el.remove());
  short.querySelectorAll(OUTLOOK_QUOTE).forEach((el) => { if (el.isConnected || short.contains(el)) removeFrom(el); });
  // A forwarded email is all quote: show it.
  const hasQuoted = short.innerHTML !== doc.body.innerHTML && visible(short);
  const styles = [...doc.querySelectorAll("style")].filter((s) => !doc.body.contains(s)).map((s) => s.outerHTML).join("");
  const body = hasQuoted && !showQuoted ? short : doc.body;
  const attrs = ["bgcolor", "style", "dir"].map((n) => (doc.body.getAttribute(n) ? ` ${n}="${doc.body.getAttribute(n).replace(/"/g, "&quot;")}"` : "")).join("");
  return {
    hasQuoted,
    srcDoc: `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><style>body{margin:0;font:14px/1.5 Arial,Helvetica,sans-serif;color:#222;overflow-wrap:anywhere}img{max-width:100%}img:not([height]){height:auto}blockquote.gmail_quote,blockquote[type=cite]{margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex}pre{white-space:pre-wrap}</style>${styles}</head><body${attrs}>${body.innerHTML}</body></html>`,
  };
}
