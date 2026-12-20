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
import { registerFormCapabilities } from "../../forms";
import { createMcpRoutes, MCP_ENDPOINT_PATH } from "../../mcp";
import {
  FIRST_SLICE_AGENT_CAPABILITY_NAMES,
  firstSliceAgentCapabilityAuthorityRegistry,
} from "./first-slice";
import { createMemoryCapabilityIdempotencyStore } from "./fixtures";

/**
 * AR-B2: the internal-only first-slice capabilities are not reachable over HTTP or MCP.
 *
 * B1 made `exposure` declarative; the HTTP route and MCP `tools/list` still list every
 * capability in the registry they are given. The proof is therefore structural: the global
 * registry the transports receive (the commerce contribution plus the forms registrations,
 * exactly as bootstrap builds it) never contains the internal names, and the same registry
 * answers "not found" for them on both transports. The internal metadata registry is a distinct
 * object passed only to the agent run-authority derivation.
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

function appFor(registry: CapabilityRegistry) {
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
      tenantSettings: { get: async () => ({ publishableKey: "public-key" }) } as never,
      idempotency: createMemoryCapabilityIdempotencyStore(),
      isExtensionInstalled: async () => true,
      membership: async () => true,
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
  return app;
}

async function rpc(app: Hono, body: unknown) {
  return app.request(MCP_ENDPOINT_PATH, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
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

  it("MCP tools/list never offers the internal capabilities", async () => {
    const app = appFor(globalRegistry());
    const response = await rpc(app, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result?: { tools?: Array<{ name: string }> };
    };
    const names = (body.result?.tools ?? []).map((tool) => tool.name);
    expect(names).toContain("commerce.orders.search");
    expect(names).toContain("forms.render");
    for (const name of INTERNAL_NAMES) expect(names, name).not.toContain(name);
  });

  it("MCP tools/call refuses an internal capability as an unknown capability", async () => {
    const app = appFor(globalRegistry());
    const response = await rpc(app, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "documents.read", arguments: { documentId: "doc-1" } },
    });
    const body = (await response.json()) as { error?: { message?: string } };
    expect(body.error?.message).toMatch(/not found/i);
  });

  it("the HTTP capability route refuses an internal capability as not found", async () => {
    const app = appFor(globalRegistry());
    const response = await app.request("/api/capabilities/documents.read", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { documentId: "doc-1" } }),
    });
    expect(response.status).toBe(404);
  });
});
