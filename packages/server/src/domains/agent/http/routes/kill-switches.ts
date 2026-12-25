import { PERMISSIONS } from "@noname/auth";
import {
  agentKillSwitchDtoSchema,
  agentKillSwitchListQuerySchema,
  agentKillSwitchScopeSchema,
  agentRouteTable,
  unresolvedAgentActor,
} from "@noname/contracts";
import type { Hono } from "hono";
import { z } from "zod";
import type { UserIdentityResolver } from "../../../../kernel/auth/user-identity";
import { NotFoundError, ValidationError } from "../../../../kernel/errors/domain-error";
import {
  type CursorCodec,
  type CursorPosition,
  parsePageQuery,
  parsePageRequest,
} from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { parseBody } from "../../../../platform/parse-body";
import { requireHumanPermission } from "../../../auth/http/middleware";
import { resolveAgentActor, resolveAgentActors } from "../../actor-identity";
import type { AgentRegistryStorage } from "../../adapters/registry-postgres";
import type { AgentKillSwitchService } from "../../kill-switch/service";
import {
  AGENT_KILL_SWITCHES_CURSOR_KIND,
  type AgentKillSwitchPageQuery,
  agentCursorCodec,
  agentKillSwitchesFingerprint,
  assertAgentKillSwitchCursorPosition,
} from "../../pagination";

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
  deps: {
    service: AgentKillSwitchService;
    registryStorage: AgentRegistryStorage;
    /** Shared opaque cursor codec; absent resolves the env-configured codec lazily. */
    cursorCodec?: CursorCodec;
    /** Resolves human audit actors to display fields on every switch payload. */
    identity: UserIdentityResolver;
  },
): void {
  routes.get("/kill-switches", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.AGENT_MANAGE);
    if (auth instanceof Response) return auth;
    const parsed = agentKillSwitchListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 100 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "agent kill switches query",
        issue?.message ?? "Invalid agent kill switches query",
      );
    }
    let pageRequest: AgentKillSwitchPageQuery = { limit: parsed.data.limit, position: null };
    if (parsed.data.cursor !== undefined) {
      const request = parsePageRequest<CursorPosition>(c, {
        codec: deps.cursorCodec ?? agentCursorCodec(),
        kind: AGENT_KILL_SWITCHES_CURSOR_KIND,
        fingerprint: agentKillSwitchesFingerprint(),
        defaultLimit: 50,
        maxLimit: 100,
      });
      pageRequest = {
        limit: request.limit,
        position:
          request.position === null ? null : assertAgentKillSwitchCursorPosition(request.position),
      };
    }
    const page = await deps.service.list(getOrgId(c), pageRequest);
    const actors = await resolveAgentActors(
      deps.identity,
      getOrgId(c),
      page.items.map((row) => row.updatedBy).filter((id): id is string => id !== null),
      { userId: auth.userId, permissions: auth.permissions },
    );
    return ok(
      c,
      parseWire(
        agentRouteTable.killSwitches.response,
        {
          ...page,
          items: page.items.map((row) => ({
            ...row,
            updatedBy: row.updatedBy
              ? (actors.get(row.updatedBy) ?? unresolvedAgentActor(row.updatedBy))
              : null,
          })),
        },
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
    return ok(
      c,
      parseWire(
        agentKillSwitchDtoSchema,
        {
          ...saved,
          updatedBy: saved.updatedBy
            ? await resolveAgentActor(deps.identity, orgId, saved.updatedBy, {
                userId: auth.userId,
                permissions: auth.permissions,
              })
            : null,
        },
        "agent kill switch",
      ),
    );
  });
}
