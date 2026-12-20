import { PERMISSIONS } from "@noname/auth";
import { type CapabilityContext, COMMERCE_PERMISSION_KEYS } from "@noname/verticals/commerce";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { ValidationError } from "../../../kernel/errors/domain-error";
import { requestIdMiddleware } from "../../../kernel/http/request-id";
import type { TenantRuntimeLimiter } from "../../../kernel/runtime/redis-limiter";
import {
  type CapabilityCallAuditEvent,
  type CapabilityIdempotencyStore,
  type CapabilityRegistry,
  type CapabilityRunAuthority,
  capabilityEntries,
  createCapabilityRegistry,
  type IdempotencyClaim,
} from "../../capabilities";
import { createExternalConnectionService } from "../../external-connections/service";
import { createMemoryExternalConnectionStore } from "../../external-connections/store";
import { registerFormCapabilities } from "../../forms";
import { createMcpRoutes } from "./routes";

const ORG = "org-1";
const USER = "user-1";
const DEFAULT_PERMISSIONS = [
  COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
  COMMERCE_PERMISSION_KEYS.ORDERS_MANAGE,
  PERMISSIONS.STOREFRONT_VIEW,
];

function createFakeIdempotency(): CapabilityIdempotencyStore & { executions: number } {
  const records = new Map<string, { hash: string; claimToken: string; result?: unknown }>();
  let attempts = 0;
  return {
    executions: 0,
    async claim(orgId, capability, key, hash): Promise<IdempotencyClaim> {
      const id = `${orgId}:${capability}:${key}`;
      const existing = records.get(id);
      if (!existing) {
        const claimToken = `attempt-${++attempts}`;
        records.set(id, { hash, claimToken });
        return { kind: "claimed", claimToken };
      }
      if (existing.hash !== hash) return { kind: "conflict" };
      if (existing.result !== undefined) return { kind: "replay", result: existing.result };
      return { kind: "in_progress" };
    },
    async complete(orgId, capability, key, claimToken, result) {
      const id = `${orgId}:${capability}:${key}`;
      const existing = records.get(id);
      if (existing?.claimToken === claimToken) existing.result = result;
    },
    async fail(orgId, capability, key, claimToken) {
      const id = `${orgId}:${capability}:${key}`;
      if (records.get(id)?.claimToken === claimToken) records.delete(id);
    },
    async deleteExpiredBefore() {
      return 0;
    },
  };
}

type SeenCall = {
  capability: string;
  orgId: string;
  actorId?: string;
  input: unknown;
  actor?: CapabilityContext["actor"];
  run?: CapabilityContext["run"];
};

function createRegistry(seen: SeenCall[]): CapabilityRegistry {
  return createCapabilityRegistry(
    capabilityEntries({
      "commerce.orders.get": {
        kind: "query",
        permission: COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
        extension: "commerce",
        tool: {
          description: "Read one order with its evidence trail.",
          inputSchema: {
            type: "object",
            properties: { orderId: { type: "string", format: "uuid" } },
            required: ["orderId"],
          },
        },
        handler: async (input, context) => {
          seen.push({
            capability: "commerce.orders.get",
            orgId: context.orgId,
            ...(context.actorId ? { actorId: context.actorId } : {}),
            input,
            ...(context.actor ? { actor: context.actor } : {}),
            ...(context.run ? { run: context.run } : {}),
          });
          return { orgId: context.orgId, actorId: context.actorId ?? null, input };
        },
      },
      "commerce.orders.cancel": {
        kind: "command",
        permission: COMMERCE_PERMISSION_KEYS.ORDERS_MANAGE,
        extension: "commerce",
        handler: async (input, context) => {
          seen.push({
            capability: "commerce.orders.cancel",
            orgId: context.orgId,
            ...(context.actorId ? { actorId: context.actorId } : {}),
            input,
            ...(context.actor ? { actor: context.actor } : {}),
            ...(context.run ? { run: context.run } : {}),
          });
          return { cancelled: true, orgId: context.orgId };
        },
      },
      "commerce.checkout": {
        kind: "command",
        permission: PERMISSIONS.STOREFRONT_VIEW,
        extension: "commerce",
        publicAccess: "publishable-key",
        handler: async (input, context) => {
          seen.push({
            capability: "commerce.checkout",
            orgId: context.orgId,
            ...(context.actorId ? { actorId: context.actorId } : {}),
            input,
            ...(context.actor ? { actor: context.actor } : {}),
            ...(context.run ? { run: context.run } : {}),
          });
          return { orgId: context.orgId, actorId: context.actorId ?? null };
        },
      },
    }),
  );
}

type AppOptions = {
  seen?: SeenCall[];
  audit?: (event: CapabilityCallAuditEvent) => void;
  idempotency?: CapabilityIdempotencyStore;
  registry?: CapabilityRegistry;
  permissions?: Record<string, string[]>;
  grants?: string[];
  noConnection?: boolean;
  expiresAt?: Date;
  extensionInstalled?: (orgId: string, extension: string) => Promise<boolean>;
  runtime?: Pick<TenantRuntimeLimiter, "acquire">;
};

function externalToken(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return { authorization: `Bearer ${token}`, ...extra };
}

async function createApp(options: AppOptions = {}) {
  const seen = options.seen ?? [];
  const registry = options.registry ?? createRegistry(seen);
  const idempotency = options.idempotency ?? createFakeIdempotency();
  let extensionInstalled = options.extensionInstalled ?? (async () => true);
  const isExtensionInstalled = (orgId: string, extension: string) =>
    extensionInstalled(orgId, extension);
  const permissions: Record<string, string[]> = {
    [USER]: [...DEFAULT_PERMISSIONS],
    ...(options.permissions ?? {}),
  };
  let permissionsUnavailable = false;
  const currentPermissions = async (_orgId: string, actor: { userId?: string }) => {
    if (permissionsUnavailable) throw new Error("permission store unavailable");
    return permissions[actor.userId ?? ""] ?? [];
  };
  const store = createMemoryExternalConnectionStore();
  let now = new Date("2026-12-20T00:00:00.000Z");
  const service = createExternalConnectionService({
    store,
    registry,
    isExtensionInstalled,
    currentPermissions,
    now: () => now,
  });
  let token: string | undefined;
  let connectionId: string | undefined;
  if (!options.noConnection) {
    const created = await service.create({
      orgId: ORG,
      userId: USER,
      label: "test connection",
      grants: options.grants ?? ["commerce.orders.get"],
      ...(options.expiresAt ? { expiresAt: options.expiresAt } : {}),
    });
    token = created.token;
    connectionId = created.connection.id;
  }
  const runAuthority: CapabilityRunAuthority = async (input) => {
    const run = await store.getRun(input.orgId, input.runId);
    if (!run) return { allowed: false, reason: "run_not_found" };
    if (run.effectiveCaps === null)
      return { allowed: false, reason: "authority_snapshot_missing", run };
    if (!run.effectiveCaps.includes(input.capability)) {
      return { allowed: false, reason: "capability_not_granted", run };
    }
    if (input.liveCheck) {
      try {
        const allowed = await input.liveCheck({
          orgId: input.orgId,
          runId: input.runId,
          capability: input.capability,
          run,
        });
        if (!allowed) return { allowed: false, reason: "revoked", run };
      } catch {
        return { allowed: false, reason: "revocation_check_failed", run };
      }
    }
    return { allowed: true, run };
  };
  const app = new Hono();
  app.onError((_error, c) => c.json({ error: "failed" }, 500));
  app.use("*", requestIdMiddleware);
  app.use("*", async (c, next) => {
    c.set("orgId", c.req.header("x-test-org") ?? ORG);
    await next();
  });
  app.route(
    "/api/mcp",
    createMcpRoutes({
      registry,
      idempotency,
      isExtensionInstalled,
      ...(options.audit ? { audit: options.audit } : {}),
      externalConnections: service,
      currentPermissions,
      runAuthority,
      ...(options.runtime ? { runtime: options.runtime } : {}),
    }),
  );
  return {
    app,
    service,
    store,
    registry,
    permissions,
    idempotency,
    token,
    connectionId,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    setExtensionInstalled: (installed: (orgId: string, extension: string) => Promise<boolean>) => {
      extensionInstalled = installed;
    },
    setPermissionsUnavailable: (value: boolean) => {
      permissionsUnavailable = value;
    },
  };
}

function rpc(app: Hono, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return app.request("/api/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function toolCall(name: string, args: Record<string, unknown>, id = 1, key?: string) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: {
      name,
      arguments: args,
      ...(key ? { _meta: { "noname/idempotency-key": key } } : {}),
    },
  };
}

async function json(response: Response): Promise<Record<string, any>> {
  return (await response.json()) as Record<string, any>;
}

async function listed(app: Hono, token: string, extra: Record<string, string> = {}) {
  const response = await rpc(
    app,
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    externalToken(token, extra),
  );
  expect(response.status).toBe(200);
  const body = await json(response);
  return (body.result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
}

describe("MCP transport", () => {
  it("initializes with the negotiated revision and the tools capability", async () => {
    const { app } = await createApp({ noConnection: true });
    const response = await rpc(app, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "walk", version: "1.0.0" },
      },
    });
    expect(response.status).toBe(200);
    const body = await json(response);
    expect(body.result).toMatchObject({
      protocolVersion: "2025-06-18",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "noname" },
    });
  });

  it("answers an unknown requested revision with the one it implements", async () => {
    const { app } = await createApp({ noConnection: true });
    for (const requested of ["2024-11-05", "2025-03-26", "2025-11-25"]) {
      const response = await rpc(app, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: requested },
      });
      expect((await json(response)).result).toMatchObject({ protocolVersion: "2025-06-18" });
    }
  });

  it("offers no tools and refuses calls without a valid external connection (default deny)", async () => {
    const { app, token } = await createApp({ noConnection: true });
    expect(await listed(app, "not-a-connection")).toEqual([]);
    expect(await listed(app, "eyJhbGciOiJub25lIn0.eyJzdWIiOiJ1c2VyLTEifQ.")).toEqual([]);
    const call = await rpc(app, toolCall("commerce.orders.get", { orderId: "order-1" }), {
      authorization: "Bearer not-a-connection",
    });
    expect(call.status).toBe(401);
    expect(await json(call)).toMatchObject({ error: { code: -32001 } });
    expect(token).toBeUndefined();
  });

  it("lists only the explicit grant subset for a valid connection, with schemas", async () => {
    const { app, token } = await createApp({ grants: ["commerce.orders.get"] });
    expect(await listed(app, token ?? "")).toEqual(["commerce.orders.get"]);
    const response = await rpc(
      app,
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      externalToken(token ?? ""),
    );
    const tools = (await json(response)).result.tools as Array<Record<string, unknown>>;
    expect(tools[0]?.description).toBe("Read one order with its evidence trail.");
    expect(tools[0]?.inputSchema).toMatchObject({ type: "object", required: ["orderId"] });
  });

  it("uses the current user permission as a ceiling on list and call", async () => {
    const seen: SeenCall[] = [];
    const { app, token, permissions } = await createApp({
      seen,
      grants: ["commerce.orders.get"],
    });
    permissions[USER] = [COMMERCE_PERMISSION_KEYS.ORDERS_MANAGE];
    expect(await listed(app, token ?? "")).toEqual([]);
    const call = await rpc(app, toolCall("commerce.orders.get", { orderId: "order-1" }), {
      ...externalToken(token ?? ""),
    });
    expect(call.status).toBe(403);
    expect(seen).toEqual([]);
  });

  it("never lists or calls an internal-only capability", async () => {
    const seen: SeenCall[] = [];
    const registry = createCapabilityRegistry(
      capabilityEntries({
        "commerce.orders.get": {
          kind: "query",
          permission: COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
          handler: async () => ({ ok: true }),
        },
        "demo.internal": {
          kind: "query",
          permission: COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
          exposure: "internal",
          handler: async () => ({ ok: true }),
        },
      }),
    );
    const { service } = await createApp({ seen, registry });
    await expect(
      service.create({
        orgId: ORG,
        userId: USER,
        label: "internal",
        grants: ["demo.internal"],
      }),
    ).rejects.toMatchObject({ code: "EXTERNAL_CONNECTION_CAPABILITY_NOT_EXTERNAL" });
    const { app, token } = await createApp({ seen, registry });
    // Even if a registry definition is internal, it is not in the granted/listable set.
    expect(await listed(app, token ?? "")).not.toContain("demo.internal");
    const call = await rpc(app, toolCall("demo.internal", {}), {
      ...externalToken(token ?? ""),
    });
    expect(call.status).toBe(403);
    expect(seen).toEqual([]);
  });

  it("rejects a non-granted call even though the user can call that capability over HTTP", async () => {
    const seen: SeenCall[] = [];
    const audit: CapabilityCallAuditEvent[] = [];
    const { app, token, permissions } = await createApp({
      seen,
      grants: ["commerce.orders.get"],
      audit: (event) => audit.push(event),
    });
    expect(permissions[USER]).toContain(COMMERCE_PERMISSION_KEYS.ORDERS_MANAGE);
    const response = await rpc(
      app,
      toolCall("commerce.orders.cancel", { orderId: "order-1" }),
      externalToken(token ?? ""),
    );
    expect(response.status).toBe(403);
    expect(await json(response)).toMatchObject({ error: { code: -32002, message: "Forbidden" } });
    expect(seen).toEqual([]);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      capability: "commerce.orders.cancel",
      surface: "mcp",
      outcome: "denied",
      status: 403,
      actorId: USER,
      actor: {
        userId: USER,
        agent: { kind: "external" },
        grantId: expect.any(String),
        channel: "mcp",
      },
    });
  });

  it("executes a granted call with the external actor and external_call run context", async () => {
    const seen: SeenCall[] = [];
    const audit: CapabilityCallAuditEvent[] = [];
    const { app, token, connectionId } = await createApp({
      seen,
      grants: ["commerce.orders.get"],
      audit: (event) => audit.push(event),
    });
    const response = await rpc(
      app,
      toolCall("commerce.orders.get", { orderId: "order-1" }),
      externalToken(token ?? ""),
    );
    expect(response.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      capability: "commerce.orders.get",
      orgId: ORG,
      actorId: USER,
      actor: {
        userId: USER,
        agent: { kind: "external", id: connectionId },
        grantId: connectionId,
        channel: "mcp",
      },
      run: { runId: connectionId, rootRunId: connectionId, depth: 0 },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      orgId: ORG,
      actorId: USER,
      capability: "commerce.orders.get",
      surface: "mcp",
      outcome: "allowed",
      actor: {
        userId: USER,
        agent: { kind: "external", id: connectionId },
        grantId: connectionId,
        channel: "mcp",
      },
      run: { runId: connectionId, rootRunId: connectionId, depth: 0 },
    });
  });

  it("takes revocation and expiry into effect on the next list and call", async () => {
    const { app, token, service, connectionId, advance } = await createApp({
      grants: ["commerce.orders.get"],
      expiresAt: new Date("2026-12-20T01:00:00.000Z"),
    });
    expect(await listed(app, token ?? "")).toEqual(["commerce.orders.get"]);
    await service.revoke(ORG, USER, connectionId ?? "");
    expect(await listed(app, token ?? "")).toEqual([]);
    const revokedCall = await rpc(
      app,
      toolCall("commerce.orders.get", { orderId: "order-1" }),
      externalToken(token ?? ""),
    );
    expect(revokedCall.status).toBe(401);

    const expiring = await createApp({
      grants: ["commerce.orders.get"],
      expiresAt: new Date("2026-12-20T01:00:00.000Z"),
    });
    expect(await listed(expiring.app, expiring.token ?? "")).toEqual(["commerce.orders.get"]);
    expiring.advance(60 * 60 * 1000 + 1);
    expect(await listed(expiring.app, expiring.token ?? "")).toEqual([]);
    const expiredCall = await rpc(
      expiring.app,
      toolCall("commerce.orders.get", { orderId: "order-1" }),
      externalToken(expiring.token ?? ""),
    );
    expect(expiredCall.status).toBe(401);
    void advance;
  });

  it("applies grant removal and addition on the next request", async () => {
    const { app, token, service, connectionId } = await createApp({
      grants: ["commerce.orders.get"],
    });
    await service.replaceGrants({
      orgId: ORG,
      userId: USER,
      connectionId: connectionId ?? "",
      grants: ["commerce.orders.cancel"],
    });
    expect(await listed(app, token ?? "")).toEqual(["commerce.orders.cancel"]);
    const removed = await rpc(
      app,
      toolCall("commerce.orders.get", { orderId: "order-1" }),
      externalToken(token ?? ""),
    );
    expect(removed.status).toBe(403);
    const added = await rpc(
      app,
      toolCall("commerce.orders.cancel", { orderId: "order-1" }, 3, "grant-add-1"),
      externalToken(token ?? ""),
    );
    expect(added.status).toBe(200);

    await service.replaceGrants({
      orgId: ORG,
      userId: USER,
      connectionId: connectionId ?? "",
      grants: [],
    });
    expect(await listed(app, token ?? "")).toEqual([]);
  });

  it("binds command idempotency to the connection/run", async () => {
    const seen: SeenCall[] = [];
    const { app, token, service } = await createApp({
      seen,
      grants: ["commerce.orders.cancel"],
    });
    const body = toolCall("commerce.orders.cancel", { orderId: "order-1" }, 1, "shared-key");
    const first = await rpc(app, body, externalToken(token ?? ""));
    const replay = await rpc(app, body, externalToken(token ?? ""));
    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(await json(first)).toEqual(await json(replay));
    expect(seen).toHaveLength(1);

    const second = await service.create({
      orgId: ORG,
      userId: USER,
      label: "second connection",
      grants: ["commerce.orders.cancel"],
    });
    const conflict = await rpc(
      app,
      toolCall("commerce.orders.cancel", { orderId: "order-1" }, 2, "shared-key"),
      externalToken(second.token),
    );
    expect(conflict.status).toBe(409);
    expect(seen).toHaveLength(1);
  });

  it("does not accept a connection credential presented through another organization", async () => {
    const { app, token } = await createApp({ grants: ["commerce.orders.get"] });
    expect(await listed(app, token ?? "", { "x-test-org": "org-2" })).toEqual([]);
    const call = await rpc(
      app,
      toolCall("commerce.orders.get", { orderId: "order-1" }),
      externalToken(token ?? "", { "x-test-org": "org-2" }),
    );
    expect(call.status).toBe(401);
  });

  it("acknowledges notifications with 202 and no JSON-RPC response", async () => {
    const { app } = await createApp({ noConnection: true });
    const response = await rpc(app, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
  });

  it("answers ping", async () => {
    const { app } = await createApp({ noConnection: true });
    expect((await json(await rpc(app, { jsonrpc: "2.0", id: 3, method: "ping" }))).result).toEqual(
      {},
    );
  });

  it("refuses a foreign Origin, a wrong content type and a non-POST method", async () => {
    const { app } = await createApp({ noConnection: true });
    const foreign = await rpc(
      app,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { origin: "https://evil.test", host: "store.test" },
    );
    expect(foreign.status).toBe(403);
    expect(await json(foreign)).toMatchObject({ error: { code: -32002 } });

    // The origin is compared in full: the same host on a different scheme is a different origin.
    const scheme = await rpc(
      app,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { origin: "https://store.test", host: "store.test", "x-forwarded-proto": "http" },
    );
    expect(scheme.status).toBe(403);

    const same = await rpc(
      app,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { origin: "https://store.test", host: "store.test", "x-forwarded-proto": "https" },
    );
    expect(same.status).toBe(200);

    const wrongType = await app.request("/api/mcp", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "{}",
    });
    expect(wrongType.status).toBe(415);

    const get = await app.request("/api/mcp", { method: "GET" });
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
  });

  it("warns at registration when production has no audit sink wired", () => {
    process.env.NODE_ENV = "production";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      createMcpRoutes({
        registry: createCapabilityRegistry(),
        idempotency: createFakeIdempotency(),
        isExtensionInstalled: async () => true,
      });
      expect(warn).toHaveBeenCalled();
      expect(String(warn.mock.calls[0]?.[0])).toContain("capabilities.audit.missing");
    } finally {
      warn.mockRestore();
      delete process.env.NODE_ENV;
    }
  });

  it("accepts the trailing-slash mount the edge will match", async () => {
    const { app } = await createApp({ noConnection: true });
    const response = await app.request("/api/mcp/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(response.status).toBe(200);
    expect(await json(response)).toMatchObject({ result: {} });

    // The wildcard that serves the trailing slash must not open the whole prefix.
    const deeper = await app.request("/api/mcp/extra", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(deeper.status).toBe(404);
  });

  it("rejects a malformed body, a batch and an unsupported protocol-version header", async () => {
    const { app } = await createApp({ noConnection: true });
    const bad = await app.request("/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    expect(bad.status).toBe(400);
    expect(await json(bad)).toMatchObject({ error: { code: -32700 } });

    const batch = await rpc(app, [{ jsonrpc: "2.0", id: 1, method: "ping" }]);
    expect(batch.status).toBe(400);
    expect(await json(batch)).toMatchObject({ error: { code: -32600 } });

    const version = await rpc(
      app,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      {
        // 2025-11-25 is a real MCP revision this server does not implement; stating it is a 400.
        "mcp-protocol-version": "2025-11-25",
      },
    );
    expect(version.status).toBe(400);
  });

  it("names an unknown method and an unknown tool without executing anything", async () => {
    const seen: SeenCall[] = [];
    const { app, token } = await createApp({
      seen,
      grants: ["commerce.orders.get"],
    });
    const method = await rpc(app, { jsonrpc: "2.0", id: 1, method: "prompts/list" });
    expect(await json(method)).toMatchObject({ error: { code: -32601 } });

    const tool = await rpc(app, toolCall("commerce.orders.delete", {}), externalToken(token ?? ""));
    expect(await json(tool)).toMatchObject({ error: { code: -32602 }, id: 1 });
    expect(seen).toEqual([]);
  });
});

describe("MCP tools/call authorization", () => {
  it("reports a handler validation failure as Invalid params, not a tool result", async () => {
    const registry = createCapabilityRegistry(
      capabilityEntries({
        "demo.validate": {
          kind: "query",
          permission: PERMISSIONS.STOREFRONT_VIEW,
          handler: async () => {
            throw new ValidationError("orderId", "must be a uuid");
          },
        },
      }),
    );
    const { app, token } = await createApp({
      registry,
      grants: ["demo.validate"],
      permissions: { [USER]: [PERMISSIONS.STOREFRONT_VIEW] },
    });
    const response = await rpc(app, toolCall("demo.validate", {}), externalToken(token ?? ""));
    expect(await json(response)).toMatchObject({ error: { code: -32602 } });
  });
});

describe("AR-B3 review fixes", () => {
  it("returns a JSON-RPC invalid-params error for malformed or whitespace tool names", async () => {
    const { app, token } = await createApp({ grants: ["commerce.orders.get"] });
    for (const name of ["foo", "   ", "commerce.orders.get!"]) {
      const response = await rpc(app, toolCall(name, {}), externalToken(token ?? ""));
      expect(response.status, name).toBe(200);
      expect(await json(response), name).toMatchObject({
        error: { code: -32602, message: "Invalid capability" },
      });
    }
  });

  it("fails closed when the current-permission lookup fails", async () => {
    const seen: SeenCall[] = [];
    const audit: CapabilityCallAuditEvent[] = [];
    const harness = await createApp({
      seen,
      grants: ["commerce.orders.get"],
      audit: (event) => audit.push(event),
    });
    expect(await listed(harness.app, harness.token ?? "")).toEqual(["commerce.orders.get"]);
    harness.setPermissionsUnavailable(true);
    expect(await listed(harness.app, harness.token ?? "")).toEqual([]);
    const response = await rpc(
      harness.app,
      toolCall("commerce.orders.get", { orderId: "order-1" }),
      externalToken(harness.token ?? ""),
    );
    expect(response.status).toBe(503);
    expect(await json(response)).toMatchObject({
      error: { code: -32003, message: "Capability authorization is unavailable" },
    });
    expect(seen).toEqual([]);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ outcome: "denied", status: 503, actorId: USER });
  });

  it("omits a capability whose extension becomes unavailable and rejects its call", async () => {
    const seen: SeenCall[] = [];
    const harness = await createApp({ seen, grants: ["commerce.orders.get"] });
    expect(await listed(harness.app, harness.token ?? "")).toEqual(["commerce.orders.get"]);
    harness.setExtensionInstalled(async () => false);
    expect(await listed(harness.app, harness.token ?? "")).toEqual([]);
    const response = await rpc(
      harness.app,
      toolCall("commerce.orders.get", { orderId: "order-1" }),
      externalToken(harness.token ?? ""),
    );
    expect(response.status).toBe(403);
    expect(await json(response)).toMatchObject({
      error: { code: -32002, message: "Capability is unavailable" },
    });
    expect(seen).toEqual([]);
  });

  it("grants and lists a public capability registered after service construction (bootstrap order)", async () => {
    const harness = await createApp({ grants: [] });
    registerFormCapabilities(harness.registry, {
      submissions: {} as never,
      emit: () => {},
    });
    expect(harness.registry.definition("forms.render")).toBeDefined();
    const updated = await harness.service.replaceGrants({
      orgId: ORG,
      userId: USER,
      connectionId: harness.connectionId ?? "",
      grants: ["forms.render"],
    });
    expect(updated?.grants).toEqual(["forms.render"]);
    expect(await listed(harness.app, harness.token ?? "")).toContain("forms.render");
  });
});

describe("capability audit parity between transports", () => {
  it("records a denied MCP call as a denial with the response status", async () => {
    const events: CapabilityCallAuditEvent[] = [];
    const { app, token } = await createApp({
      grants: ["commerce.orders.get"],
      audit: (event) => events.push(event),
    });
    const response = await rpc(
      app,
      toolCall("commerce.orders.cancel", {}),
      externalToken(token ?? ""),
    );
    expect(response.status).toBe(403);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      capability: "commerce.orders.cancel",
      surface: "mcp",
      outcome: "denied",
      status: 403,
      actorId: USER,
    });
  });

  it("does not write the tamper-evident chain for a denial before identity", async () => {
    const events: CapabilityCallAuditEvent[] = [];
    const { app } = await createApp({ noConnection: true, audit: (event) => events.push(event) });
    const response = await rpc(app, toolCall("commerce.orders.get", {}), {
      authorization: "Bearer not-a-connection",
    });
    expect(response.status).toBe(401);
    // A public endpoint must not let anyone append to a tenant's chain: the denial is counted
    // (`noname_capability_denials_total`) instead of audited.
    expect(events).toEqual([]);
  });
});

describe("AR-F1: MCP capability calls share the tenant runtime quota", () => {
  it("answers 429 with Retry-After and never runs the capability when the limiter denies", async () => {
    const seen: SeenCall[] = [];
    const events: CapabilityCallAuditEvent[] = [];
    const acquire = vi.fn(async () => ({
      ok: false as const,
      reason: "rate" as const,
      retryAfterMs: 1_500,
    }));
    const { app, token } = await createApp({
      seen,
      grants: ["commerce.orders.get"],
      audit: (event) => events.push(event),
      runtime: { acquire } as never,
    });
    const response = await rpc(
      app,
      toolCall("commerce.orders.get", { orderId: "order-1" }),
      externalToken(token ?? ""),
    );
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("2");
    expect(await json(response)).toMatchObject({ error: { code: -32029 } });
    expect(seen).toEqual([]);
    expect(acquire).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: ORG, channel: "mcp", scope: "mcp" }),
    );
    expect(events).toEqual([
      expect.objectContaining({
        surface: "mcp",
        outcome: "denied",
        status: 429,
        reason: "runtime_rate",
      }),
    ]);
  });

  it("acquires and releases the org MCP lease around an allowed call", async () => {
    const seen: SeenCall[] = [];
    const release = vi.fn(async () => {});
    const acquire = vi.fn(async () => ({
      ok: true as const,
      lease: {
        id: "lease-1",
        release,
        renew: vi.fn(async () => true),
      },
      limits: {} as never,
      policy: {} as never,
    }));
    const { app, token } = await createApp({
      seen,
      grants: ["commerce.orders.get"],
      runtime: { acquire } as never,
    });
    const response = await rpc(
      app,
      toolCall("commerce.orders.get", { orderId: "order-1" }),
      externalToken(token ?? ""),
    );
    expect(response.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
  });
});
