import { randomUUID } from "node:crypto";
import type { Hono } from "hono";
import { z } from "zod";
import type { TenantSettingsService } from "../../../kernel/documents/ports";
import { error, ok } from "../../../kernel/http/respond";
import { parseBody } from "../../../platform/parse-body";
import { noteSwallowed } from "../../../platform/swallowed";
import type { CapabilityCallAudit } from "../audit";
import type { CapabilityIdempotencyStore } from "../idempotency";
import { invokeCapability } from "../invoke";
import type { CapabilityRegistry } from "../registry";

const capabilityRequestSchema = z.object({ input: z.unknown().optional() });

export interface CapabilityRouteOptions {
  isExtensionInstalled?: (orgId: string, extension: string) => Promise<boolean>;
  /**
   * Where a capability call's outcome is recorded (F3). The same sink is passed to the MCP
   * endpoint, so both transports write the same audit event; absent, the call is simply not
   * audited at this layer (the domains' own audit writes are unchanged).
   */
  audit?: CapabilityCallAudit;
}

/**
 * `POST /api/capabilities/:capability` — the HTTP transport over `invokeCapability`.
 *
 * The policy sequence lives in `../invoke` now because the MCP endpoint is a second transport over
 * the same capabilities. What stays here is the HTTP envelope: `{ input }` body, the
 * `Idempotency-Key` header, and the `{ data }` success shape.
 */
export function registerCapabilityRoutes(
  routes: Hono,
  registry: CapabilityRegistry,
  tenantSettings?: Pick<TenantSettingsService, "get">,
  idempotency?: CapabilityIdempotencyStore,
  options: CapabilityRouteOptions = {},
): void {
  routes.post("/:capability", async (c) => {
    const capabilityName = c.req.param("capability").trim().toLowerCase();
    // Resolve before parsing: an unknown capability is a 404 even when its body is malformed.
    let known = false;
    try {
      known = registry.definition(capabilityName) !== undefined;
    } catch (cause) {
      noteSwallowed("capabilities.routes#3", cause);
      return error(c, "Invalid capability", 400);
    }
    if (!known) return error(c, "Capability not found", 404);

    const body = parseBody(
      capabilityRequestSchema.safeParse(await c.req.json()),
      "capability request",
    );
    const requestId = c.req.header("x-request-id")?.trim() || randomUUID();
    const providedKey = c.req.header("Idempotency-Key")?.trim();

    const result = await invokeCapability(
      c,
      registry,
      {
        name: capabilityName,
        input: body.input,
        requestId,
        // Queries do not replay from the command store; the request id keeps tracing uniform.
        idempotencyKey: providedKey || requestId,
        surface: "http",
      },
      {
        tenantSettings,
        idempotency,
        isExtensionInstalled: options.isExtensionInstalled,
        audit: options.audit,
      },
    );
    if (!result.ok) return result.denial;
    return ok(c, result.result);
  });
}
