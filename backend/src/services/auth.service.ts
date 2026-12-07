import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import jwt, { type SignOptions } from "jsonwebtoken";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { ApiError } from "../utils/errors.js";
import { sha256 } from "../utils/crypto.js";
import { loadAuthUser } from "../middleware/auth.js";

export const REFRESH_COOKIE = "lwe_rt";
export const hashPassword = (pw: string) => bcrypt.hash(pw, 12);

export function signAccessToken(userId: string, roleKey: string) {
  return jwt.sign({ sub: userId, role: roleKey }, env.JWT_ACCESS_SECRET, { expiresIn: env.JWT_ACCESS_TTL as SignOptions["expiresIn"] });
}

async function issueRefreshToken(userId: string, meta: { ip?: string; userAgent?: string }) {
  const token = crypto.randomBytes(48).toString("base64url");
  const expiresAt = new Date(Date.now() + env.JWT_REFRESH_TTL_DAYS * 86400000);
  await prisma.refreshToken.create({ data: { userId, tokenHash: sha256(token), expiresAt, ip: meta.ip, userAgent: meta.userAgent?.slice(0, 255) } });
  return { token, expiresAt };
}

export async function publicUser(userId: string) {
  const u = await loadAuthUser(userId);
  if (!u) throw ApiError.unauthorized();
  const row = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { phone: true, avatarUrl: true, lastLoginAt: true } });
  return { id: u.id, email: u.email, name: u.name, role: { key: u.roleKey, name: u.roleName }, permissions: [...u.permissions].sort(), ...row };
}

export async function login(email: string, password: string, meta: { ip?: string; userAgent?: string }) {
  const user = await prisma.user.findUnique({ where: { email: email.trim().toLowerCase() }, include: { role: true } });
  // Always run bcrypt so response time does not reveal whether the email exists.
  const valid = await bcrypt.compare(password, user?.passwordHash ?? "$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinva");
  if (!user || !valid) throw new ApiError(401, "Invalid email or password", "INVALID_CREDENTIALS");
  if (!user.isActive) throw new ApiError(403, "Your account has been disabled. Contact an administrator.", "ACCOUNT_DISABLED");
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  const refresh = await issueRefreshToken(user.id, meta);
  return { accessToken: signAccessToken(user.id, user.role.key), refresh, user: await publicUser(user.id) };
}

/**
 * A rotated token stays usable for this long: two tabs refreshing at once, or a refresh retried after a
 * slow response whose new cookie never arrived, present the previous token again. That is not theft.
 */
const ROTATION_GRACE_MS = 2 * 60_000;

/**
 * Rotates the refresh token. revokedAt is set only by rotation; logout, password changes and disabling a
 * user delete the rows. Presenting a token rotated longer ago than the grace period ends every session.
 */
export async function refresh(token: string | undefined, meta: { ip?: string; userAgent?: string }) {
  if (!token) throw ApiError.unauthorized("No refresh token");
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash: sha256(token) }, include: { user: { include: { role: true } } } });
  if (!row) throw ApiError.unauthorized("Invalid refresh token");
  if (row.revokedAt && Date.now() - row.revokedAt.getTime() > ROTATION_GRACE_MS) {
    await prisma.refreshToken.deleteMany({ where: { userId: row.userId } });
    throw ApiError.unauthorized("Session was revoked, please sign in again");
  }
  if (row.expiresAt < new Date() || !row.user.isActive) throw ApiError.unauthorized("Session expired, please sign in again");
  if (!row.revokedAt) await prisma.refreshToken.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
  const next = await issueRefreshToken(row.userId, meta);
  return { accessToken: signAccessToken(row.userId, row.user.role.key), refresh: next, user: await publicUser(row.userId) };
}

export async function logout(token: string | undefined) {
  if (!token) return;
  await prisma.refreshToken.deleteMany({ where: { tokenHash: sha256(token) } });
}

export async function changePassword(userId: string, current: string, next: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (!(await bcrypt.compare(current, user.passwordHash))) throw ApiError.badRequest("Current password is incorrect");
  await prisma.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(next) } });
  await prisma.refreshToken.deleteMany({ where: { userId } });
}
