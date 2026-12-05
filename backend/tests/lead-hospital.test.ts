import { describe, expect, it } from "vitest";
import { listLeadsSchema, updateLeadSchema } from "../src/validators/lead.validators.js";

describe("lead hospital assignment inputs", () => {
  it("accepts assigning or clearing a primary hospital", () => {
    expect(updateLeadSchema.parse({ hospitalId: "hospital-1" }).hospitalId).toBe("hospital-1");
    expect(updateLeadSchema.parse({ hospitalId: null }).hospitalId).toBeNull();
  });

  it("accepts a hospital filter for Manage Leads", () => {
    expect(listLeadsSchema.parse({ hospitalId: "hospital-1" }).hospitalId).toBe("hospital-1");
  });
});
