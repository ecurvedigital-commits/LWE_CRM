import { describe, expect, it } from "vitest";
import { auditLogDeleteSchema } from "../src/controllers/admin.controller.js";
import { ROLES } from "../src/config/permissions.js";

describe("audit log deletion", () => {
  it("accepts a non-empty unique selection within the batch limit", () => {
    expect(auditLogDeleteSchema.safeParse({ ids: ["entry-1", "entry-2"] }).success).toBe(true);
    expect(auditLogDeleteSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(auditLogDeleteSchema.safeParse({ ids: ["entry-1", "entry-1"] }).success).toBe(false);
    expect(auditLogDeleteSchema.safeParse({ ids: Array.from({ length: 101 }, (_, index) => `entry-${index}`) }).success).toBe(false);
  });

  it("grants deletion only to the administrator roles by default", () => {
    expect(ROLES.SUPER_ADMIN.permissions).toContain("audit.delete");
    expect(ROLES.ADMIN.permissions).toContain("audit.delete");
    expect(ROLES.SALES_DIRECTOR.permissions).not.toContain("audit.delete");
  });
});
