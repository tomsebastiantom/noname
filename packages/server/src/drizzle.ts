import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as agentSchema from "./domains/agent/schema";
import * as aiPipelineSchema from "./domains/ai-generation/schema";
import * as attestationSchema from "./domains/attestation/schema";
import * as audienceSchema from "./domains/audiences/schema";
import * as authSchema from "./domains/auth/schema";
import * as capabilitiesSchema from "./domains/capabilities/schema";
import * as collabSchema from "./domains/collab/schema";
import * as documentSchema from "./domains/documents/schema";
import * as evidenceSchema from "./domains/evidence/schema";
import * as externalConnectionsSchema from "./domains/external-connections/schema";
import * as flagsSchema from "./domains/flags/schema";
import * as formsSchema from "./domains/forms/schema";
import * as providerEventSchema from "./domains/integrations/provider-event-schema";
import * as llmSchema from "./domains/llm/schema";
import * as notificationsSchema from "./domains/notifications/schema";
import * as observabilitySchema from "./domains/observability/schema";
import * as platformAdminSchema from "./domains/platform-admin/schema";
import * as previewSchema from "./domains/preview/schema";
import * as releaseSchema from "./domains/release/schema";
import * as reportsSchema from "./domains/reports/schema";
import * as runTreeSchema from "./domains/run-tree/schema";
import * as runtimeSchema from "./domains/runtime/schema";
import * as schedulesSchema from "./domains/schedules/schema";
import * as seedRunsSchema from "./domains/seed/schema";
import * as tenantInstallsSchema from "./domains/tenant/schema";
import * as tenantProvisioningSchema from "./domains/tenant-registry/provisioning/schema";
import * as tenantRegistrySchema from "./domains/tenant-registry/schema";
import * as tenantSignupSchema from "./domains/tenant-registry/signup/schema";
import * as webhooksSchema from "./domains/webhooks/schema";
import * as workflowsSchema from "./domains/workflows/schema";
import { tracePostgresClient } from "./platform/tracing/sql";

export type Database = ReturnType<typeof createDatabase>;

export function createDatabase(connectionString: string, maxConnections = 10) {
  const client = tracePostgresClient(postgres(connectionString, { max: maxConnections }));
  return drizzle(client, {
    schema: {
      ...documentSchema,
      ...authSchema,
      ...evidenceSchema,
      ...externalConnectionsSchema,
      ...capabilitiesSchema,
      ...collabSchema,
      ...runtimeSchema,
      ...flagsSchema,
      ...formsSchema,
      ...agentSchema,
      ...llmSchema,
      ...aiPipelineSchema,
      ...audienceSchema,
      ...notificationsSchema,
      ...observabilitySchema,
      ...platformAdminSchema,
      ...previewSchema,
      ...providerEventSchema,
      ...webhooksSchema,
      ...releaseSchema,
      ...attestationSchema,
      ...tenantRegistrySchema,
      ...tenantInstallsSchema,
      ...seedRunsSchema,
      ...tenantProvisioningSchema,
      // G3: the signup claim table and its rate-limit counters. The runtime and the migration config must list the
      // same modules (`schema-lists.test.ts`) or `db:generate` and the app disagree about what exists.
      ...tenantSignupSchema,
      ...schedulesSchema,
      ...reportsSchema,
      ...runTreeSchema,
      ...workflowsSchema,
    },
  });
}
