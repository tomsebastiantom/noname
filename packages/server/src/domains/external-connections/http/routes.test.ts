import { PERMISSIONS, zitadelProjectRolesClaimKey } from "@noname/auth";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../../kernel/errors/error-handler";
import { installTestJwks, signTestToken } from "../../auth/testing/test-tokens";
import {
  type CapabilityRegistry,
  capabilityEntries,
  createCapabilityRegistry,
} from "../../capabilities/registry";
import { createExternalConnectionService } from "../service";
import { createMemoryExternalConnectionStore } from "../store";
import { EXTERNAL_CONNECTION_TOKEN_PREFIX } from "../token";
import type { ExternalConnectionAuditEvent } from "../types";
import { registerExternalConnectionRoutes } from "./routes";

vi.mock("../../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectIdOrNull: () => "proj-123",
}));

installTestJwks();

const ORG = "org-1";
const OTHER_ORG = "org-2";
const USER = "user-1";
const OTHER_USER = "user-2";

function jwt(userId: string): string {
  return signTestToken({
    sub: userId,
    [zitadelProjectRolesClaimKey("proj-123")]: {
      admin: { [ORG]: "Tenant One", [OTHER_ORG]: "Tenant Two" },
    },
  });
}

function testRegistry(): CapabilityRegistry {
  return createCapabilityRegistry(
    capabilityEntries({
      "demo.read": {
        kind: "query",
        permission: PERMISSIONS.STOREFRONT_VIEW,
        handler: async () => ({ ok: true }),
      },
      "demo.write": {
        kind: "command",
        permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
        handler: async () => ({ ok: true }),
      },
      "demo.internal": {
        kind: "query",
        permission: PERMISSIONS.STOREFRONT_VIEW,
        exposure: "internal",
        handler: async () => ({ ok: true }),
      },
    }),
  );
}

function harness(options: { member?: boolean } = {}) {
  const store = createMemoryExternalConnectionStore();
  const events: ExternalConnectionAuditEvent[] = [];
  const service = createExternalConnectionService({
    store,
    registry: testRegistry(),
    isExtensionInstalled: async () => true,
    currentPermissions: async (_orgId, actor) =>
      actor.userId ? [PERMISSIONS.STOREFRONT_VIEW, PERMISSIONS.CONTENT_DRAFT_WRITE] : [],
    audit: (event) => {
      events.push(event);
    },
  });
  const app = new Hono();
  app.onError((error, c) => handleDomainError(error, c) ?? c.json({ error: "failed" }, 500));
  app.use("*", async (c, next) => {
    c.set("orgId", c.req.header("x-test-org") ?? ORG);
    await next();
  });
  registerExternalConnectionRoutes(app, {
    service,
    membership: async () => options.member ?? true,
  });
  return { app, service, store, events };
}

function auth(userId: string, extra: Record<string, string> = {}): Record<string, string> {
  return { authorization: `Bearer ${jwt(userId)}`, ...extra };
}

async function createConnection(
  app: Hono,
  body: Record<string, unknown> = { label: "CLI", grants: ["demo.read"] },
  user = USER,
): Promise<Record<string, any>> {
  const response = await app.request("/", {
    method: "POST",
    headers: { "content-type": "application/json", ...auth(user) },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { data: Record<string, any> }).data;
}

function listConnections(app: Hono, user = USER, org = ORG) {
  return app.request("/", { headers: auth(user, { "x-test-org": org }) });
}

describe("external connection HTTP routes (AR-B3)", () => {
  it("requires a signed-in human and a member of the resolved organization", async () => {
    const { app } = harness();
    expect((await app.request("/", { method: "POST" })).status).toBe(401);
    const denied = harness({ member: false });
    const response = await denied.app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json", ...auth(USER) },
      body: JSON.stringify({ label: "x" }),
    });
    expect(response.status).toBe(403);
  });

  it("creates for the authenticated user, shows the token once, and lists without secrets", async () => {
    const { app, events } = harness();
    const created = await createConnection(app, {
      label: "CLI",
      grants: ["demo.write", "demo.read"],
    });
    expect(created.connection).toMatchObject({
      orgId: ORG,
      userId: USER,
      createdBy: USER,
      label: "CLI",
      status: "active",
      grants: ["demo.read", "demo.write"],
    });
    expect(created.token.startsWith(EXTERNAL_CONNECTION_TOKEN_PREFIX)).toBe(true);
    expect(JSON.stringify(created.connection)).not.toContain(created.token);
    expect(JSON.stringify(events)).not.toContain(created.token);
    expect(events[0]?.action).toBe("external_connection.created");

    const listed = await listConnections(app);
    expect(listed.status).toBe(200);
    const body = await listed.json();
    expect(body.data.connections).toHaveLength(1);
    expect(body.data.connections[0].id).toBe(created.connection.id);
    expect(JSON.stringify(body)).not.toContain(created.token);
    expect(JSON.stringify(body)).not.toContain("tokenHash");

    const other = await listConnections(app, OTHER_USER);
    expect((await other.json()).data.connections).toEqual([]);
    const otherOrg = await listConnections(app, USER, OTHER_ORG);
    expect((await otherOrg.json()).data.connections).toEqual([]);
  });

  it("rejects unknown, wildcard and internal-only grants at the route", async () => {
    const { app } = harness();
    for (const grants of [["demo.missing"], ["*"], ["demo.internal"]]) {
      const response = await app.request("/", {
        method: "POST",
        headers: { "content-type": "application/json", ...auth(USER) },
        body: JSON.stringify({ label: "invalid", grants }),
      });
      expect(response.status, JSON.stringify(grants)).toBe(grants[0] === "*" ? 400 : 422);
    }
  });

  it("replaces grants for the owner and refuses another user", async () => {
    const { app, events } = harness();
    const { connection } = await createConnection(app, {
      label: "grants",
      grants: ["demo.read", "demo.write"],
    });
    const put = await app.request(`/${connection.id}/grants`, {
      method: "PUT",
      headers: { "content-type": "application/json", ...auth(USER) },
      body: JSON.stringify({ grants: ["demo.read"] }),
    });
    expect(put.status).toBe(200);
    expect((await put.json()).data.connection.grants).toEqual(["demo.read"]);
    expect(events.map((event) => event.action)).toContain("external_connection.grants_updated");

    const foreign = await app.request(`/${connection.id}/grants`, {
      method: "PUT",
      headers: { "content-type": "application/json", ...auth(OTHER_USER) },
      body: JSON.stringify({ grants: [] }),
    });
    expect(foreign.status).toBe(404);

    const cleared = await app.request(`/${connection.id}/grants`, {
      method: "PUT",
      headers: { "content-type": "application/json", ...auth(USER) },
      body: JSON.stringify({ grants: [] }),
    });
    expect(cleared.status).toBe(200);
    expect((await cleared.json()).data.connection.grants).toEqual([]);
  });

  it("revokes only the owner's connection, idempotently", async () => {
    const { app, events } = harness();
    const { connection } = await createConnection(app);
    const foreign = await app.request(`/${connection.id}`, {
      method: "DELETE",
      headers: auth(OTHER_USER),
    });
    expect(foreign.status).toBe(404);
    const revoked = await app.request(`/${connection.id}`, {
      method: "DELETE",
      headers: auth(USER),
    });
    expect(revoked.status).toBe(200);
    expect((await revoked.json()).data.connection.status).toBe("revoked");
    const again = await app.request(`/${connection.id}`, {
      method: "DELETE",
      headers: auth(USER),
    });
    expect(again.status).toBe(200);
    expect(events.filter((event) => event.action === "external_connection.revoked")).toHaveLength(
      1,
    );
  });

  it("answers 404 for a malformed connection id instead of a storage error", async () => {
    const { app } = harness();
    const deleteResponse = await app.request("/not-a-uuid", {
      method: "DELETE",
      headers: auth(USER),
    });
    expect(deleteResponse.status).toBe(404);
    const grantsResponse = await app.request("/not-a-uuid/grants", {
      method: "PUT",
      headers: { "content-type": "application/json", ...auth(USER) },
      body: JSON.stringify({ grants: [] }),
    });
    expect(grantsResponse.status).toBe(404);
  });
});
