import type { CookieOptions, Request, Response } from "express";
import { env } from "../config/env.js";
import * as auth from "../services/auth.service.js";
import { audit } from "../services/audit.service.js";
import { ok } from "../utils/response.js";

const cookieOpts = (expires?: Date): CookieOptions => ({
  httpOnly: true,
  secure: env.isProd,
  // Cross-site deployments (API on another domain) need SameSite=None + Secure.
  sameSite: (process.env.COOKIE_SAMESITE as CookieOptions["sameSite"]) ?? "lax",
  path: "/api/auth",
  ...(expires ? { expires } : {}),
});

const meta = (req: Request) => ({ ip: req.ip, userAgent: req.get("user-agent") });
const tokenFrom = (req: Request) => req.cookies?.[auth.REFRESH_COOKIE] ?? req.body?.refreshToken;

export async function login(req: Request, res: Response) {
  const { email, password } = res.locals.body;
  const r = await auth.login(email, password, meta(req));
  res.cookie(auth.REFRESH_COOKIE, r.refresh.token, cookieOpts(r.refresh.expiresAt));
  req.user = { id: r.user.id } as never;
  await audit(req, "auth.login", "User", r.user.id);
  ok(res, { accessToken: r.accessToken, user: r.user });
}

export async function refresh(req: Request, res: Response) {
  try {
    const r = await auth.refresh(tokenFrom(req), meta(req));
    res.cookie(auth.REFRESH_COOKIE, r.refresh.token, cookieOpts(r.refresh.expiresAt));
    ok(res, { accessToken: r.accessToken, user: r.user });
  } catch (e) {
    res.clearCookie(auth.REFRESH_COOKIE, cookieOpts());
    throw e;
  }
}

export async function logout(req: Request, res: Response) {
  await auth.logout(tokenFrom(req));
  res.clearCookie(auth.REFRESH_COOKIE, cookieOpts());
  ok(res, { loggedOut: true });
}

export async function me(req: Request, res: Response) {
  ok(res, await auth.publicUser(req.user!.id));
}

export async function changePassword(req: Request, res: Response) {
  await auth.changePassword(req.user!.id, res.locals.body.currentPassword, res.locals.body.newPassword);
  await audit(req, "auth.password_change", "User", req.user!.id);
  res.clearCookie(auth.REFRESH_COOKIE, cookieOpts());
  ok(res, { changed: true });
}
