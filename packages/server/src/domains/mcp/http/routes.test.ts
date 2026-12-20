import { PERMISSIONS, registerVerticalManifest, zitadelProjectRolesClaimKey } from "@noname/auth";
import {
  type CapabilityContext,
  COMMERCE_PERMISSION_KEYS,
  commerceManifest,
} from "@noname/verticals/commerce";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { ValidationError } from "../../../kernel/errors/domain-error";
import { requestIdMiddleware } from "../../../kernel/http/request-id";
import { installTestJwks, signTestToken } from "../../auth/testing/test-tokens";
import {
  type CapabilityCallAuditEvent,
  type CapabilityIdempotencyStore,
  type CapabilityRegistry,
  capabilityEntries,
  createCapabilityRegistry,
  type IdempotencyClaim,
  registerCapabilityRoutes,
} from "../../capabilities";
import { createMcpRoutes } from "./routes";

vi.mock("../../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectIdOrNull: () => "proj-123",
}));

installTestJwks();
registerVerticalManifest(commerceManifest);

function jwt(userId: string, ...roles: string[]): string {
  const keys = roles.length > 0 ? roles : ["admin", "commerce:operator"];
  return signTestToken({
    sub: userId,
    [zitadelProjectRolesClaimKey("proj-123")]: Object.fromEntries(keys.map((role) => [role, {}])),
  });
}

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

type SeenCall = { capability: string; orgId: string; actorId?: string; input: unknown };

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
  membership?: (orgId: string, actorId: string) => Promise<boolean>;
};

/**
 * The app under test mirrors the composition root: the request-id middleware, the edge identity
 * context (`orgId` from the host-resolved header, `userId` from the signed header — which the edge
 * signs empty on a public route), and both transports mounted on the same registry.
 */
function createApp(options: AppOptions = {}) {
  const seen = options.seen ?? [];
  const registry = options.registry ?? createRegistry(seen);
  const membership = options.membership ?? (async () => true);
  const app = new Hono();
  app.onError((_error, c) => c.json({ error: "failed" }, 500));
  app.use("*", requestIdMiddleware);
  app.use("*", async (c, next) => {
    c.set("orgId", c.req.header("x-test-org") ?? "org-1");
    c.set("userId", c.req.header("x-test-user") ?? "");
    await next();
  });
  app.route(
    "/api/mcp",
    createMcpRoutes({
      registry,
      tenantSettings: { get: async () => ({ publishableKey: "public-key" }) } as never,
      idempotency: options.idempotency ?? createFakeIdempotency(),
      isExtensionInstalled: async () => true,
      membership,
      ...(options.audit ? { audit: options.audit } : {}),
    }),
  );
  app.route(
    "/api/capabilities",
    (() => {
      const routes = new Hono();
      registerCapabilityRoutes(
        routes,
        registry,
        { get: async () => ({ publishableKey: "public-key" }) } as never,
        options.idempotency ?? createFakeIdempotency(),
        {
          isExtensionInstalled: async () => true,
          membership,
          ...(options.audit ? { audit: options.audit } : {}),
        },
      );
      return routes;
    })(),
  );
  return app;
}

type RpcHeaders = Record<string, string>;

function rpc(app: Hono, body: unknown, headers: RpcHeaders = {}): Promise<Response> {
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

function toolCall(name: string, args: Record<string, unknown>, id = 1) {
  return { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } };
}

async function json(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

describe("MCP transport", () => {
  it("initializes with the negotiated revision and the tools capability", async () => {
    const app = createApp();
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
    const app = createApp();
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

  it("lists the registry's capabilities, schemas included, and nothing else", async () => {
    const app = createApp();
    const response = await rpc(app, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const body = await json(response);
    const tools = (body.result as { tools: Array<Record<string, unknown>> }).tools;
    expect(tools.map((tool) => tool.name)).toEqual([
      "commerce.checkout",
      "commerce.orders.cancel",
      "commerce.orders.get",
    ]);
    expect(tools[2]?.description).toBe("Read one order with its evidence trail.");
    expect(tools[2]?.inputSchema).toMatchObject({
      type: "object",
      required: ["orderId"],
    });
  });

  it("acknowledges notifications with 202 and no JSON-RPC response", async () => {
    const app = createApp();
    const response = await rpc(app, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
  });

  it("answers ping", async () => {
    const app = createApp();
    expect((await json(await rpc(app, { jsonrpc: "2.0", id: 3, method: "ping" }))).result).toEqual(
      {},
    );
  });

  it("refuses a foreign Origin, a wrong content type and a non-POST method", async () => {
    const app = createApp();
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
    const app = createApp();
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
    const app = createApp();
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
    const app = createApp({ seen });
    const method = await rpc(app, { jsonrpc: "2.0", id: 1, method: "prompts/list" });
    expect(await json(method)).toMatchObject({ error: { code: -32601 } });

    const tool = await rpc(app, toolCall("commerce.orders.delete", {}));
    expect(await json(tool)).toMatchObject({ error: { code: -32602 }, id: 1 });
    expect(seen).toEqual([]);
  });
});

describe("MCP tools/call authorization", () => {
  it("denies a call the capability policy denies, as a 403 JSON-RPC error", async () => {
    const seen: SeenCall[] = [];
    const app = createApp({ seen });
    const response = await rpc(
      app,
      toolCall("commerce.orders.get", { orderId: "00000000-0000-4000-8000-000000000001" }),
      { authorization: `Bearer ${jwt("user-1", "customer")}` },
    );
    expect(response.status).toBe(403);
    expect(await json(response)).toMatchObject({
      jsonrpc: "2.0",
      error: { code: -32002, message: "Forbidden" },
    });
    expect(seen).toEqual([]);
  });

  it("requires authentication when the capability is not public", async () => {
    const app = createApp();
    const response = await rpc(app, toolCall("commerce.orders.get", {}));
    expect(response.status).toBe(401);
    expect(await json(response)).toMatchObject({ error: { code: -32001 } });
  });

  it("refuses a token whose actor is not a member of the resolved organization", async () => {
    const seen: SeenCall[] = [];
    const app = createApp({
      seen,
      membership: async (orgId, actorId) => orgId === "org-a" && actorId === "user-a",
    });
    const response = await rpc(app, toolCall("commerce.orders.cancel", { orderId: "order-1" }), {
      authorization: `Bearer ${jwt("user-a", "commerce:operator")}`,
      "x-test-org": "org-b",
    });
    expect(response.status).toBe(403);
    expect(await json(response)).toMatchObject({ error: { code: -32002 } });
    expect(seen).toEqual([]);
  });

  it("refuses a request whose token subject and signed edge actor disagree", async () => {
    const seen: SeenCall[] = [];
    const app = createApp({ seen });
    const response = await rpc(app, toolCall("commerce.orders.get", {}), {
      authorization: `Bearer ${jwt("user-1", "commerce:viewer")}`,
      "x-test-user": "someone-else",
    });
    expect(response.status).toBe(401);
    expect(await json(response)).toMatchObject({ error: { code: -32001 } });
    expect(seen).toEqual([]);
  });

  it("admits a publishable-key caller to a public capability only with the key and an explicit key", async () => {
    const seen: SeenCall[] = [];
    const app = createApp({ seen });
    const without = await rpc(app, toolCall("commerce.checkout", { instanceId: "cart-1" }));
    expect(without.status).toBe(401);

    // A command from an anonymous caller must name its own idempotency key: the server cannot tell
    // two anonymous callers with identical content apart. It is a protocol error (invalid params).
    const anonymousNoKey = await rpc(app, toolCall("commerce.checkout", { instanceId: "cart-1" }), {
      "x-publishable-key": "public-key",
    });
    expect(anonymousNoKey.status).toBe(200);
    expect(await json(anonymousNoKey)).toMatchObject({
      error: {
        code: -32602,
        message: "Anonymous command calls require an explicit idempotency key",
      },
    });

    const withKey = await rpc(
      app,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "commerce.checkout",
          arguments: { instanceId: "cart-1" },
          _meta: { "noname/idempotency-key": "walk-checkout-1" },
        },
      },
      { "x-publishable-key": "public-key" },
    );
    expect(withKey.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.actorId).toBeUndefined();
  });

  it("scopes the call to the edge-resolved organization, not to the tool arguments", async () => {
    const seen: SeenCall[] = [];
    const app = createApp({ seen });
    const response = await rpc(
      app,
      toolCall("commerce.orders.get", { orderId: "order-1", orgId: "org-other" }),
      {
        authorization: `Bearer ${jwt("operator-1", "commerce:viewer")}`,
        "x-test-org": "org-b",
      },
    );
    expect(response.status).toBe(200);
    expect(seen[0]).toMatchObject({ orgId: "org-b", actorId: "operator-1" });
    const body = (await json(response)).result as { content: Array<{ text: string }> };
    expect(JSON.parse(body.content[0]?.text ?? "{}")).toMatchObject({
      orgId: "org-b",
      input: { orgId: "org-other" },
    });
  });

  it("executes a command once for an identical retried call", async () => {
    const seen: SeenCall[] = [];
    const app = createApp({ seen });
    const headers = { authorization: `Bearer ${jwt("operator-1", "commerce:operator")}` };
    const body = toolCall("commerce.orders.cancel", {
      orderId: "00000000-0000-4000-8000-000000000001",
      expectedRevision: 2,
      reason: "customer request",
    });
    const first = await rpc(app, body, headers);
    const second = await rpc(app, body, headers);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(await json(first)).toEqual(await json(second));
  });

  it("honours the _meta idempotency key the way the HTTP header is honoured", async () => {
    const seen: SeenCall[] = [];
    const app = createApp({ seen });
    const headers = { authorization: `Bearer ${jwt("operator-1", "commerce:operator")}` };
    const call = (id: number, reason: string) => ({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: "commerce.orders.cancel",
        arguments: { orderId: "order-1", expectedRevision: 2, reason },
        _meta: { "noname/idempotency-key": "walk-key-1" },
      },
    });
    await rpc(app, call(1, "first reason"), headers);
    const conflicted = await rpc(app, call(2, "second reason"), headers);
    expect(conflicted.status).toBe(409);
    expect(await json(conflicted)).toMatchObject({ error: { code: -32009 } });
    expect(seen).toHaveLength(1);
  });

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
    const app = createApp({ registry });
    const response = await rpc(app, toolCall("demo.validate", {}), {
      authorization: `Bearer ${jwt("user-1", "admin")}`,
    });
    expect(await json(response)).toMatchObject({ error: { code: -32602 } });
  });
});

describe("capability audit parity between transports", () => {
  it("records the same event for an HTTP call and an MCP call of one capability", async () => {
    const events: CapabilityCallAuditEvent[] = [];
    const app = createApp({ audit: (event) => events.push(event) });
    // The edge signs `x-user-id: ""` on a public route and forwards the bearer; the actor must be
    // the same on both transports, which is what this test now models.
    const headers = {
      authorization: `Bearer ${jwt("user-1", "commerce:viewer")}`,
      "x-test-org": "org-1",
    };

    const http = await app.request("/api/capabilities/commerce.orders.get", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ input: { orderId: "order-1" } }),
    });
    expect(http.status).toBe(200);

    const mcp = await rpc(app, toolCall("commerce.orders.get", { orderId: "order-1" }), headers);
    expect(mcp.status).toBe(200);

    const strip = (event: CapabilityCallAuditEvent) => ({
      ...event,
      surface: undefined,
      requestId: undefined,
      // AR-B1: the actor record carries the transport channel, which is surface-specific like the
      // field above; everything else about the call must match across transports.
      actor: event.actor ? { ...event.actor, channel: undefined } : undefined,
    });
    expect(events).toHaveLength(2);
    expect(events[0]?.surface).toBe("http");
    expect(events[1]?.surface).toBe("mcp");
    expect(strip(events[0] as CapabilityCallAuditEvent)).toEqual(
      strip(events[1] as CapabilityCallAuditEvent),
    );
    expect(events[1]).toMatchObject({
      orgId: "org-1",
      actorId: "user-1",
      capability: "commerce.orders.get",
      outcome: "allowed",
      status: 200,
    });
  });

  it("records a denied MCP call as a denial with the response status", async () => {
    const events: CapabilityCallAuditEvent[] = [];
    const app = createApp({ audit: (event) => events.push(event) });
    const response = await rpc(app, toolCall("commerce.orders.get", {}), {
      authorization: `Bearer ${jwt("user-1", "customer")}`,
    });
    expect(response.status).toBe(403);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      capability: "commerce.orders.get",
      surface: "mcp",
      outcome: "denied",
      status: 403,
    });
  });

  it("does not write the tamper-evident chain for a denial before identity", async () => {
    const events: CapabilityCallAuditEvent[] = [];
    const app = createApp({ audit: (event) => events.push(event) });
    const response = await rpc(app, toolCall("commerce.orders.get", {}));
    expect(response.status).toBe(401);
    // A public endpoint must not let anyone append to a tenant's chain: the denial is counted
    // (`noname_capability_denials_total`) instead of audited.
    expect(events).toEqual([]);
  });
});

describe("MCP capability actor context (AR-B1)", () => {
  it("hands the MCP call's actor and channel to the handler", async () => {
    let seen: CapabilityContext | undefined;
    const registry = createCapabilityRegistry(
      capabilityEntries({
        "commerce.orders.search": {
          kind: "query",
          permission: COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
          handler: async (_input, context) => {
            seen = context;
            return { ok: true };
          },
        },
      }),
    );
    const app = createApp({ registry, membership: async () => true });
    const response = await rpc(app, toolCall("commerce.orders.search", {}), {
      authorization: `Bearer ${jwt("analyst-1", "analyst", "commerce:viewer")}`,
      "x-test-org": "org-1",
    });

    expect(response.status).toBe(200);
    expect(seen?.actor).toEqual({ userId: "analyst-1", channel: "mcp" });
  });
});
