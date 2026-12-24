import { PERMISSIONS, type PermissionKey } from "@noname/auth";
import { LLM_ERROR_CODES, llmTenantRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../../kernel/errors/error-handler";
import { createVaultSecretStore } from "../adapters/vault";
import { LLM_ERROR_HTTP_STATUS, LlmError } from "../errors";
import type { LlmService } from "../service";
import {
  byokCredential,
  credential,
  orgPolicy,
  platformPolicy,
  ref,
  usageRow,
} from "../testing/fixtures";
import { createLlmTenantRoutes } from "./routes";
import {
  ADMIN_USER,
  ALL_TENANT_PERMISSIONS,
  createTenantHarness,
  OTHER_ORG,
  PLATFORM_ORG,
  readJson,
  scriptedModelFetch,
  slugTenantSettings,
  TENANT_ORG,
} from "./test-harness.test-helper";

const authState = vi.hoisted(() => ({
  actor: null as null | { userId: string; permissions: PermissionKey[]; type?: "human" | "agent" },
}));

vi.mock("../../auth/http/middleware", () => ({
  requireAuthenticatedActor: vi.fn(async () => {
    const actor = authState.actor;
    if (!actor) {
      return new Response(JSON.stringify({ error: "Authentication required" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }
    if (actor.type === "agent") {
      return {
        type: "agent",
        agentId: "agent-1",
        agentSlug: "site-builder",
        onBehalfOf: "user-1",
        orgId: "org-1",
        permissions: actor.permissions,
        userToken: "agent-token",
      };
    }
    return {
      type: "human",
      userId: actor.userId,
      permissions: actor.permissions,
      verticalPermissions: [],
      userToken: "user-token",
    };
  }),
  requirePlatformOperator: vi.fn(async () => {
    return new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
      headers: { "content-type": "application/json" },
    });
  }),
  requireHumanPermission: vi.fn(),
  requirePermission: vi.fn(),
}));

function signIn(
  permissions: readonly PermissionKey[] = ALL_TENANT_PERMISSIONS,
  userId = ADMIN_USER,
) {
  authState.actor = { userId, permissions: [...permissions] };
}

function url(path: string, orgId: string = TENANT_ORG): string {
  return `/api/integrations/${orgId}/llm${path}`;
}

const SECRET = "sk-byok-super-secret-1234";
const DRAFT_SECRET = "sk-draft-super-secret-5678";
const PLATFORM_SECRET = "sk-platform-super-secret-9999";

beforeEach(() => {
  signIn();
  delete process.env.PLATFORM_ORG_ID;
});

describe("tenant LLM routes — authorization", () => {
  it("requires an authenticated human; agents and anonymous callers are refused", async () => {
    authState.actor = null;
    const anonymous = createTenantHarness();
    for (const [method, path] of [
      ["GET", url("/credentials")],
      ["GET", url("/composer-eligibility")],
      ["GET", url("/usage")],
    ] as const) {
      const res = await anonymous.app.request(path, { method });
      expect(res.status, `${method} ${path}`).toBe(401);
    }

    authState.actor = {
      userId: "agent-1",
      permissions: [...ALL_TENANT_PERMISSIONS],
      type: "agent",
    };
    const agent = createTenantHarness();
    for (const [method, path] of [
      ["GET", url("/credentials")],
      ["GET", url("/composer-eligibility")],
      ["GET", url("/usage")],
    ] as const) {
      const res = await agent.app.request(path, { method });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
  });

  it("refuses approval/review-only actors on keys and policy; they keep only their actor-scoped reads", async () => {
    // An editor/reviewer holds content:draft_write. It may see what it may run and its own usage,
    // never providers/credentials/models/policy or another member's data.
    const editor = [PERMISSIONS.CONTENT_DRAFT_WRITE] as const;
    signIn(editor);
    const h = createTenantHarness({
      seed: {
        usage: [
          usageRow({ orgId: TENANT_ORG, userId: "someone-else", model: "gpt-a" }),
          usageRow({ orgId: TENANT_ORG, userId: ADMIN_USER, model: "gpt-a" }),
        ],
      },
    });
    const denied: Array<[string, string, string?]> = [
      ["GET", "/providers"],
      ["POST", "/providers", JSON.stringify({ name: "X", kind: "anthropic" })],
      ["GET", "/credentials"],
      [
        "POST",
        "/credentials",
        JSON.stringify({ providerId: "prov-org", label: "k", apiKey: SECRET }),
      ],
      ["GET", "/models"],
      ["POST", "/models", JSON.stringify({ providerId: "prov-org", modelId: "m" })],
      [
        "PATCH",
        "/models/availability",
        JSON.stringify({ providerId: "prov-org", modelId: "org-m", available: false }),
      ],
      ["GET", "/policy"],
      ["PATCH", "/policy", JSON.stringify({ limits: { monthlyTokens: 10 } })],
      ["GET", "/members/user-2/policy"],
      ["PUT", "/members/user-2/policy", JSON.stringify({ limits: { monthlyTokens: 10 } })],
      ["GET", "/effective-policy"],
      ["GET", "/usage?scope=org"],
    ];
    for (const [method, path, body] of denied) {
      const res = await h.app.request(url(path), {
        method,
        ...(body ? { body, headers: { "content-type": "application/json" } } : {}),
      });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    expect(h.auditEvents).toEqual([]);

    // Allowed: the actor's own eligibility and own usage only.
    const eligibility = await h.app.request(url("/composer-eligibility"));
    expect(eligibility.status).toBe(200);
    expect((await readJson(eligibility)).data.userId).toBe(ADMIN_USER);

    const own = await h.app.request(url("/usage"));
    expect(own.status).toBe(200);
    const ownBody = await readJson(own);
    expect(ownBody.data.rows).toHaveLength(1);
    expect(ownBody.data.rows[0].userId).toBe(ADMIN_USER);
    expect(ownBody.data.summary.total.runs).toBe(1);

    // Naming another member in own scope is a refusal, not a silent widening.
    const other = await h.app.request(url("/usage?scope=own&userId=someone-else"));
    expect(other.status).toBe(400);
    expect((await readJson(other)).code).toBe("VALIDATION_ERROR");
    const preview = await h.app.request(url("/composer-eligibility?userId=someone-else"));
    expect(preview.status).toBe(403);
  });

  it("lets an agent-policy permission manage policy/limits while keys stay integrations-only", async () => {
    signIn([PERMISSIONS.AGENT_MANAGE]);
    const h = createTenantHarness();
    expect((await h.app.request(url("/credentials"))).status).toBe(403);
    expect((await h.app.request(url("/providers"))).status).toBe(403);

    const read = await h.app.request(url("/policy"));
    expect(read.status).toBe(200);
    const patch = await h.app.request(url("/policy"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ limits: { monthlyTokens: 500 } }),
    });
    expect(patch.status).toBe(200);
    expect((await readJson(patch)).data.limits).toEqual({ monthlyTokens: 500 });
    expect((await h.app.request(url("/effective-policy"))).status).toBe(200);
    expect((await h.app.request(url("/usage?scope=org"))).status).toBe(200);

    const memberPut = await h.app.request(url("/members/user-2/policy"), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ limits: { monthlyTokens: 100 } }),
    });
    expect(memberPut.status).toBe(200);
    expect((await h.app.request(url("/members/user-2/policy"))).status).toBe(200);
  });

  it("hides other tenants behind 404 and never mutates them", async () => {
    const h = createTenantHarness({
      seed: {
        credentials: [
          byokCredential({ id: "cred-org-two", orgId: OTHER_ORG, providerId: "prov-org-two" }),
        ],
      },
    });
    const read = await h.app.request(url("/credentials", OTHER_ORG));
    expect(read.status).toBe(404);
    const write = await h.app.request(url("/providers", OTHER_ORG), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Intruder", kind: "anthropic" }),
    });
    expect(write.status).toBe(404);
    expect(h.auditEvents).toEqual([]);
    expect([...h.storage.state.providers.values()].some((p) => p.name === "Intruder")).toBe(false);

    // A credential id from another org is not readable through this org's scope either.
    const crossCredential = await h.app.request(url("/credentials/cred-org-two"));
    expect(crossCredential.status).toBe(404);
    expect((await readJson(crossCredential)).code).toBe("LLM_CREDENTIAL_NOT_FOUND");
  });

  it("lets a platform-org caller act for a tenant only when it also holds the tenant permission", async () => {
    process.env.PLATFORM_ORG_ID = PLATFORM_ORG;
    const h = createTenantHarness({ callerOrgId: PLATFORM_ORG });
    // Acting-org join alone is not authority: platform_operator does not hold integrations:manage.
    signIn([PERMISSIONS.PLATFORM_LLM_MANAGE], "operator-1");
    expect((await h.app.request(url("/credentials"))).status).toBe(403);
    signIn(ALL_TENANT_PERMISSIONS, "operator-1");
    expect((await h.app.request(url("/credentials"))).status).toBe(200);
    delete process.env.PLATFORM_ORG_ID;
  });

  it("resolves a store slug to the org id and refuses an unknown slug", async () => {
    const h = createTenantHarness({
      tenantSettings: slugTenantSettings({ acme: TENANT_ORG }),
    });
    const ok = await h.app.request(url("/providers", "acme"));
    expect(ok.status).toBe(200);
    const unknown = await h.app.request(url("/providers", "no-such-store"));
    expect(unknown.status).toBe(404);
  });
});

describe("tenant LLM routes — providers", () => {
  it("creates and updates org-scoped providers with audit; platform and other-org providers are not writable", async () => {
    const h = createTenantHarness();
    const created = await h.app.request(url("/providers"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "OpenRouter",
        kind: "openai_compatible",
        baseUrl: "https://openrouter.ai/api/v1",
      }),
    });
    expect(created.status).toBe(201);
    const provider = (await readJson(created)).data;
    expect(provider).toMatchObject({
      scope: "org",
      orgId: TENANT_ORG,
      name: "OpenRouter",
      kind: "openai_compatible",
      baseUrl: "https://openrouter.ai/api/v1",
      status: "active",
    });
    expect(h.auditEvents).toEqual([
      expect.objectContaining({
        orgId: TENANT_ORG,
        action: "llm.provider.created",
        actorType: "user",
        actorId: ADMIN_USER,
        subjectType: "llm.provider",
        subjectId: provider.id,
        metadata: expect.objectContaining({ providerId: provider.id, kind: "openai_compatible" }),
      }),
    ]);

    const patched = await h.app.request(url(`/providers/${provider.id}`), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "OpenRouter EU", status: "disabled" }),
    });
    expect(patched.status).toBe(200);
    expect((await readJson(patched)).data).toMatchObject({
      name: "OpenRouter EU",
      status: "disabled",
    });
    expect(h.auditEvents[1]).toMatchObject({
      action: "llm.provider.updated",
      subjectId: provider.id,
      metadata: { changed: ["name", "status"] },
    });

    // A platform provider is visible but not writable by a tenant.
    const platformWrite = await h.app.request(url("/providers/prov-platform"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Hijacked" }),
    });
    expect(platformWrite.status).toBe(404);
    expect((await readJson(platformWrite)).code).toBe("LLM_PROVIDER_NOT_FOUND");
    // Another org's provider is invisible.
    const otherWrite = await h.app.request(url("/providers/prov-org-two"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Hijacked" }),
    });
    expect(otherWrite.status).toBe(404);
    expect(h.storage.state.providers.get("prov-platform")?.name).toBe("Platform OpenAI");
  });

  it("lists the visible providers (platform + own) and validates base URLs and names", async () => {
    const h = createTenantHarness();
    const list = await h.app.request(url("/providers"));
    expect(list.status).toBe(200);
    const ids = (await readJson(list)).data.providers.map((p: { id: string }) => p.id).sort();
    expect(ids).toEqual(["prov-org", "prov-platform"]);

    const privateUrl = await h.app.request(url("/providers"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Internal",
        kind: "openai_compatible",
        baseUrl: "https://127.0.0.1/v1",
      }),
    });
    expect(privateUrl.status).toBe(400);
    expect((await readJson(privateUrl)).code).toBe("LLM_CREDENTIAL_INVALID");

    const duplicate = await h.app.request(url("/providers"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Org gateway", kind: "anthropic", baseUrl: null }),
    });
    expect(duplicate.status).toBe(409);
    expect((await readJson(duplicate)).code).toBe("LLM_PROVIDER_CONFLICT");

    const malformed = await h.app.request(url("/providers"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "", kind: "not-a-kind" }),
    });
    expect(malformed.status).toBe(400);
    expect((await readJson(malformed)).code).toBe("VALIDATION_ERROR");

    // A body that is not JSON is the caller's mistake (400), not a 500.
    const broken = await h.app.request(url("/providers"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    expect(broken.status).toBe(400);
    expect((await readJson(broken)).code).toBe("VALIDATION_ERROR");
    expect(h.auditEvents).toEqual([]);
  });
});

describe("tenant LLM routes — credentials", () => {
  it("creates a BYOK credential, redacts every response and audits without secrets", async () => {
    const h = createTenantHarness();
    const created = await h.app.request(url("/credentials"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        providerId: "prov-org",
        label: "Org primary",
        apiKey: SECRET,
        defaultModel: { providerId: "prov-org", modelId: "org-m" },
        limits: { monthlyTokens: 5000 },
      }),
    });
    expect(created.status).toBe(201);
    const rawCreated = await created.text();
    const credential = JSON.parse(rawCreated).data;
    expect(credential).toMatchObject({
      providerId: "prov-org",
      providerName: "Org gateway",
      scope: "org",
      orgId: TENANT_ORG,
      label: "Org primary",
      funding: "tenant",
      status: "active",
      trial: false,
      last4: "1234",
      limits: { monthlyTokens: 5000 },
    });
    expect(credential).not.toHaveProperty("apiKey");
    expect(credential).not.toHaveProperty("vaultPath");
    expect(rawCreated).not.toContain("super-secret");
    expect(rawCreated).not.toContain("noname/orgs");
    // The secret lives in Vault at the canonical org path; the row holds the reference only.
    expect(h.entries?.get(`noname/orgs/${TENANT_ORG}/llm/${credential.id}`)).toEqual({
      apiKey: SECRET,
    });

    const list = await h.app.request(url("/credentials"));
    const rawList = await list.text();
    expect(list.status).toBe(200);
    expect(rawList).not.toContain("super-secret");
    expect(rawList).not.toContain("noname/orgs");
    expect(JSON.parse(rawList).data.credentials).toHaveLength(1);

    const single = await h.app.request(url(`/credentials/${credential.id}`));
    const rawSingle = await single.text();
    expect(single.status).toBe(200);
    expect(rawSingle).not.toContain("super-secret");
    expect(rawSingle).not.toContain("noname/orgs");

    expect(h.auditEvents).toHaveLength(1);
    expect(h.auditEvents[0]).toMatchObject({
      orgId: TENANT_ORG,
      action: "llm.credential.created",
      actorType: "user",
      actorId: ADMIN_USER,
      subjectType: "llm.credential",
      subjectId: credential.id,
    });
    const auditJson = JSON.stringify(h.auditEvents);
    expect(auditJson).not.toContain("super-secret");
    expect(auditJson).not.toContain("noname/orgs");
    expect(h.auditEvents[0]?.metadata).toMatchObject({ last4: "1234" });
  });

  it("rejects self-declared platform funding and governance fields on the tenant wire", async () => {
    const h = createTenantHarness();
    for (const forbidden of [
      { funding: "platform" },
      { trial: true },
      { expiresAt: "2030-01-01T00:00:00.000Z" },
    ]) {
      const res = await h.app.request(url("/credentials"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          providerId: "prov-org",
          label: "Sneaky",
          apiKey: SECRET,
          ...forbidden,
        }),
      });
      expect(res.status, JSON.stringify(forbidden)).toBe(400);
      expect((await readJson(res)).code).toBe("VALIDATION_ERROR");
    }
    expect(h.entries?.size ?? 0).toBe(0);
    expect(h.auditEvents).toEqual([]);
  });

  it("supports update, rotate, disable/enable and revoke with audit; revoked keys fail closed", async () => {
    const h = createTenantHarness();
    const created = await h.app.request(url("/credentials"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ providerId: "prov-org", label: "Org key", apiKey: SECRET }),
    });
    const credentialId = (await readJson(created)).data.id as string;

    const updated = await h.app.request(url(`/credentials/${credentialId}`), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "Org key 2", limits: { runTokens: 250 } }),
    });
    expect(updated.status).toBe(200);
    expect((await readJson(updated)).data).toMatchObject({
      label: "Org key 2",
      limits: { runTokens: 250 },
    });

    const rotated = await h.app.request(url(`/credentials/${credentialId}/rotate`), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: "sk-rotated-secret-0000" }),
    });
    expect(rotated.status).toBe(200);
    const rotatedRaw = await rotated.text();
    expect(rotatedRaw).not.toContain("rotated-secret");
    expect(JSON.parse(rotatedRaw).data.last4).toBe("0000");
    expect(h.entries?.get(`noname/orgs/${TENANT_ORG}/llm/${credentialId}`)).toEqual({
      apiKey: "sk-rotated-secret-0000",
    });

    // An optional-body action still rejects malformed JSON instead of treating it as empty.
    const brokenDisable = await h.app.request(url(`/credentials/${credentialId}/disable`), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    expect(brokenDisable.status).toBe(400);
    expect((await readJson(brokenDisable)).code).toBe("VALIDATION_ERROR");

    const disabled = await h.app.request(url(`/credentials/${credentialId}/disable`), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "key leaked" }),
    });
    expect(disabled.status).toBe(200);
    expect((await readJson(disabled)).data).toMatchObject({
      status: "disabled",
      governance: { disabledReason: "key leaked", disabledBy: ADMIN_USER },
    });

    const enabled = await h.app.request(url(`/credentials/${credentialId}/enable`), {
      method: "POST",
    });
    expect(enabled.status).toBe(200);
    expect((await readJson(enabled)).data).toMatchObject({
      status: "active",
      governance: { disabledReason: null, disabledBy: null },
    });

    const revoked = await h.app.request(url(`/credentials/${credentialId}/revoke`), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "offboarded" }),
    });
    expect(revoked.status).toBe(200);
    expect((await readJson(revoked)).data.status).toBe("revoked");

    // Revoked fails closed with the typed state error (409), never a silent re-enable.
    const again = await h.app.request(url(`/credentials/${credentialId}/rotate`), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: "sk-another-secret-1111" }),
    });
    expect(again.status).toBe(409);
    expect((await readJson(again)).code).toBe("LLM_CREDENTIAL_REVOKED");
    const enableRevoked = await h.app.request(url(`/credentials/${credentialId}/enable`), {
      method: "POST",
    });
    expect(enableRevoked.status).toBe(409);
    expect((await readJson(enableRevoked)).code).toBe("LLM_CREDENTIAL_REVOKED");
    const editRevoked = await h.app.request(url(`/credentials/${credentialId}`), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "no" }),
    });
    expect(editRevoked.status).toBe(409);
    expect((await readJson(editRevoked)).code).toBe("LLM_CREDENTIAL_REVOKED");

    expect(h.auditEvents.map((event) => event.action)).toEqual([
      "llm.credential.created",
      "llm.credential.updated",
      "llm.credential.rotated",
      "llm.credential.disabled",
      "llm.credential.enabled",
      "llm.credential.revoked",
    ]);
    const auditJson = JSON.stringify(h.auditEvents);
    expect(auditJson).not.toContain("rotated-secret");
    expect(auditJson).not.toContain("another-secret");
    expect(h.auditEvents[3]).toMatchObject({ reason: "key leaked" });
  });

  it("maps Vault setup and missing-secret failures to typed 503s", async () => {
    const unconfigured = createTenantHarness({ vault: createVaultSecretStore(null) });
    const create = await unconfigured.app.request(url("/credentials"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ providerId: "prov-org", label: "No vault", apiKey: SECRET }),
    });
    expect(create.status).toBe(503);
    expect((await readJson(create)).code).toBe("LLM_VAULT_UNCONFIGURED");
    expect(unconfigured.storage.state.credentials.size).toBe(0);
    expect(unconfigured.auditEvents).toEqual([]);

    // A credential row whose Vault path has no secret fails test/refresh closed.
    const missing = createTenantHarness({
      seed: {
        credentials: [byokCredential({ id: "cred-missing", providerId: "prov-org" })],
      },
    });
    const test = await missing.app.request(url("/credentials/cred-missing/test"), {
      method: "POST",
    });
    expect(test.status).toBe(503);
    expect((await readJson(test)).code).toBe("LLM_CREDENTIAL_SECRET_MISSING");
    const refresh = await missing.app.request(url("/credentials/cred-missing/models:refresh"), {
      method: "POST",
    });
    expect(refresh.status).toBe(503);
    expect((await readJson(refresh)).code).toBe("LLM_CREDENTIAL_SECRET_MISSING");
  });

  it("tests a stored or draft key server-side and refreshes the org-owned catalogue", async () => {
    const scripted = scriptedModelFetch(["org-m", "org-new"]);
    const h = createTenantHarness({
      fetch: scripted.fetch,
      vaultEntries: { [`noname/orgs/${TENANT_ORG}/llm/cred-byok`]: { apiKey: SECRET } },
      seed: {
        credentials: [byokCredential({ id: "cred-byok", providerId: "prov-org" })],
      },
    });

    const tested = await h.app.request(url("/credentials/cred-byok/test"), { method: "POST" });
    expect(tested.status).toBe(200);
    const testRaw = await tested.text();
    expect(JSON.parse(testRaw).data).toMatchObject({
      ok: true,
      providerId: "prov-org",
      models: [{ modelId: "org-m" }, { modelId: "org-new" }],
    });
    expect(testRaw).not.toContain(SECRET);
    expect(scripted.calls[0]).toMatchObject({
      url: "https://org.example/v1/models",
      authorization: `Bearer ${SECRET}`,
    });

    const draft = await h.app.request(url("/credentials/cred-byok/test"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: DRAFT_SECRET }),
    });
    expect(draft.status).toBe(200);
    expect(scripted.calls[1]?.authorization).toBe(`Bearer ${DRAFT_SECRET}`);

    const refreshed = await h.app.request(url("/credentials/cred-byok/models:refresh"), {
      method: "POST",
    });
    expect(refreshed.status).toBe(200);
    const refreshBody = (await readJson(refreshed)).data;
    expect(refreshBody).toMatchObject({ providerId: "prov-org", fetched: 2, markedUnavailable: 0 });
    expect(refreshBody.models.map((m: { modelId: string }) => m.modelId).sort()).toEqual([
      "org-m",
      "org-new",
    ]);
    expect(h.storage.state.models.has("prov-org\u0000org-new")).toBe(true);

    expect(h.auditEvents.map((event) => event.action)).toEqual([
      "llm.credential.tested",
      "llm.credential.tested",
      "llm.credential.models_refreshed",
    ]);
    expect(h.auditEvents[1]).toMatchObject({
      metadata: expect.objectContaining({ draftKey: true }),
    });
    // Audit metadata records the last4 only; never the tested draft key.
    const auditJson = JSON.stringify(h.auditEvents);
    expect(auditJson).not.toContain(DRAFT_SECRET);
    expect(auditJson).not.toContain(SECRET);
  });

  it("does not let a BYOK key on a platform provider rewrite the shared platform catalogue", async () => {
    const scripted = scriptedModelFetch(["gpt-a"]);
    const h = createTenantHarness({
      fetch: scripted.fetch,
      vaultEntries: {
        [`noname/orgs/${TENANT_ORG}/llm/cred-on-platform`]: { apiKey: SECRET },
      },
      seed: {
        credentials: [byokCredential({ id: "cred-on-platform", providerId: "prov-platform" })],
      },
    });
    // Testing a BYOK key against the shared platform endpoint is allowed (read-only).
    const test = await h.app.request(url("/credentials/cred-on-platform/test"), { method: "POST" });
    expect(test.status).toBe(200);
    expect((await readJson(test)).data.providerId).toBe("prov-platform");
    // Refreshing shared catalogue rows is refused as not org-owned.
    const refresh = await h.app.request(url("/credentials/cred-on-platform/models:refresh"), {
      method: "POST",
    });
    expect(refresh.status).toBe(404);
    const refreshBody = await readJson(refresh);
    expect(refreshBody.code).toBe("LLM_PROVIDER_NOT_FOUND");
    expect(refreshBody.details).toMatchObject({ reason: "not_org_owned" });
  });

  it("returns a typed 404 for unknown credentials", async () => {
    const h = createTenantHarness();
    const res = await h.app.request(url("/credentials/nope"));
    expect(res.status).toBe(404);
    expect((await readJson(res)).code).toBe("LLM_CREDENTIAL_NOT_FOUND");
  });
});

describe("tenant LLM routes — models", () => {
  it("lists visible models, adds manual models and toggles availability for owned providers only", async () => {
    const h = createTenantHarness();
    const list = await h.app.request(url("/models"));
    expect(list.status).toBe(200);
    const modelIds = (await readJson(list)).data.models
      .map((m: { modelId: string }) => m.modelId)
      .sort();
    expect(modelIds).toEqual(["gpt-a", "gpt-b", "org-m"]);

    const filtered = await h.app.request(url("/models?providerId=prov-org"));
    expect(
      (await readJson(filtered)).data.models.map((m: { modelId: string }) => m.modelId),
    ).toEqual(["org-m"]);
    const hidden = await h.app.request(url("/models?providerId=prov-org-two"));
    expect(hidden.status).toBe(404);

    const added = await h.app.request(url("/models"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        providerId: "prov-org",
        modelId: "org-manual",
        displayName: "Manual",
      }),
    });
    expect(added.status).toBe(201);
    expect((await readJson(added)).data).toMatchObject({
      providerId: "prov-org",
      modelId: "org-manual",
      source: "manual",
      available: true,
    });

    const toggled = await h.app.request(url("/models/availability"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ providerId: "prov-org", modelId: "org-m", available: false }),
    });
    expect(toggled.status).toBe(200);
    expect((await readJson(toggled)).data.available).toBe(false);

    for (const [method, path, payload] of [
      ["POST", "/models", { providerId: "prov-platform", modelId: "shared" }],
      ["POST", "/models", { providerId: "prov-org-two", modelId: "other" }],
      [
        "PATCH",
        "/models/availability",
        { providerId: "prov-platform", modelId: "gpt-a", available: false },
      ],
    ] as const) {
      const res = await h.app.request(url(path), {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      expect(res.status, `${method} ${path}`).toBe(404);
      expect((await readJson(res)).code).toBe("LLM_PROVIDER_NOT_FOUND");
    }
    const missing = await h.app.request(url("/models/availability"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ providerId: "prov-org", modelId: "missing", available: true }),
    });
    expect(missing.status).toBe(404);
    expect((await readJson(missing)).code).toBe("LLM_MODEL_NOT_FOUND");

    expect(h.auditEvents.map((event) => event.action)).toEqual([
      "llm.model.added",
      "llm.model.availability_updated",
    ]);
  });
});

describe("tenant LLM routes — policy, effective policy and composer eligibility", () => {
  it("patches the org policy with merge semantics and validates defaults against the effective set", async () => {
    const h = createTenantHarness({
      seed: {
        platformPolicy: platformPolicy({
          defaultModel: ref("prov-platform", "gpt-a"),
          defaultCredentialId: "cred-plat-1",
          allowedModels: [ref("prov-platform", "gpt-a")],
        }),
        credentials: [
          credential({ id: "cred-plat-1", providerId: "prov-platform" }),
          byokCredential({ id: "cred-byok", providerId: "prov-org" }),
        ],
      },
    });
    const initial = await h.app.request(url("/policy"));
    expect((await readJson(initial)).data).toMatchObject({
      orgId: TENANT_ORG,
      defaultModel: null,
      allowedModels: null,
      limits: {},
      allowPlatformFallback: false,
      alertThresholds: null,
      updatedBy: null,
    });

    const patched = await h.app.request(url("/policy"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        allowedModels: [
          { providerId: "prov-platform", modelId: "gpt-a" },
          { providerId: "prov-org", modelId: "org-m" },
        ],
        defaultModel: { providerId: "prov-platform", modelId: "gpt-a" },
        limits: { monthlyTokens: 2000, runTokens: 400 },
        userDefaults: { monthlyTokens: 500 },
        defaultCredentialId: "cred-byok",
        allowPlatformFallback: true,
        alertThresholds: { monthlyTokensPercent: 80 },
        agentTypeOverrides: {
          "site-builder": {
            limits: { monthlyTokens: 800 },
            defaultModel: { providerId: "prov-org", modelId: "org-m" },
          },
        },
        channelOverrides: {
          worker: { limits: { runTokens: 150 } },
        },
      }),
    });
    expect(patched.status).toBe(200);
    const policy = (await readJson(patched)).data;
    expect(policy).toMatchObject({
      orgId: TENANT_ORG,
      defaultModel: { providerId: "prov-platform", modelId: "gpt-a" },
      defaultCredentialId: "cred-byok",
      allowPlatformFallback: true,
      limits: { monthlyTokens: 2000, runTokens: 400 },
      userDefaults: { monthlyTokens: 500 },
      alertThresholds: { monthlyTokensPercent: 80 },
      updatedBy: ADMIN_USER,
    });
    expect(policy.agentTypeOverrides["site-builder"].limits).toEqual({ monthlyTokens: 800 });
    expect(policy.channelOverrides.worker.limits).toEqual({ runTokens: 150 });

    // PATCH is merge-safe at the field level: an update that omits allowlist/default/overrides keeps
    // them (a supplied `limits` object replaces the whole limits object, as the contract documents).
    const merged = await h.app.request(url("/policy"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ limits: { monthlyTokens: 1500, runTokens: 400 } }),
    });
    expect(merged.status).toBe(200);
    expect((await readJson(merged)).data).toMatchObject({
      allowedModels: [
        { providerId: "prov-platform", modelId: "gpt-a" },
        { providerId: "prov-org", modelId: "org-m" },
      ],
      defaultModel: { providerId: "prov-platform", modelId: "gpt-a" },
      limits: { monthlyTokens: 1500, runTokens: 400 },
      allowPlatformFallback: true,
    });

    // A default outside the configured allowlist is a validation error, never a silent fallback.
    const outsideAllowlist = await h.app.request(url("/policy"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ defaultModel: { providerId: "prov-platform", modelId: "gpt-b" } }),
    });
    expect(outsideAllowlist.status).toBe(400);
    expect((await readJson(outsideAllowlist)).code).toBe("LLM_MODEL_NOT_ALLOWED");

    const unknownModel = await h.app.request(url("/policy"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ defaultModel: { providerId: "prov-platform", modelId: "nope" } }),
    });
    expect(unknownModel.status).toBe(404);
    expect((await readJson(unknownModel)).code).toBe("LLM_MODEL_NOT_FOUND");

    const malformed = await h.app.request(url("/policy"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ limits: { monthlyTokens: -1 } }),
    });
    expect(malformed.status).toBe(400);
    expect((await readJson(malformed)).code).toBe("VALIDATION_ERROR");

    expect(h.auditEvents.map((event) => event.action)).toEqual([
      "llm.policy.updated",
      "llm.policy.updated",
    ]);
    expect(h.auditEvents[0]).toMatchObject({
      subjectType: "llm.org_policy",
      subjectId: TENANT_ORG,
      actorId: ADMIN_USER,
    });
    expect(h.auditEvents[1]?.metadata).toEqual({ changed: ["limits"] });
    // The failed attempts wrote no audit row and did not change the stored policy.
    const reread = (await readJson(await h.app.request(url("/policy")))).data;
    expect(reread.limits).toEqual({ monthlyTokens: 1500, runTokens: 400 });
  });

  it("reads and writes a per-member policy with validation and audit", async () => {
    const h = createTenantHarness({
      seed: { credentials: [byokCredential({ id: "cred-byok", providerId: "prov-org" })] },
    });
    const absent = await h.app.request(url("/members/user-2/policy"));
    expect(absent.status).toBe(200);
    expect((await readJson(absent)).data).toEqual({ policy: null });

    const saved = await h.app.request(url("/members/user-2/policy"), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        limits: { monthlyTokens: 300, runTokens: 100 },
        allowedModels: [{ providerId: "prov-org", modelId: "org-m" }],
        defaultModel: { providerId: "prov-org", modelId: "org-m" },
        defaultCredentialId: "cred-byok",
      }),
    });
    expect(saved.status).toBe(200);
    expect((await readJson(saved)).data).toMatchObject({
      orgId: TENANT_ORG,
      userId: "user-2",
      limits: { monthlyTokens: 300, runTokens: 100 },
      defaultCredentialId: "cred-byok",
      updatedBy: ADMIN_USER,
    });

    const read = await h.app.request(url("/members/user-2/policy"));
    expect((await readJson(read)).data.policy.userId).toBe("user-2");

    // A default outside the member's own allowlist is a validation error (400), never a fallback.
    const badDefault = await h.app.request(url("/members/user-2/policy"), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ defaultModel: { providerId: "prov-platform", modelId: "gpt-a" } }),
    });
    expect(badDefault.status).toBe(400);
    expect((await readJson(badDefault)).code).toBe("LLM_MODEL_NOT_ALLOWED");

    const foreignCredential = await h.app.request(url("/members/user-2/policy"), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ defaultCredentialId: "cred-from-nowhere" }),
    });
    expect(foreignCredential.status).toBe(404);
    expect((await readJson(foreignCredential)).code).toBe("LLM_CREDENTIAL_NOT_FOUND");

    expect(h.auditEvents.map((event) => event.action)).toEqual(["llm.member_policy.updated"]);
    expect(h.auditEvents[0]).toMatchObject({
      subjectType: "llm.member_policy",
      subjectId: `${TENANT_ORG}:user-2`,
      metadata: expect.objectContaining({ userId: "user-2" }),
    });
  });

  it("never exposes a platform credential id, secret or vault path in effective policy", async () => {
    const h = createTenantHarness({
      vaultEntries: { [`noname/orgs/${TENANT_ORG}/llm/cred-byok`]: { apiKey: SECRET } },
      seed: {
        platformPolicy: platformPolicy({
          defaultModel: { providerId: "prov-platform", modelId: "gpt-a" },
          defaultCredentialId: "cred-plat-1",
          allowedModels: [{ providerId: "prov-platform", modelId: "gpt-a" }],
          limitDefaults: { monthlyTokens: 1000 },
          hardCaps: { monthlyTokens: 5000 },
        }),
        credentials: [
          credential({
            id: "cred-plat-1",
            providerId: "prov-platform",
            label: "Platform key",
            last4: "9999",
          }),
          byokCredential({ id: "cred-byok", providerId: "prov-org" }),
        ],
        orgPolicy: orgPolicy({
          defaultModel: ref("prov-org", "org-m"),
          limits: { monthlyTokens: 300 },
          defaultCredentialId: "cred-byok",
        }),
      },
    });
    const res = await h.app.request(url("/effective-policy?userId=user-2"));
    expect(res.status).toBe(200);
    const raw = await res.text();
    const body = JSON.parse(raw).data;
    expect(body.platform.defaultCredentialId).toBeNull();
    expect(body.byok.defaultCredentialId).toBe("cred-byok");
    expect(raw).not.toContain("cred-plat-1");
    expect(raw).not.toContain(PLATFORM_SECRET);
    expect(raw).not.toContain("super-secret");
    expect(raw).not.toContain("noname/");
    expect(h.auditEvents).toEqual([]);
  });

  it("scopes composer eligibility to the actor and hides platform credential ids", async () => {
    const h = createTenantHarness({
      vaultEntries: { [`noname/orgs/${TENANT_ORG}/llm/cred-byok`]: { apiKey: SECRET } },
      seed: {
        platformPolicy: platformPolicy({
          defaultModel: { providerId: "prov-platform", modelId: "gpt-a" },
          defaultCredentialId: "cred-plat-1",
          allowedModels: [
            { providerId: "prov-platform", modelId: "gpt-a" },
            { providerId: "prov-platform", modelId: "gpt-b" },
          ],
        }),
        credentials: [
          credential({ id: "cred-plat-1", providerId: "prov-platform", last4: "9999" }),
          byokCredential({ id: "cred-byok", providerId: "prov-org", last4: "1234" }),
        ],
        orgPolicy: orgPolicy({
          defaultModel: ref("prov-org", "org-m"),
          defaultCredentialId: "cred-byok",
          allowPlatformFallback: true,
        }),
      },
    });
    signIn([PERMISSIONS.CONTENT_DRAFT_WRITE], "editor-1");
    const own = await h.app.request(url("/composer-eligibility"));
    expect(own.status).toBe(200);
    const raw = await own.text();
    const body = JSON.parse(raw).data;
    expect(body.userId).toBe("editor-1");
    expect(raw).not.toContain("cred-plat-1");
    expect(raw).not.toContain(PLATFORM_SECRET);

    const platformModel = body.models.find(
      (entry: { model: { providerId: string; modelId: string } }) =>
        entry.model.providerId === "prov-platform" && entry.model.modelId === "gpt-a",
    );
    expect(platformModel).toMatchObject({ funding: ["platform"], credentialChoices: [] });
    const byokModel = body.models.find(
      (entry: { model: { providerId: string; modelId: string } }) =>
        entry.model.providerId === "prov-org" && entry.model.modelId === "org-m",
    );
    expect(byokModel.credentialChoices).toEqual([
      expect.objectContaining({
        credentialId: "cred-byok",
        providerName: "Org gateway",
        funding: "tenant",
        last4: "1234",
      }),
    ]);

    // A plain agent creator may not preview another member's eligibility.
    const preview = await h.app.request(url("/composer-eligibility?userId=user-2"));
    expect(preview.status).toBe(403);
    signIn();
    const managerPreview = await h.app.request(url("/composer-eligibility?userId=user-2"));
    expect(managerPreview.status).toBe(200);
    expect((await readJson(managerPreview)).data.userId).toBe("user-2");
  });
});

describe("tenant LLM routes — usage", () => {
  const seedUsage = {
    usage: [
      usageRow({
        orgId: TENANT_ORG,
        userId: ADMIN_USER,
        model: "gpt-a",
        funding: "platform",
        tokensIn: 100,
        tokensOut: 50,
        createdAt: new Date("2026-12-10T00:00:00.000Z"),
      }),
      usageRow({
        orgId: TENANT_ORG,
        userId: "user-2",
        model: "org-m",
        funding: "tenant",
        tokensIn: 200,
        tokensOut: 100,
        createdAt: new Date("2026-12-11T00:00:00.000Z"),
      }),
      usageRow({
        orgId: TENANT_ORG,
        userId: "user-2",
        model: "org-m",
        funding: "tenant",
        tokensIn: 10,
        tokensOut: 5,
        createdAt: new Date("2026-12-12T00:00:00.000Z"),
      }),
      usageRow({
        orgId: OTHER_ORG,
        userId: "user-2",
        model: "other-m",
        funding: "tenant",
        tokensIn: 999,
        tokensOut: 1,
        createdAt: new Date("2026-12-12T00:00:00.000Z"),
      }),
    ],
  };

  it("serves own-scope usage to any member, filtered to the acting user", async () => {
    signIn([PERMISSIONS.CONTENT_DRAFT_WRITE], "user-2");
    const h = createTenantHarness({ seed: seedUsage });
    const own = await h.app.request(url("/usage"));
    expect(own.status).toBe(200);
    const body = (await readJson(own)).data;
    expect(body.rows.map((row: { userId: string }) => row.userId)).toEqual(["user-2", "user-2"]);
    expect(body.summary.total).toEqual({
      tokensIn: 210,
      tokensOut: 105,
      tokensTotal: 315,
      runs: 2,
    });
    // Rows only for this tenant; never another org's rows.
    expect(JSON.stringify(body)).not.toContain(OTHER_ORG);
    expect(body.limit).toBe(500);

    const withLimit = await h.app.request(url("/usage?limit=1"));
    const limited = (await readJson(withLimit)).data;
    expect(limited.rows).toHaveLength(1);
    expect(limited.limit).toBe(1);
    // The summary aggregates the whole filtered set, not just the returned page.
    expect(limited.summary.total.tokensTotal).toBe(315);
  });

  it("requires a management permission for org-scope usage and supports filters", async () => {
    signIn([PERMISSIONS.CONTENT_DRAFT_WRITE], "user-2");
    const denied = createTenantHarness({ seed: seedUsage });
    expect((await denied.app.request(url("/usage?scope=org"))).status).toBe(403);

    signIn();
    const h = createTenantHarness({ seed: seedUsage });
    const org = await h.app.request(url("/usage?scope=org"));
    expect(org.status).toBe(200);
    const body = (await readJson(org)).data;
    expect(body.rows).toHaveLength(3);
    expect(body.summary.total).toEqual({
      tokensIn: 310,
      tokensOut: 155,
      tokensTotal: 465,
      runs: 3,
    });
    expect(body.summary.byUser.map((bucket: { key: string }) => bucket.key).sort()).toEqual([
      ADMIN_USER,
      "user-2",
    ]);

    const byUser = await h.app.request(url("/usage?scope=org&userId=user-2"));
    expect((await readJson(byUser)).data.rows).toHaveLength(2);
    const byFunding = await h.app.request(url("/usage?scope=org&funding=platform"));
    expect((await readJson(byFunding)).data.rows).toHaveLength(1);
    const byModel = await h.app.request(url("/usage?scope=org&model=org-m"));
    expect((await readJson(byModel)).data.summary.total.tokensTotal).toBe(315);
    const byPeriod = await h.app.request(url("/usage?scope=org&period=2026-11"));
    expect((await readJson(byPeriod)).data.rows).toHaveLength(0);
    const byRange = await h.app.request(
      url("/usage?scope=org&from=2026-12-11T00:00:00.000Z&to=2026-12-11T12:00:00.000Z"),
    );
    expect(
      (await readJson(byRange)).data.rows.map((row: { tokensTotal: number }) => row.tokensTotal),
    ).toEqual([300]);

    for (const query of ["scope=all", "limit=0", "limit=501", "period=2026-1", "from=not-a-date"]) {
      const res = await h.app.request(url(`/usage?${query}`));
      expect(res.status, query).toBe(400);
      expect((await readJson(res)).code).toBe("VALIDATION_ERROR");
    }
    expect(h.auditEvents).toEqual([]);
  });
});

describe("tenant LLM routes — LlmError → HTTP mapping", () => {
  it("maps every LLM error code through LLM_ERROR_HTTP_STATUS with the code in the body", async () => {
    for (const code of LLM_ERROR_CODES) {
      const stub = {
        getCredential: async () => {
          throw new LlmError(code, `boom ${code}`, { source: "test" });
        },
      } as unknown as LlmService;
      const harnessApp = new Hono();
      harnessApp.use("*", async (c, next) => {
        c.set("orgId", TENANT_ORG);
        c.set("userId", ADMIN_USER);
        c.set("role", "admin");
        await next();
      });
      harnessApp.route(
        "/api/integrations",
        createLlmTenantRoutes({ service: stub, audit: async () => undefined }),
      );
      harnessApp.onError((err, c) => {
        const handled = handleDomainError(err, c);
        if (handled) return handled;
        throw err;
      });
      const res = await harnessApp.request(url("/credentials/cred-x"));
      expect(res.status, code).toBe(LLM_ERROR_HTTP_STATUS[code]);
      const body = await readJson(res);
      expect(body.code, code).toBe(code);
      expect(body.error, code).toBe(`boom ${code}`);
      expect(body.details, code).toEqual({ source: "test" });
    }
  });

  it("pins the route table's tenant path prefix", () => {
    for (const route of Object.values(llmTenantRouteTable)) {
      expect(route.path.startsWith("/api/integrations/:orgId/llm/")).toBe(true);
    }
  });
});
