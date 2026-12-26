import {
  hasPermission,
  intersectAgentPermissions,
  PERMISSIONS,
  type PermissionKey,
} from "@noname/auth";
import { agentCatalogueEntry, agentLocalSlug, type CursorPage } from "@noname/contracts";
import type { AuthorizationPort } from "../../kernel/auth/ports";
import { scopedId } from "../../kernel/auth/scoped-id";
import {
  exchangeDelegatedToken,
  serviceAccountToken,
  ZitadelTokenError,
} from "../../kernel/auth/zitadel-token";
import {
  DomainError,
  NotFoundError,
  ServiceUnavailableError,
  UnauthorizedError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import { type CursorCodec, pageFromRows } from "../../kernel/http/pagination";
import { recordAgentTokenRateLimited } from "../../kernel/runtime/metrics";
import { zitadelIssuer } from "../../kernel/runtime/zitadel-issuer";
import { noteSwallowed } from "../../platform/swallowed";
import type { AgentRegistryStorage, RegisteredAgentRow } from "./adapters/registry-postgres";
import { orgScopedAgentSlug } from "./agent-slug";
import {
  AGENT_REGISTRY_CURSOR_KIND,
  type AgentRegistryPageQuery,
  agentCursorCodec,
  agentRegistryFingerprint,
  assertAgentRegistryCursorPosition,
} from "./pagination";
import type { AgentProvisionerPort } from "./ports";
import { createFixedWindowLimiter } from "./rate-limit";
import { ORCHESTRATE_TOOL_IDS } from "./tool-definitions/active-tools";

const mintLimiter = createFixedWindowLimiter();

/**
 * Fixed-window, per-agent limiter for minting delegated tokens.
 *
 * The window itself is `rate-limit.ts`. Per-agent run/rate limits now live in the `llm` policy and
 * the shared Redis limiter; this fixed window only protects delegated-token minting.
 */
function assertAgentTokenRateLimit(orgId: string, agentId: string): void {
  const limit = Number(process.env.AGENT_TOKEN_RATE_LIMIT_PER_MINUTE ?? 30);
  const verdict = mintLimiter.take(`${orgId}:${agentId}`, limit);
  if (!verdict.ok) {
    recordAgentTokenRateLimited();
    throw new DomainError("Agent token rate limit exceeded", "RATE_LIMITED", 429, {
      retryAfterMs: verdict.retryAfterMs,
    });
  }
}

function readJti(token: string): string | null {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"),
    ) as { jti?: unknown };
    return typeof payload.jti === "string" && payload.jti.trim() ? payload.jti : null;
  } catch (cause) {
    noteSwallowed("agent.registry-service", cause);
    return null;
  }
}

function mapExchangeError(error: unknown): never {
  if (error instanceof ZitadelTokenError) {
    if (error.status === 400 || error.status === 401) {
      throw new UnauthorizedError("Agent token exchange rejected", {
        zitadelError: error.errorCode,
      });
    }
    if (error.status === 403) {
      throw new DomainError("Agent delegation denied", "FORBIDDEN", 403);
    }
    throw new ServiceUnavailableError("Identity provider unavailable", {
      status: error.status,
    });
  }
  throw error;
}

export function createAgentRegistryService(deps: {
  storage: AgentRegistryStorage;
  authorization: AuthorizationPort;
  resolveCreatorPermissions: (
    orgId: string,
    userId: string,
    userToken: string,
  ) => Promise<PermissionKey[]>;
  /** ZITADEL machine-user provisioning; built by `bootstrap.ts`, required so a mis-wire fails to compile. */
  provisioner: AgentProvisionerPort;
  /** Shared opaque cursor codec; absent resolves the env-configured codec lazily (only when a cursor is built). */
  cursorCodec?: CursorCodec;
}) {
  async function assertCreatorScope(
    orgId: string,
    creatorUserId: string,
    creatorPermissions: PermissionKey[],
    namespace: "Collection" | "Document",
    objectId: string,
  ): Promise<void> {
    if (hasPermission(creatorPermissions, PERMISSIONS.AUTH_MANAGE)) return;
    const allowed = await deps.authorization.check({
      subject: { type: "User", id: creatorUserId },
      permission: "edit",
      namespace,
      objectId: scopedId(orgId, objectId),
    });
    if (!allowed) {
      throw new ValidationError(
        namespace.toLowerCase(),
        "Creator lacks edit access for delegation",
      );
    }
  }

  async function requireOwnedAgent(
    orgId: string,
    agentId: string,
    actingUserId: string,
    actingPermissions: PermissionKey[],
  ): Promise<RegisteredAgentRow> {
    const agent = await deps.storage.findById(orgId, agentId);
    if (!agent) throw new NotFoundError("Agent", agentId);
    const isOwner = agent.ownerUserId === actingUserId;
    const isAdmin = hasPermission(actingPermissions, PERMISSIONS.AUTH_MANAGE);
    if (!isOwner && !isAdmin) {
      throw new ValidationError(
        "agentId",
        "Only the agent owner or store admin may perform this action",
      );
    }
    return agent;
  }

  return {
    async list(
      orgId: string,
      pageRequest: AgentRegistryPageQuery,
      filter: { ownerUserId?: string } = {},
    ): Promise<CursorPage<RegisteredAgentRow>> {
      const position =
        pageRequest.position === null
          ? null
          : assertAgentRegistryCursorPosition(pageRequest.position);
      const rows = await deps.storage.list(orgId, { limit: pageRequest.limit, position }, filter);
      if (rows.length <= pageRequest.limit) return { items: rows, nextCursor: null };
      return pageFromRows(rows, pageRequest.limit, (row) => [row.slug, row.id] as const, {
        codec: deps.cursorCodec ?? agentCursorCodec(),
        kind: AGENT_REGISTRY_CURSOR_KIND,
        fingerprint: agentRegistryFingerprint(filter),
      });
    },

    async register(
      orgId: string,
      input: { slug: string; label?: string; allowedTools?: string[]; agentType?: string },
      creator: { userId: string; permissions: PermissionKey[] },
    ): Promise<RegisteredAgentRow> {
      const canRegister =
        hasPermission(creator.permissions, PERMISSIONS.AGENT_MANAGE) ||
        hasPermission(creator.permissions, PERMISSIONS.CONTENT_DRAFT_WRITE) ||
        hasPermission(creator.permissions, PERMISSIONS.LAYOUT_DRAFT_WRITE);
      if (!canRegister) {
        throw new ValidationError("userId", "Insufficient permissions to register an agent");
      }
      if (input.agentType !== undefined) {
        // The type is the tool ceiling the worker enforces; an unknown one would silently mean "unconstrained".
        if (!agentCatalogueEntry(input.agentType)) {
          throw new ValidationError("agentType", `unknown agent type: ${input.agentType}`);
        }
      }
      const catalogue = input.agentType ? agentCatalogueEntry(input.agentType) : null;
      const requestedTools = input.allowedTools;
      if (catalogue && requestedTools && requestedTools.length > 0) {
        // Round-2 review P1-2: a registration outside the catalogue used to be stored and then intersect to an
        // empty list (which the executor read as "all tools"). Reject it instead of storing a contradictory agent.
        const outside = requestedTools.filter((tool) => !catalogue.tools.includes(tool));
        if (outside.length > 0) {
          throw new ValidationError(
            "allowedTools",
            `${outside.join(", ")} ${outside.length === 1 ? "is" : "are"} outside the ${catalogue.type} catalogue`,
          );
        }
      }
      // A typed agent with no explicit list gets its catalogue's tools — never the global orchestrate default.
      const allowedTools =
        catalogue && (!requestedTools || requestedTools.length === 0)
          ? [...catalogue.tools]
          : requestedTools && requestedTools.length > 0
            ? requestedTools
            : [...ORCHESTRATE_TOOL_IDS];

      // The slug is the Agent namespace's object id, so it must carry this org. Checked **before** the insert: the
      // Keto adapter refuses an unscoped id after the row already exists, which is an owner-less agent nobody can
      // delete (DEF-WE-1).
      const slug = orgScopedAgentSlug(orgId, input.slug);

      const agent = await deps.storage.create({
        orgId,
        slug,
        // The label is a human name; the canonical slug is an authorization id and would expose the org prefix.
        label: input.label ?? agentLocalSlug(slug),
        ownerUserId: creator.userId,
        allowedTools,
        agentType: input.agentType ?? null,
      });

      try {
        await deps.authorization.grant({
          namespace: "Agent",
          objectId: agent.slug,
          relation: "owners",
          subject: { type: "User", id: creator.userId },
        });
      } catch (error) {
        // Registration is one unit: an agent row whose owner tuple was not written is an agent no one owns — it would
        // list and run while no owner can delete it. Undo the row (input errors are already refused above, so this is
        // the Keto-unavailable path) and report the failure the caller actually hit.
        await deps.storage
          .delete(orgId, agent.id)
          .catch((cause) => noteSwallowed("agent.registry#register-rollback", cause));
        throw error;
      }

      return agent;
    },

    async delete(
      orgId: string,
      agentId: string,
      acting: { userId: string; permissions: PermissionKey[] },
    ): Promise<void> {
      const agent = await requireOwnedAgent(orgId, agentId, acting.userId, acting.permissions);
      const tuples = await deps.authorization.listRelationTuples({
        namespace: "Agent",
        objectId: agent.slug,
      });
      for (const tuple of tuples) {
        await deps.authorization.revoke(tuple);
      }
      const collectionBindings = await deps.authorization.listRelationTuples({
        namespace: "Collection",
        subjectSet: { namespace: "Agent", object: agent.slug, relation: "" },
      });
      for (const tuple of collectionBindings) {
        await deps.authorization.revoke(tuple);
      }
      const documentBindings = await deps.authorization.listRelationTuples({
        namespace: "Document",
        subjectSet: { namespace: "Agent", object: agent.slug, relation: "" },
      });
      for (const tuple of documentBindings) {
        await deps.authorization.revoke(tuple);
      }
      await deps.provisioner.deprovisionAgentActor(agent);
      await deps.storage.deleteTokenGrants(orgId, agentId);
      await deps.storage.delete(orgId, agentId);
    },

    async mintToken(
      orgId: string,
      agentId: string,
      acting: { userId: string; userToken: string; permissions: PermissionKey[] },
      requestedPermissions?: PermissionKey[],
    ): Promise<{ token: string; expiresAt: number; permissions: PermissionKey[] }> {
      const agent = await requireOwnedAgent(orgId, agentId, acting.userId, acting.permissions);
      assertAgentTokenRateLimit(orgId, agentId);
      const creatorPermissions = await deps.resolveCreatorPermissions(
        orgId,
        acting.userId,
        acting.userToken,
      );
      const permissions = intersectAgentPermissions(creatorPermissions, requestedPermissions);
      if (permissions.length === 0) {
        throw new ValidationError("permissions", "Agent token would have no delegated permissions");
      }
      const issuer = zitadelIssuer();
      const projectId = process.env.ZITADEL_PROJECT_ID?.trim() ?? "";
      const clientId = process.env.ZITADEL_AGENT_CLIENT_ID?.trim() ?? "";
      const clientSecret = process.env.ZITADEL_AGENT_CLIENT_SECRET?.trim() ?? "";
      if (!projectId || !clientId || !clientSecret) {
        throw new ServiceUnavailableError(
          "ZITADEL agent exchange is not configured (project/client credentials)",
        );
      }

      const { key: actorKey, zitadelUserId } = await deps.provisioner.ensureAgentActor(agent);
      // Persistence stays here: the port returns the id, it does not write the registry.
      await deps.storage
        .setZitadelAgentUserId(orgId, agent.id, zitadelUserId)
        .catch((cause) => noteSwallowed("agent.registry", cause));
      // Both are assigned inside the try. `mapExchangeError` is `never`, so a failed exchange cannot fall
      // through to the code below with an unassigned value.
      let actor: Awaited<ReturnType<typeof serviceAccountToken>>;
      let exchanged: Awaited<ReturnType<typeof exchangeDelegatedToken>>;
      try {
        actor = await serviceAccountToken({
          issuer,
          key: actorKey,
          scopes: `openid urn:zitadel:iam:org:project:id:${projectId}:aud`,
        });
        exchanged = await exchangeDelegatedToken({
          issuer,
          clientId,
          clientSecret,
          actorToken: actor.accessToken,
          subjectToken: acting.userToken,
          requestedTokenType: "urn:ietf:params:oauth:token-type:jwt",
          audience: projectId,
        });
      } catch (error) {
        mapExchangeError(error);
      }

      // The IdP may issue a longer JWT (ZITADEL's default is 12h and this version exposes no per-app lifetime).
      // The grant row is the effective expiry for this API, so agents must re-exchange after this window.
      const acceptedLifetime = Number(process.env.AGENT_TOKEN_ACCEPTED_LIFETIME_SECONDS ?? 900);
      const now = Math.floor(Date.now() / 1000);
      const exp =
        now +
        (Number.isFinite(acceptedLifetime) && acceptedLifetime > 0
          ? Math.min(exchanged.expiresIn, acceptedLifetime)
          : exchanged.expiresIn);
      const jti = readJti(exchanged.accessToken);
      if (!jti) {
        throw new ServiceUnavailableError("Exchanged agent token has no jti");
      }
      await deps.storage.createTokenGrant({
        jti,
        orgId,
        agentId,
        subjectUserId: acting.userId,
        permissions,
        expiresAt: new Date(exp * 1000),
      });
      return { token: exchanged.accessToken, expiresAt: exp, permissions };
    },

    async grantCollectionEditor(
      orgId: string,
      agentId: string,
      collectionSlug: string,
      acting: { userId: string; userToken: string; permissions: PermissionKey[] },
    ): Promise<void> {
      const agent = await requireOwnedAgent(orgId, agentId, acting.userId, acting.permissions);
      const creatorPermissions = await deps.resolveCreatorPermissions(
        orgId,
        acting.userId,
        acting.userToken,
      );
      await assertCreatorScope(
        orgId,
        acting.userId,
        creatorPermissions,
        "Collection",
        collectionSlug,
      );
      await deps.authorization.grant({
        namespace: "Collection",
        objectId: scopedId(orgId, collectionSlug),
        relation: "editors",
        subject: { type: "Agent", id: agent.slug },
      });
    },

    async grantDocumentEditor(
      orgId: string,
      agentId: string,
      documentId: string,
      acting: { userId: string; userToken: string; permissions: PermissionKey[] },
    ): Promise<void> {
      const agent = await requireOwnedAgent(orgId, agentId, acting.userId, acting.permissions);
      const creatorPermissions = await deps.resolveCreatorPermissions(
        orgId,
        acting.userId,
        acting.userToken,
      );
      await assertCreatorScope(orgId, acting.userId, creatorPermissions, "Document", documentId);
      await deps.authorization.grant({
        namespace: "Document",
        objectId: scopedId(orgId, documentId),
        relation: "editors",
        subject: { type: "Agent", id: agent.slug },
      });
    },
  };
}

export type AgentRegistryService = ReturnType<typeof createAgentRegistryService>;
