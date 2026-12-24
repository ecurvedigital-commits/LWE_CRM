/**
 * Branded designs for the CRM Assistant, drawn on a canvas in the browser. The browser's own fonts handle every
 * script (Hindi, Bengali, Arabic, Cyrillic…), which a server-side renderer without those fonts would not.
 * The server stores the spec; the PNG drawn here is uploaded once and is what gets sent to patients.
 */

export const SIZES = {
  square: [1080, 1080],
  portrait: [1080, 1350],
  story: [1080, 1920],
  landscape: [1200, 628],
};

const PALETTES = {
  indigo: { from: "#4338ca", to: "#7c3aed", accent: "#fbbf24", soft: "#eef2ff" },
  teal: { from: "#0f766e", to: "#0891b2", accent: "#fde68a", soft: "#ecfeff" },
  rose: { from: "#be123c", to: "#db2777", accent: "#fde68a", soft: "#fff1f2" },
  amber: { from: "#b45309", to: "#ea580c", accent: "#fef3c7", soft: "#fffbeb" },
  emerald: { from: "#047857", to: "#059669", accent: "#fde68a", soft: "#ecfdf5" },
  slate: { from: "#1e293b", to: "#334155", accent: "#38bdf8", soft: "#f1f5f9" },
};

const LABELS = {
  festival_greeting: "",
  advisory: "IMPORTANT NOTICE",
  health_camp: "HEALTH CAMP",
  doctor_visit: "DOCTOR VISIT",
  offer: "SPECIAL OFFER",
  announcement: "ANNOUNCEMENT",
  custom_background: "",
};

export const FONT = "Inter, 'Segoe UI', 'Noto Sans', 'Noto Sans Devanagari', 'Noto Sans Bengali', 'Noto Naskh Arabic', Arial, sans-serif";

/** Splits text into lines that fit `maxWidth`. Words are kept whole; very long words and scripts without spaces are cut by character. */
export function wrapText(ctx, text, maxWidth) {
  const lines = [];
  for (const para of String(text ?? "").split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width <= maxWidth) { line = next; continue; }
      if (line) lines.push(line);
      if (ctx.measureText(word).width <= maxWidth) { line = word; continue; }
      let chunk = "";
      for (const ch of Array.from(word)) {
        if (ctx.measureText(chunk + ch).width > maxWidth && chunk) { lines.push(chunk); chunk = ch; } else chunk += ch;
      }
      line = chunk;
    }
    if (line) lines.push(line);
  }
  return lines;
}

/** Draws text lines, shrinking the font until they fit in `maxLines`. Returns the height used. */
function drawBlock(ctx, text, { x, y, width, size, weight = 700, color, align = "center", maxLines = 4, lineHeight = 1.18, minSize = 22 }) {
  if (!text) return 0;
  let s = size;
  let lines;
  for (;;) {
    ctx.font = `${weight} ${s}px ${FONT}`;
    lines = wrapText(ctx, text, width);
    if (lines.length <= maxLines || s <= minSize) break;
    s = Math.max(minSize, Math.round(s * 0.9));
  }
  lines = lines.slice(0, maxLines);
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "top";
  const ax = align === "center" ? x + width / 2 : align === "right" ? x + width : x;
  lines.forEach((l, i) => ctx.fillText(l, ax, y + i * s * lineHeight));
  return lines.length * s * lineHeight;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function coverImage(ctx, img, W, H) {
  const scale = Math.max(W / img.width, H / img.height);
  const w = img.width * scale;
  const h = img.height * scale;
  ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
}

/** Measures how tall the text stack is, so it can be placed top / center / bottom. */
function stackHeight(spec, width, scale) {
  const off = document.createElement("canvas").getContext("2d");
  let h = 0;
  const measure = (text, size, weight, maxLines) => {
    if (!text) return 0;
    let s = size;
    let lines;
    for (;;) {
      off.font = `${weight} ${s}px ${FONT}`;
      lines = wrapText(off, text, width);
      if (lines.length <= maxLines || s <= 22) break;
      s = Math.max(22, Math.round(s * 0.9));
    }
    return Math.min(lines.length, maxLines) * s * 1.18;
  };
  h += measure(spec.headline, 84 * scale, 800, 3) + 24 * scale;
  if (spec.subheadline) h += measure(spec.subheadline, 44 * scale, 600, 2) + 20 * scale;
  if (spec.body) h += measure(spec.body, 34 * scale, 400, 5) + 20 * scale;
  if (spec.details?.length) h += spec.details.length * 52 * scale + 10 * scale;
  return h;
}

function drawStack(ctx, spec, { x, y, width, scale, color, accent, align }) {
  let cy = y;
  cy += drawBlock(ctx, spec.headline, { x, y: cy, width, size: 84 * scale, weight: 800, color, align, maxLines: 3 }) + 24 * scale;
  if (spec.subheadline) cy += drawBlock(ctx, spec.subheadline, { x, y: cy, width, size: 44 * scale, weight: 600, color, align, maxLines: 2 }) + 20 * scale;
  if (spec.body) cy += drawBlock(ctx, spec.body, { x, y: cy, width, size: 34 * scale, weight: 400, color, align, maxLines: 5, lineHeight: 1.3 }) + 20 * scale;
  for (const d of spec.details ?? []) {
    ctx.font = `600 ${34 * scale}px ${FONT}`;
    const text = wrapText(ctx, d, width - 40 * scale)[0] ?? "";
    const tw = ctx.measureText(text).width + 40 * scale;
    const left = align === "center" ? x + (width - tw) / 2 : x;
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(left + 10 * scale, cy + 18 * scale, 8 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(text, left + 32 * scale, cy);
    cy += 52 * scale;
  }
  return cy - y;
}

/** Draws a design. `background` is an HTMLImageElement for custom_background. Returns the canvas. */
export function drawDesign(spec, { background } = {}) {
  const [W, H] = SIZES[spec.size] ?? SIZES.square;
  const p = PALETTES[spec.palette] ?? PALETTES.indigo;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  const scale = Math.min(W, H) / 1080;
  const pad = 80 * scale;
  const width = W - pad * 2;

  if (spec.template === "custom_background") {
    if (background) coverImage(ctx, background, W, H);
    else { ctx.fillStyle = p.from; ctx.fillRect(0, 0, W, H); }
    const light = spec.textColor !== "dark";
    const pos = spec.textPosition ?? "bottom";
    // A soft shade behind the text keeps it readable on any photo.
    const g = pos === "top" ? ctx.createLinearGradient(0, 0, 0, H * 0.6) : pos === "bottom" ? ctx.createLinearGradient(0, H, 0, H * 0.4) : ctx.createLinearGradient(0, 0, 0, H);
    const shade = light ? "rgba(0,0,0," : "rgba(255,255,255,";
    if (pos === "center") { g.addColorStop(0, `${shade}0)`); g.addColorStop(0.5, `${shade}0.55)`); g.addColorStop(1, `${shade}0)`); }
    else { g.addColorStop(0, `${shade}0.75)`); g.addColorStop(1, `${shade}0)`); }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    const h = stackHeight(spec, width, scale);
    const footerH = spec.footer ? 70 * scale : 0;
    const y = pos === "top" ? pad : pos === "bottom" ? H - pad - footerH - h : (H - h) / 2;
    drawStack(ctx, spec, { x: pad, y, width, scale, color: light ? "#ffffff" : "#0f172a", accent: p.accent, align: "center" });
    if (spec.footer) drawBlock(ctx, spec.footer, { x: pad, y: H - pad - 40 * scale, width, size: 30 * scale, weight: 600, color: light ? "#ffffff" : "#0f172a", maxLines: 1 });
    return canvas;
  }

  // Branded background: gradient with soft circles.
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, p.from);
  g.addColorStop(1, p.to);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "rgba(255,255,255,0.08)";
  for (const [cx, cy, r] of [[W * 0.9, H * 0.08, 260], [W * 0.05, H * 0.85, 320], [W * 0.75, H * 0.95, 180]]) {
    ctx.beginPath(); ctx.arc(cx, cy, r * scale, 0, Math.PI * 2); ctx.fill();
  }
  if (spec.template === "festival_greeting") {
    ctx.fillStyle = p.accent;
    for (let i = 0; i < 40; i++) {
      const x = (Math.sin(i * 12.9898) * 43758.5453 % 1 + 1) % 1 * W;
      const y = (Math.sin(i * 78.233) * 12543.123 % 1 + 1) % 1 * H * 0.35;
      ctx.globalAlpha = 0.5;
      ctx.beginPath(); ctx.arc(x, y, (4 + (i % 4) * 2) * scale, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // Brand name top left.
  drawBlock(ctx, spec.brand || "LWE", { x: pad, y: pad * 0.7, width, size: 34 * scale, weight: 800, color: "#ffffff", align: "left", maxLines: 1 });

  const footerH = spec.footer ? 110 * scale : 0;
  const label = LABELS[spec.template];
  const cardTop = pad * 0.7 + 90 * scale;
  const cardBottom = H - footerH - pad * 0.6;

  let textColor = "#ffffff";
  let align = "center";
  if (spec.template === "festival_greeting") {
    const h = stackHeight(spec, width, scale);
    drawStack(ctx, spec, { x: pad, y: cardTop + (cardBottom - cardTop - h) / 2, width, scale, color: textColor, accent: p.accent, align });
  } else {
    // A white card holds the notice so details read clearly.
    textColor = "#0f172a";
    align = "left";
    ctx.fillStyle = "#ffffff";
    ctx.shadowColor = "rgba(0,0,0,0.18)";
    ctx.shadowBlur = 30 * scale;
    roundRect(ctx, pad * 0.6, cardTop, W - pad * 1.2, cardBottom - cardTop, 36 * scale);
    ctx.fill();
    ctx.shadowBlur = 0;
    const inner = pad * 0.6 + 56 * scale;
    let y = cardTop + 56 * scale;
    if (label) {
      ctx.font = `800 ${28 * scale}px ${FONT}`;
      const lw = ctx.measureText(label).width + 44 * scale;
      ctx.fillStyle = p.from;
      roundRect(ctx, inner, y, lw, 56 * scale, 28 * scale);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(label, inner + 22 * scale, y + 29 * scale);
      y += 90 * scale;
    }
    drawStack(ctx, spec, { x: inner, y, width: W - inner * 2, scale, color: textColor, accent: p.from, align });
  }

  if (spec.footer) {
    ctx.fillStyle = "rgba(0,0,0,0.22)";
    ctx.fillRect(0, H - footerH, W, footerH);
    drawBlock(ctx, spec.footer, { x: pad, y: H - footerH + (footerH - 36 * scale) / 2, width, size: 32 * scale, weight: 600, color: "#ffffff", maxLines: 1 });
  }
  return canvas;
}

export const canvasToBlob = (canvas) => new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not create the image"))), "image/png"));

export function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { resolve(img); setTimeout(() => URL.revokeObjectURL(url), 1000); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("The background image could not be loaded")); };
    img.src = url;
  });
}
