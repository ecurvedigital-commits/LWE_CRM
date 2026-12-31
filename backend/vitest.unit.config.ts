import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    setupFiles: ["./tests/env.ts"],
    include: ["tests/integrations.test.ts", "tests/lead-hospital.test.ts", "tests/audit-logs.test.ts", "tests/meta-history.test.ts", "tests/meta-sync.test.ts", "tests/email-filter.test.ts", "tests/automation-unit.test.ts", "tests/n8n-lead-filter.test.ts", "tests/email-content.test.ts", "tests/branded-email.test.ts", "tests/message-topic.test.ts"],
    fileParallelism: false,
  },
});
