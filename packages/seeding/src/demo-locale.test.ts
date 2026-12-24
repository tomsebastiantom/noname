import { describe, expect, it, vi } from "vitest";
import { DEMO_SITE_DEFAULT_LOCALE, demoLocaleInitialSet } from "./demo-locale";

vi.mock("dotenv", () => ({ config: vi.fn() }));
vi.mock("dotenv/config", () => ({}));

// Module-scope identity is resolved at import (SEED_API_BASE), so set it before loading the profile.
process.env.API_BASE = "http://api.seed.test";
process.env.ZITADEL_DEMO_ORG_ID = "org-demo";
process.env.WORKER_SERVER_SECRET = "seed-test-secret";
delete process.env.ZITADEL_CLIENT_ID;

const { runDemoLocaleSeed, runDemoSchemaCheck } = await import("./profiles/platform/index");
const { seedStepsFor } = await import("./seed-steps");

function jsonResponse(data: unknown, status = 200) {
  return Response.json({ data }, { status });
}

describe("demo locale fixture", () => {
  it("pins the explicit demo default", () => {
    expect(DEMO_SITE_DEFAULT_LOCALE).toBe("en-US");
    expect(demoLocaleInitialSet()).toEqual({
      locales: ["en-US"],
      defaultLocale: "en-US",
      missingLocalePolicy: "not_found",
    });
    // A fresh copy each call: a caller mutating the list cannot drift the fixture.
    const first = demoLocaleInitialSet();
    first.locales.push("fr-CA");
    expect(demoLocaleInitialSet().locales).toEqual(["en-US"]);
  });

  it("orders demo-locale after platform and before demo-directory and commerce", () => {
    const platform = seedStepsFor("platform");
    expect(platform).not.toBeNull();
    const ids = platform?.map((step) => step.id);
    expect(ids).toEqual(["platform", "demo-locale", "demo-directory", "demo-verify", "llm"]);
    expect(ids?.indexOf("demo-locale")).toBeLessThan(ids?.indexOf("demo-directory") ?? -1);
    const locale = platform?.find((step) => step.id === "demo-locale");
    expect(locale?.dependsOn).toEqual(["platform"]);
    const directory = platform?.find((step) => step.id === "demo-directory");
    expect(directory?.dependsOn).toEqual(["platform", "demo-locale"]);
    // The readiness-gated schema assertion runs only after the directory row and default exist.
    const verify = platform?.find((step) => step.id === "demo-verify");
    expect(verify?.dependsOn).toEqual(["demo-directory"]);

    const full = seedStepsFor("full");
    const fullIds = full?.map((step) => step.id);
    expect(fullIds).toEqual([
      "platform",
      "demo-locale",
      "demo-directory",
      "demo-verify",
      "llm",
      "commerce",
    ]);
    expect(fullIds?.indexOf("demo-locale")).toBeLessThan(fullIds?.indexOf("commerce") ?? -1);
    const commerce = full?.find((step) => step.id === "commerce");
    expect(commerce?.dependsOn).toEqual(["platform", "demo-locale", "demo-directory"]);

    expect(seedStepsFor("commerce")?.map((step) => step.id)).toEqual(["commerce"]);
    expect(seedStepsFor("bogus")).toBeNull();
  });
});

describe("runDemoLocaleSeed", () => {
  it("initializes an unconfigured tenant once and reads the persisted default back", async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    let configured = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url, method, body });
        if (method === "PUT") {
          configured = true;
          return jsonResponse({ locales: ["en-US"], defaultLocale: "en-US" });
        }
        return jsonResponse({
          locales: configured ? ["en-US"] : [],
          defaultLocale: configured ? "en-US" : null,
          missingLocalePolicy: "not_found",
        });
      }),
    );

    await runDemoLocaleSeed();

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET http://api.seed.test/api/documents/tenant_settings/locales",
      "PUT http://api.seed.test/api/documents/tenant_settings/locales",
      "GET http://api.seed.test/api/documents/tenant_settings/locales",
    ]);
    expect(calls[1]?.body).toEqual(demoLocaleInitialSet());
    vi.unstubAllGlobals();
  });

  it("leaves an already-configured tenant untouched (initial-set semantics on re-run)", async () => {
    const methods: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        methods.push(init?.method ?? "GET");
        return jsonResponse({
          locales: ["fr-CA", "en-US"],
          defaultLocale: "fr-CA",
          missingLocalePolicy: "not_found",
        });
      }),
    );

    await runDemoLocaleSeed();

    expect(methods).toEqual(["GET"]);
    vi.unstubAllGlobals();
  });

  it("fails loudly when the write did not persist an explicit default", async () => {
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? "GET") === "PUT") {
          return jsonResponse({ locales: ["en-US"], defaultLocale: "en-US" });
        }
        reads += 1;
        return jsonResponse({
          locales: reads === 1 ? [] : ["en-US"],
          defaultLocale: null,
          missingLocalePolicy: "not_found",
        });
      }),
    );

    await expect(runDemoLocaleSeed()).rejects.toThrow(/did not persist an explicit default/);
    vi.unstubAllGlobals();
  });
});

describe("runDemoSchemaCheck", () => {
  it("reads the readiness-gated edge schema for the demo storefront", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) =>
      jsonResponse({ layout: { root: "main" }, requestContext: { locale: "en-US" } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await runDemoSchemaCheck({
      profile: "platform",
      runId: "test",
      now: new Date(),
      logger: { log: () => undefined },
      metadata: {},
      storeSlug: "yogastore",
    });

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "http://api.seed.test/api/edge/schema/yogastore?url=%2F",
    );
    vi.unstubAllGlobals();
  });

  it("fails when the edge returns no layout (e.g. the readiness gate answered 404)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ error: "not found" }, 404)),
    );
    await expect(
      runDemoSchemaCheck({
        profile: "platform",
        runId: "test",
        now: new Date(),
        logger: { log: () => undefined },
        metadata: {},
        storeSlug: "yogastore",
      }),
    ).rejects.toThrow();
    vi.unstubAllGlobals();
  });
});
