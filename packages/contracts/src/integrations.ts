import { z } from "zod";
import { commsProviderSchema } from "./comms";
import { cursorPageSchema, pageQueryFields } from "./pagination";

/**
 * What the integrations surface answers (CON-01).
 *
 * Each schema mirrors a server-side public DTO: a field added there and forgotten here is caught the first time a client reads it, instead of the client inventing the shape.
 * LLM provider/credential/model/policy settings live in the `llm` contracts (`llm.ts`), not here.
 */
export const commsIntegrationSchema = z.object({
  emailProvider: commsProviderSchema,
  hasOrgKey: z.boolean(),
  fromEmail: z.string().optional(),
  fromName: z.string().optional(),
  mailgunDomain: z.string().optional(),
  /** When a test email was last accepted by the saved provider, and that successful result. */
  lastVerifiedAt: z.string().optional(),
  lastVerifiedResult: z.enum(["sent", "queued"]).optional(),
});

/** A test send always names an explicit recipient; it never borrows a contact or audience record. */
export const commsTestEmailInputSchema = z.object({
  recipient: z.string().trim().email(),
});

/** The truthful outcome of one test send. `failed` may carry a safe provider message, never a key. */
export const commsTestEmailResultSchema = z.object({
  status: z.enum(["sent", "queued", "failed"]),
  provider: commsProviderSchema.optional(),
  messageId: z.string().optional(),
  error: z.string().optional(),
  lastVerifiedAt: z.string().optional(),
  lastVerifiedResult: z.enum(["sent", "queued"]).optional(),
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
  comms: { method: "GET", path: "/api/integrations/:orgId/comms" },
  updateComms: { method: "PUT", path: "/api/integrations/:orgId/comms" },
  testCommsEmail: {
    method: "POST",
    path: "/api/integrations/:orgId/comms/test-email",
    response: commsTestEmailResultSchema,
  },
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
