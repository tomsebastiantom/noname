import { PERMISSIONS } from "@noname/auth";
import {
  agentKillSwitchDtoSchema,
  agentKillSwitchScopeSchema,
  agentRouteTable,
} from "@noname/contracts";
import type { Hono } from "hono";
import { z } from "zod";
import { NotFoundError } from "../../../../kernel/errors/domain-error";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { parseBody } from "../../../../platform/parse-body";
import { requireHumanPermission } from "../../../auth/http/middleware";
import type { AgentRegistryStorage } from "../../adapters/registry-postgres";
import type { AgentKillSwitchService } from "../../kill-switch/service";

const setKillSwitchSchema = z.object({
  scope: agentKillSwitchScopeSchema,
  agentId: z.string().uuid().optional(),
  enabled: z.boolean(),
  reason: z.string().trim().max(500).optional(),
});

/**
 * Operator surface for the per-tenant and per-agent stops (F2).
 *
 * `AGENT_MANAGE` rather than a content key: stopping agents is an operational act on the agent inventory, and the
 * same permission gates registering them. The listing is the agent state the brief asks to be visible — with the
 * registry's per-agent `paused` flag it is the same fact in both places.
 */
export function registerAgentKillSwitchRoutes(
  routes: Hono,
  deps: { service: AgentKillSwitchService; registryStorage: AgentRegistryStorage },
): void {
  routes.get("/kill-switches", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.AGENT_MANAGE);
    if (auth instanceof Response) return auth;
    return ok(
      c,
      parseWire(
        agentRouteTable.killSwitches.response,
        { switches: await deps.service.list(getOrgId(c)) },
        "agent kill switches",
      ),
    );
  });

  routes.put("/kill-switches", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.AGENT_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const body = parseBody(setKillSwitchSchema.safeParse(await c.req.json()), "kill switch");
    if (body.scope === "agent") {
      if (!body.agentId) {
        return c.json({ error: "agentId is required for a per-agent switch" }, 400);
      }
      const agent = await deps.registryStorage.findById(orgId, body.agentId);
      if (!agent) throw new NotFoundError("Agent", body.agentId);
    }
    const saved = await deps.service.set(orgId, {
      scope: body.scope,
      agentId: body.agentId ?? null,
      enabled: body.enabled,
      reason: body.reason ?? null,
      actorId: auth.userId,
    });
    return ok(c, parseWire(agentKillSwitchDtoSchema, saved, "agent kill switch"));
  });
}
