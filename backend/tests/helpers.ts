import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/config/prisma.js";

export const app = createApp();
export const PASSWORD = "Passw0rd!";

export async function makeUser(roleKey: string, email = `${roleKey.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}@test.local`) {
  const role = await prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
  return prisma.user.create({ data: { email, name: `${roleKey} user`, roleId: role.id, passwordHash: await bcrypt.hash(PASSWORD, 4) } });
}

export async function login(email: string) {
  const res = await request(app).post("/api/auth/login").send({ email, password: PASSWORD });
  return { token: res.body.data.accessToken as string, cookie: res.headers["set-cookie"] as unknown as string[] };
}

export async function userWithToken(roleKey: string) {
  const user = await makeUser(roleKey);
  const { token } = await login(user.email);
  return { user, token, auth: { Authorization: `Bearer ${token}` } };
}

export const sourceId = async (name = "WhatsApp") => (await prisma.leadSource.findUniqueOrThrow({ where: { name } })).id;
