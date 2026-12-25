import type { Response } from "express";

/** Sends a file from outside the CRM as a download, never rendered by the browser. */
export function sendAttachment(res: Response, body: Buffer, name: string, mimeType?: string) {
  const validMime = mimeType && /^[\w.+-]+\/[\w.+-]+$/.test(mimeType) ? mimeType : "application/octet-stream";
  res.setHeader("Content-Type", validMime);
  res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(name.replace(/[\r\n]/g, "_"))}`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  res.send(body);
}
