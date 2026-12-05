import type { Request, Response } from "express";
import { logger } from "../config/logger.js";
import { beginGmailOAuth, completeGmailOAuth, gmailOAuthReturnUrl } from "../services/gmail-oauth.service.js";
import { ApiError } from "../utils/errors.js";
import { ok } from "../utils/response.js";

export async function start(req: Request, res: Response) {
  ok(res, { url: await beginGmailOAuth(req.user!.id) });
}

export async function callback(req: Request, res: Response) {
  if (req.query.error) return res.redirect(gmailOAuthReturnUrl("failed", "access_denied"));
  const code = typeof req.query.code === "string" ? req.query.code : "";
  const state = typeof req.query.state === "string" ? req.query.state : "";
  try {
    if (!code || code.length > 4096 || !state || state.length > 256) {
      return res.redirect(gmailOAuthReturnUrl("failed", "invalid_response"));
    }
    const result = await completeGmailOAuth(code, state);
    return res.redirect(gmailOAuthReturnUrl(result.ok ? "connected" : "failed", result.ok ? undefined : "verification_failed"));
  } catch (error) {
    logger.warn({ code: error instanceof ApiError ? error.code : "GOOGLE_OAUTH_FAILED" }, "Gmail OAuth callback failed");
    return res.redirect(gmailOAuthReturnUrl("failed", error instanceof ApiError ? "authorization_failed" : "provider_unavailable"));
  }
}
