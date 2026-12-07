import { existsSync } from "node:fs";
import { resolve } from "node:path";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { prisma } from "../src/config/prisma.js";
import { app, login, makeUser, PASSWORD } from "./helpers.js";

describe("authentication", () => {
  it("returns API status information at the root when the frontend is hosted separately", async () => {
    const res = await request(app).get("/");
    expect(res.status).toBe(200);
    if (existsSync(resolve(process.cwd(), "public", "index.html"))) {
      expect(res.headers["content-type"]).toMatch(/text\/html/);
    } else {
      expect(res.body).toMatchObject({
        success: true,
        data: { service: "LWE CRM API", health: "/api/health", docs: "/api/docs" },
      });
    }
  });

  it("logs in, returns permissions and sets an httpOnly refresh cookie", async () => {
    const u = await makeUser("SALES_MANAGER");
    const res = await request(app).post("/api/auth/login").send({ email: u.email.toUpperCase(), password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.data.accessToken).toBeTruthy();
    expect(res.body.data.user.role.key).toBe("SALES_MANAGER");
    expect(res.body.data.user.permissions).toContain("leads.read.all");
    expect(String(res.headers["set-cookie"])).toMatch(/lwe_rt=.*HttpOnly/);
  });

  it("rejects wrong passwords and unknown users with the same message", async () => {
    const u = await makeUser("ADMIN");
    const a = await request(app).post("/api/auth/login").send({ email: u.email, password: "nope" });
    const b = await request(app).post("/api/auth/login").send({ email: "ghost@test.local", password: "nope" });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body.error.message).toBe(b.body.error.message);
  });

  it("validates input", async () => {
    const res = await request(app).post("/api/auth/login").send({ email: "not-an-email" });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("requires a token for protected routes", async () => {
    expect((await request(app).get("/api/leads")).status).toBe(401);
    expect((await request(app).get("/api/leads").set("Authorization", "Bearer garbage")).status).toBe(401);
  });

  it("accepts a just-rotated token again (two tabs, retried refresh)", async () => {
    const u = await makeUser("ADMIN");
    const { cookie } = await login(u.email);
    expect((await request(app).post("/api/auth/refresh").set("Cookie", cookie)).status).toBe(200);
    expect((await request(app).post("/api/auth/refresh").set("Cookie", cookie)).status).toBe(200);
  });

  it("revokes every session when a token rotated long ago is reused", async () => {
    const u = await makeUser("ADMIN");
    const { cookie } = await login(u.email);
    const r1 = await request(app).post("/api/auth/refresh").set("Cookie", cookie);
    expect(r1.status).toBe(200);
    const newCookie = r1.headers["set-cookie"] as unknown as string[];
    await prisma.refreshToken.updateMany({ where: { userId: u.id, revokedAt: { not: null } }, data: { revokedAt: new Date(Date.now() - 10 * 60_000) } });
    expect((await request(app).post("/api/auth/refresh").set("Cookie", cookie)).status).toBe(401);
    expect((await request(app).post("/api/auth/refresh").set("Cookie", newCookie)).status).toBe(401);
  });

  it("logout revokes the refresh token", async () => {
    const u = await makeUser("ADMIN");
    const { cookie } = await login(u.email);
    await request(app).post("/api/auth/logout").set("Cookie", cookie).expect(200);
    expect((await request(app).post("/api/auth/refresh").set("Cookie", cookie)).status).toBe(401);
  });

  it("health endpoint reports database status", async () => {
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body.db).toBe("ok");
  });
});
