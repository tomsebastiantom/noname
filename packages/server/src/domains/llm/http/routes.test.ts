import { PERMISSIONS, type PermissionKey } from "@noname/auth";
import { LLM_ERROR_CODES, type LlmUsageBucket, llmOrgRouteTable, llmPath } from "@noname/contracts";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../../kernel/errors/error-handler";
import { createVaultSecretStore } from "../adapters/vault";
import { LLM_ERROR_HTTP_STATUS, LlmError } from "../errors";
import { processLlmRefreshJob } from "../refresh-job";
import type { LlmService } from "../service";
import {
  byokCredential,
  credential,
  model,
  orgPolicy,
  platformPolicy,
  provider,
  ref,
  usageRow,
} from "../testing/fixtures";
import { createLlmOrgRoutes } from "./routes";
import {
  ADMIN_USER,
  ALL_ORG_PERMISSIONS,
  createOrgHarness,
  DEFAULT_MODELS,
  ORG_ONE,
  ORG_PROVIDER,
  ORG_TWO,
  OTHER_ORG_PROVIDER,
  PLATFORM_ORG,
  readJson,
  scriptedModelFetch,
  slugTenantSettings,
} from "./test-harness.test-helper";
import { PLATFORM_USAGE_BUCKET_KEY } from "./usage-projection";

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

function signIn(permissions: readonly PermissionKey[] = ALL_ORG_PERMISSIONS, userId = ADMIN_USER) {
  authState.actor = { userId, permissions: [...permissions] };
}

function url(path: string, orgSeg: string = ORG_ONE): string {
  return `/api/integrations/${orgSeg}/llm${path}`;
}

interface TableCall {
  key: string;
  method: string;
  path: string;
  body?: unknown;
}

/** Every org-table route as an HTTP call (table → router parity + guard matrices derive from this). */
function orgTableCalls(): TableCall[] {
  return Object.entries(llmOrgRouteTable).map(([key, route]) => {
    const path = llmPath(route, {
      orgId: ORG_ONE,
      providerId: "prov-org",
      credentialId: "cred-1",
      userId: "user-2",
    });
    return {
      key,
      method: route.method,
      path: key === "usage" ? `${path}?scope=org` : path,
      ...(route.method === "GET" || route.method === "DELETE" ? {} : { body: {} }),
    };
  });
}

const SECRET = "sk-byok-super-secret-1234";
const DRAFT_SECRET = "sk-draft-super-secret-5678";
const PRIVATE_PLATFORM_URL = "http://10.0.0.5:8080/v1";
/** Platform-internal fields that must never appear on the org surface. */
const PRIVATE_CAPABILITY_MARKER = "eu-private-region";
const PRIVATE_CREATOR = "platform-operator-private";
const PRIVATE_PLATFORM_PROVIDER = provider({
  id: "prov-platform",
  name: "Platform OpenAI",
  baseUrl: PRIVATE_PLATFORM_URL,
  capabilities: { region: PRIVATE_CAPABILITY_MARKER, privateProxy: true },
  createdBy: PRIVATE_CREATOR,
});

/** Harness whose platform provider base URL is a private http endpoint (must never reach an org). */
function privatePlatformHarness(
  options: Parameters<typeof createOrgHarness>[0] = {},
): ReturnType<typeof createOrgHarness> {
  return createOrgHarness({
    ...options,
    seed: {
      providers: [PRIVATE_PLATFORM_PROVIDER, ORG_PROVIDER, OTHER_ORG_PROVIDER],
      models: DEFAULT_MODELS,
      ...(options.seed ?? {}),
    },
  });
}

beforeEach(() => {
  signIn();
  delete process.env.PLATFORM_ORG_ID;
});

describe("org LLM routes — authorization", () => {
  it("requires an authenticated human; agents and anonymous callers are refused", async () => {
    authState.actor = null;
    const anonymous = createOrgHarness();
    for (const target of [
      ["GET", url("/credentials")],
      ["GET", url("/composer-eligibility")],
      ["GET", url("/usage")],
    ] as const) {
      const res = await anonymous.app.request(target[1], { method: target[0] });
      expect(res.status, `${target[0]} ${target[1]}`).toBe(401);
    }

    authState.actor = {
      userId: "agent-1",
      permissions: [...ALL_ORG_PERMISSIONS],
      type: "agent",
    };
    const agent = createOrgHarness();
    for (const target of [
      ["GET", url("/credentials")],
      ["GET", url("/composer-eligibility")],
      ["GET", url("/usage")],
    ] as const) {
      const res = await agent.app.request(target[1], { method: target[0] });
      expect(res.status, `${target[0]} ${target[1]}`).toBe(403);
    }
  });

  it("refuses approval/review-only actors on every org route except their actor-scoped reads", async () => {
    // An editor/reviewer holds content:draft_write. It may see what it may run and its own usage,
    // never providers/credentials/models/policy or another member's data. The matrix is derived
    // from the route table, so a newly added route cannot quietly skip the guard.
    const editor = [PERMISSIONS.CONTENT_DRAFT_WRITE] as const;
    signIn(editor);
    const h = createOrgHarness({
      seed: {
        usage: [
          usageRow({ orgId: ORG_ONE, userId: "someone-else", model: "gpt-a" }),
          usageRow({ orgId: ORG_ONE, userId: ADMIN_USER, model: "gpt-a" }),
        ],
      },
    });
    // `usage` in the table call carries `scope=org` (a management read), so the only route the
    // editor may call in this matrix is the actor-scoped composer eligibility; own usage is
    // exercised separately below with its default `scope=own`.
    const allowedToEditor = new Set(["composerEligibility"]);
    const calls = orgTableCalls();
    expect(calls).toHaveLength(26);
    for (const call of calls) {
      const res = await h.app.request(call.path, {
        method: call.method,
        ...(call.body !== undefined
          ? { headers: { "content-type": "application/json" }, body: JSON.stringify(call.body) }
          : {}),
      });
      const expected = allowedToEditor.has(call.key) ? 200 : 403;
      expect(res.status, `${call.key} ${call.method} ${call.path}`).toBe(expected);
    }
    expect(h.auditEvents).toEqual([]);

    // Allowed actor-scoped reads only.
    const eligibility = await h.app.request(url("/composer-eligibility"));
    expect(eligibility.status).toBe(200);
    expect((await readJson(eligibility)).data.userId).toBe(ADMIN_USER);
    const own = await h.app.request(url("/usage"));
    const ownBody = await readJson(own);
    expect(ownBody.data.items).toHaveLength(1);
    expect(ownBody.data.items[0].userId).toBe(ADMIN_USER);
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
    const h = createOrgHarness();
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

  it("hides other orgs behind 404 and never mutates them", async () => {
    const h = createOrgHarness({
      seed: {
        credentials: [
          byokCredential({ id: "cred-org-two", orgId: ORG_TWO, providerId: "prov-org-two" }),
        ],
      },
    });
    const read = await h.app.request(url("/credentials", ORG_TWO));
    expect(read.status).toBe(404);
    const write = await h.app.request(url("/providers", ORG_TWO), {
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

  it("lets a platform-org caller act for an org only when it also holds the org permission", async () => {
    process.env.PLATFORM_ORG_ID = PLATFORM_ORG;
    const h = createOrgHarness({ callerOrgId: PLATFORM_ORG });
    // Acting-org join alone is not authority: platform_operator does not hold integrations:manage.
    signIn([PERMISSIONS.PLATFORM_LLM_MANAGE], "operator-1");
    expect((await h.app.request(url("/credentials"))).status).toBe(403);
    signIn(ALL_ORG_PERMISSIONS, "operator-1");
    expect((await h.app.request(url("/credentials"))).status).toBe(200);
    delete process.env.PLATFORM_ORG_ID;
  });

  it("resolves store slugs through the resolver (production path) and refuses raw ids / unknown slugs", async () => {
    // Default harness wires a production-shaped resolver (`org-1` → `org-1`, `org-2` → `org-2`), so
    // every other test already exercises slug resolution. A real slug map proves the mapping:
    const h = createOrgHarness({ orgResolver: slugTenantSettings({ acme: ORG_ONE }) });
    expect((await h.app.request(url("/providers", "acme"))).status).toBe(200);

    // With a real resolver there is NO raw-org-id fallback: `org-1` is not a slug.
    const rawId = await h.app.request(url("/providers", ORG_ONE));
    expect(rawId.status).toBe(404);

    // An unknown slug is a 404, and a known slug pointing at another org is hidden by acting-org.
    expect((await h.app.request(url("/providers", "no-such-store"))).status).toBe(404);
    const crossOrg = createOrgHarness({
      orgResolver: slugTenantSettings({ acme: ORG_ONE, beta: ORG_TWO }),
    });
    expect((await crossOrg.app.request(url("/providers", "beta"))).status).toBe(404);

    // `platform` as the segment maps to the platform org (allowed only for the platform caller).
    process.env.PLATFORM_ORG_ID = PLATFORM_ORG;
    const platformCaller = createOrgHarness({
      callerOrgId: PLATFORM_ORG,
      orgResolver: slugTenantSettings({ acme: ORG_ONE }),
    });
    expect((await platformCaller.app.request(url("/providers", "platform"))).status).toBe(200);
    delete process.env.PLATFORM_ORG_ID;
  });
});

describe("org LLM routes — providers and platform internals", () => {
  it("creates and updates org-scoped providers with audit; platform and other-org providers are not writable", async () => {
    const h = createOrgHarness();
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
    const createdProvider = (await readJson(created)).data;
    expect(createdProvider).toMatchObject({
      scope: "org",
      orgId: ORG_ONE,
      name: "OpenRouter",
      kind: "openai_compatible",
      baseUrl: "https://openrouter.ai/api/v1",
      status: "active",
    });
    expect(h.auditEvents).toEqual([
      expect.objectContaining({
        orgId: ORG_ONE,
        action: "llm.provider.created",
        actorType: "user",
        actorId: ADMIN_USER,
        subjectType: "llm.provider",
        subjectId: createdProvider.id,
        metadata: expect.objectContaining({
          providerId: createdProvider.id,
          kind: "openai_compatible",
        }),
      }),
    ]);

    const patched = await h.app.request(url(`/providers/${createdProvider.id}`), {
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
      subjectId: createdProvider.id,
      metadata: { changed: ["name", "status"] },
    });

    // A platform provider is visible but not writable by an org.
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

  it("projects platform provider internals out of the org provider list (private base URL, capabilities, creator)", async () => {
    const h = privatePlatformHarness();
    const list = await h.app.request(url("/providers"));
    expect(list.status).toBe(200);
    const raw = await list.text();
    const providers = JSON.parse(raw).data.providers as Array<Record<string, unknown>>;
    expect(providers.map((entry) => entry.id).sort()).toEqual(["prov-org", "prov-platform"]);

    const platform = providers.find((entry) => entry.id === "prov-platform");
    expect(platform).toMatchObject({
      scope: "platform",
      name: "Platform OpenAI",
      kind: "openai_compatible",
      baseUrl: null,
      capabilities: {},
      createdBy: null,
    });
    // The org's own provider keeps its full configuration.
    const own = providers.find((entry) => entry.id === "prov-org");
    expect(own).toMatchObject({
      scope: "org",
      baseUrl: "https://org.example/v1",
      createdBy: "platform-operator",
    });
    expect(raw).not.toContain(PRIVATE_PLATFORM_URL);
    expect(raw).not.toContain("10.0.0.5");
    // Capabilities and creator are platform internals too: the org body must not carry them.
    expect(raw).not.toContain(PRIVATE_CAPABILITY_MARKER);
    expect(raw).not.toContain("privateProxy");
    expect(raw).not.toContain(PRIVATE_CREATOR);
  });

  it("lists the visible providers (platform + own) and validates base URLs and names", async () => {
    const h = createOrgHarness();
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

describe("org LLM routes — credentials", () => {
  it("creates a BYOK credential, redacts every response and audits without secrets", async () => {
    const h = createOrgHarness();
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
    const createdCredential = JSON.parse(rawCreated).data;
    expect(createdCredential).toMatchObject({
      providerId: "prov-org",
      providerName: "Org gateway",
      scope: "org",
      orgId: ORG_ONE,
      label: "Org primary",
      funding: "tenant",
      status: "active",
      last4: "1234",
      limits: { monthlyTokens: 5000 },
    });
    expect(createdCredential).not.toHaveProperty("apiKey");
    expect(createdCredential).not.toHaveProperty("vaultPath");
    expect(rawCreated).not.toContain("super-secret");
    expect(rawCreated).not.toContain("noname/orgs");
    // The secret lives in Vault at the canonical org path; the row holds the reference only.
    expect(h.entries?.get(`noname/orgs/${ORG_ONE}/llm/${createdCredential.id}`)).toEqual({
      apiKey: SECRET,
    });

    const list = await h.app.request(url("/credentials"));
    const rawList = await list.text();
    expect(list.status).toBe(200);
    expect(rawList).not.toContain("super-secret");
    expect(rawList).not.toContain("noname/orgs");
    expect(JSON.parse(rawList).data.credentials).toHaveLength(1);

    const single = await h.app.request(url(`/credentials/${createdCredential.id}`));
    const rawSingle = await single.text();
    expect(single.status).toBe(200);
    expect(rawSingle).not.toContain("super-secret");
    expect(rawSingle).not.toContain("noname/orgs");

    expect(h.auditEvents).toHaveLength(1);
    expect(h.auditEvents[0]).toMatchObject({
      orgId: ORG_ONE,
      action: "llm.credential.created",
      actorType: "user",
      actorId: ADMIN_USER,
      subjectType: "llm.credential",
      subjectId: createdCredential.id,
    });
    const auditJson = JSON.stringify(h.auditEvents);
    expect(auditJson).not.toContain("super-secret");
    expect(auditJson).not.toContain("noname/orgs");
    expect(h.auditEvents[0]?.metadata).toMatchObject({ last4: "1234" });
  });

  it("rejects self-declared platform funding and governance fields on the org create/update wire", async () => {
    const h = createOrgHarness();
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
      const code = (await readJson(res)).code;
      expect(["VALIDATION_ERROR", "LLM_CREDENTIAL_INVALID"]).toContain(code);
    }
    expect(h.entries?.size ?? 0).toBe(0);

    // PATCH is strict too: a governance field is a 400, never a silent strip with 200.
    const created = await h.app.request(url("/credentials"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ providerId: "prov-org", label: "Org key", apiKey: SECRET }),
    });
    const credentialId = (await readJson(created)).data.id as string;
    for (const forbidden of [
      { funding: "platform" },
      { trial: true },
      { expiresAt: "2030-01-01T00:00:00.000Z" },
      { status: "disabled" },
    ]) {
      const res = await h.app.request(url(`/credentials/${credentialId}`), {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "changed", ...forbidden }),
      });
      expect(res.status, JSON.stringify(forbidden)).toBe(400);
      const patchCode = (await readJson(res)).code;
      expect(["VALIDATION_ERROR", "LLM_CREDENTIAL_INVALID"]).toContain(patchCode);
    }
    // Rejected patches changed nothing and wrote no audit row beyond the create.
    const reread = (await readJson(await h.app.request(url(`/credentials/${credentialId}`)))).data;
    expect(reread.label).toBe("Org key");
    expect(h.auditEvents.map((event) => event.action)).toEqual(["llm.credential.created"]);
  });

  it("supports update, rotate, disable/enable and revoke with audit; revoked keys fail closed", async () => {
    const h = createOrgHarness();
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
    expect(h.entries?.get(`noname/orgs/${ORG_ONE}/llm/${credentialId}`)).toEqual({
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

  it("rejects every org operation on a platform credential (scope isolation beyond create)", async () => {
    const h = createOrgHarness({
      seed: {
        credentials: [
          credential({ id: "cred-plat-1", providerId: "prov-platform", label: "Platform key" }),
        ],
      },
    });
    const operations: Array<[string, string, unknown?]> = [
      ["GET", "/credentials/cred-plat-1"],
      ["PATCH", "/credentials/cred-plat-1", { label: "hijack" }],
      ["POST", "/credentials/cred-plat-1/rotate", { apiKey: SECRET }],
      ["POST", "/credentials/cred-plat-1/disable", {}],
      ["POST", "/credentials/cred-plat-1/enable"],
      ["POST", "/credentials/cred-plat-1/revoke", {}],
      ["POST", "/credentials/cred-plat-1/test"],
      ["POST", "/credentials/cred-plat-1/models:refresh"],
    ];
    for (const [method, path, body] of operations) {
      const res = await h.app.request(url(path), {
        method,
        ...(body !== undefined
          ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
          : {}),
      });
      expect(res.status, `${method} ${path}`).toBe(404);
      expect((await readJson(res)).code, `${method} ${path}`).toBe("LLM_CREDENTIAL_NOT_FOUND");
    }
    // Nothing about the platform row changed and no audit row was written.
    expect(h.storage.state.credentials.get("cred-plat-1")?.status).toBe("active");
    expect(h.storage.state.credentials.get("cred-plat-1")?.label).toBe("Platform key");
    expect(h.auditEvents).toEqual([]);
    // It is not listed in the org credentials either.
    const list = await readJson(await h.app.request(url("/credentials")));
    expect(list.data.credentials).toEqual([]);
  });

  it("maps Vault setup and missing-secret failures to typed 503s", async () => {
    const unconfigured = createOrgHarness({ vault: createVaultSecretStore(null) });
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
    const missing = createOrgHarness({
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
    const h = createOrgHarness({
      fetch: scripted.fetch,
      vaultEntries: { [`noname/orgs/${ORG_ONE}/llm/cred-byok`]: { apiKey: SECRET } },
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
      baseUrl: "https://org.example/v1",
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
    // D-044: POST accepts a durable attempt and never calls the provider/imports rows inline.
    expect(refreshed.status).toBe(202);
    const refreshBody = (await readJson(refreshed)).data;
    expect(refreshBody).toMatchObject({
      providerId: "prov-org",
      credentialId: "cred-byok",
      status: "queued",
      fetched: null,
    });
    // Only the two test calls reached the provider; no inline refresh fetch or import happened.
    expect(scripted.calls).toHaveLength(2);
    expect(h.storage.state.models.has("prov-org\u0000org-new")).toBe(false);
    expect(h.refreshQueue.enqueued).toHaveLength(1);

    // The worker runs fetch + apply + audit; the retained attempt read exposes the applied counts.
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
    h.refreshQueue.complete("prov-org", result);
    expect(scripted.calls).toHaveLength(3);
    expect(h.storage.state.models.has("prov-org\u0000org-new")).toBe(false);
    const status = await h.app.request(url("/credentials/cred-byok/models:refresh"));
    expect(status.status).toBe(200);
    expect((await readJson(status)).data).toMatchObject({
      providerId: "prov-org",
      status: "succeeded",
      fetched: 2,
    });

    expect(h.auditEvents.map((event) => event.action)).toEqual([
      "llm.credential.tested",
      "llm.credential.tested",
      "llm.credential.models_refresh_requested",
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

  it("redacts a platform provider's base URL from the org endpoint-test result", async () => {
    const scripted = scriptedModelFetch(["gpt-a"]);
    const h = privatePlatformHarness({
      fetch: scripted.fetch,
      vaultEntries: {
        [`noname/orgs/${ORG_ONE}/llm/cred-on-platform`]: { apiKey: SECRET },
      },
      seed: {
        credentials: [byokCredential({ id: "cred-on-platform", providerId: "prov-platform" })],
      },
    });
    const res = await h.app.request(url("/credentials/cred-on-platform/test"), { method: "POST" });
    expect(res.status).toBe(200);
    const raw = await res.text();
    const body = JSON.parse(raw).data;
    expect(body).toMatchObject({ ok: true, providerId: "prov-platform", baseUrl: null });
    expect(body.models).toEqual([{ modelId: "gpt-a", displayName: null }]);
    // Neither the private base URL, platform capabilities/creator, nor the stored secret appears.
    expect(raw).not.toContain(PRIVATE_PLATFORM_URL);
    expect(raw).not.toContain("10.0.0.5");
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain(PRIVATE_CAPABILITY_MARKER);
    expect(raw).not.toContain("privateProxy");
    expect(raw).not.toContain(PRIVATE_CREATOR);
    expect(scripted.calls[0]?.url).toBe(`${PRIVATE_PLATFORM_URL}/models`);
  });

  it("previews provider models with a draft key without storing the key or any model rows", async () => {
    const scripted = scriptedModelFetch(["org-m", "org-new"]);
    const h = createOrgHarness({ fetch: scripted.fetch });
    const beforeModels = h.storage.state.models.size;

    const res = await h.app.request(url("/providers/prov-org/models:preview"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: DRAFT_SECRET }),
    });
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(JSON.parse(raw).data).toMatchObject({
      ok: true,
      providerId: "prov-org",
      baseUrl: "https://org.example/v1",
      models: [{ modelId: "org-m" }, { modelId: "org-new" }],
    });
    expect(raw).not.toContain(DRAFT_SECRET);
    expect(scripted.calls[0]).toMatchObject({
      url: "https://org.example/v1/models",
      authorization: `Bearer ${DRAFT_SECRET}`,
    });
    expect(h.storage.state.models.size).toBe(beforeModels);
    expect(h.storage.state.credentials.size).toBe(0);
    expect(h.auditEvents.map((event) => event.action)).toEqual(["llm.provider.models_previewed"]);
    expect(JSON.stringify(h.auditEvents)).not.toContain(DRAFT_SECRET);

    // The draft key is required: no body is a typed validation failure, not a stored-key fallback.
    const missing = await h.app.request(url("/providers/prov-org/models:preview"), {
      method: "POST",
    });
    expect(missing.status).toBe(400);
    const invalid = await h.app.request(url("/providers/prov-org/models:preview"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: "short" }),
    });
    expect(invalid.status).toBe(400);
    const foreign = await h.app.request(url("/providers/prov-org-two/models:preview"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: DRAFT_SECRET }),
    });
    expect(foreign.status).toBe(404);
    expect((await readJson(foreign)).code).toBe("LLM_PROVIDER_NOT_FOUND");
    expect(scripted.calls).toHaveLength(1);
    expect(h.auditEvents).toHaveLength(1);
  });

  it("redacts a platform provider's base URL from the preview result", async () => {
    const scripted = scriptedModelFetch(["gpt-a"]);
    const h = privatePlatformHarness({ fetch: scripted.fetch });
    const res = await h.app.request(url("/providers/prov-platform/models:preview"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: DRAFT_SECRET }),
    });
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(JSON.parse(raw).data).toMatchObject({
      ok: true,
      providerId: "prov-platform",
      baseUrl: null,
      models: [{ modelId: "gpt-a", displayName: null }],
    });
    expect(raw).not.toContain(PRIVATE_PLATFORM_URL);
    expect(raw).not.toContain(DRAFT_SECRET);
    expect(scripted.calls[0]?.url).toBe(`${PRIVATE_PLATFORM_URL}/models`);
  });

  it("does not let a BYOK key on a platform provider rewrite the shared platform catalogue", async () => {
    const scripted = scriptedModelFetch(["gpt-a"]);
    const h = createOrgHarness({
      fetch: scripted.fetch,
      vaultEntries: {
        [`noname/orgs/${ORG_ONE}/llm/cred-on-platform`]: { apiKey: SECRET },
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
    const h = createOrgHarness();
    const res = await h.app.request(url("/credentials/nope"));
    expect(res.status).toBe(404);
    expect((await readJson(res)).code).toBe("LLM_CREDENTIAL_NOT_FOUND");
  });
});

describe("org LLM routes — models", () => {
  it("lists visible models, adds manual models and toggles availability for owned providers only", async () => {
    const h = createOrgHarness();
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

  it("imports preview-selected models as fetched rows in one batch, validating uniqueness and ownership", async () => {
    const h = createOrgHarness({
      seed: {
        models: [
          ...DEFAULT_MODELS,
          model("prov-org", "org-disabled", { available: false }),
          model("prov-org", "org-manual", { source: "manual", available: false }),
        ],
      },
    });
    const imported = await h.app.request(url("/providers/prov-org/models:import"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        models: [
          { modelId: "org-fetched", displayName: "Fetched model" },
          { modelId: "org-disabled" },
          { modelId: "org-manual", displayName: "Do not rename" },
          { modelId: "org-m", displayName: "Already fetched" },
        ],
      }),
    });
    expect(imported.status).toBe(200);
    const rows = (await readJson(imported)).data.models as Array<{
      modelId: string;
      source: string;
      available: boolean;
      displayName: string | null;
    }>;
    expect(rows.find((row) => row.modelId === "org-fetched")).toMatchObject({
      source: "fetched",
      available: true,
      displayName: "Fetched model",
    });
    expect(rows.find((row) => row.modelId === "org-disabled")).toMatchObject({
      source: "fetched",
      available: false,
    });
    expect(rows.find((row) => row.modelId === "org-manual")).toMatchObject({
      source: "manual",
      available: false,
      displayName: null,
    });
    expect(rows.find((row) => row.modelId === "org-m")).toMatchObject({
      source: "fetched",
      available: true,
      displayName: "Already fetched",
    });
    expect(h.auditEvents.map((event) => event.action)).toEqual(["llm.provider.models_imported"]);

    for (const [path, body, status, code] of [
      ["/providers/prov-org/models:import", { models: [] }, 400, "VALIDATION_ERROR"],
      [
        "/providers/prov-org/models:import",
        { models: [{ modelId: "dup" }, { modelId: "dup" }] },
        400,
        "VALIDATION_ERROR",
      ],
      [
        "/providers/prov-platform/models:import",
        { models: [{ modelId: "shared" }] },
        404,
        "LLM_PROVIDER_NOT_FOUND",
      ],
      [
        "/providers/prov-org-two/models:import",
        { models: [{ modelId: "other" }] },
        404,
        "LLM_PROVIDER_NOT_FOUND",
      ],
    ] as const) {
      const res = await h.app.request(url(path), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(res.status, `${path} ${JSON.stringify(body)}`).toBe(status);
      expect((await readJson(res)).code).toBe(code);
    }
  });
});

describe("org LLM routes — policy, effective policy and composer eligibility", () => {
  it("patches the org policy with nested field-wise merge and validates defaults against the effective set", async () => {
    const h = createOrgHarness({
      seed: {
        platformPolicy: platformPolicy({
          defaultModel: ref("prov-platform", "gpt-a"),
          defaultCredentialId: "cred-plat-1",
          allowedModels: [ref("prov-platform", "gpt-a")],
        }),
        credentials: [
          credential({ id: "cred-plat-1", providerId: "prov-platform" }),
          byokCredential({ id: "cred-byok", providerId: "prov-org" }),
          byokCredential({ id: "cred-byok-2", providerId: "prov-org" }),
          byokCredential({ id: "cred-on-platform", providerId: "prov-platform" }),
        ],
      },
    });
    const initial = await h.app.request(url("/policy"));
    expect((await readJson(initial)).data).toMatchObject({
      orgId: ORG_ONE,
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
        userDefaults: { monthlyTokens: 500, concurrency: 3 },
        defaultCredentialId: "cred-byok",
        defaultCredentialPerProvider: {
          "prov-org": "cred-byok",
          "prov-platform": "cred-on-platform",
        },
        allowPlatformFallback: true,
        alertThresholds: { monthlyTokensPercent: 80 },
        agentTypeOverrides: {
          "site-builder": {
            limits: { monthlyTokens: 800, runTokens: 100 },
            defaultModel: { providerId: "prov-org", modelId: "org-m" },
            allowedModels: [{ providerId: "prov-org", modelId: "org-m" }],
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
      orgId: ORG_ONE,
      defaultModel: { providerId: "prov-platform", modelId: "gpt-a" },
      defaultCredentialId: "cred-byok",
      allowPlatformFallback: true,
      limits: { monthlyTokens: 2000, runTokens: 400 },
      userDefaults: { monthlyTokens: 500, concurrency: 3 },
      alertThresholds: { monthlyTokensPercent: 80 },
      updatedBy: ADMIN_USER,
    });
    expect(policy.agentTypeOverrides["site-builder"]).toMatchObject({
      limits: { monthlyTokens: 800, runTokens: 100 },
      defaultModel: { providerId: "prov-org", modelId: "org-m" },
    });
    expect(policy.channelOverrides.worker.limits).toEqual({ runTokens: 150 });

    // Nested field-wise merge: a limits-only patch keeps sibling caps (top-level and inside the
    // limits object), an explicit null clears one dimension, and omitted defaults survive.
    const merged = await h.app.request(url("/policy"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        limits: { monthlyTokens: 1500 },
        userDefaults: { monthlyTokens: 600 },
        defaultCredentialPerProvider: { "prov-org": "cred-byok-2" },
        agentTypeOverrides: {
          "site-builder": { limits: { monthlyTokens: 900 } },
          reviewer: { limits: { runTokens: 50 } },
        },
      }),
    });
    expect(merged.status).toBe(200);
    const mergedPolicy = (await readJson(merged)).data;
    expect(mergedPolicy).toMatchObject({
      allowedModels: [
        { providerId: "prov-platform", modelId: "gpt-a" },
        { providerId: "prov-org", modelId: "org-m" },
      ],
      defaultModel: { providerId: "prov-platform", modelId: "gpt-a" },
      limits: { monthlyTokens: 1500, runTokens: 400 },
      userDefaults: { monthlyTokens: 600, concurrency: 3 },
      defaultCredentialPerProvider: {
        "prov-org": "cred-byok-2",
        "prov-platform": "cred-on-platform",
      },
      allowPlatformFallback: true,
    });
    expect(mergedPolicy.agentTypeOverrides["site-builder"]).toMatchObject({
      limits: { monthlyTokens: 900, runTokens: 100 },
      defaultModel: { providerId: "prov-org", modelId: "org-m" },
      allowedModels: [{ providerId: "prov-org", modelId: "org-m" }],
    });
    expect(mergedPolicy.agentTypeOverrides.reviewer).toEqual({ limits: { runTokens: 50 } });
    expect(mergedPolicy.channelOverrides.worker.limits).toEqual({ runTokens: 150 });

    // A per-provider default credential must belong to that provider: cred-on-platform is an org
    // credential for prov-platform, so mapping it under prov-org is a 400, not a silent mismatch.
    const wrongProvider = await h.app.request(url("/policy"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ defaultCredentialPerProvider: { "prov-org": "cred-on-platform" } }),
    });
    expect(wrongProvider.status).toBe(400);
    expect((await readJson(wrongProvider)).code).toBe("LLM_CREDENTIAL_INVALID");

    // Explicit null clears a nested cap dimension / removes a scope override / removes a provider
    // default; everything else stays.
    const cleared = await h.app.request(url("/policy"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        limits: { runTokens: null },
        agentTypeOverrides: { reviewer: null },
        defaultCredentialPerProvider: { "prov-platform": null },
      }),
    });
    expect(cleared.status).toBe(200);
    const clearedPolicy = (await readJson(cleared)).data;
    expect(clearedPolicy.limits).toEqual({ monthlyTokens: 1500 });
    expect(clearedPolicy.agentTypeOverrides.reviewer).toBeUndefined();
    expect(clearedPolicy.agentTypeOverrides["site-builder"].limits).toEqual({
      monthlyTokens: 900,
      runTokens: 100,
    });
    expect(clearedPolicy.defaultCredentialPerProvider).toEqual({
      "prov-org": "cred-byok-2",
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

    // Audit: one row per successful PATCH, metadata lists only the supplied fields; failed
    // attempts wrote nothing and did not change the stored policy.
    expect(h.auditEvents.map((event) => event.action)).toEqual([
      "llm.policy.updated",
      "llm.policy.updated",
      "llm.policy.updated",
    ]);
    expect(h.auditEvents[0]).toMatchObject({
      subjectType: "llm.org_policy",
      subjectId: ORG_ONE,
      actorId: ADMIN_USER,
    });
    expect(h.auditEvents[2]?.metadata).toEqual({
      changed: ["agentTypeOverrides", "defaultCredentialPerProvider", "limits"],
    });
    const reread = (await readJson(await h.app.request(url("/policy")))).data;
    expect(reread.limits).toEqual({ monthlyTokens: 1500 });
  });

  it("rejects platform-only fields on org policy and member policy patches (400, not stripped)", async () => {
    const h = createOrgHarness({
      seed: { credentials: [byokCredential({ id: "cred-byok", providerId: "prov-org" })] },
    });
    const platformFields: Array<Record<string, unknown>> = [
      { hardCaps: { monthlyTokens: 1 } },
      { fundingOverride: "platform" },
      { trialEnd: "2030-01-01T00:00:00.000Z" },
      { credentialIds: ["cred-byok"] },
      { enabled: false },
      { reason: "operator note" },
      { expiresAt: "2030-01-01T00:00:00.000Z" },
      { funding: "platform" },
    ];
    for (const forbidden of platformFields) {
      const res = await h.app.request(url("/policy"), {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...forbidden }),
      });
      expect(res.status, `org policy ${JSON.stringify(forbidden)}`).toBe(400);
      expect((await readJson(res)).code).toBe("VALIDATION_ERROR");
      const member = await h.app.request(url("/members/user-2/policy"), {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...forbidden }),
      });
      expect(member.status, `member policy ${JSON.stringify(forbidden)}`).toBe(400);
      expect((await readJson(member)).code).toBe("VALIDATION_ERROR");
    }
    expect(h.auditEvents).toEqual([]);
    const policy = (await readJson(await h.app.request(url("/policy")))).data;
    expect(policy).toMatchObject({ limits: {}, defaultModel: null, updatedBy: null });
    expect((await readJson(await h.app.request(url("/members/user-2/policy")))).data).toEqual({
      policy: null,
    });
  });

  it("validates scoped override defaults against the effective set for that scope", async () => {
    // BYOK-only org with no platform funding path: a platform model as an agent-type default is
    // invalid even though the model exists in the catalogue and the org allowlist is unset.
    const h = createOrgHarness({
      seed: { credentials: [byokCredential({ id: "cred-byok", providerId: "prov-org" })] },
    });
    const badAgentDefault = await h.app.request(url("/policy"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agentTypeOverrides: {
          "site-builder": { defaultModel: { providerId: "prov-platform", modelId: "gpt-a" } },
        },
      }),
    });
    expect(badAgentDefault.status).toBe(400);
    expect((await readJson(badAgentDefault)).code).toBe("LLM_MODEL_NOT_ALLOWED");

    const badChannelDefault = await h.app.request(url("/policy"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        channelOverrides: {
          worker: { defaultModel: { providerId: "prov-platform", modelId: "gpt-a" } },
        },
      }),
    });
    expect(badChannelDefault.status).toBe(400);
    expect((await readJson(badChannelDefault)).code).toBe("LLM_MODEL_NOT_ALLOWED");

    // The BYOK model is in the effective set for that scope, so it is accepted and persisted.
    const okAgentDefault = await h.app.request(url("/policy"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agentTypeOverrides: {
          "site-builder": { defaultModel: { providerId: "prov-org", modelId: "org-m" } },
        },
        channelOverrides: {
          worker: { defaultModel: { providerId: "prov-org", modelId: "org-m" } },
        },
      }),
    });
    expect(okAgentDefault.status).toBe(200);
    expect(
      (await readJson(okAgentDefault)).data.agentTypeOverrides["site-builder"].defaultModel,
    ).toEqual({ providerId: "prov-org", modelId: "org-m" });
    // Failed attempts wrote no audit row and did not persist the bad override.
    expect(h.auditEvents.map((event) => event.action)).toEqual(["llm.policy.updated"]);
  });

  it("reads and writes a per-member policy with field-wise limits merge, validation and audit", async () => {
    const h = createOrgHarness({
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
      orgId: ORG_ONE,
      userId: "user-2",
      limits: { monthlyTokens: 300, runTokens: 100 },
      defaultCredentialId: "cred-byok",
      updatedBy: ADMIN_USER,
    });

    // Limits merge field-by-field: a monthly-only update keeps the stored run cap.
    const narrowed = await h.app.request(url("/members/user-2/policy"), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ limits: { monthlyTokens: 200 } }),
    });
    expect(narrowed.status).toBe(200);
    expect((await readJson(narrowed)).data).toMatchObject({
      limits: { monthlyTokens: 200, runTokens: 100 },
      defaultModel: { providerId: "prov-org", modelId: "org-m" },
      defaultCredentialId: "cred-byok",
    });
    // Explicit null clears one dimension while the sibling cap stays.
    const cleared = await h.app.request(url("/members/user-2/policy"), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ limits: { runTokens: null } }),
    });
    expect(cleared.status).toBe(200);
    expect((await readJson(cleared)).data.limits).toEqual({ monthlyTokens: 200 });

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

    expect(h.auditEvents.map((event) => event.action)).toEqual([
      "llm.member_policy.updated",
      "llm.member_policy.updated",
      "llm.member_policy.updated",
    ]);
    expect(h.auditEvents[0]).toMatchObject({
      subjectType: "llm.member_policy",
      subjectId: `${ORG_ONE}:user-2`,
      metadata: expect.objectContaining({ userId: "user-2" }),
    });
    expect(h.auditEvents[2]?.metadata).toEqual({ changed: ["limits"], userId: "user-2" });
  });

  it("never exposes a platform credential id, secret or vault path in effective policy", async () => {
    const h = createOrgHarness({
      vaultEntries: { [`noname/orgs/${ORG_ONE}/llm/cred-byok`]: { apiKey: SECRET } },
      seed: {
        platformPolicy: platformPolicy({
          defaultModel: ref("prov-platform", "gpt-a"),
          defaultCredentialId: "cred-plat-1",
          allowedModels: [ref("prov-platform", "gpt-a")],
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
    expect(raw).not.toContain("super-secret");
    expect(raw).not.toContain("noname/");
    expect(h.auditEvents).toEqual([]);
  });

  it("scopes composer eligibility to the actor and hides platform credential ids", async () => {
    const h = createOrgHarness({
      vaultEntries: { [`noname/orgs/${ORG_ONE}/llm/cred-byok`]: { apiKey: SECRET } },
      seed: {
        platformPolicy: platformPolicy({
          defaultModel: ref("prov-platform", "gpt-a"),
          defaultCredentialId: "cred-plat-1",
          allowedModels: [ref("prov-platform", "gpt-a"), ref("prov-platform", "gpt-b")],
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
    expect(raw).not.toContain(SECRET);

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

  it("re-validates every merged scope on each org-policy PATCH (all-or-nothing)", async () => {
    const h = createOrgHarness({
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
    // A valid baseline: BYOK org-m default + an agent-type override defaulting to org-m.
    const baseline = await h.app.request(url("/policy"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        allowedModels: [
          { providerId: "prov-platform", modelId: "gpt-a" },
          { providerId: "prov-org", modelId: "org-m" },
        ],
        defaultModel: { providerId: "prov-platform", modelId: "gpt-a" },
        allowPlatformFallback: true,
        agentTypeOverrides: {
          "site-builder": { defaultModel: { providerId: "prov-org", modelId: "org-m" } },
        },
      }),
    });
    expect(baseline.status).toBe(200);

    // Narrowing the org allowlist to platform-only models does not mention the scoped override,
    // but that override's stored default (org-m) is now outside its effective set → the WHOLE
    // PATCH is rejected (all-or-nothing) and the stored policy is unchanged.
    const narrowed = await h.app.request(url("/policy"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ allowedModels: [{ providerId: "prov-platform", modelId: "gpt-a" }] }),
    });
    expect(narrowed.status).toBe(400);
    expect((await readJson(narrowed)).code).toBe("LLM_MODEL_NOT_ALLOWED");
    const reread = (await readJson(await h.app.request(url("/policy")))).data;
    expect(reread.allowedModels).toEqual([
      { providerId: "prov-platform", modelId: "gpt-a" },
      { providerId: "prov-org", modelId: "org-m" },
    ]);
    expect(reread.agentTypeOverrides["site-builder"].defaultModel).toEqual({
      providerId: "prov-org",
      modelId: "org-m",
    });
    expect(h.auditEvents.map((event) => event.action)).toEqual(["llm.policy.updated"]);

    // A coherent full-form PATCH (moving the scope default into the new allowlist) succeeds.
    const coherent = await h.app.request(url("/policy"), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        allowedModels: [{ providerId: "prov-platform", modelId: "gpt-a" }],
        agentTypeOverrides: {
          "site-builder": { defaultModel: { providerId: "prov-platform", modelId: "gpt-a" } },
        },
      }),
    });
    expect(coherent.status).toBe(200);
    expect(h.auditEvents.map((event) => event.action)).toEqual([
      "llm.policy.updated",
      "llm.policy.updated",
    ]);
  });
});

describe("org LLM routes — usage redaction and cursor pagination", () => {
  const PLATFORM_CREDENTIAL = "cred-plat-SECRET";
  // Real credential ids are UUIDs; the BYOK filter is UUID-shape checked at the HTTP edge.
  const BYOK_CREDENTIAL = "11111111-1111-4111-8111-111111111111";
  const usageSeed = {
    credentials: [
      credential({
        id: PLATFORM_CREDENTIAL,
        providerId: "prov-platform",
        label: "Platform key",
        last4: "9999",
      }),
      byokCredential({ id: BYOK_CREDENTIAL, providerId: "prov-org", last4: "1234" }),
    ],
    usage: [
      usageRow({
        id: "usage-a",
        orgId: ORG_ONE,
        userId: "user-1",
        model: "gpt-a",
        providerId: "prov-platform",
        credentialId: PLATFORM_CREDENTIAL,
        funding: "platform",
        tokensIn: 100,
        tokensOut: 50,
        createdAt: new Date("2026-12-10T00:00:00.000Z"),
      }),
      usageRow({
        id: "usage-b",
        orgId: ORG_ONE,
        userId: "user-2",
        model: "org-m",
        providerId: "prov-org",
        credentialId: BYOK_CREDENTIAL,
        funding: "tenant",
        tokensIn: 200,
        tokensOut: 100,
        createdAt: new Date("2026-12-11T00:00:00.000Z"),
      }),
      usageRow({
        id: "usage-c",
        orgId: ORG_ONE,
        userId: "user-2",
        model: "gpt-a",
        providerId: "prov-platform",
        credentialId: PLATFORM_CREDENTIAL,
        funding: "platform",
        tokensIn: 10,
        tokensOut: 5,
        createdAt: new Date("2026-12-12T00:00:00.000Z"),
      }),
      usageRow({
        id: "usage-other-org",
        orgId: ORG_TWO,
        userId: "user-9",
        model: "other-m",
        providerId: "prov-org-two",
        credentialId: "cred-other",
        funding: "tenant",
        tokensIn: 999,
        tokensOut: 1,
        createdAt: new Date("2026-12-12T00:00:00.000Z"),
      }),
    ],
  };

  function bucketsByKey(buckets: LlmUsageBucket[]): Record<string, LlmUsageBucket> {
    return Object.fromEntries(buckets.map((bucket) => [bucket.key ?? "null", bucket]));
  }

  it("redacts platform credential ids from org usage (own + org scope) in rows and summary, and refuses a platform filter", async () => {
    signIn([PERMISSIONS.CONTENT_DRAFT_WRITE], "user-2");
    const h = createOrgHarness({ seed: usageSeed });
    const own = await h.app.request(url("/usage"));
    expect(own.status).toBe(200);
    const ownRaw = await own.text();
    const ownPage = JSON.parse(ownRaw).data;
    expect(ownPage.items.map((row: { id: string }) => row.id)).toEqual(["usage-c", "usage-b"]);
    // The platform-funded row reports credentialId: null; the BYOK row keeps the org's own id.
    expect(ownPage.items[0]).toMatchObject({
      id: "usage-c",
      funding: "platform",
      credentialId: null,
    });
    expect(ownPage.items[1]).toMatchObject({
      id: "usage-b",
      funding: "tenant",
      credentialId: BYOK_CREDENTIAL,
    });
    // Summary buckets: platform rows collapse under the opaque "platform" key; BYOK keeps its id.
    const ownBuckets = bucketsByKey(ownPage.summary.byCredential);
    expect(Object.keys(ownBuckets).sort()).toEqual(
      [BYOK_CREDENTIAL, PLATFORM_USAGE_BUCKET_KEY].sort(),
    );
    expect(ownBuckets[PLATFORM_USAGE_BUCKET_KEY]).toMatchObject({
      tokensTotal: 15,
      runs: 1,
    });
    expect(ownBuckets[BYOK_CREDENTIAL]).toMatchObject({ tokensTotal: 300, runs: 1 });
    expect(ownRaw).not.toContain(PLATFORM_CREDENTIAL);

    // A credentialId filter may only name one of the org's own BYOK credentials; a platform
    // credential id is refused without echoing the value (no guess-oracle).
    const platformFilter = await h.app.request(
      url(`/usage?scope=own&credentialId=${PLATFORM_CREDENTIAL}`),
    );
    expect(platformFilter.status).toBe(400);
    const platformFilterRaw = await platformFilter.text();
    expect(JSON.parse(platformFilterRaw).code).toBe("VALIDATION_ERROR");
    expect(platformFilterRaw).not.toContain(PLATFORM_CREDENTIAL);
    const unknownFilter = await h.app.request(url("/usage?scope=own&credentialId=cred-unknown"));
    expect(unknownFilter.status).toBe(400);
    expect((await readJson(unknownFilter)).code).toBe("VALIDATION_ERROR");
    const byokFilter = await h.app.request(url(`/usage?scope=own&credentialId=${BYOK_CREDENTIAL}`));
    expect(byokFilter.status).toBe(200);
    const byokBody = await readJson(byokFilter);
    expect(byokBody.data.items).toHaveLength(1);
    expect(byokBody.data.items[0].credentialId).toBe(BYOK_CREDENTIAL);
    expect(Object.keys(bucketsByKey(byokBody.data.summary.byCredential))).toEqual([
      BYOK_CREDENTIAL,
    ]);

    // Org scope (management read) applies the same projection.
    signIn();
    const org = await h.app.request(url("/usage?scope=org"));
    expect(org.status).toBe(200);
    const orgRaw = await org.text();
    const orgPage = JSON.parse(orgRaw).data;
    expect(orgPage.items).toHaveLength(3);
    expect(orgPage.items.find((row: { id: string }) => row.id === "usage-a")).toMatchObject({
      credentialId: null,
      funding: "platform",
    });
    expect(orgPage.items.find((row: { id: string }) => row.id === "usage-b")).toMatchObject({
      credentialId: BYOK_CREDENTIAL,
    });
    expect(orgRaw).not.toContain(PLATFORM_CREDENTIAL);
    const orgBuckets = bucketsByKey(orgPage.summary.byCredential);
    expect(Object.keys(orgBuckets).sort()).toEqual(
      [BYOK_CREDENTIAL, PLATFORM_USAGE_BUCKET_KEY].sort(),
    );
    expect(orgBuckets[PLATFORM_USAGE_BUCKET_KEY]).toMatchObject({ tokensTotal: 165, runs: 2 });
    expect(orgBuckets[BYOK_CREDENTIAL]).toMatchObject({ tokensTotal: 300, runs: 1 });
    expect(orgPage.summary.total).toEqual({
      tokensIn: 310,
      tokensOut: 155,
      tokensTotal: 465,
      runs: 3,
    });
    // Other orgs never bleed in.
    expect(JSON.stringify(orgPage)).not.toContain("usage-other-org");
    expect(orgRaw).not.toContain("cred-other");

    // Org-scope credentialId filter: BYOK accepted, platform credential refused.
    const orgByok = await h.app.request(url(`/usage?scope=org&credentialId=${BYOK_CREDENTIAL}`));
    expect((await readJson(orgByok)).data.items).toHaveLength(1);
    const orgPlatform = await h.app.request(
      url(`/usage?scope=org&credentialId=${PLATFORM_CREDENTIAL}`),
    );
    expect(orgPlatform.status).toBe(400);
    expect(JSON.stringify(await readJson(orgPlatform))).not.toContain(PLATFORM_CREDENTIAL);

    // Reads never write audit rows.
    expect(h.auditEvents).toEqual([]);
  });

  it("pages usage newest-first with an opaque keyset cursor bound to the filters and viewer scope", async () => {
    signIn();
    const h = createOrgHarness({ seed: usageSeed });

    // Default limit 50: complete page, no cursor.
    const all = (await readJson(await h.app.request(url("/usage?scope=org")))).data;
    expect(all.items.map((row: { id: string }) => row.id)).toEqual([
      "usage-c",
      "usage-b",
      "usage-a",
    ]);
    expect(all.nextCursor).toBeNull();

    // limit=2 → two rows + cursor; the summary is complete, not page-local.
    const page1 = (await readJson(await h.app.request(url("/usage?scope=org&limit=2")))).data;
    expect(page1.items.map((row: { id: string }) => row.id)).toEqual(["usage-c", "usage-b"]);
    expect(typeof page1.nextCursor).toBe("string");
    expect(page1.summary.total).toEqual({
      tokensIn: 310,
      tokensOut: 155,
      tokensTotal: 465,
      runs: 3,
    });

    const page2 = (
      await readJson(
        await h.app.request(
          url(`/usage?scope=org&limit=2&cursor=${encodeURIComponent(page1.nextCursor)}`),
        ),
      )
    ).data;
    expect(page2.items.map((row: { id: string }) => row.id)).toEqual(["usage-a"]);
    expect(page2.nextCursor).toBeNull();
    expect(page2.summary.total).toEqual(page1.summary.total);

    // The same limit/query later pages correctly; a full final page still reports no cursor.
    const exact = (await readJson(await h.app.request(url("/usage?scope=org&limit=3")))).data;
    expect(exact.items).toHaveLength(3);
    expect(exact.nextCursor).toBeNull();

    // Cursor binding: replaying a cursor under a different filter, scope, or in a tampered form is
    // refused with INVALID_CURSOR, never silently re-scoped to page one or another query.
    const platformCursor = page1.nextCursor as string;
    const wrongFilter = await h.app.request(
      url(`/usage?scope=org&limit=2&funding=platform&cursor=${encodeURIComponent(platformCursor)}`),
    );
    expect(wrongFilter.status).toBe(400);
    const wrongFilterBody = await readJson(wrongFilter);
    expect(wrongFilterBody.code).toBe("INVALID_CURSOR");
    expect(wrongFilterBody.details).toMatchObject({ reason: "wrong_query" });

    signIn([PERMISSIONS.CONTENT_DRAFT_WRITE], "user-2");
    const wrongScope = await h.app.request(
      url(`/usage?scope=own&limit=2&cursor=${encodeURIComponent(platformCursor)}`),
    );
    expect(wrongScope.status).toBe(400);
    const wrongScopeBody = await readJson(wrongScope);
    expect(wrongScopeBody.code).toBe("INVALID_CURSOR");
    expect(wrongScopeBody.details).toMatchObject({ reason: "wrong_query" });

    signIn();
    for (const [bad, expectedCode] of [
      ["cursor=not-a-cursor", "INVALID_CURSOR"],
      ["cursor=", "INVALID_CURSOR"],
      ["limit=0", "INVALID_PAGE_LIMIT"],
      ["limit=abc", "INVALID_PAGE_LIMIT"],
    ] as const) {
      const res = await h.app.request(url(`/usage?scope=org&${bad}`));
      expect(res.status, bad).toBe(400);
      expect((await readJson(res)).code, bad).toBe(expectedCode);
    }
    // A valid larger limit is capped at the endpoint maximum rather than rejected.
    const capped = await h.app.request(url("/usage?scope=org&limit=500"));
    expect(capped.status).toBe(200);
    // Strict query: offset/unknown filters are refused.
    for (const bad of ["offset=1", "page=2", "notAFilter=x", "period=2026-1", "from=not-a-date"]) {
      const res = await h.app.request(url(`/usage?scope=org&${bad}`));
      expect(res.status, bad).toBe(400);
      expect((await readJson(res)).code, bad).toBe("VALIDATION_ERROR");
    }
  });

  it("breaks equal createdAt ties by id descending across page boundaries", async () => {
    signIn();
    const sameMoment = new Date("2026-12-12T00:00:00.000Z");
    const h = createOrgHarness({
      seed: {
        usage: [
          usageRow({ id: "usage-a", orgId: ORG_ONE, model: "gpt-a", createdAt: sameMoment }),
          usageRow({ id: "usage-z", orgId: ORG_ONE, model: "gpt-a", createdAt: sameMoment }),
        ],
      },
    });
    const first = (await readJson(await h.app.request(url("/usage?scope=org&limit=1")))).data;
    expect(first.items.map((row: { id: string }) => row.id)).toEqual(["usage-z"]);
    expect(typeof first.nextCursor).toBe("string");
    const second = (
      await readJson(
        await h.app.request(
          url(`/usage?scope=org&limit=1&cursor=${encodeURIComponent(first.nextCursor)}`),
        ),
      )
    ).data;
    expect(second.items.map((row: { id: string }) => row.id)).toEqual(["usage-a"]);
    expect(second.nextCursor).toBeNull();
  });

  it("serves empty usage as an empty page with a zero summary", async () => {
    signIn();
    const h = createOrgHarness();
    const page = (await readJson(await h.app.request(url("/usage?scope=org")))).data;
    expect(page.items).toEqual([]);
    expect(page.nextCursor).toBeNull();
    expect(page.summary.total).toEqual({ tokensIn: 0, tokensOut: 0, tokensTotal: 0, runs: 0 });
    expect(page.summary.byCredential).toEqual([]);
  });

  it("supports period, range and funding filters with complete summaries", async () => {
    signIn();
    const h = createOrgHarness({ seed: usageSeed });
    const platformOnly = (
      await readJson(await h.app.request(url("/usage?scope=org&funding=platform")))
    ).data;
    expect(platformOnly.items.map((row: { id: string }) => row.id)).toEqual(["usage-c", "usage-a"]);
    expect(
      platformOnly.items.every((row: { credentialId: string | null }) => row.credentialId === null),
    ).toBe(true);
    expect(bucketsByKey(platformOnly.summary.byCredential)).toEqual({
      [PLATFORM_USAGE_BUCKET_KEY]: expect.objectContaining({ tokensTotal: 165, runs: 2 }),
    });
    expect(platformOnly.summary.byFunding).toEqual([
      expect.objectContaining({ key: "platform", tokensTotal: 165, runs: 2 }),
    ]);

    const byUser = (await readJson(await h.app.request(url("/usage?scope=org&userId=user-2"))))
      .data;
    expect(byUser.items.map((row: { id: string }) => row.id)).toEqual(["usage-c", "usage-b"]);
    expect(byUser.summary.total).toEqual({
      tokensIn: 210,
      tokensOut: 105,
      tokensTotal: 315,
      runs: 2,
    });

    const byModel = (await readJson(await h.app.request(url("/usage?scope=org&model=org-m")))).data;
    expect(byModel.items).toHaveLength(1);
    expect(byModel.summary.total.tokensTotal).toBe(300);

    const november = (await readJson(await h.app.request(url("/usage?scope=org&period=2026-11"))))
      .data;
    expect(november.items).toEqual([]);
    expect(november.summary.total.runs).toBe(0);

    const range = (
      await readJson(
        await h.app.request(
          url("/usage?scope=org&from=2026-12-11T00:00:00.000Z&to=2026-12-11T12:00:00.000Z"),
        ),
      )
    ).data;
    expect(range.items.map((row: { id: string }) => row.id)).toEqual(["usage-b"]);
    expect(range.summary.total.tokensTotal).toBe(300);
  });

  it("resolves ONE effective month per request and binds the cursor to it (month rollover refuses the cursor)", async () => {
    // Harness A: December. No explicit period → the effective month is derived from the service
    // clock, passed into filters + fingerprint + page + summary.
    signIn();
    const december = createOrgHarness({
      seed: usageSeed,
      now: new Date("2026-12-15T12:00:00.000Z"),
    });
    const decPage = (await readJson(await december.app.request(url("/usage?scope=org")))).data;
    expect(decPage.summary.period).toBe("2026-12");
    expect(decPage.items.map((row: { id: string }) => row.id)).toEqual([
      "usage-c",
      "usage-b",
      "usage-a",
    ]);

    // Explicit period and range queries describe the same month on page + summary.
    const explicit = (
      await readJson(await december.app.request(url("/usage?scope=org&period=2026-12")))
    ).data;
    expect(explicit.summary.period).toBe("2026-12");
    expect(explicit.items.map((row: { id: string }) => row.id)).toEqual([
      "usage-c",
      "usage-b",
      "usage-a",
    ]);
    const range = (
      await readJson(
        await december.app.request(url("/usage?scope=org&from=2026-12-11T00:00:00.000Z")),
      )
    ).data;
    expect(range.summary.period).toBe("2026-12");
    expect(range.items.map((row: { id: string }) => row.id)).toEqual(["usage-c", "usage-b"]);

    // Cursor minted in December (implicit month).
    const decFirst = (await readJson(await december.app.request(url("/usage?scope=org&limit=1"))))
      .data;
    expect(decFirst.items.map((row: { id: string }) => row.id)).toEqual(["usage-c"]);
    const decemberCursor = decFirst.nextCursor as string;

    // Harness B: January, same ledger. The implicit month is January, so a January request without
    // an explicit period sees no December rows and the December cursor is NOT accepted.
    const january = createOrgHarness({
      seed: usageSeed,
      now: new Date("2027-01-15T12:00:00.000Z"),
    });
    const janDefault = (await readJson(await january.app.request(url("/usage?scope=org")))).data;
    expect(janDefault.summary.period).toBe("2027-01");
    expect(janDefault.items).toEqual([]);
    expect(janDefault.summary.total.runs).toBe(0);

    const replayed = await january.app.request(
      url(`/usage?scope=org&limit=1&cursor=${encodeURIComponent(decemberCursor)}`),
    );
    expect(replayed.status).toBe(400);
    const replayedBody = await readJson(replayed);
    expect(replayedBody.code).toBe("INVALID_CURSOR");
    expect(replayedBody.details).toMatchObject({ reason: "wrong_query" });

    // Naming the original month explicitly makes the same cursor valid again in January: the
    // binding is the effective period, not the wall-clock month.
    const continued = await january.app.request(
      url(`/usage?scope=org&period=2026-12&limit=1&cursor=${encodeURIComponent(decemberCursor)}`),
    );
    expect(continued.status).toBe(200);
    const continuedBody = await readJson(continued);
    expect(continuedBody.data.items.map((row: { id: string }) => row.id)).toEqual(["usage-b"]);
    expect(continuedBody.data.summary.period).toBe("2026-12");
  });

  it("validates usage filter id shapes (UUID) and accepts real-id providerId/credentialId filters", async () => {
    const PROVIDER_UUID = "22222222-2222-4222-8222-222222222222";
    const OTHER_UUID = "99999999-9999-4999-8999-999999999999";
    const h = createOrgHarness({
      seed: {
        credentials: [byokCredential({ id: BYOK_CREDENTIAL, providerId: "prov-org" })],
        usage: [
          usageRow({
            id: "usage-byok",
            orgId: ORG_ONE,
            userId: "user-1",
            model: "org-m",
            providerId: PROVIDER_UUID,
            credentialId: BYOK_CREDENTIAL,
            funding: "tenant",
            createdAt: new Date("2026-12-11T00:00:00.000Z"),
          }),
          usageRow({
            id: "usage-platform",
            orgId: ORG_ONE,
            userId: "user-1",
            model: "gpt-a",
            providerId: "prov-platform",
            credentialId: PLATFORM_CREDENTIAL,
            funding: "platform",
            createdAt: new Date("2026-12-12T00:00:00.000Z"),
          }),
        ],
      },
    });
    signIn();
    const byProvider = await h.app.request(url(`/usage?scope=org&providerId=${PROVIDER_UUID}`));
    expect(byProvider.status).toBe(200);
    expect((await readJson(byProvider)).data.items.map((row: { id: string }) => row.id)).toEqual([
      "usage-byok",
    ]);
    const byCredential = await h.app.request(
      url(`/usage?scope=org&credentialId=${BYOK_CREDENTIAL}`),
    );
    expect(byCredential.status).toBe(200);
    expect((await readJson(byCredential)).data.items.map((row: { id: string }) => row.id)).toEqual([
      "usage-byok",
    ]);

    // Non-UUID filter values and UUID-shaped non-BYOK credential ids are 400 validation errors on
    // both scopes (a real Postgres uuid column would otherwise raise 22P02 → 500).
    for (const query of [
      "providerId=prov-platform",
      "providerId=not-a-uuid",
      "credentialId=not-a-uuid",
      `credentialId=${OTHER_UUID}`,
    ]) {
      const res = await h.app.request(url(`/usage?scope=org&${query}`));
      expect(res.status, query).toBe(400);
      const body = await readJson(res);
      expect(body.code, query).toBe("VALIDATION_ERROR");
      expect(JSON.stringify(body), query).not.toContain(OTHER_UUID);
      expect(JSON.stringify(body), query).not.toContain("prov-platform");
    }
    signIn([PERMISSIONS.CONTENT_DRAFT_WRITE], "user-2");
    const ownBad = await h.app.request(url("/usage?providerId=prov-org"));
    expect(ownBad.status).toBe(400);
    expect((await readJson(ownBad)).code).toBe("VALIDATION_ERROR");
  });
});

describe("org LLM routes — LlmError → HTTP mapping", () => {
  it("maps every LLM error code through LLM_ERROR_HTTP_STATUS with the code in the body", async () => {
    for (const code of LLM_ERROR_CODES) {
      const stub = {
        getCredential: async () => {
          throw new LlmError(code, `boom ${code}`, { source: "test" });
        },
      } as unknown as LlmService;
      const harnessApp = new Hono();
      harnessApp.use("*", async (c, next) => {
        c.set("orgId", ORG_ONE);
        c.set("userId", ADMIN_USER);
        c.set("role", "admin");
        await next();
      });
      harnessApp.route(
        "/api/integrations",
        createLlmOrgRoutes({
          service: stub,
          audit: async () => undefined,
          orgResolver: slugTenantSettings({ [ORG_ONE]: ORG_ONE }),
        }),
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

  it("pins the route table's org path prefix", () => {
    for (const route of Object.values(llmOrgRouteTable)) {
      expect(route.path.startsWith("/api/integrations/:orgId/llm/")).toBe(true);
    }
  });
});

describe("org LLM routes — private provider seed sanity", () => {
  it("seeds the private platform provider fixture with its private base URL", () => {
    // Guards the projection tests above: if the fixture drifted to a public URL, the redaction
    // assertion would pass trivially.
    expect(PRIVATE_PLATFORM_PROVIDER.baseUrl).toBe(PRIVATE_PLATFORM_URL);
    const h = privatePlatformHarness();
    expect(h.storage.state.providers.get("prov-platform")?.baseUrl).toBe(PRIVATE_PLATFORM_URL);
    expect(model("prov-platform", "gpt-a").providerId).toBe("prov-platform");
  });
});
