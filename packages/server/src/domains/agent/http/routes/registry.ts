import { hasPermission, isPermissionKey, PERMISSIONS, type PermissionKey } from "@noname/auth";
import { agentOkDtoSchema, agentRegistryListQuerySchema, agentRouteTable } from "@noname/contracts";
import type { Hono } from "hono";
import { z } from "zod";
import type { UserIdentityResolver } from "../../../../kernel/auth/user-identity";
import { createUserIdentityResolver } from "../../../../kernel/auth/user-identity";
import { createZitadelUserDirectory } from "../../../../kernel/auth/zitadel/user-directory";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import {
  type CursorCodec,
  type CursorPosition,
  parsePageQuery,
  parsePageRequest,
} from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created, ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { parseBody } from "../../../../platform/parse-body";
import { noteSwallowed } from "../../../../platform/swallowed";
import { requireHumanPermission } from "../../../auth/http/middleware";
import {
  AGENT_REGISTRY_CURSOR_KIND,
  type AgentRegistryPageQuery,
  agentCursorCodec,
  agentRegistryFingerprint,
  assertAgentRegistryCursorPosition,
} from "../../pagination";
import type { AgentRegistryService } from "../../registry-service";

const registerAgentSchema = z.object({
  slug: z.string().min(1),
  label: z.string().min(1).optional(),
  allowedTools: z.array(z.string()).optional(),
  /** The catalogue type this agent is built from; validated against the same table the executor enforces. */
  agentType: z.string().min(1).optional(),
});

const mintTokenSchema = z.object({
  permissions: z.array(z.string()).optional(),
});

export function registerAgentRegistryRoutes(
  routes: Hono,
  registry: AgentRegistryService,
  killSwitches?: {
    pausedAgentIds(orgId: string, agentIds: readonly string[]): Promise<Set<string>>;
  },
  options: {
    cursorCodec?: CursorCodec;
    identity?: UserIdentityResolver;
  } = {},
): void {
  const identity = options.identity ?? createUserIdentityResolver(createZitadelUserDirectory());
  routes.get("/registry", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const parsed = agentRegistryListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 100 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "agent registry query",
        issue?.message ?? "Invalid agent registry query",
      );
    }
    // The owner scope is a store predicate before the page boundary (used by non-admin writers to
    // know whether they own any agent without reading the whole registry). It is part of the cursor
    // binding, so a cursor from the unscoped list cannot be replayed under `mine=true`.
    const filter = parsed.data.mine ? { ownerUserId: auth.userId } : {};
    let pageRequest: AgentRegistryPageQuery = { limit: parsed.data.limit, position: null };
    if (parsed.data.cursor !== undefined) {
      const request = parsePageRequest<CursorPosition>(c, {
        codec: options.cursorCodec ?? agentCursorCodec(),
        kind: AGENT_REGISTRY_CURSOR_KIND,
        fingerprint: agentRegistryFingerprint(filter),
        defaultLimit: 50,
        maxLimit: 100,
      });
      pageRequest = {
        limit: request.limit,
        position:
          request.position === null ? null : assertAgentRegistryCursorPosition(request.position),
      };
    }
    const page = await registry.list(orgId, pageRequest, filter);
    // F2 visibility: an agent's own row says it is stopped, not only the switch table. The lookup is
    // bounded by this page's agent ids (the tenant row + matching per-agent rows), never the whole table.
    const pausedIds = killSwitches
      ? await killSwitches.pausedAgentIds(
          orgId,
          page.items.map((agent) => agent.id),
        )
      : null;
    const ownerIds = [...new Set(page.items.map((agent) => agent.ownerUserId))];
    let owners: Awaited<ReturnType<UserIdentityResolver["resolveMany"]>> = {};
    if (ownerIds.length > 0) {
      try {
        owners = await identity.resolveMany(orgId, ownerIds);
      } catch (cause) {
        noteSwallowed("agent.registry-owner-identity", cause);
      }
    }
    const maySeeRoster =
      hasPermission(auth.permissions, PERMISSIONS.SCOPE_MANAGE) ||
      hasPermission(auth.permissions, PERMISSIONS.AUTH_MANAGE);
    return ok(
      c,
      parseWire(
        agentRouteTable.registry.response,
        {
          items: page.items.map((agent) => {
            const owner = owners[agent.ownerUserId];
            return {
              ...agent,
              ...(pausedIds ? { paused: pausedIds.has(agent.id) } : {}),
              owner: owner
                ? {
                    displayName: owner.displayName,
                    email: maySeeRoster ? owner.email : null,
                  }
                : null,
            };
          }),
          nextCursor: page.nextCursor,
        },
        "agent registry",
      ),
    );
  });

  routes.post("/registry", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const body = parseBody(registerAgentSchema.safeParse(await c.req.json()), "agent payload");
    const agent = await registry.register(getOrgId(c), body, {
      userId: auth.userId,
      permissions: auth.permissions,
    });
    return created(c, parseWire(agentRouteTable.register.response, agent, "registered agent"));
  });

  routes.delete("/registry/:id", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    await registry.delete(getOrgId(c), c.req.param("id"), {
      userId: auth.userId,
      permissions: auth.permissions,
    });
    return ok(
      c,
      parseWire(
        agentRouteTable.grantCollectionEditor.response,
        { ok: true },
        "collection editor grant",
      ),
    );
  });

  routes.post("/registry/:id/token", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const raw = mintTokenSchema.safeParse(await c.req.json().catch(() => ({})));
    const body = parseBody(raw, "token payload");
    const requested = body.permissions?.filter((entry): entry is PermissionKey =>
      isPermissionKey(entry),
    );
    const minted = await registry.mintToken(
      getOrgId(c),
      c.req.param("id"),
      {
        userId: auth.userId,
        userToken: auth.userToken,
        permissions: auth.permissions,
      },
      requested,
    );
    return ok(c, parseWire(agentRouteTable.mintToken.response, minted, "agent token"));
  });

  routes.put("/registry/:id/collections/:collection/editors", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    await registry.grantCollectionEditor(
      getOrgId(c),
      c.req.param("id"),
      c.req.param("collection"),
      {
        userId: auth.userId,
        userToken: auth.userToken,
        permissions: auth.permissions,
      },
    );
    return ok(
      c,
      parseWire(
        agentRouteTable.grantDocumentEditor.response,
        { ok: true },
        "document editor grant",
      ),
    );
  });

  routes.put("/registry/:id/documents/:documentId/editors", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    await registry.grantDocumentEditor(getOrgId(c), c.req.param("id"), c.req.param("documentId"), {
      userId: auth.userId,
      userToken: auth.userToken,
      permissions: auth.permissions,
    });
    return ok(c, parseWire(agentOkDtoSchema, { ok: true }, "agent acknowledgement"));
  });
}
