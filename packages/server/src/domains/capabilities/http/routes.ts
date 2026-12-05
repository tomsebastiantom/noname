import { randomUUID } from "node:crypto";
import type { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import type { TenantSettingsService } from "../../../kernel/documents/ports";
import { error, ok } from "../../../kernel/http/respond";
import { logLine } from "../../../platform/logger";
import { parseBody } from "../../../platform/parse-body";
import type { CapabilityCallAudit } from "../audit";
import type { CapabilityIdempotencyStore } from "../idempotency";
import { invokeCapability, type OrgMembership } from "../invoke";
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
  /** Overrides the org-membership check; tests inject a stub so no IdP is needed. */
  membership?: OrgMembership;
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
  // A production deployment that forgot the sink should be visible at boot, not silently unaudited.
  if (!options.audit && process.env.NODE_ENV === "production") {
    logLine("warn", "capabilities.audit.missing", {
      detail:
        "no capability audit sink is wired; capability calls are not recorded in the evidence chain",
      surface: "http",
    });
  }
  routes.post("/:capability", async (c) => {
    const capabilityName = c.req.param("capability").trim().toLowerCase();
    const body = parseBody(
      capabilityRequestSchema.safeParse(await c.req.json()),
      "capability request",
    );
    const requestId = c.req.header("x-request-id")?.trim() || randomUUID();
    // A command must carry the header: passing the request id as a fallback made `invoke`'s
    // "required" branch unreachable and let a client without a key double-execute a command.
    const providedKey = c.req.header("Idempotency-Key")?.trim();

    const result = await invokeCapability(
      c,
      registry,
      {
        name: capabilityName,
        input: body.input,
        requestId,
        ...(providedKey ? { idempotencyKey: providedKey } : {}),
        surface: "http",
      },
      {
        tenantSettings,
        idempotency,
        isExtensionInstalled: options.isExtensionInstalled,
        audit: options.audit,
        membership: options.membership,
      },
    );
    if (!result.ok) {
      const { status, message, code } = result.denial;
      return error(c, message, status as ContentfulStatusCode, code);
    }
    return ok(c, result.result);
  });
}
