import { describe, expect, it } from "vitest";
import request from "supertest";
import { app } from "./helpers.js";

describe("combined frontend hosting", () => {
  it("serves the SPA for the root and client-side routes", async () => {
    const root = await request(app).get("/");
    const dashboard = await request(app).get("/dashboard");

    expect(root.status).toBe(200);
    expect(root.text).toContain('<div id="root"></div>');
    expect(dashboard.status).toBe(200);
    expect(dashboard.text).toContain('<div id="root"></div>');
  });

  it("keeps API responses out of the SPA fallback", async () => {
    const response = await request(app).get("/api/not-a-route");

    expect(response.status).toBe(401);
    expect(response.headers["content-type"]).toMatch(/application\/json/);
    expect(response.text).not.toContain('<div id="root"></div>');
  });
});
