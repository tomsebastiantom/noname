import { PERMISSIONS, type PermissionKey } from "@noname/auth";
import { type LlmUsageBucket, llmPath, llmPlatformRouteTable } from "@noname/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createVaultSecretStore } from "../adapters/vault";
import { processLlmRefreshJob } from "../refresh-job";
import { byokCredential, credential, platformPolicy, ref, usageRow } from "../testing/fixtures";
import {
  createPlatformHarness,
  ORG_ONE,
  ORG_TWO,
  OTHER_ORG_PROVIDER,
  PLATFORM_OPERATOR_PERMISSIONS,
  PLATFORM_ORG,
  PLATFORM_PROVIDER,
  readJson,
  scriptedModelFetch,
} from "./test-harness.test-helper";

const OPERATOR = "operator-1";
const SECRET = "sk-platform-super-secret-9876";
const ROTATED_SECRET = "sk-platform-rotated-0000";
/** Real credential ids are UUIDs (Postgres `uuid` columns); scope-isolation tests seed this one. */
const BYOK_CREDENTIAL_ID = "33333333-3333-4333-8333-333333333333";

const authState = vi.hoisted(() => ({
  operator: null as null | {
    userId: string;
    roles: string[];
    permissions: PermissionKey[];
  },
  failureStatus: 403 as 401 | 403,
}));

vi.mock("../../auth/http/middleware", () => ({
  requirePlatformOperator: vi.fn(async () => {
    const operator = authState.operator;
    if (!operator) {
      return new Response(
        JSON.stringify({
          error: authState.failureStatus === 401 ? "Authentication required" : "Forbidden",
        }),
        {
          status: authState.failureStatus,
          headers: { "content-type": "application/json" },
        },
      );
    }
    return operator;
  }),
  requireAuthenticatedActor: vi.fn(async () => {
    return new Response(JSON.stringify({ error: "Authentication required" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }),
  requireHumanPermission: vi.fn(),
  requirePermission: vi.fn(),
}));

function signInOperator(
  permissions: readonly PermissionKey[] = PLATFORM_OPERATOR_PERMISSIONS,
  userId = OPERATOR,
) {
  authState.operator = {
    userId,
    roles: ["platform_operator"],
    permissions: [...permissions],
  };
}

beforeEach(() => {
  signInOperator();
  authState.failureStatus = 403;
});

interface TableCall {
  key: string;
  method: string;
  path: string;
  body?: unknown;
}

/** Every platform-table route as an HTTP call (table → router parity + guard matrices derive from this). */
function platformTableCalls(): TableCall[] {
  return Object.entries(llmPlatformRouteTable).map(([key, route]) => {
    let path = llmPath(route, {
      providerId: "prov-platform",
      credentialId: "cred-1",
      orgId: ORG_ONE,
    });
    if (key === "usage") path = `${path}?orgId=${ORG_ONE}`;
    return {
      key,
      method: route.method,
      path,
      ...(route.method === "GET" || route.method === "DELETE" ? {} : { body: {} }),
    };
  });
}

function call(
  h: ReturnType<typeof createPlatformHarness>,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  return h.app.request(`/api/platform/llm${path}`, {
    method,
    ...(body !== undefined
      ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
}

function bucketsByKey(buckets: LlmUsageBucket[]): Record<string, LlmUsageBucket> {
  return Object.fromEntries(buckets.map((bucket) => [bucket.key ?? "null", bucket]));
}

describe("platform LLM routes — authorization", () => {
  it("requires a platform operator (401 anonymous, 403 non-operator) on every route", async () => {
    const calls = platformTableCalls();
    expect(calls).toHaveLength(27);

    authState.failureStatus = 401;
    authState.operator = null;
    const anonymous = createPlatformHarness();
    for (const target of calls) {
      const res = await anonymous.app.request(target.path, {
        method: target.method,
        ...(target.body !== undefined
          ? { headers: { "content-type": "application/json" }, body: JSON.stringify(target.body) }
          : {}),
      });
      expect(res.status, `${target.key} ${target.method} ${target.path}`).toBe(401);
    }

    authState.failureStatus = 403;
    const nonOperator = createPlatformHarness();
    for (const target of calls) {
      const res = await nonOperator.app.request(target.path, {
        method: target.method,
        ...(target.body !== undefined
          ? { headers: { "content-type": "application/json" }, body: JSON.stringify(target.body) }
          : {}),
      });
      expect(res.status, `${target.key} ${target.method} ${target.path}`).toBe(403);
    }
    expect(nonOperator.auditEvents).toEqual([]);
    expect(nonOperator.storage.state.credentials.size).toBe(0);
  });

  it("refuses an operator missing platform:llm_manage on every route and never touches state", async () => {
    signInOperator([PERMISSIONS.PLATFORM_AUDIT_READ, PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE]);
    const h = createPlatformHarness();
    const calls = platformTableCalls();
    for (const target of calls) {
      const res = await h.app.request(target.path, {
        method: target.method,
        ...(target.body !== undefined
          ? { headers: { "content-type": "application/json" }, body: JSON.stringify(target.body) }
          : {}),
      });
      expect(res.status, `${target.key} ${target.method} ${target.path}`).toBe(403);
    }
    expect(h.auditEvents).toEqual([]);
    expect(h.storage.state.credentials.size).toBe(0);
    expect(h.storage.state.platformPolicy).toBeNull();
    expect(h.storage.state.platformOrgPolicies.size).toBe(0);
  });

  it("lets a platform operator holding platform:llm_manage through", async () => {
    const h = createPlatformHarness();
    const res = await call(h, "GET", "/providers");
    expect(res.status).toBe(200);
    expect((await readJson(res)).data.providers.map((p: { id: string }) => p.id)).toEqual([
      "prov-platform",
    ]);
  });
});

describe("platform LLM routes — providers", () => {
  it("lists, creates (trusted private base URL allowed) and updates platform providers with audit", async () => {
    const h = createPlatformHarness();
    const created = await call(h, "POST", "/providers", {
      name: "Platform LiteLLM",
      kind: "openai_compatible",
      baseUrl: "http://10.0.0.5:8080/v1",
    });
    expect(created.status).toBe(201);
    const provider = (await readJson(created)).data;
    expect(provider).toMatchObject({
      scope: "platform",
      orgId: null,
      name: "Platform LiteLLM",
      baseUrl: "http://10.0.0.5:8080/v1",
      status: "active",
    });
    expect(h.auditEvents).toEqual([
      expect.objectContaining({
        orgId: PLATFORM_ORG,
        action: "platform.llm.provider.created",
        actorType: "service",
        actorId: OPERATOR,
        subjectType: "llm.provider",
        subjectId: provider.id,
      }),
    ]);

    // Retirement is `status: "disabled"`; provider rows are never deleted so history stays attributable.
    const patched = await call(h, "PATCH", `/providers/${provider.id}`, {
      name: "Platform LiteLLM (retired)",
      status: "disabled",
    });
    expect(patched.status).toBe(200);
    expect((await readJson(patched)).data).toMatchObject({
      name: "Platform LiteLLM (retired)",
      status: "disabled",
    });
    expect(h.auditEvents[1]).toMatchObject({
      action: "platform.llm.provider.updated",
      subjectId: provider.id,
      metadata: { changed: ["name", "status"] },
    });

    // The platform list keeps the real base URL (platform scope is trusted operator config).
    const list = await call(h, "GET", "/providers");
    const listed = (await readJson(list)).data.providers as Array<Record<string, unknown>>;
    expect(listed.map((p) => p.id).sort()).toEqual([provider.id, "prov-platform"].sort());
    expect(listed.find((p) => p.id === provider.id)?.baseUrl).toBe("http://10.0.0.5:8080/v1");

    const unknown = await call(h, "PATCH", "/providers/nope", { name: "x" });
    expect(unknown.status).toBe(404);
    expect((await readJson(unknown)).code).toBe("LLM_PROVIDER_NOT_FOUND");

    const duplicate = await call(h, "POST", "/providers", {
      name: "Platform OpenAI",
      kind: "anthropic",
      baseUrl: null,
    });
    expect(duplicate.status).toBe(409);
    expect((await readJson(duplicate)).code).toBe("LLM_PROVIDER_CONFLICT");

    const malformed = await call(h, "POST", "/providers", { name: "", kind: "x" });
    expect(malformed.status).toBe(400);
    expect((await readJson(malformed)).code).toBe("VALIDATION_ERROR");
    expect(h.auditEvents).toHaveLength(2);
  });
});

describe("platform LLM routes — guided provider setup (L116)", () => {
  const SETUP_PROVIDER = {
    name: "Platform Setup",
    kind: "openai_compatible",
    baseUrl: "https://api.openai.com/v1",
  };
  const setupBody = (
    overrides: {
      provider?: Record<string, unknown>;
      credential?: Record<string, unknown>;
      verification?: unknown;
    } = {},
  ) => ({
    provider: { ...SETUP_PROVIDER, ...(overrides.provider ?? {}) },
    credential: {
      label: "Primary key",
      apiKey: "sk-setup-key-123456",
      trial: true,
      expiresAt: "2027-01-01T00:00:00.000Z",
      limits: { monthlyTokens: 500 },
      defaultModel: { modelId: "gpt-a" },
      modelAllowlist: [{ modelId: "gpt-a" }],
      ...(overrides.credential ?? {}),
    },
    models: [{ modelId: "gpt-a", displayName: "GPT A" }, { modelId: "gpt-b" }],
    ...(overrides.verification !== undefined ? { verification: overrides.verification } : {}),
  });

  it("refuses the setup and preview routes without platform:llm_manage and touches nothing", async () => {
    signInOperator([PERMISSIONS.PLATFORM_AUDIT_READ, PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE]);
    const { fetch, calls } = scriptedModelFetch(["gpt-a", "gpt-b"]);
    const h = createPlatformHarness({ fetch });
    for (const [path, body] of [
      ["/provider-setups:preview", { provider: SETUP_PROVIDER, apiKey: "sk-preview-key-123456" }],
      ["/provider-setups", setupBody()],
      [
        "/credential-setups",
        {
          providerId: PLATFORM_PROVIDER.id,
          credential: setupBody().credential,
          models: [{ modelId: "gpt-a" }],
        },
      ],
    ] as const) {
      const res = await call(h, "POST", path, body);
      expect(res.status, path).toBe(403);
    }
    expect(calls).toEqual([]);
    expect(h.auditEvents).toEqual([]);
    expect(h.storage.state.providers.size).toBe(3);
    expect(h.storage.state.credentials.size).toBe(0);
    expect(h.storage.state.models.size).toBe(4);
    expect(h.entries?.size ?? 0).toBe(0);
  });

  it("previews a draft provider or existing platform provider, audits each success, and stores no rows or key", async () => {
    const { fetch, calls } = scriptedModelFetch(["gpt-a", "gpt-b"]);
    const h = createPlatformHarness({ fetch });
    const draft = await call(h, "POST", "/provider-setups:preview", {
      provider: SETUP_PROVIDER,
      apiKey: "sk-draft-preview-123456",
    });
    expect(draft.status).toBe(200);
    expect((await readJson(draft)).data).toMatchObject({
      ok: true,
      credentialVerified: true,
      verificationMethod: "models-endpoint",
      baseUrl: "https://api.openai.com/v1",
      models: [
        { modelId: "gpt-a", displayName: null },
        { modelId: "gpt-b", displayName: null },
      ],
    });
    // Existing platform provider: stored config, draft key; the org provider is not addressable.
    const existing = await call(h, "POST", "/provider-setups:preview", {
      providerId: PLATFORM_PROVIDER.id,
      apiKey: "sk-existing-preview-key",
    });
    expect(existing.status).toBe(200);
    expect((await readJson(existing)).data).toMatchObject({
      baseUrl: PLATFORM_PROVIDER.baseUrl,
    });
    const orgOwned = await call(h, "POST", "/provider-setups:preview", {
      providerId: "prov-org",
      apiKey: "sk-org-preview-key",
    });
    expect(orgOwned.status).toBe(404);
    expect((await readJson(orgOwned)).code).toBe("LLM_PROVIDER_NOT_FOUND");

    expect(calls).toHaveLength(2);
    expect(calls[0]?.authorization).toBe("Bearer sk-draft-preview-123456");
    // Preview is read-only (no rows, no Vault secret) but audited like the tenant draft-key
    // preview: the draft key left the server. The failed org-owned preview above writes no row.
    expect(h.auditEvents).toEqual([
      expect.objectContaining({
        orgId: PLATFORM_ORG,
        action: "platform.llm.provider_setup.previewed",
        actorType: "service",
        actorId: OPERATOR,
        subjectType: "llm.provider_setup",
        subjectId: "draft",
        metadata: {
          draftProviderName: "Platform Setup",
          draftProviderKind: "openai_compatible",
          modelCount: 2,
          credentialVerified: true,
          verificationMethod: "models-endpoint",
        },
      }),
      expect.objectContaining({
        orgId: PLATFORM_ORG,
        action: "platform.llm.provider_setup.previewed",
        actorType: "service",
        actorId: OPERATOR,
        subjectType: "llm.provider",
        subjectId: PLATFORM_PROVIDER.id,
        metadata: {
          providerId: PLATFORM_PROVIDER.id,
          modelCount: 2,
          credentialVerified: true,
          verificationMethod: "models-endpoint",
        },
      }),
    ]);
    expect(h.storage.state.providers.size).toBe(3);
    expect(h.storage.state.credentials.size).toBe(0);
    expect(h.storage.state.models.size).toBe(4);
    expect(h.entries?.size ?? 0).toBe(0);
  });

  it("commits one setup, returns 201 with provider/credential/models, and audits exactly once", async () => {
    const { fetch, calls } = scriptedModelFetch(["gpt-a", "gpt-b"]);
    const h = createPlatformHarness({ fetch });
    const res = await call(h, "POST", "/provider-setups", setupBody());
    expect(res.status).toBe(201);
    const data = (await readJson(res)).data;
    expect(data.provider).toMatchObject({
      id: "id-1",
      scope: "platform",
      orgId: null,
      name: "Platform Setup",
      baseUrl: "https://api.openai.com/v1",
      status: "active",
      createdBy: OPERATOR,
    });
    expect(data.credential).toMatchObject({
      id: "id-2",
      providerId: "id-1",
      scope: "platform",
      funding: "platform",
      label: "Primary key",
      trial: true,
      expiresAt: "2027-01-01T00:00:00.000Z",
      limits: { monthlyTokens: 500 },
      defaultModel: { providerId: "id-1", modelId: "gpt-a" },
      modelAllowlist: [{ providerId: "id-1", modelId: "gpt-a" }],
      last4: "3456",
    });
    expect(data.models).toEqual([
      expect.objectContaining({
        providerId: "id-1",
        modelId: "gpt-a",
        displayName: "GPT A",
        source: "fetched",
        available: true,
      }),
      expect.objectContaining({
        providerId: "id-1",
        modelId: "gpt-b",
        displayName: null,
        source: "fetched",
        available: true,
      }),
    ]);
    expect(JSON.stringify(data)).not.toContain("sk-setup-key-123456");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.openai.com/v1/models");
    // Exactly one audit row, written after the transaction committed.
    expect(h.auditEvents).toEqual([
      expect.objectContaining({
        orgId: PLATFORM_ORG,
        action: "platform.llm.provider_setup.created",
        actorType: "service",
        actorId: OPERATOR,
        subjectType: "llm.provider_setup",
        subjectId: "id-1",
        metadata: {
          providerId: "id-1",
          credentialId: "id-2",
          modelIds: ["gpt-a", "gpt-b"],
          modelCount: 2,
          verificationMode: "required",
          credentialVerified: true,
          verificationMethod: "models-endpoint",
        },
      }),
    ]);
    expect(h.storage.state.providers.has("id-1")).toBe(true);
    expect(h.storage.state.credentials.has("id-2")).toBe(true);
    expect(h.storage.state.models.size).toBe(6);
    expect(h.entries?.get("noname/platform/llm/id-2")).toEqual({
      apiKey: "sk-setup-key-123456",
    });
  });

  it("rejects a duplicate provider name with one typed 409 and writes nothing or audits", async () => {
    const { fetch, calls } = scriptedModelFetch(["gpt-a", "gpt-b"]);
    const h = createPlatformHarness({ fetch });
    const res = await call(
      h,
      "POST",
      "/provider-setups",
      setupBody({ provider: { name: "Platform OpenAI" } }),
    );
    expect(res.status).toBe(409);
    expect((await readJson(res)).code).toBe("LLM_PROVIDER_CONFLICT");
    expect(calls).toEqual([]);
    expect(h.auditEvents).toEqual([]);
    expect(h.storage.state.providers.size).toBe(3);
    expect(h.storage.state.credentials.size).toBe(0);
    expect(h.storage.state.models.size).toBe(4);
    expect(h.entries?.size ?? 0).toBe(0);
  });

  it("rejects duplicate selected modelIds as a 400 validation error and emits no audit", async () => {
    const { fetch, calls } = scriptedModelFetch(["gpt-a", "gpt-b"]);
    const h = createPlatformHarness({ fetch });
    const body = setupBody();
    body.models = [{ modelId: "gpt-a" }, { modelId: "gpt-a" }];
    const res = await call(h, "POST", "/provider-setups", body);
    expect(res.status).toBe(400);
    expect((await readJson(res)).code).toBe("VALIDATION_ERROR");
    expect(calls).toEqual([]);
    expect(h.auditEvents).toEqual([]);
    expect(h.storage.state.providers.size).toBe(3);
    expect(h.storage.state.credentials.size).toBe(0);
    expect(h.entries?.size ?? 0).toBe(0);
  });

  it("rejects a default model outside the selected models before verification and emits no audit", async () => {
    const { fetch, calls } = scriptedModelFetch(["gpt-a", "gpt-b"]);
    const h = createPlatformHarness({ fetch });
    const res = await call(
      h,
      "POST",
      "/provider-setups",
      setupBody({ credential: { defaultModel: { modelId: "gpt-missing" } } }),
    );
    expect(res.status).toBe(404);
    expect((await readJson(res)).code).toBe("LLM_MODEL_NOT_FOUND");
    expect(calls).toEqual([]);
    expect(h.auditEvents).toEqual([]);
    expect(h.storage.state.providers.size).toBe(3);
    expect(h.storage.state.credentials.size).toBe(0);
    expect(h.entries?.size ?? 0).toBe(0);
  });

  it("does not audit or leave a Vault secret when the storage transaction fails", async () => {
    const { fetch } = scriptedModelFetch(["gpt-a", "gpt-b"]);
    const h = createPlatformHarness({ fetch });
    vi.spyOn(h.storage, "insertProviderSetup").mockRejectedValueOnce(
      new Error("injected setup transaction failure"),
    );
    const res = await call(h, "POST", "/provider-setups", setupBody());
    expect(res.status).toBe(500);
    expect(h.auditEvents).toEqual([]);
    expect(h.storage.state.providers.size).toBe(3);
    expect(h.storage.state.credentials.size).toBe(0);
    expect(h.storage.state.models.size).toBe(4);
    expect(h.entries?.size ?? 0).toBe(0);
  });

  it("L120: explicit skip saves the setup without calling the endpoint and audits credentialVerified false / none", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "invalid key" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;
    const h = createPlatformHarness({ fetch });
    const skippedKey = "sk-skip-invalid-key-123456";
    const res = await call(
      h,
      "POST",
      "/provider-setups",
      setupBody({ verification: "skip", credential: { apiKey: skippedKey } }),
    );
    expect(res.status).toBe(201);
    expect(fetch).not.toHaveBeenCalled();
    const raw = await res.text();
    expect(raw).not.toContain(skippedKey);
    const data = JSON.parse(raw).data;
    expect(data.provider).toMatchObject({
      id: "id-1",
      scope: "platform",
      orgId: null,
      name: "Platform Setup",
    });
    expect(data.credential).toMatchObject({ id: "id-2", providerId: "id-1" });
    expect(data.models).toHaveLength(2);
    expect(h.auditEvents).toEqual([
      expect.objectContaining({
        orgId: PLATFORM_ORG,
        action: "platform.llm.provider_setup.created",
        actorType: "service",
        actorId: OPERATOR,
        subjectType: "llm.provider_setup",
        subjectId: "id-1",
        metadata: {
          providerId: "id-1",
          credentialId: "id-2",
          modelIds: ["gpt-a", "gpt-b"],
          modelCount: 2,
          verificationMode: "skip",
          credentialVerified: false,
          verificationMethod: "none",
        },
      }),
    ]);
    expect(h.storage.state.providers.size).toBe(4);
    expect(h.storage.state.credentials.size).toBe(1);
    expect(h.storage.state.models.size).toBe(6);
    expect(h.entries?.get("noname/platform/llm/id-2")).toEqual({ apiKey: skippedKey });
  });

  it("L120: rejects an unknown verification mode with 400/no write/no audit, while explicit skip is the accepted bypass", async () => {
    const { fetch, calls } = scriptedModelFetch(["gpt-a", "gpt-b"]);
    const credentialBody = (verification: string) => ({
      providerId: PLATFORM_PROVIDER.id,
      credential: setupBody().credential,
      models: [{ modelId: "gpt-a" }],
      verification,
    });
    const cases = [
      {
        path: "/provider-setups",
        invalid: setupBody({ verification: "manual" }),
        skip: setupBody({ verification: "skip" }),
        action: "platform.llm.provider_setup.created",
        subjectType: "llm.provider_setup",
      },
      {
        path: "/credential-setups",
        invalid: credentialBody("manual"),
        skip: credentialBody("skip"),
        action: "platform.llm.credential_setup.created",
        subjectType: "llm.credential_setup",
      },
    ];
    for (const target of cases) {
      const h = createPlatformHarness({ fetch });
      const invalidRes = await call(h, "POST", target.path, target.invalid);
      expect(invalidRes.status, target.path).toBe(400);
      expect((await readJson(invalidRes)).code).toBe("VALIDATION_ERROR");
      expect(h.auditEvents).toEqual([]);
      expect(h.storage.state.providers.size).toBe(3);
      expect(h.storage.state.credentials.size).toBe(0);
      expect(h.storage.state.models.size).toBe(4);
      expect(h.entries?.size ?? 0).toBe(0);
      // Positive control: explicit skip is the accepted unverified save (the base strict schema
      // rejects `verification` entirely, so this call fails on the parent).
      const skipRes = await call(h, "POST", target.path, target.skip);
      expect(skipRes.status, target.path).toBe(201);
      expect(h.auditEvents).toHaveLength(1);
      expect(h.auditEvents[0]).toMatchObject({
        action: target.action,
        subjectType: target.subjectType,
        metadata: expect.objectContaining({
          verificationMode: "skip",
          credentialVerified: false,
          verificationMethod: "none",
        }),
      });
    }
    expect(calls).toEqual([]);
  });
});

describe("platform LLM routes — existing-provider credential setup (L119)", () => {
  const credentialSetupBody = (
    overrides: {
      providerId?: string;
      credential?: Record<string, unknown>;
      models?: unknown[];
      verification?: unknown;
    } = {},
  ) => ({
    providerId: overrides.providerId ?? PLATFORM_PROVIDER.id,
    credential: {
      label: "Added key",
      apiKey: "sk-credential-setup-123456",
      trial: false,
      expiresAt: null,
      limits: { monthlyTokens: 1000 },
      defaultModel: { modelId: "gpt-a" },
      modelAllowlist: [{ modelId: "gpt-a" }, { modelId: "gpt-new" }, { modelId: "gpt-manual" }],
      ...(overrides.credential ?? {}),
    },
    models: overrides.models ?? [
      { modelId: "gpt-new", displayName: "GPT New" },
      { modelId: "gpt-manual", displayName: "Manual model", source: "manual" },
    ],
    ...(overrides.verification !== undefined ? { verification: overrides.verification } : {}),
  });

  it("commits credential + selected fetched/manual models, returns 201 with credential/models, and audits exactly once", async () => {
    const { fetch, calls } = scriptedModelFetch(["gpt-a", "gpt-b"]);
    const h = createPlatformHarness({ fetch });
    const res = await call(h, "POST", "/credential-setups", credentialSetupBody());
    expect(res.status).toBe(201);
    const raw = await res.text();
    const data = JSON.parse(raw).data;
    expect(data).not.toHaveProperty("provider");
    expect(data.credential).toMatchObject({
      id: "id-1",
      providerId: PLATFORM_PROVIDER.id,
      scope: "platform",
      orgId: null,
      label: "Added key",
      funding: "platform",
      trial: false,
      expiresAt: null,
      limits: { monthlyTokens: 1000 },
      // Existing catalogue row (not selected) is a valid default; refs expand to the provider id.
      defaultModel: { providerId: PLATFORM_PROVIDER.id, modelId: "gpt-a" },
      modelAllowlist: [
        { providerId: PLATFORM_PROVIDER.id, modelId: "gpt-a" },
        { providerId: PLATFORM_PROVIDER.id, modelId: "gpt-new" },
        { providerId: PLATFORM_PROVIDER.id, modelId: "gpt-manual" },
      ],
      last4: "3456",
    });
    expect(data.models).toEqual([
      expect.objectContaining({
        providerId: PLATFORM_PROVIDER.id,
        modelId: "gpt-manual",
        displayName: "Manual model",
        source: "manual",
        available: true,
        lastSeenAt: null,
      }),
      expect.objectContaining({
        providerId: PLATFORM_PROVIDER.id,
        modelId: "gpt-new",
        displayName: "GPT New",
        source: "fetched",
        available: true,
      }),
    ]);
    expect(raw).not.toContain("sk-credential-setup-123456");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.openai.com/v1/models");
    expect(h.auditEvents).toEqual([
      expect.objectContaining({
        orgId: PLATFORM_ORG,
        action: "platform.llm.credential_setup.created",
        actorType: "service",
        actorId: OPERATOR,
        subjectType: "llm.credential_setup",
        subjectId: "id-1",
        metadata: {
          providerId: PLATFORM_PROVIDER.id,
          credentialId: "id-1",
          modelIds: ["gpt-manual", "gpt-new"],
          modelCount: 2,
          verificationMode: "required",
          credentialVerified: true,
          verificationMethod: "models-endpoint",
        },
      }),
    ]);
    // No provider row created; credential + two selected rows added to the existing catalogue.
    expect(h.storage.state.providers.size).toBe(3);
    expect(h.storage.state.credentials.has("id-1")).toBe(true);
    expect(h.storage.state.models.size).toBe(6);
    expect(h.storage.state.models.get(`${PLATFORM_PROVIDER.id}\u0000gpt-manual`)).toMatchObject({
      source: "manual",
      available: true,
      lastSeenAt: null,
    });
    expect(h.entries?.get("noname/platform/llm/id-1")).toEqual({
      apiKey: "sk-credential-setup-123456",
    });
  });

  it("rejects duplicate selected models as 400 and default/allowlist misses before verification, with no audit", async () => {
    const { fetch, calls } = scriptedModelFetch(["gpt-a", "gpt-b"]);
    const h = createPlatformHarness({ fetch });
    const duplicate = await call(
      h,
      "POST",
      "/credential-setups",
      credentialSetupBody({ models: [{ modelId: "gpt-new" }, { modelId: "gpt-new" }] }),
    );
    expect(duplicate.status).toBe(400);
    expect((await readJson(duplicate)).code).toBe("VALIDATION_ERROR");
    const missingDefault = await call(
      h,
      "POST",
      "/credential-setups",
      credentialSetupBody({ credential: { defaultModel: { modelId: "gpt-missing" } } }),
    );
    expect(missingDefault.status).toBe(404);
    expect((await readJson(missingDefault)).code).toBe("LLM_MODEL_NOT_FOUND");
    const outsideAllowlist = await call(
      h,
      "POST",
      "/credential-setups",
      credentialSetupBody({
        credential: {
          defaultModel: { modelId: "gpt-a" },
          modelAllowlist: [{ modelId: "gpt-new" }],
        },
      }),
    );
    expect(outsideAllowlist.status).toBe(400);
    expect((await readJson(outsideAllowlist)).code).toBe("LLM_MODEL_NOT_ALLOWED");
    const orgProvider = await call(
      h,
      "POST",
      "/credential-setups",
      credentialSetupBody({ providerId: "prov-org" }),
    );
    expect(orgProvider.status).toBe(404);
    expect((await readJson(orgProvider)).code).toBe("LLM_PROVIDER_NOT_FOUND");
    expect(calls).toEqual([]);
    expect(h.auditEvents).toEqual([]);
    expect(h.storage.state.credentials.size).toBe(0);
    expect(h.storage.state.models.size).toBe(4);
    expect(h.entries?.size ?? 0).toBe(0);
  });

  it("does not audit or leave a Vault secret when the credential setup transaction fails", async () => {
    const { fetch } = scriptedModelFetch(["gpt-a", "gpt-b"]);
    const h = createPlatformHarness({ fetch });
    vi.spyOn(h.storage, "insertCredentialSetup").mockRejectedValueOnce(
      new Error("injected credential setup transaction failure"),
    );
    const res = await call(h, "POST", "/credential-setups", credentialSetupBody());
    expect(res.status).toBe(500);
    expect(h.auditEvents).toEqual([]);
    expect(h.storage.state.credentials.size).toBe(0);
    expect(h.storage.state.models.size).toBe(4);
    expect(h.entries?.size ?? 0).toBe(0);
  });

  it("L120: explicit skip saves credential + selected models without calling the endpoint and audits credentialVerified false / none", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "invalid key" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;
    const h = createPlatformHarness({ fetch });
    const skippedKey = "sk-skip-invalid-key-123456";
    const res = await call(
      h,
      "POST",
      "/credential-setups",
      credentialSetupBody({ verification: "skip", credential: { apiKey: skippedKey } }),
    );
    expect(res.status).toBe(201);
    expect(fetch).not.toHaveBeenCalled();
    const raw = await res.text();
    expect(raw).not.toContain(skippedKey);
    const data = JSON.parse(raw).data;
    expect(data).not.toHaveProperty("provider");
    expect(data.credential).toMatchObject({
      id: "id-1",
      providerId: PLATFORM_PROVIDER.id,
      funding: "platform",
    });
    expect(data.models.map((entry: { modelId: string }) => entry.modelId)).toEqual([
      "gpt-manual",
      "gpt-new",
    ]);
    expect(h.auditEvents).toEqual([
      expect.objectContaining({
        orgId: PLATFORM_ORG,
        action: "platform.llm.credential_setup.created",
        actorType: "service",
        actorId: OPERATOR,
        subjectType: "llm.credential_setup",
        subjectId: "id-1",
        metadata: {
          providerId: PLATFORM_PROVIDER.id,
          credentialId: "id-1",
          modelIds: ["gpt-manual", "gpt-new"],
          modelCount: 2,
          verificationMode: "skip",
          credentialVerified: false,
          verificationMethod: "none",
        },
      }),
    ]);
    expect(h.storage.state.providers.size).toBe(3);
    expect(h.storage.state.credentials.has("id-1")).toBe(true);
    expect(h.storage.state.models.size).toBe(6);
    expect(h.entries?.get("noname/platform/llm/id-1")).toEqual({ apiKey: skippedKey });
  });
});

describe("platform LLM routes — credentials and governance", () => {
  it("creates a platform credential, redacts responses and audits without secrets", async () => {
    const h = createPlatformHarness();
    const created = await call(h, "POST", "/credentials", {
      providerId: "prov-platform",
      label: "Platform OpenAI key",
      apiKey: SECRET,
      funding: "platform",
      trial: true,
      expiresAt: "2030-01-01T00:00:00.000Z",
      limits: { monthlyTokens: 10_000 },
    });
    expect(created.status).toBe(201);
    const raw = await created.text();
    const body = JSON.parse(raw).data;
    expect(body).toMatchObject({
      providerId: "prov-platform",
      label: "Platform OpenAI key",
      funding: "platform",
      trial: true,
      expiresAt: "2030-01-01T00:00:00.000Z",
      last4: "9876",
      limits: { monthlyTokens: 10_000 },
    });
    expect(raw).not.toContain("super-secret");
    expect(raw).not.toContain("noname/platform");
    expect(h.entries?.get(`noname/platform/llm/${body.id}`)).toEqual({ apiKey: SECRET });

    const list = await call(h, "GET", "/credentials");
    const listRaw = await list.text();
    expect(list.status).toBe(200);
    expect(listRaw).not.toContain("super-secret");
    expect(listRaw).not.toContain("noname/platform");
    expect(JSON.parse(listRaw).data.credentials).toHaveLength(1);

    const single = await call(h, "GET", `/credentials/${body.id}`);
    const singleRaw = await single.text();
    expect(single.status).toBe(200);
    expect(singleRaw).not.toContain("super-secret");
    expect(singleRaw).not.toContain("noname/platform");

    expect(h.auditEvents.map((event) => event.action)).toEqual(["platform.llm.credential.created"]);
    expect(h.auditEvents[0]).toMatchObject({
      orgId: PLATFORM_ORG,
      actorType: "service",
      actorId: OPERATOR,
      subjectType: "llm.credential",
      subjectId: body.id,
    });
    const auditJson = JSON.stringify(h.auditEvents);
    expect(auditJson).not.toContain("super-secret");
    expect(auditJson).not.toContain("noname/platform");
  });

  it("rejects a tenant-funded or org-provider platform credential and maps Vault setup failure", async () => {
    // A real org BYOK credential is seeded so the scope assertions exercise isolation, not a typo.
    const h = createPlatformHarness({
      seed: {
        credentials: [byokCredential({ id: BYOK_CREDENTIAL_ID, providerId: "prov-org" })],
      },
    });
    const tenantFunded = await call(h, "POST", "/credentials", {
      providerId: "prov-platform",
      label: "Byok-claimed",
      apiKey: SECRET,
      funding: "tenant",
    });
    expect(tenantFunded.status).toBe(400);
    expect((await readJson(tenantFunded)).code).toBe("LLM_CREDENTIAL_INVALID");

    // An org-scoped provider is not visible to the platform scope.
    const orgProvider = await call(h, "POST", "/credentials", {
      providerId: "prov-org",
      label: "Wrong scope",
      apiKey: SECRET,
    });
    expect(orgProvider.status).toBe(404);
    expect((await readJson(orgProvider)).code).toBe("LLM_PROVIDER_NOT_FOUND");
    // The platform credential list never shows the org's BYOK credential.
    const list = (await readJson(await call(h, "GET", "/credentials"))).data;
    expect(list.credentials).toEqual([]);
    expect(h.auditEvents).toEqual([]);

    const unconfigured = createPlatformHarness({ vault: createVaultSecretStore(null) });
    const vault = await call(unconfigured, "POST", "/credentials", {
      providerId: "prov-platform",
      label: "No vault",
      apiKey: SECRET,
    });
    expect(vault.status).toBe(503);
    expect((await readJson(vault)).code).toBe("LLM_VAULT_UNCONFIGURED");
    expect(unconfigured.storage.state.credentials.size).toBe(0);
  });

  it("updates, governs, enables/disables, rotates and revokes a platform credential with audit", async () => {
    const h = createPlatformHarness();
    const created = await call(h, "POST", "/credentials", {
      providerId: "prov-platform",
      label: "Platform key",
      apiKey: SECRET,
      funding: "platform",
      trial: true,
    });
    const credentialId = (await readJson(created)).data.id as string;

    const updated = await call(h, "PATCH", `/credentials/${credentialId}`, {
      label: "Platform key v2",
      limits: { monthlyTokens: 20_000 },
    });
    expect(updated.status).toBe(200);
    expect((await readJson(updated)).data).toMatchObject({
      label: "Platform key v2",
      limits: { monthlyTokens: 20_000 },
    });
    // Platform PATCH shares the strict update schema: governance fields belong to governance/status.
    for (const forbidden of [{ funding: "platform" }, { status: "disabled" }, { trial: false }]) {
      const res = await call(h, "PATCH", `/credentials/${credentialId}`, {
        label: "x",
        ...forbidden,
      });
      expect(res.status, JSON.stringify(forbidden)).toBe(400);
      expect((await readJson(res)).code).toBe("VALIDATION_ERROR");
    }
    // Limits merge field-by-field: a later monthly-only edit keeps the stored monthly cap; a new
    // dimension is added. Explicit null clears one dimension.
    const limitsAdded = await call(h, "PATCH", `/credentials/${credentialId}`, {
      limits: { runTokens: 500 },
    });
    expect((await readJson(limitsAdded)).data.limits).toEqual({
      monthlyTokens: 20_000,
      runTokens: 500,
    });
    const limitsCleared = await call(h, "PATCH", `/credentials/${credentialId}`, {
      limits: { monthlyTokens: null },
    });
    expect((await readJson(limitsCleared)).data.limits).toEqual({ runTokens: 500 });

    // Governance owns funding/trial/expiry/reason; status is the dedicated action route.
    const governance = await call(h, "PATCH", `/credentials/${credentialId}/governance`, {
      funding: "platform",
      trial: false,
      expiresAt: "2031-06-01T00:00:00.000Z",
      disabledReason: "awaiting security review",
    });
    expect(governance.status).toBe(200);
    expect((await readJson(governance)).data).toMatchObject({
      funding: "platform",
      trial: false,
      expiresAt: "2031-06-01T00:00:00.000Z",
      governance: { disabledReason: "awaiting security review" },
    });

    // `status` is not accepted through governance (strict body) — one route owns status transitions.
    const smuggled = await call(h, "PATCH", `/credentials/${credentialId}/governance`, {
      status: "disabled",
    });
    expect(smuggled.status).toBe(400);
    expect((await readJson(smuggled)).code).toBe("VALIDATION_ERROR");

    const disabled = await call(h, "POST", `/credentials/${credentialId}/status`, {
      status: "disabled",
      reason: "suspected leak",
    });
    expect(disabled.status).toBe(200);
    expect((await readJson(disabled)).data).toMatchObject({
      status: "disabled",
      governance: { disabledReason: "suspected leak", disabledBy: OPERATOR },
    });
    const enabled = await call(h, "POST", `/credentials/${credentialId}/status`, {
      status: "active",
    });
    expect(enabled.status).toBe(200);
    expect((await readJson(enabled)).data).toMatchObject({
      status: "active",
      governance: { disabledReason: null, disabledBy: null },
    });
    const badStatus = await call(h, "POST", `/credentials/${credentialId}/status`, {
      status: "revoked",
    });
    expect(badStatus.status).toBe(400);
    expect((await readJson(badStatus)).code).toBe("VALIDATION_ERROR");

    const rotated = await call(h, "POST", `/credentials/${credentialId}/rotate`, {
      apiKey: ROTATED_SECRET,
    });
    expect(rotated.status).toBe(200);
    const rotatedRaw = await rotated.text();
    expect(rotatedRaw).not.toContain("rotated-0000");
    expect(JSON.parse(rotatedRaw).data.last4).toBe("0000");
    expect(h.entries?.get(`noname/platform/llm/${credentialId}`)).toEqual({
      apiKey: ROTATED_SECRET,
    });

    // An optional-body action rejects malformed JSON instead of treating it as empty.
    const brokenRevoke = await h.app.request(
      `/api/platform/llm/credentials/${credentialId}/revoke`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      },
    );
    expect(brokenRevoke.status).toBe(400);
    expect((await readJson(brokenRevoke)).code).toBe("VALIDATION_ERROR");

    const revoked = await call(h, "POST", `/credentials/${credentialId}/revoke`, {
      reason: "compromised",
    });
    expect(revoked.status).toBe(200);
    expect((await readJson(revoked)).data.status).toBe("revoked");

    // A revoked key fails closed with the typed state error.
    const rotateRevoked = await call(h, "POST", `/credentials/${credentialId}/rotate`, {
      apiKey: "sk-never-applied-1111",
    });
    expect(rotateRevoked.status).toBe(409);
    expect((await readJson(rotateRevoked)).code).toBe("LLM_CREDENTIAL_REVOKED");
    const statusRevoked = await call(h, "POST", `/credentials/${credentialId}/status`, {
      status: "active",
    });
    expect(statusRevoked.status).toBe(409);
    expect((await readJson(statusRevoked)).code).toBe("LLM_CREDENTIAL_REVOKED");

    // Successful mutations: create, update, update, update, governance, status, status, rotate,
    // revoke (the three rejected PATCHes and the rejected governance/status calls wrote nothing).
    expect(h.auditEvents.map((event) => event.action)).toEqual([
      "platform.llm.credential.created",
      "platform.llm.credential.updated",
      "platform.llm.credential.updated",
      "platform.llm.credential.updated",
      "platform.llm.credential.governance_updated",
      "platform.llm.credential.status_changed",
      "platform.llm.credential.status_changed",
      "platform.llm.credential.rotated",
      "platform.llm.credential.revoked",
    ]);
    const auditJson = JSON.stringify(h.auditEvents);
    expect(auditJson).not.toContain("rotated-0000");
    expect(auditJson).not.toContain("never-applied");
    expect(h.auditEvents[8]).toMatchObject({ reason: "compromised" });
  });

  it("tests and refreshes models through the server-side endpoint client with audit", async () => {
    const scripted = scriptedModelFetch(["gpt-a", "gpt-c"]);
    const h = createPlatformHarness({
      fetch: scripted.fetch,
      vaultEntries: { "noname/platform/llm/cred-plat-1": { apiKey: SECRET } },
      seed: { credentials: [credential({ id: "cred-plat-1", providerId: "prov-platform" })] },
    });
    const tested = await call(h, "POST", "/credentials/cred-plat-1/test");
    expect(tested.status).toBe(200);
    const testBody = await readJson(tested);
    expect(testBody.data).toMatchObject({
      ok: true,
      providerId: "prov-platform",
      baseUrl: "https://api.openai.com/v1",
      models: [{ modelId: "gpt-a" }, { modelId: "gpt-c" }],
    });
    expect(JSON.stringify(testBody)).not.toContain(SECRET);
    expect(scripted.calls[0]).toMatchObject({
      url: "https://api.openai.com/v1/models",
      authorization: `Bearer ${SECRET}`,
    });

    const refreshed = await call(h, "POST", "/credentials/cred-plat-1/models:refresh");
    expect(refreshed.status).toBe(202);
    const refreshBody = (await readJson(refreshed)).data;
    expect(refreshBody).toMatchObject({
      providerId: "prov-platform",
      credentialId: "cred-plat-1",
      status: "queued",
      fetched: null,
      markedUnavailable: null,
    });
    // The POST enqueues only: no inline provider fetch/import happened yet.
    expect(scripted.calls).toHaveLength(1);
    expect(h.storage.state.models.get("prov-platform\u0000gpt-b")?.available).toBe(true);

    const jobInput = h.refreshQueue.enqueued[0]!;
    const result = await processLlmRefreshJob(
      h.domain.service,
      async (event) => {
        h.auditEvents.push(event);
        return { id: `audit-${h.auditEvents.length}` };
      },
      jobInput,
      () => {},
    );
    h.refreshQueue.complete("prov-platform", result);
    // gpt-b (fetched) vanished from the listing -> marked unavailable; manual rows would stay.
    expect(h.storage.state.models.get("prov-platform\u0000gpt-b")?.available).toBe(false);
    expect(h.storage.state.models.get("prov-platform\u0000gpt-c")?.available).toBe(true);
    const status = await call(h, "GET", "/credentials/cred-plat-1/models:refresh");
    expect(status.status).toBe(200);
    expect((await readJson(status)).data).toMatchObject({
      providerId: "prov-platform",
      status: "succeeded",
      fetched: 2,
      markedUnavailable: 1,
    });

    expect(h.auditEvents.map((event) => event.action)).toEqual([
      "platform.llm.credential.tested",
      "platform.llm.credential.models_refresh_requested",
      "platform.llm.credential.models_refreshed",
    ]);
    const auditJson = JSON.stringify(h.auditEvents);
    expect(auditJson).not.toContain(SECRET);
  });

  it("returns a typed 404 for an unknown credential", async () => {
    const h = createPlatformHarness();
    const res = await call(h, "GET", "/credentials/nope");
    expect(res.status).toBe(404);
    expect((await readJson(res)).code).toBe("LLM_CREDENTIAL_NOT_FOUND");
  });
});

describe("platform LLM routes — models", () => {
  it("lists only platform models and owns the platform catalogue", async () => {
    const h = createPlatformHarness();
    // Seed org providers/models so the platform catalogue test proves it does not include them.
    expect(h.storage.state.models.has("prov-org\u0000org-m")).toBe(true);
    const list = await call(h, "GET", "/models");
    expect(list.status).toBe(200);
    expect(
      (await readJson(list)).data.models.map((m: { modelId: string }) => m.modelId).sort(),
    ).toEqual(["gpt-a", "gpt-b"]);

    const added = await call(h, "POST", "/models", {
      providerId: "prov-platform",
      modelId: "gpt-manual",
      displayName: "Manual",
    });
    expect(added.status).toBe(201);
    expect((await readJson(added)).data).toMatchObject({
      providerId: "prov-platform",
      modelId: "gpt-manual",
      source: "manual",
    });

    const toggled = await call(h, "PATCH", "/models/availability", {
      providerId: "prov-platform",
      modelId: "gpt-b",
      available: false,
    });
    expect(toggled.status).toBe(200);
    expect((await readJson(toggled)).data.available).toBe(false);

    for (const [method, path, payload] of [
      ["POST", "/models", { providerId: "prov-org", modelId: "org-x" }],
      [
        "PATCH",
        "/models/availability",
        { providerId: "prov-org", modelId: "org-m", available: false },
      ],
    ] as const) {
      const res = await call(h, method, path, payload);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect((await readJson(res)).code).toBe("LLM_PROVIDER_NOT_FOUND");
    }
    const missing = await call(h, "PATCH", "/models/availability", {
      providerId: "prov-platform",
      modelId: "nope",
      available: true,
    });
    expect(missing.status).toBe(404);
    expect((await readJson(missing)).code).toBe("LLM_MODEL_NOT_FOUND");

    expect(h.auditEvents.map((event) => event.action)).toEqual([
      "platform.llm.model.added",
      "platform.llm.model.availability_updated",
    ]);
    expect(h.auditEvents[0]?.orgId).toBe(PLATFORM_ORG);
  });
});

describe("platform LLM routes — policy and per-org overrides", () => {
  async function seedPlatformCredential(h: ReturnType<typeof createPlatformHarness>) {
    const created = await call(h, "POST", "/credentials", {
      providerId: "prov-platform",
      label: "Platform key",
      apiKey: SECRET,
    });
    return (await readJson(created)).data.id as string;
  }

  it("reads and updates platform defaults/hard caps with merge semantics and validation", async () => {
    // Seed a real org BYOK credential so `defaultCredentialId` proves platform-only scope, not a typo.
    const h = createPlatformHarness({
      seed: {
        credentials: [byokCredential({ id: BYOK_CREDENTIAL_ID, providerId: "prov-org" })],
      },
    });
    const initial = await call(h, "GET", "/policy");
    expect(initial.status).toBe(200);
    expect((await readJson(initial)).data).toMatchObject({
      defaultModel: null,
      defaultCredentialId: null,
      allowedModels: null,
      allowedProviders: null,
      updatedBy: null,
    });

    const credentialId = await seedPlatformCredential(h);
    const put = await call(h, "PUT", "/policy", {
      defaultModel: ref("prov-platform", "gpt-a"),
      defaultCredentialId: credentialId,
      allowedModels: [ref("prov-platform", "gpt-a"), ref("prov-platform", "gpt-b")],
      allowedProviders: ["prov-platform"],
      limitDefaults: { monthlyTokens: 1000, runTokens: 200 },
      hardCaps: { monthlyTokens: 50_000, runTokens: 20_000 },
      userDefaults: { monthlyTokens: 200 },
      alertThresholds: { monthlyTokensPercent: 90 },
    });
    expect(put.status).toBe(200);
    expect((await readJson(put)).data).toMatchObject({
      defaultModel: ref("prov-platform", "gpt-a"),
      defaultCredentialId: credentialId,
      allowedProviders: ["prov-platform"],
      limitDefaults: { monthlyTokens: 1000, runTokens: 200 },
      hardCaps: { monthlyTokens: 50_000, runTokens: 20_000 },
      userDefaults: { monthlyTokens: 200 },
      alertThresholds: { monthlyTokensPercent: 90 },
      updatedBy: OPERATOR,
    });

    // PUT is merge-safe (nested limits field-wise too): hardCaps supplied keeps defaultModel,
    // allowlists, credential routing; a later limitDefaults patch keeps sibling caps.
    const merged = await call(h, "PUT", "/policy", {
      hardCaps: { monthlyTokens: 60_000 },
      limitDefaults: { monthlyTokens: 1500 },
    });
    expect(merged.status).toBe(200);
    expect((await readJson(merged)).data).toMatchObject({
      defaultModel: ref("prov-platform", "gpt-a"),
      defaultCredentialId: credentialId,
      allowedModels: [ref("prov-platform", "gpt-a"), ref("prov-platform", "gpt-b")],
      limitDefaults: { monthlyTokens: 1500, runTokens: 200 },
      hardCaps: { monthlyTokens: 60_000, runTokens: 20_000 },
      userDefaults: { monthlyTokens: 200 },
    });

    // A default outside the allowlist is a validation error, never a silent fallback.
    const outside = await call(h, "PUT", "/policy", {
      allowedModels: [ref("prov-platform", "gpt-a")],
      defaultModel: ref("prov-platform", "gpt-b"),
    });
    expect(outside.status).toBe(400);
    expect((await readJson(outside)).code).toBe("LLM_MODEL_NOT_ALLOWED");
    const unknownModel = await call(h, "PUT", "/policy", {
      defaultModel: ref("prov-platform", "nope"),
    });
    expect(unknownModel.status).toBe(404);
    expect((await readJson(unknownModel)).code).toBe("LLM_MODEL_NOT_FOUND");
    // A real org BYOK credential is rejected as a platform default (scope isolation, not "unknown").
    const byokDefault = await call(h, "PUT", "/policy", {
      defaultCredentialId: BYOK_CREDENTIAL_ID,
    });
    expect(byokDefault.status).toBe(404);
    expect((await readJson(byokDefault)).code).toBe("LLM_CREDENTIAL_NOT_FOUND");
    const unknownCredential = await call(h, "PUT", "/policy", {
      defaultCredentialId: "cred-from-nowhere",
    });
    expect(unknownCredential.status).toBe(404);
    expect((await readJson(unknownCredential)).code).toBe("LLM_CREDENTIAL_NOT_FOUND");
    const malformed = await call(h, "PUT", "/policy", { hardCaps: { monthlyTokens: -5 } });
    expect(malformed.status).toBe(400);
    expect((await readJson(malformed)).code).toBe("VALIDATION_ERROR");
    // Strict body: a typo or foreign key is a 400, not a silent strip.
    const strict = await call(h, "PUT", "/policy", { hardCaps: { monthlyTokens: 1, bogus: 2 } });
    expect(strict.status).toBe(400);
    expect((await readJson(strict)).code).toBe("VALIDATION_ERROR");

    // Failed attempts neither audited nor changed state.
    const reread = (await readJson(await call(h, "GET", "/policy"))).data;
    expect(reread.allowedModels).toEqual([
      ref("prov-platform", "gpt-a"),
      ref("prov-platform", "gpt-b"),
    ]);
    expect(reread.defaultModel).toEqual(ref("prov-platform", "gpt-a"));
    expect(h.auditEvents.map((event) => event.action)).toEqual([
      "platform.llm.credential.created",
      "platform.llm.policy.updated",
      "platform.llm.policy.updated",
    ]);
    expect(h.auditEvents[1]).toMatchObject({
      orgId: PLATFORM_ORG,
      subjectType: "llm.platform_policy",
      subjectId: "platform",
    });
    expect(h.auditEvents[2]?.metadata).toEqual({ changed: ["hardCaps", "limitDefaults"] });
  });

  it("manages per-org overrides (expiry/reason/trial), preserves omitted fields, deletes cleanly and previews effective policy", async () => {
    const seeded = createPlatformHarness({
      seed: {
        credentials: [byokCredential({ id: BYOK_CREDENTIAL_ID, providerId: "prov-org" })],
        platformPolicy: platformPolicy({
          defaultModel: ref("prov-platform", "gpt-a"),
          allowedModels: [ref("prov-platform", "gpt-a"), ref("prov-platform", "gpt-b")],
          limitDefaults: { monthlyTokens: 1000 },
          hardCaps: { monthlyTokens: 50_000 },
        }),
      },
    });
    const credentialId = await seedPlatformCredential(seeded);
    expect((await call(seeded, "GET", "/orgs/org-1/policy")).status).toBe(200);
    expect((await readJson(await call(seeded, "GET", "/orgs/org-1/policy"))).data).toEqual({
      policy: null,
    });

    const trialEnd = "2027-01-01T00:00:00.000Z";
    const expiresAt = "2027-01-15T00:00:00.000Z";
    const put = await call(seeded, "PUT", "/orgs/org-1/policy", {
      enabled: true,
      fundingOverride: "platform",
      defaultModel: ref("prov-platform", "gpt-b"),
      allowedModels: [ref("prov-platform", "gpt-a"), ref("prov-platform", "gpt-b")],
      limits: { monthlyTokens: 9000 },
      userLimits: { "user-2": { monthlyTokens: 500 } },
      credentialIds: [credentialId],
      trialEnd,
      expiresAt,
      reason: "pilot customer",
    });
    expect(put.status).toBe(200);
    expect((await readJson(put)).data).toMatchObject({
      orgId: "org-1",
      enabled: true,
      fundingOverride: "platform",
      defaultModel: ref("prov-platform", "gpt-b"),
      limits: { monthlyTokens: 9000 },
      userLimits: { "user-2": { monthlyTokens: 500 } },
      credentialIds: [credentialId],
      trialEnd,
      expiresAt,
      reason: "pilot customer",
      updatedBy: OPERATOR,
    });

    // Limits-only update keeps allowlists, defaults, credentials, expiry and reason; nested limits
    // merge field-by-field (a later runTokens patch keeps the stored monthlyTokens).
    const merged = await call(seeded, "PUT", "/orgs/org-1/policy", {
      limits: { monthlyTokens: 12_000 },
    });
    expect(merged.status).toBe(200);
    expect((await readJson(merged)).data).toMatchObject({
      enabled: true,
      defaultModel: ref("prov-platform", "gpt-b"),
      allowedModels: [ref("prov-platform", "gpt-a"), ref("prov-platform", "gpt-b")],
      limits: { monthlyTokens: 12_000 },
      credentialIds: [credentialId],
      trialEnd,
      expiresAt,
      reason: "pilot customer",
    });
    const limitsMerged = await call(seeded, "PUT", "/orgs/org-1/policy", {
      limits: { runTokens: 250 },
      userLimits: { "user-2": { runTokens: 100 }, "user-3": { monthlyTokens: 50 } },
    });
    expect((await readJson(limitsMerged)).data).toMatchObject({
      limits: { monthlyTokens: 12_000, runTokens: 250 },
      userLimits: {
        "user-2": { monthlyTokens: 500, runTokens: 100 },
        "user-3": { monthlyTokens: 50 },
      },
    });
    // A userLimits entry can be removed with an explicit null; `limits.runTokens` cleared with null.
    const userRemoved = await call(seeded, "PUT", "/orgs/org-1/policy", {
      limits: { runTokens: null },
      userLimits: { "user-3": null },
    });
    expect((await readJson(userRemoved)).data).toMatchObject({
      limits: { monthlyTokens: 12_000 },
      userLimits: { "user-2": { monthlyTokens: 500, runTokens: 100 } },
    });
    const restored = await call(seeded, "PUT", "/orgs/org-1/policy", {
      limits: { monthlyTokens: 12_000 },
      userLimits: { "user-2": { monthlyTokens: 500 } },
    });
    expect(restored.status).toBe(200);

    // Curated allowlist is platform-funded only: a real org BYOK credential is rejected.
    const badCredential = await call(seeded, "PUT", "/orgs/org-1/policy", {
      credentialIds: [BYOK_CREDENTIAL_ID],
    });
    expect(badCredential.status).toBe(404);
    expect((await readJson(badCredential)).code).toBe("LLM_CREDENTIAL_NOT_FOUND");
    const unknownCredential = await call(seeded, "PUT", "/orgs/org-1/policy", {
      credentialIds: ["cred-from-nowhere"],
    });
    expect(unknownCredential.status).toBe(404);
    expect((await readJson(unknownCredential)).code).toBe("LLM_CREDENTIAL_NOT_FOUND");
    const unknownModel = await call(seeded, "PUT", "/orgs/org-1/policy", {
      allowedModels: [ref("prov-platform", "nope")],
    });
    expect(unknownModel.status).toBe(404);
    expect((await readJson(unknownModel)).code).toBe("LLM_MODEL_NOT_FOUND");

    // Effective preview: override replaces defaults inside hard caps; no platform credential id leaks.
    const preview = await call(seeded, "GET", "/orgs/org-1/effective-policy");
    expect(preview.status).toBe(200);
    const previewRaw = await preview.text();
    const effective = JSON.parse(previewRaw).data;
    expect(effective.override).toMatchObject({
      present: true,
      active: true,
      state: "active",
      expiresAt,
      trialEnd,
      reason: "pilot customer",
    });
    expect(effective.platform).toMatchObject({
      available: true,
      defaultModel: ref("prov-platform", "gpt-b"),
      defaultCredentialId: null,
      limits: { monthlyTokens: 12_000 },
    });
    expect(previewRaw).not.toContain(credentialId);
    expect(previewRaw).not.toContain(SECRET);
    expect(previewRaw).not.toContain("noname/platform");

    const previewUser = await call(seeded, "GET", "/orgs/org-1/effective-policy?userId=user-2");
    expect((await readJson(previewUser)).data.platform.limits.monthlyTokens).toBe(500);

    // Delete removes the override; defaults, platform allowlist and limits apply again.
    const before = seeded.auditEvents.length;
    const deleted = await call(seeded, "DELETE", "/orgs/org-1/policy");
    expect(deleted.status).toBe(200);
    expect((await readJson(deleted)).data).toEqual({ deleted: true });
    expect((await readJson(await call(seeded, "GET", "/orgs/org-1/policy"))).data).toEqual({
      policy: null,
    });
    const afterDelete = await call(seeded, "GET", "/orgs/org-1/effective-policy");
    const reverted = (await readJson(afterDelete)).data;
    expect(reverted.override.present).toBe(false);
    expect(reverted.platform).toMatchObject({
      available: true,
      defaultModel: ref("prov-platform", "gpt-a"),
      allowedModels: [ref("prov-platform", "gpt-a"), ref("prov-platform", "gpt-b")],
      limits: { monthlyTokens: 1000 },
    });

    const newEvents = seeded.auditEvents.slice(before);
    expect(newEvents.map((event) => event.action)).toEqual(["platform.llm.org_policy.deleted"]);
    expect(newEvents[0]).toMatchObject({
      orgId: PLATFORM_ORG,
      actorType: "service",
      actorId: OPERATOR,
      subjectType: "llm.org_override",
      subjectId: "org-1",
      metadata: { targetOrgId: "org-1" },
    });

    // Idempotent delete: deleting an absent override still succeeds (and is audited).
    const deletedAgain = await call(seeded, "DELETE", "/orgs/org-1/policy");
    expect(deletedAgain.status).toBe(200);
    expect((await readJson(deletedAgain)).data).toEqual({ deleted: true });

    const updatedEvents = seeded.auditEvents.filter(
      (event) => event.action === "platform.llm.org_policy.updated",
    );
    expect(updatedEvents.length).toBeGreaterThanOrEqual(2);
    expect(updatedEvents[0]).toMatchObject({
      subjectType: "llm.org_override",
      subjectId: "org-1",
      reason: "pilot customer",
      metadata: expect.objectContaining({ targetOrgId: "org-1", trialEnd, expiresAt }),
    });
    expect(updatedEvents[1]?.metadata).toMatchObject({ changed: ["limits"] });
  });

  it("rejects malformed override bodies and unknown/deleted/platform org ids (404, no write, no audit)", async () => {
    // org-2 exists in the default directory; this directory has forgotten it (deleted/unknown).
    const h = createPlatformHarness({
      orgExists: async (orgId) => orgId === ORG_ONE,
    });
    for (const orgId of [ORG_TWO, "org-unknown", "org-deleted", "platform-org"]) {
      for (const [method, suffix, body] of [
        ["GET", `/orgs/${orgId}/policy`, undefined],
        ["PUT", `/orgs/${orgId}/policy`, { enabled: true }],
        ["DELETE", `/orgs/${orgId}/policy`, undefined],
        ["GET", `/orgs/${orgId}/effective-policy`, undefined],
        ["GET", `/usage?orgId=${orgId}`, undefined],
      ] as const) {
        const res = await call(h, method, suffix, body);
        expect(res.status, `${method} ${suffix}`).toBe(404);
        const payload = await readJson(res);
        expect(payload.code, `${method} ${suffix}`).toBe("NOT_FOUND");
        expect(payload).not.toHaveProperty("data");
      }
    }
    // Nothing was written and nothing was audited for the unknown orgs.
    expect(h.storage.state.platformOrgPolicies.size).toBe(0);
    expect(h.auditEvents).toEqual([]);

    // Malformed bodies for a known org are 400s and write nothing.
    const malformed = await call(h, "PUT", `/orgs/${ORG_ONE}/policy`, { enabled: "yes" });
    expect(malformed.status).toBe(400);
    expect((await readJson(malformed)).code).toBe("VALIDATION_ERROR");
    const badExpiry = await call(h, "PUT", `/orgs/${ORG_ONE}/policy`, { expiresAt: "tomorrow" });
    expect(badExpiry.status).toBe(400);
    expect((await readJson(badExpiry)).code).toBe("VALIDATION_ERROR");
    expect(h.storage.state.platformOrgPolicies.size).toBe(0);
    expect(h.auditEvents).toEqual([]);
  });
});

describe("platform LLM routes — usage", () => {
  const PLATFORM_CREDENTIAL = "44444444-4444-4444-8444-444444444444";
  const usageSeed = {
    credentials: [
      credential({
        id: PLATFORM_CREDENTIAL,
        providerId: "prov-platform",
        label: "Platform key",
        last4: "9999",
      }),
      byokCredential({ id: BYOK_CREDENTIAL_ID, providerId: "prov-org", last4: "1234" }),
    ],
    usage: [
      usageRow({
        id: "usage-platform",
        orgId: ORG_ONE,
        userId: "user-1",
        model: "gpt-a",
        providerId: "prov-platform",
        credentialId: PLATFORM_CREDENTIAL,
        funding: "platform",
        tokensIn: 100,
        tokensOut: 50,
        createdAt: new Date("2026-12-11T00:00:00.000Z"),
      }),
      usageRow({
        id: "usage-byok",
        orgId: ORG_ONE,
        userId: "user-2",
        model: "org-m",
        providerId: "prov-org",
        credentialId: BYOK_CREDENTIAL_ID,
        funding: "tenant",
        tokensIn: 200,
        tokensOut: 100,
        createdAt: new Date("2026-12-12T00:00:00.000Z"),
      }),
      usageRow({
        id: "usage-org-two",
        orgId: ORG_TWO,
        userId: "user-3",
        model: "other-m",
        providerId: "prov-org-two",
        credentialId: "cred-other",
        funding: "tenant",
        tokensIn: 900,
        tokensOut: 100,
        createdAt: new Date("2026-12-12T00:00:00.000Z"),
      }),
    ],
  };

  it("reads per-org usage with full fidelity (real platform + BYOK credential ids) and pages by cursor", async () => {
    const h = createPlatformHarness({ seed: usageSeed });
    const org = await call(h, "GET", `/usage?orgId=${ORG_ONE}`);
    expect(org.status).toBe(200);
    const raw = await org.text();
    const page = JSON.parse(raw).data;
    expect(page.items.map((row: { id: string }) => row.id)).toEqual([
      "usage-byok",
      "usage-platform",
    ]);
    // Platform readers keep full fidelity: the platform credential id is present in rows + summary.
    expect(page.items.find((row: { id: string }) => row.id === "usage-platform")).toMatchObject({
      credentialId: PLATFORM_CREDENTIAL,
      funding: "platform",
    });
    expect(page.items.find((row: { id: string }) => row.id === "usage-byok")).toMatchObject({
      credentialId: BYOK_CREDENTIAL_ID,
      funding: "tenant",
    });
    expect(raw).toContain(PLATFORM_CREDENTIAL);
    const buckets = bucketsByKey(page.summary.byCredential);
    expect(buckets[PLATFORM_CREDENTIAL]).toMatchObject({ tokensTotal: 150, runs: 1 });
    expect(buckets[BYOK_CREDENTIAL_ID]).toMatchObject({ tokensTotal: 300, runs: 1 });
    expect(page.summary.total).toEqual({
      tokensIn: 300,
      tokensOut: 150,
      tokensTotal: 450,
      runs: 2,
    });
    expect(page.nextCursor).toBeNull();
    expect(raw).not.toContain("usage-org-two");
    expect(raw).not.toContain("cred-other");

    // limit=1 → one row + cursor; summary stays complete (not page-local).
    const page1 = (await readJson(await call(h, "GET", `/usage?orgId=${ORG_ONE}&limit=1`))).data;
    expect(page1.items.map((row: { id: string }) => row.id)).toEqual(["usage-byok"]);
    expect(typeof page1.nextCursor).toBe("string");
    expect(page1.summary.total.tokensTotal).toBe(450);
    const page2 = (
      await readJson(
        await call(
          h,
          "GET",
          `/usage?orgId=${ORG_ONE}&limit=1&cursor=${encodeURIComponent(page1.nextCursor)}`,
        ),
      )
    ).data;
    expect(page2.items.map((row: { id: string }) => row.id)).toEqual(["usage-platform"]);
    expect(page2.nextCursor).toBeNull();

    // Cursor is bound to the org + filters: replaying it under another org or filter is refused.
    const wrongOrg = await call(
      h,
      "GET",
      `/usage?orgId=${ORG_TWO}&limit=1&cursor=${encodeURIComponent(page1.nextCursor)}`,
    );
    expect(wrongOrg.status).toBe(400);
    const wrongOrgBody = await readJson(wrongOrg);
    expect(wrongOrgBody.code).toBe("INVALID_CURSOR");
    expect(wrongOrgBody.details).toMatchObject({ reason: "wrong_query" });
    const wrongFilter = await call(
      h,
      "GET",
      `/usage?orgId=${ORG_ONE}&limit=1&funding=platform&cursor=${encodeURIComponent(page1.nextCursor)}`,
    );
    expect(wrongFilter.status).toBe(400);
    expect((await readJson(wrongFilter)).code).toBe("INVALID_CURSOR");

    const funding = (
      await readJson(await call(h, "GET", `/usage?orgId=${ORG_ONE}&funding=platform`))
    ).data;
    expect(funding.items.map((row: { id: string }) => row.id)).toEqual(["usage-platform"]);
    expect(bucketsByKey(funding.summary.byCredential)).toEqual({
      [PLATFORM_CREDENTIAL]: expect.objectContaining({ tokensTotal: 150, runs: 1 }),
    });
    // No org-scope-style bucket collapse on the platform surface: the bucket key is the real id.
    expect(Object.keys(bucketsByKey(funding.summary.byCredential))).toEqual([PLATFORM_CREDENTIAL]);

    // The org selector is required; invalid paging/filter shapes are 400s.
    for (const [suffix, expectedCode] of [
      ["", "VALIDATION_ERROR"],
      ["?limit=1", "VALIDATION_ERROR"],
      ["?orgId=org-1&limit=0", "INVALID_PAGE_LIMIT"],
      ["?orgId=org-1&limit=abc", "INVALID_PAGE_LIMIT"],
      ["?orgId=org-1&cursor=not-a-cursor", "INVALID_CURSOR"],
      ["?orgId=org-1&offset=1", "VALIDATION_ERROR"],
      ["?orgId=org-1&period=bad", "VALIDATION_ERROR"],
      ["?orgId=org-1&notAFilter=x", "VALIDATION_ERROR"],
      ["?orgId=org-1&credentialId=not-a-uuid", "VALIDATION_ERROR"],
      ["?orgId=org-1&providerId=prov-platform", "VALIDATION_ERROR"],
    ] as const) {
      const res = await call(h, "GET", `/usage${suffix}`);
      expect(res.status, suffix).toBe(400);
      expect((await readJson(res)).code, suffix).toBe(expectedCode);
    }
    expect(h.auditEvents).toEqual([]);
  });

  it("resolves ONE effective month per request and refuses a previous-month cursor", async () => {
    const december = createPlatformHarness({
      seed: usageSeed,
      now: new Date("2026-12-15T12:00:00.000Z"),
    });
    const decAll = (await readJson(await call(december, "GET", `/usage?orgId=${ORG_ONE}`))).data;
    expect(decAll.summary.period).toBe("2026-12");
    expect(decAll.items.map((row: { id: string }) => row.id)).toEqual([
      "usage-byok",
      "usage-platform",
    ]);
    const decFirst = (
      await readJson(await call(december, "GET", `/usage?orgId=${ORG_ONE}&limit=1`))
    ).data;
    expect(decFirst.items.map((row: { id: string }) => row.id)).toEqual(["usage-byok"]);
    const decemberCursor = decFirst.nextCursor as string;

    const january = createPlatformHarness({
      seed: usageSeed,
      now: new Date("2027-01-15T12:00:00.000Z"),
    });
    const janDefault = (await readJson(await call(january, "GET", `/usage?orgId=${ORG_ONE}`))).data;
    expect(janDefault.summary.period).toBe("2027-01");
    expect(janDefault.items).toEqual([]);

    const replayed = await call(
      january,
      "GET",
      `/usage?orgId=${ORG_ONE}&limit=1&cursor=${encodeURIComponent(decemberCursor)}`,
    );
    expect(replayed.status).toBe(400);
    const replayedBody = await readJson(replayed);
    expect(replayedBody.code).toBe("INVALID_CURSOR");
    expect(replayedBody.details).toMatchObject({ reason: "wrong_query" });

    // Explicit January period for December rows is empty; explicit December period accepts the cursor.
    const explicitJan = (
      await readJson(await call(january, "GET", `/usage?orgId=${ORG_ONE}&period=2027-01`))
    ).data;
    expect(explicitJan.items).toEqual([]);
    expect(explicitJan.summary.period).toBe("2027-01");
    const continued = await call(
      january,
      "GET",
      `/usage?orgId=${ORG_ONE}&period=2026-12&limit=1&cursor=${encodeURIComponent(decemberCursor)}`,
    );
    expect(continued.status).toBe(200);
    const continuedBody = await readJson(continued);
    expect(continuedBody.data.items.map((row: { id: string }) => row.id)).toEqual([
      "usage-platform",
    ]);
    expect(continuedBody.data.summary.period).toBe("2026-12");
  });

  it("validates UUID filter shapes and accepts real-id credentialId/providerId filters", async () => {
    const PROVIDER_UUID = "55555555-5555-4555-8555-555555555555";
    const h = createPlatformHarness({
      seed: {
        credentials: [credential({ id: PLATFORM_CREDENTIAL, providerId: "prov-platform" })],
        usage: [
          usageRow({
            id: "usage-filter",
            orgId: ORG_ONE,
            userId: "user-1",
            model: "gpt-a",
            providerId: PROVIDER_UUID,
            credentialId: PLATFORM_CREDENTIAL,
            funding: "platform",
            createdAt: new Date("2026-12-11T00:00:00.000Z"),
          }),
        ],
      },
    });
    const byCredential = await call(
      h,
      "GET",
      `/usage?orgId=${ORG_ONE}&credentialId=${PLATFORM_CREDENTIAL}`,
    );
    expect(byCredential.status).toBe(200);
    expect((await readJson(byCredential)).data.items.map((row: { id: string }) => row.id)).toEqual([
      "usage-filter",
    ]);
    const byProvider = await call(h, "GET", `/usage?orgId=${ORG_ONE}&providerId=${PROVIDER_UUID}`);
    expect(byProvider.status).toBe(200);
    expect((await readJson(byProvider)).data.items.map((row: { id: string }) => row.id)).toEqual([
      "usage-filter",
    ]);
    for (const query of [
      "credentialId=cred-plat-SECRET",
      "credentialId=not-a-uuid",
      "providerId=prov-platform",
    ]) {
      const res = await call(h, "GET", `/usage?orgId=${ORG_ONE}&${query}`);
      expect(res.status, query).toBe(400);
      expect((await readJson(res)).code, query).toBe("VALIDATION_ERROR");
    }
  });
});

describe("platform LLM routes — table consistency", () => {
  it("pins the platform route table's prefix and the per-org override shapes", () => {
    for (const route of Object.values(llmPlatformRouteTable)) {
      expect(route.path.startsWith("/api/platform/llm/")).toBe(true);
    }
    expect(llmPlatformRouteTable.setOrgPolicy.path).toBe("/api/platform/llm/orgs/:orgId/policy");
    expect(llmPlatformRouteTable.orgEffectivePolicy.path).toBe(
      "/api/platform/llm/orgs/:orgId/effective-policy",
    );
    expect(PLATFORM_PROVIDER.baseUrl).toBe("https://api.openai.com/v1");
    expect(OTHER_ORG_PROVIDER.orgId).toBe(ORG_TWO);
  });
});
