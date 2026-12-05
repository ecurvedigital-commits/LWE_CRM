import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    setupFiles: ["./tests/env.ts"],
    include: ["tests/integrations.test.ts", "tests/lead-hospital.test.ts", "tests/audit-logs.test.ts"],
    fileParallelism: false,
  },
});
