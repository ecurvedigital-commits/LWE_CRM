import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import type { PermissionKey } from "../config/permissions.js";
import type { AuthUser } from "../models/types.js";
import { ApiError } from "../utils/errors.js";

export async function loadAuthUser(userId: string): Promise<AuthUser | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { role: { include: { permissions: { include: { permission: true } } } } },
  });
  if (!user || !user.isActive) return null;
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    roleKey: user.role.key,
    roleName: user.role.name,
    permissions: new Set(user.role.permissions.map((rp) => rp.permission.key as PermissionKey)),
  };
}

export function verifyAccessToken(token: string): { sub: string } {
  return jwt.verify(token, env.JWT_ACCESS_SECRET) as { sub: string };
}

/** Requires a valid Bearer access token. Loads the user + role permissions fresh from the DB. */
export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return next(ApiError.unauthorized());
  let payload: { sub: string };
  try {
    payload = verifyAccessToken(header.slice(7));
  } catch {
    return next(new ApiError(401, "Session expired, please sign in again", "TOKEN_EXPIRED"));
  }
  const user = await loadAuthUser(payload.sub);
  if (!user) return next(ApiError.unauthorized("Account is disabled or no longer exists"));
  req.user = user;
  next();
}

export const can = (user: AuthUser | undefined, perm: PermissionKey) => !!user?.permissions.has(perm);

/** Passes when the user holds ANY of the listed permissions. */
export const requirePermission =
  (...perms: PermissionKey[]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(ApiError.unauthorized());
    if (!perms.some((p) => req.user!.permissions.has(p))) return next(ApiError.forbidden());
    next();
  };
