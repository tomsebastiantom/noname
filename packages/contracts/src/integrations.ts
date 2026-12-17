import { z } from "zod";
import { commsProviderSchema } from "./comms";
import { cursorPageSchema, pageQueryFields } from "./pagination";

/**
 * What the integrations surface answers (CON-01).
 *
 * Each schema mirrors a server-side public DTO: a field added there and forgotten here is caught the first time a client reads it, instead of the client inventing the shape.
 */
export const llmIntegrationSchema = z.object({
  provider: z.enum(["openai", "anthropic"]),
  hasOrgKey: z.boolean(),
  allowPlatformFallback: z.boolean(),
});

export const commsIntegrationSchema = z.object({
  emailProvider: commsProviderSchema,
  hasOrgKey: z.boolean(),
  fromEmail: z.string().optional(),
  fromName: z.string().optional(),
  mailgunDomain: z.string().optional(),
});

export const oauthConnectionSchema = z.object({
  integrationId: z.string(),
  displayName: z.string().optional(),
  provider: z.string().optional(),
  logo: z.string().optional(),
  connected: z.boolean(),
  connectionId: z.string().optional(),
});

export const oauthConnectionsSchema = z.strictObject({
  ...cursorPageSchema(oauthConnectionSchema).shape,
  oauthConfigured: z.boolean(),
});

export const oauthConnectionsQuerySchema = z.strictObject(
  pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
);

export const oauthConnectSessionSchema = z.object({
  token: z.string(),
  connectLink: z.string(),
  expiresAt: z.string(),
});

export const integrationsRouteTable = {
  llm: { method: "GET", path: "/api/integrations/:orgId/llm" },
  updateLlm: { method: "PUT", path: "/api/integrations/:orgId/llm" },
  comms: { method: "GET", path: "/api/integrations/:orgId/comms" },
  updateComms: { method: "PUT", path: "/api/integrations/:orgId/comms" },
  oauthConnections: {
    method: "GET",
    path: "/api/integrations/:orgId/nango/connections",
    query: oauthConnectionsQuerySchema,
  },
  oauthSession: { method: "POST", path: "/api/integrations/:orgId/nango/session" },
} as const;

/** Build a path from the table, encoding the org. */
export function integrationsPath(route: { path: string }, orgId: string): string {
  return route.path.replace(":orgId", encodeURIComponent(orgId));
}
