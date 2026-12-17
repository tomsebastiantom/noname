import { audienceRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { ORG_ID_KEY, USER_ID_KEY } from "../../../../platform/org";
import { createAudienceDefinitionRoutes } from "./definitions";

/**
 * Route-level contract test for the audience read path (CON-03).
 *
 * The service returns `Date`s; the contract declares strings. Parsing before serialization would throw on every request — the
 * same defect the flags list route had — so this drives the real handlers and asserts the wire payload, not the domain object.
 */
const { denyUnlessMock } = vi.hoisted(() => ({ denyUnlessMock: vi.fn() }));
vi.mock("../../../../kernel/auth/http/deny-unless", () => ({ denyUnless: denyUnlessMock }));

function definition(overrides: Record<string, unknown> = {}) {
  return {
    id: "aud-1",
    orgId: "org-1",
    key: "recent_buyer",
    status: "active",
    activeVersion: 1,
    createdAt: new Date("2026-11-30T10:00:00.000Z"),
    updatedAt: new Date("2026-11-30T10:00:00.000Z"),
    versions: [
      {
        orgId: "org-1",
        audienceKey: "recent_buyer",
        version: 1,
        activityType: "order",
        activityVersion: 1,
        condition: { any: [{ field: "orderCount", operator: "gte", value: 1 }] },
        action: "assign",
        expiry: { afterMs: 86_400_000 },
        status: "active",
        createdBy: "user-1",
        createdAt: new Date("2026-11-30T10:00:00.000Z"),
        activatedAt: new Date("2026-11-30T11:00:00.000Z"),
      },
    ],
    ...overrides,
  };
}

function app(service: Record<string, unknown>) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    c.set(USER_ID_KEY, "user-1");
    denyUnlessMock.mockResolvedValue(undefined);
    await next();
  });
  routes.route("/api/audiences", createAudienceDefinitionRoutes(service as never));
  routes.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json(
        { error: error.message, code: error.code, details: error.details },
        error.httpStatus,
      );
    }
    throw error;
  });
  return routes;
}

async function data(response: Response): Promise<unknown> {
  return ((await response.json()) as { data: unknown }).data;
}

describe("audience read routes satisfy their descriptors", () => {
  it("serializes dates before validating the definition list", async () => {
    const routes = app({
      listDefinitions: vi.fn(async () => ({ items: [definition()], nextCursor: null })),
    });

    const response = await routes.request("/api/audiences/definitions");
    const payload = await data(response);

    expect(response.status).toBe(200);
    expect(audienceRouteTable.list.response.safeParse(payload).success).toBe(true);
    expect((payload as { items: Array<Record<string, unknown>> }).items[0]?.createdAt).toBe(
      "2026-11-30T10:00:00.000Z",
    );
  });

  it("answers a single definition with the by-key descriptor's shape", async () => {
    const routes = app({ getDefinition: vi.fn(async () => definition()) });

    const response = await routes.request("/api/audiences/definitions/recent_buyer");

    expect(response.status).toBe(200);
    expect(audienceRouteTable.byKey.response.safeParse(await data(response)).success).toBe(true);
  });

  it("rejects a definition whose nested condition drifted", async () => {
    const driftedVersion = {
      ...definition().versions[0],
      condition: { any: [{ field: "orderCount", operator: "gteOrMore", value: 1 }] },
    };
    const routes = app({
      getDefinition: vi.fn(async () => definition()),
      listVersions: vi.fn(async () => ({ items: [driftedVersion], nextCursor: null })),
    });

    const response = await routes.request("/api/audiences/definitions/recent_buyer/versions");
    const payload = (await response.json()) as { code?: string };

    // On the parent this returned 200 and the client cast it.
    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });
});

describe("audience expiry and write routes", () => {
  it("keeps the revocation trigger instead of stripping it", () => {
    // zod strips unknown keys by default, so a narrower schema silently turned "revoke when X happens" into "never revoke".
    const withTrigger = definition({
      versions: [
        {
          ...definition().versions[0],
          expiry: {
            untilRevoked: true,
            revokedBy: {
              activityType: "order",
              activityVersion: 1,
              condition: { field: "orderCount", operator: "gte", value: 3 },
            },
          },
        },
      ],
    });

    const parsed = audienceRouteTable.versions.response.parse(
      JSON.parse(JSON.stringify({ items: withTrigger.versions, nextCursor: null })),
    );

    expect(parsed.items[0]?.expiry).toHaveProperty("revokedBy");
  });

  it("accepts the empty expiry that remove actions use", () => {
    const removal = definition({
      versions: [{ ...definition().versions[0], action: "remove", expiry: {} }],
    });

    expect(
      audienceRouteTable.versions.response.safeParse(
        JSON.parse(JSON.stringify({ items: removal.versions, nextCursor: null })),
      ).success,
    ).toBe(true);
  });

  it("validates a status change against the summary descriptor, not the read one", async () => {
    // `setStatus` returns a definition without `versions`; parsing it against the by-key schema rejected every call.
    const { versions: _dropped, ...summary } = definition();
    const routes = app({ setStatus: vi.fn(async () => summary) });

    const response = await routes.request("/api/audiences/definitions/recent_buyer/disable", {
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(audienceRouteTable.disable.response.safeParse(await data(response)).success).toBe(true);
  });
});

describe("audience version creation validates its body", () => {
  it("rejects an activity type that is not a string, with a coded 400", async () => {
    // The finding's own evidence: this handler cast `activityType as string`, so a number reached the domain.
    const routes = app({ createVersion: vi.fn() });

    const response = await routes.request("/api/audiences/definitions/recent_buyer/versions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        activityType: 42,
        activityVersion: 1,
        condition: { field: "x", operator: "exists" },
        action: "assign",
        expiry: { afterMs: 1000 },
      }),
    });
    const payload = (await response.json()) as { code?: string; error?: string };

    expect(response.status).toBe(400);
    expect(payload.code).toBe("VALIDATION_ERROR");
  });

  it("accepts a well-formed body and passes it through validated", async () => {
    const createVersion = vi.fn(async (_org: string, _key: string, input: unknown) => ({
      ...definition().versions[0],
      ...(input as object),
    }));
    const routes = app({ createVersion });

    const response = await routes.request("/api/audiences/definitions/recent_buyer/versions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        activityType: "order",
        activityVersion: 2,
        condition: { any: [{ field: "orderCount", operator: "gte", value: 2 }] },
        action: "assign",
        expiry: { afterMs: 86_400_000 },
      }),
    });

    expect(response.status).toBe(201);
    expect(createVersion).toHaveBeenCalledWith(
      "org-1",
      "recent_buyer",
      expect.objectContaining({ activityType: "order", activityVersion: 2 }),
    );
  });
});

describe("experience bindings satisfy their descriptors", () => {
  function binding(overrides: Record<string, unknown> = {}) {
    return {
      id: "bind-1",
      orgId: "org-1",
      audienceKey: "recent_buyer",
      version: 1,
      pageKey: "home",
      locale: null,
      schemaId: "schema-1",
      variantId: "variant-1",
      goalEvent: "purchase",
      attributionWindowDays: 7,
      status: "active",
      createdBy: "user-1",
      createdAt: new Date("2026-11-30T10:00:00.000Z"),
      activatedAt: null,
      ...overrides,
    };
  }

  it("serializes the binding list into the wire shape", async () => {
    const routes = app({
      listBindings: vi.fn(async () => ({ items: [binding()], nextCursor: null })),
    });

    const response = await routes.request(
      "/api/audiences/definitions/recent_buyer/experience-bindings",
    );
    const payload = await data(response);

    expect(response.status).toBe(200);
    expect(audienceRouteTable.listExperienceBindings.response.safeParse(payload).success).toBe(
      true,
    );
    expect((payload as { items: Array<Record<string, unknown>> }).items[0]?.createdAt).toBe(
      "2026-11-30T10:00:00.000Z",
    );
  });

  it("rejects a binding body with a missing page key", async () => {
    // On the parent the hand-copied body passed `undefined` straight to the service.
    const routes = app({ createBinding: vi.fn() });

    const response = await routes.request(
      "/api/audiences/definitions/recent_buyer/experience-bindings",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          schemaId: "schema-1",
          variantId: "variant-1",
          goalEvent: "purchase",
          attributionWindowDays: 7,
        }),
      },
    );
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(400);
    expect(payload.code).toBe("VALIDATION_ERROR");
  });

  it("rejects a status the contract does not declare on activation", async () => {
    const routes = app({ activateBinding: vi.fn(async () => binding({ status: "paused" })) });

    const response = await routes.request(
      "/api/audiences/definitions/recent_buyer/experience-bindings/1/activate",
      { method: "POST" },
    );
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });
});

describe("attribution window bounds", () => {
  it("accepts a fractional window, which the column stores", async () => {
    // The first schema required an integer; the column is numeric(14,12) and the normalizer preserves fractions.
    const routes = app({
      createBinding: vi.fn(async () => ({
        id: "bind-1",
        orgId: "org-1",
        audienceKey: "recent_buyer",
        version: 1,
        pageKey: "home",
        locale: null,
        schemaId: "schema-1",
        variantId: "variant-1",
        goalEvent: "purchase",
        attributionWindowDays: 2.5,
        status: "draft",
        createdBy: "user-1",
        createdAt: new Date("2026-11-30T10:00:00.000Z"),
        activatedAt: null,
      })),
    });

    const response = await routes.request(
      "/api/audiences/definitions/recent_buyer/experience-bindings",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pageKey: "home",
          schemaId: "schema-1",
          variantId: "variant-1",
          goalEvent: "purchase",
          attributionWindowDays: 2.5,
        }),
      },
    );

    expect(response.status).toBe(201);
  });

  it("rejects a window beyond the shared maximum with a coded 400, not the domain's bare error", async () => {
    const routes = app({ createBinding: vi.fn() });

    const response = await routes.request(
      "/api/audiences/definitions/recent_buyer/experience-bindings",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pageKey: "home",
          schemaId: "schema-1",
          variantId: "variant-1",
          goalEvent: "purchase",
          attributionWindowDays: 31,
        }),
      },
    );
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(400);
    expect(payload.code).toBe("VALIDATION_ERROR");
  });
});

describe("version validation body", () => {
  it("rejects a sample whose occurredAt is not a date", async () => {
    // Before this the route cast the sample: the registry then crashed on `occurredAt.getTime`, surfaced as a leaked 400.
    const routes = app({ validateVersion: vi.fn() });

    const response = await routes.request(
      "/api/audiences/definitions/recent_buyer/versions/1/validate",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sample: {
            activityId: "act-1",
            type: "order",
            version: 1,
            occurredAt: "not-a-date",
            facts: {},
          },
        }),
      },
    );
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(400);
    expect(payload.code).toBe("VALIDATION_ERROR");
  });

  it("passes a valid sample through as a Date, without a cast", async () => {
    const validateVersion = vi.fn(async () => ({ valid: true, matches: true }));
    const routes = app({ validateVersion });

    const response = await routes.request(
      "/api/audiences/definitions/recent_buyer/versions/1/validate",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sample: {
            activityId: "act-1",
            type: "order",
            version: 1,
            occurredAt: "2026-11-30T10:00:00.000Z",
            facts: { orderTotal: 42 },
          },
        }),
      },
    );

    expect(response.status).toBe(200);
    const sample = validateVersion.mock.calls[0]?.[3] as { occurredAt?: unknown; orgId?: string };
    expect(sample.occurredAt).toBeInstanceOf(Date);
    expect(sample.orgId).toBe("org-1");
  });

  it("rejects a key that the domain would refuse", async () => {
    const routes = app({ createDefinition: vi.fn() });

    const response = await routes.request("/api/audiences/definitions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "Not A Key" }),
    });
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(400);
    expect(payload.code).toBe("VALIDATION_ERROR");
  });
});

describe("version validate and activate responses", () => {
  it("rejects a validation report whose flag is not a boolean", async () => {
    // The descriptor used to be absent, so this report reached the caller unchecked.
    const routes = app({ validateVersion: vi.fn(async () => ({ valid: "yes" })) });

    const response = await routes.request(
      "/api/audiences/definitions/recent_buyer/versions/1/validate",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
    );
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });

  it("rejects an activated version missing its audience key", async () => {
    const routes = app({
      activateVersion: vi.fn(async () => ({ version: 1, status: "active" })),
    });

    const response = await routes.request(
      "/api/audiences/definitions/recent_buyer/versions/1/activate",
      { method: "POST" },
    );
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });
});
