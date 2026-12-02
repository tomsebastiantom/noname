import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: [
    "./src/kernel/outbox/schema.ts",
    "./src/domains/documents/schema.ts",
    "./src/domains/evidence/schema.ts",
    "./src/domains/collab/schema.ts",
    "./src/domains/machines/schema.ts",
    "./src/domains/release/schema.ts",
    "./src/domains/attestation/schema.ts",
    "./src/domains/tenant-registry/provisioning/schema.ts",
    "./src/domains/schedules/schema.ts",
    "./src/domains/tenant-registry/schema.ts",
    "./src/domains/flags/schema.ts",
    "./src/domains/agent/schema.ts",
    "./src/domains/ai-generation/schema.ts",
    "./src/domains/audiences/schema.ts",
    "./src/domains/notifications/schema.ts",
    "./src/domains/capabilities/schema.ts",
    "./src/domains/integrations/provider-event-schema.ts",
    "./src/domains/webhooks/schema.ts",
    "./src/domains/forms/schema.ts",
    "./src/domains/reports/schema.ts",
    "./src/domains/workflows/schema.ts",
    "./src/domains/tenant/schema.ts",
    "./src/domains/seed/schema.ts",
  ],
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "postgres://noname:noname_dev@localhost:5432/app",
  },
});
