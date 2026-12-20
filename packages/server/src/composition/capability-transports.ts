import { Hono } from "hono";
import { type CapabilityRegistry, registerCapabilityRoutes } from "../domains/capabilities";
import type { ExternalConnectionService } from "../domains/external-connections/service";
import { createMcpRoutes, MCP_ENDPOINT_PATH } from "../domains/mcp";
import type { TenantSettingsService } from "../kernel/documents/ports";
import type { TenantRuntimeLimiter } from "../kernel/runtime/redis-limiter";
import type { AgentCapabilityWiring } from "./agent-capabilities";

/**
 * The capability transports as one composition unit (AR-B3 extraction).
 *
 * Bootstrap used to spell out the HTTP route, the MCP mount and their shared idempotency/audit wiring. Extracting
 * them here keeps the composition root's length ratchet intact while giving both transports one owner for the
 * shared store/sink and the external-connection resolver.
 */
export function mountCapabilityTransports(
  app: Hono,
  input: {
    registry: CapabilityRegistry;
    wiring: AgentCapabilityWiring;
    tenantSettings: Pick<TenantSettingsService, "get">;
    isExtensionInstalled: (orgId: string, extension: string) => Promise<boolean>;
    externalConnections: ExternalConnectionService;
    runtime?: Pick<TenantRuntimeLimiter, "acquire">;
  },
): void {
  const capabilityRoutes = new Hono();
  registerCapabilityRoutes(
    capabilityRoutes,
    input.registry,
    input.tenantSettings,
    input.wiring.idempotency,
    { isExtensionInstalled: input.isExtensionInstalled, audit: input.wiring.audit },
  );
  app.route("/api/capabilities", capabilityRoutes);
  // The path constant is the one source: the mount and the edge pattern derive from it.
  app.route(
    MCP_ENDPOINT_PATH,
    createMcpRoutes({
      registry: input.registry,
      idempotency: input.wiring.idempotency,
      isExtensionInstalled: input.isExtensionInstalled,
      audit: input.wiring.audit,
      externalConnections: input.externalConnections,
      runAuthority: input.wiring.agent.runAuthority,
      ...(input.runtime ? { runtime: input.runtime } : {}),
    }),
  );
}
