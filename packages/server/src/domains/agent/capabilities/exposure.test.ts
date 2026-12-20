import { PERMISSIONS } from "@noname/auth";
import { COMMERCE_CAPABILITY_NAMES } from "@noname/verticals/commerce";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { registerCapabilityRoutes } from "../../capabilities";
import {
  type CapabilityRegistry,
  capabilityEntries,
  createCapabilityRegistry,
} from "../../capabilities/registry";
import { createExternalConnectionService } from "../../external-connections/service";
import { createMemoryExternalConnectionStore } from "../../external-connections/store";
import { registerFormCapabilities } from "../../forms";
import { createMcpRoutes, MCP_ENDPOINT_PATH } from "../../mcp";
import {
  FIRST_SLICE_AGENT_CAPABILITY_NAMES,
  firstSliceAgentCapabilityAuthorityRegistry,
} from "./first-slice";
import { createMemoryCapabilityIdempotencyStore } from "./fixtures";

/**
 * AR-B2/AR-B3: the internal-only first-slice capabilities are not reachable over HTTP or MCP, and (B3) MCP
 * additionally requires an explicit external connection grant filtered by exposure and current user permissions.
 *
 * The global registry the transports receive never contains the internal names. B3's connection service rejects an
 * attempt to grant one as unknown, and MCP lists/calls only the explicitly granted external capabilities.
 */

const INTERNAL_NAMES = Object.values(FIRST_SLICE_AGENT_CAPABILITY_NAMES);

/** The global capability surface bootstrap registers: commerce, then the public form capabilities. */
function globalRegistry(): CapabilityRegistry {
  const registry = createCapabilityRegistry(
    capabilityEntries(
      Object.fromEntries(
        COMMERCE_CAPABILITY_NAMES.map((name) => [
          name,
          {
            kind: "query" as const,
            permission: PERMISSIONS.STOREFRONT_VIEW,
            handler: async () => ({ ok: true }),
          },
        ]),
      ),
    ),
  );
  registerFormCapabilities(registry, { submissions: {} as never, emit: () => {} });
  return registry;
}

async function appFor(registry: CapabilityRegistry) {
  const store = createMemoryExternalConnectionStore();
  const service = createExternalConnectionService({
    store,
    registry,
    isExtensionInstalled: async () => true,
    currentPermissions: async (_orgId) => [
      ...new Set(
        registry
          .names()
          .map((name) => registry.definition(name)?.permission)
          .filter((permission): permission is string => typeof permission === "string"),
      ),
    ],
    audit: () => {},
  });
  const { token } = await service.create({
    orgId: "org-1",
    userId: "user-1",
    label: "exposure test",
    grants: ["commerce.orders.search"],
  });
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    c.set("userId", "");
    c.set("requestId", "req-1");
    await next();
  });
  app.route(
    MCP_ENDPOINT_PATH,
    createMcpRoutes({
      registry,
      idempotency: createMemoryCapabilityIdempotencyStore(),
      isExtensionInstalled: async () => true,
      externalConnections: service,
      currentPermissions: async () => [
        ...new Set(
          registry
            .names()
            .map((name) => registry.definition(name)?.permission)
            .filter((permission): permission is string => typeof permission === "string"),
        ),
      ],
    }),
  );
  const capabilityRoutes = new Hono();
  registerCapabilityRoutes(
    capabilityRoutes,
    registry,
    { get: async () => ({ publishableKey: "public-key" }) } as never,
    createMemoryCapabilityIdempotencyStore(),
    { isExtensionInstalled: async () => true, membership: async () => true },
  );
  app.route("/api/capabilities", capabilityRoutes);
  return { app, service, token };
}

async function rpc(app: Hono, body: unknown, token?: string): Promise<Response> {
  return app.request(MCP_ENDPOINT_PATH, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe("internal-only agent capabilities have no HTTP/MCP exposure", () => {
  it("the transport registry contains the commerce/forms surface and none of the internal names", () => {
    const registry = globalRegistry();
    expect(registry.names()).toEqual(
      expect.arrayContaining(["commerce.orders.search", "forms.render"]),
    );
    for (const name of INTERNAL_NAMES) expect(registry.definition(name), name).toBeUndefined();
    // The authority view is a separate registry, not an addition to the transport one.
    const internal = firstSliceAgentCapabilityAuthorityRegistry();
    for (const name of INTERNAL_NAMES) expect(internal.definition(name), name).toBeDefined();
  });

  it("an external connection cannot be granted an internal-only or unregistered capability", async () => {
    const registry = globalRegistry();
    const service = createExternalConnectionService({
      store: createMemoryExternalConnectionStore(),
      registry,
      isExtensionInstalled: async () => true,
      currentPermissions: async () => [PERMISSIONS.STOREFRONT_VIEW],
      audit: () => {},
    });
    for (const name of INTERNAL_NAMES) {
      await expect(
        service.create({
          orgId: "org-1",
          userId: "user-1",
          label: "internal",
          grants: [name],
        }),
      ).rejects.toMatchObject({ code: "EXTERNAL_CONNECTION_UNKNOWN_CAPABILITY" });
    }
    // A registered internal-exposure capability is rejected rather than silently omitted.
    const internalRegistry = createCapabilityRegistry(
      capabilityEntries({
        "demo.internal": {
          kind: "query",
          permission: PERMISSIONS.STOREFRONT_VIEW,
          exposure: "internal",
          handler: async () => ({ ok: true }),
        },
      }),
    );
    const internalService = createExternalConnectionService({
      store: createMemoryExternalConnectionStore(),
      registry: internalRegistry,
      isExtensionInstalled: async () => true,
      currentPermissions: async () => [PERMISSIONS.STOREFRONT_VIEW],
      audit: () => {},
    });
    await expect(
      internalService.create({
        orgId: "org-1",
        userId: "user-1",
        label: "internal",
        grants: ["demo.internal"],
      }),
    ).rejects.toMatchObject({ code: "EXTERNAL_CONNECTION_CAPABILITY_NOT_EXTERNAL" });
  });

  it("MCP tools/list never offers the internal capabilities", async () => {
    const { app, token } = await appFor(globalRegistry());
    const response = await rpc(
      app,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      },
      token,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result?: { tools?: Array<{ name: string }> };
    };
    const names = (body.result?.tools ?? []).map((tool) => tool.name);
    expect(names).toContain("commerce.orders.search");
    expect(names).not.toContain("forms.render");
    for (const name of INTERNAL_NAMES) expect(names, name).not.toContain(name);
  });

  it("MCP tools/call refuses an internal capability as an unknown capability", async () => {
    const { app, token } = await appFor(globalRegistry());
    const response = await rpc(
      app,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "documents.read", arguments: { documentId: "doc-1" } },
      },
      token,
    );
    const body = (await response.json()) as { error?: { message?: string } };
    expect(body.error?.message).toMatch(/not found/i);
  });

  it("the HTTP capability route refuses an internal capability as not found", async () => {
    const { app } = await appFor(globalRegistry());
    const response = await app.request("/api/capabilities/documents.read", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { documentId: "doc-1" } }),
    });
    expect(response.status).toBe(404);
  });
});
