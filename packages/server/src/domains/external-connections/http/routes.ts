import type { Context, Hono } from "hono";
import { z } from "zod";
import { ValidationError } from "../../../kernel/errors/domain-error";
import { parseWire } from "../../../kernel/http/parsed-response";
import { created, notFound, ok } from "../../../kernel/http/respond";
import { getOrgId } from "../../../platform/org";
import { parseBody } from "../../../platform/parse-body";
import { noteSwallowed } from "../../../platform/swallowed";
import { requireAuthenticatedActor } from "../../auth/http/middleware";
import type { ExternalConnectionService } from "../service";
import {
  externalConnectionCreateResponseSchema,
  externalConnectionDtoOf,
  externalConnectionListResponseSchema,
  externalConnectionResponseSchema,
} from "./contract";

const createBodySchema = z.object({
  label: z.string(),
  expiresAt: z.string().nullable().optional(),
  grants: z.array(z.string()).optional(),
});

const grantsBodySchema = z.object({
  grants: z.array(z.string()),
});

const connectionIdSchema = z.string().uuid();

export type ExternalConnectionMembership = (orgId: string, userId: string) => Promise<boolean>;

export interface ExternalConnectionRouteDeps {
  service: ExternalConnectionService;
  /** The same org-scoped membership check the capability transports use; injectable in tests. */
  membership: ExternalConnectionMembership;
}

function expiresAtOf(value: string | null | undefined): Date | null | undefined {
  if (value === undefined || value === null) return value;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError("expiresAt", "must be an ISO timestamp");
  }
  return parsed;
}

function connectionIdOf(c: Context): string | null {
  const id = c.req.param("id");
  if (typeof id !== "string") return null;
  return connectionIdSchema.safeParse(id).success ? id : null;
}

async function requireOwner(
  c: Context,
  membership: ExternalConnectionMembership,
): Promise<{ orgId: string; userId: string } | Response> {
  const actor = await requireAuthenticatedActor(c);
  if (actor instanceof Response) return actor;
  // A connection is created and managed by a signed-in person for themselves; agent/service credentials cannot
  // mint or revoke an identity that acts on a user's behalf.
  if (actor.type !== "human") return c.json({ error: "Forbidden" }, 403);
  const orgId = getOrgId(c);
  if (!orgId) return c.json({ error: "Organization is required" }, 401);
  let member: boolean;
  try {
    member = await membership(orgId, actor.userId);
  } catch (cause) {
    noteSwallowed("external-connections.routes#membership", cause);
    member = false;
  }
  if (!member) return c.json({ error: "Forbidden" }, 403);
  return { orgId, userId: actor.userId };
}

/**
 * Own-connection management over HTTP (AR-B3). The caller never supplies a user id: every operation is scoped to the
 * authenticated person in the edge-resolved organization. Responses never include the credential or its hash.
 */
export function registerExternalConnectionRoutes(
  routes: Hono,
  deps: ExternalConnectionRouteDeps,
): void {
  routes.post("/", async (c) => {
    const owner = await requireOwner(c, deps.membership);
    if (owner instanceof Response) return owner;
    const body = parseBody(
      createBodySchema.safeParse(await c.req.json()),
      "external connection request",
    );
    const expiresAt = expiresAtOf(body.expiresAt);
    const result = await deps.service.create({
      orgId: owner.orgId,
      userId: owner.userId,
      label: body.label,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(body.grants !== undefined ? { grants: body.grants } : {}),
    });
    // The token is returned here once; it is never stored in plaintext and never appears in list/revoke responses.
    return created(
      c,
      parseWire(
        externalConnectionCreateResponseSchema,
        { connection: externalConnectionDtoOf(result.connection), token: result.token },
        "external connection",
      ),
    );
  });

  routes.get("/", async (c) => {
    const owner = await requireOwner(c, deps.membership);
    if (owner instanceof Response) return owner;
    const connections = await deps.service.list(owner.orgId, owner.userId);
    return ok(
      c,
      parseWire(
        externalConnectionListResponseSchema,
        { connections: connections.map(externalConnectionDtoOf) },
        "external connections",
      ),
    );
  });

  routes.put("/:id/grants", async (c) => {
    const owner = await requireOwner(c, deps.membership);
    if (owner instanceof Response) return owner;
    const connectionId = connectionIdOf(c);
    if (!connectionId) return notFound(c, "External connection not found");
    const body = parseBody(
      grantsBodySchema.safeParse(await c.req.json()),
      "external connection grants request",
    );
    const connection = await deps.service.replaceGrants({
      orgId: owner.orgId,
      userId: owner.userId,
      connectionId,
      grants: body.grants,
    });
    if (!connection) return notFound(c, "External connection not found");
    return ok(
      c,
      parseWire(
        externalConnectionResponseSchema,
        { connection: externalConnectionDtoOf(connection) },
        "external connection",
      ),
    );
  });

  routes.delete("/:id", async (c) => {
    const owner = await requireOwner(c, deps.membership);
    if (owner instanceof Response) return owner;
    const connectionId = connectionIdOf(c);
    if (!connectionId) return notFound(c, "External connection not found");
    const connection = await deps.service.revoke(owner.orgId, owner.userId, connectionId);
    if (!connection) return notFound(c, "External connection not found");
    return ok(
      c,
      parseWire(
        externalConnectionResponseSchema,
        { connection: externalConnectionDtoOf(connection) },
        "external connection",
      ),
    );
  });
}
