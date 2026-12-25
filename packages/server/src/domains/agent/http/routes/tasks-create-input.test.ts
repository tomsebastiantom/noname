import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { ORG_ID_KEY } from "../../../../platform/org";
import { requireActorPermission } from "../../../auth/http/middleware";
import { llmError } from "../../../llm";
import type { AgentTaskDTO } from "../../ports";
import { registerAgentTaskRoutes } from "./tasks";
import { testIdentityResolver } from "./test-helpers";

vi.mock("../../../auth/http/middleware", () => ({
  requireActorPermission: vi.fn(async () => ({
    type: "human",
    userId: "user-1",
    userToken: "token",
    orgId: "org-1",
    permissions: [PERMISSIONS.AGENT_MANAGE],
    verticalPermissions: [],
  })),
  requireHumanPermission: vi.fn(async () => ({
    userId: "user-1",
    userToken: "token",
    permissions: [PERMISSIONS.AGENT_MANAGE],
  })),
}));

vi.mock("../../queue", () => ({ enqueueAgentTask: vi.fn(async () => {}) }));

const identity = testIdentityResolver();

function createdTask(
  input: Record<string, unknown>,
  overrides: Partial<AgentTaskDTO> = {},
): AgentTaskDTO {
  return {
    id: "task-1",
    orgId: "org-1",
    type: "orchestrate",
    status: "pending",
    prompt: "Build a page",
    input: input.input ?? {},
    output: null,
    error: null,
    model: null,
    providerId: null,
    credentialId: null,
    funding: null,
    tokens: null,
    registeredAgentId: "agent-1",
    createdBy: null,
    approvedBy: null,
    rejectedBy: null,
    createdAt: new Date("2026-12-20T00:00:00Z"),
    updatedAt: new Date("2026-12-20T00:00:00Z"),
    heartbeatAt: null,
    ...overrides,
  };
}

const SITE_BUILDER_AGENT = {
  id: "agent-1",
  orgId: "org-1",
  slug: "site-builder",
  label: "Site builder",
  ownerUserId: "user-1",
  zitadelAgentUserId: null,
  allowedTools: ["readContentInventory", "generateLayoutDraft", "generateContentDraft"],
  agentType: "site_builder",
  createdAt: new Date("2026-12-20T00:00:00Z"),
};

function builderActor() {
  return {
    type: "human",
    userId: "user-1",
    userToken: "token",
    orgId: "org-1",
    permissions: [
      PERMISSIONS.AGENT_MANAGE,
      PERMISSIONS.CONTENT_DRAFT_WRITE,
      PERMISSIONS.LAYOUT_DRAFT_WRITE,
    ],
    verticalPermissions: [],
  };
}

function taskRoutes(
  create: ReturnType<typeof vi.fn>,
  pagePublisher?: unknown,
  documentAccess?: unknown,
) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  registerAgentTaskRoutes(routes, {
    service: { create, get: vi.fn(), reject: vi.fn() } as never,
    taskStorage: {} as never,
    registryStorage: { findById: vi.fn(async () => SITE_BUILDER_AGENT) } as never,
    drafts: { rejectForTask: vi.fn() } as never,
    identity,
    ...(pagePublisher ? { pagePublisher } : {}),
    documentAccess:
      documentAccess ??
      ({
        findDocumentById: vi.fn(async () => ({
          id: "layout-1",
          orgId: "org-1",
          type: "layout",
        })),
      } as never),
  });
  routes.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json({ error: error.message, code: error.code }, error.httpStatus);
    }
    throw error;
  });
  return routes;
}

describe("POST /tasks input trust boundary (AR-D1)", () => {
  it("strips authority-sensitive internal keys and records the real actor grant", async () => {
    const create = vi.fn(
      async (_orgId: string, input: Record<string, unknown>) =>
        ({
          id: "task-1",
          orgId: "org-1",
          type: "generate_layout",
          status: "pending",
          prompt: "Draft it",
          input: input.input ?? {},
          output: null,
          error: null,
          model: null,
          providerId: null,
          credentialId: null,
          funding: null,
          tokens: null,
          registeredAgentId: null,
          createdBy: null,
          approvedBy: null,
          rejectedBy: null,
          createdAt: new Date("2026-12-20T00:00:00Z"),
          updatedAt: new Date("2026-12-20T00:00:00Z"),
          heartbeatAt: null,
        }) as AgentTaskDTO,
    );
    const routes = new Hono();
    routes.use("*", async (c, next) => {
      c.set(ORG_ID_KEY, "org-1");
      await next();
    });
    registerAgentTaskRoutes(routes, {
      service: {
        create,
        get: vi.fn(),
        reject: vi.fn(),
      } as never,
      taskStorage: {} as never,
      registryStorage: { findById: vi.fn(async () => null) } as never,
      drafts: { rejectForTask: vi.fn() } as never,
      identity,
    });

    const response = await routes.request("/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "generate_layout",
        prompt: "Draft it",
        input: {
          targetLayoutDocumentId: "layout-1",
          actorGrant: { permissions: ["auth:manage"] },
          agentType: "ops",
          allowedTools: ["patchLayoutDraft"],
          onBehalfOf: "someone-else",
          actionCeiling: 999,
          maxSteps: 999,
          agentSlug: "forged",
          taskId: "forged",
          __workflow: { parentRunId: "forged" },
          __workflowTrace: { traceId: "forged" },
        },
      }),
    });

    expect(response.status).toBe(201);
    const [orgId, input] = create.mock.calls[0] as [string, Record<string, unknown>];
    expect(orgId).toBe("org-1");
    expect(input.input).toMatchObject({
      targetLayoutDocumentId: "layout-1",
      actorGrant: { permissions: [PERMISSIONS.AGENT_MANAGE], verticalPermissions: [] },
    });
    const recorded = input.input as Record<string, unknown>;
    for (const key of [
      "agentType",
      "allowedTools",
      "onBehalfOf",
      "actionCeiling",
      "maxSteps",
      "agentSlug",
      "taskId",
      "__workflow",
      "__workflowTrace",
    ]) {
      expect(recorded).not.toHaveProperty(key);
    }
  });

  it("canonicalizes the planned page address through the page publisher before storing it", async () => {
    const create = vi.fn(
      async (_orgId: string, input: Record<string, unknown>) =>
        ({
          id: "task-1",
          orgId: "org-1",
          type: "orchestrate",
          status: "pending",
          prompt: "Build a page",
          input: input.input ?? {},
          output: null,
          error: null,
          model: null,
          providerId: null,
          credentialId: null,
          funding: null,
          tokens: null,
          registeredAgentId: "agent-1",
          createdBy: null,
          approvedBy: null,
          rejectedBy: null,
          createdAt: new Date("2026-12-20T00:00:00Z"),
          updatedAt: new Date("2026-12-20T00:00:00Z"),
          heartbeatAt: null,
        }) as AgentTaskDTO,
    );
    const checkPageAddress = vi.fn(async () => ({
      path: "/community-pottery-studio",
      locale: "en-US",
    }));
    const routes = new Hono();
    routes.use("*", async (c, next) => {
      c.set(ORG_ID_KEY, "org-1");
      await next();
    });
    registerAgentTaskRoutes(routes, {
      service: { create, get: vi.fn(), reject: vi.fn() } as never,
      taskStorage: {} as never,
      registryStorage: { findById: vi.fn(async () => null) } as never,
      drafts: { rejectForTask: vi.fn() } as never,
      identity,
      pagePublisher: { checkPageAddress } as never,
    });

    const response = await routes.request("/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "orchestrate",
        prompt: "Build a page",
        registeredAgentId: "agent-1",
        input: { pageAddress: { path: "//community-pottery-studio/", locale: "en-us" } },
      }),
    });

    expect(response.status).toBe(201);
    expect(checkPageAddress).toHaveBeenCalledWith({
      orgId: "org-1",
      pageAddress: { path: "//community-pottery-studio/", locale: "en-us" },
    });
    const [, input] = create.mock.calls[0] as [string, Record<string, unknown>];
    expect((input.input as Record<string, unknown>).pageAddress).toEqual({
      path: "/community-pottery-studio",
      locale: "en-US",
    });
    expect((input.input as Record<string, unknown>).targetLocale).toBe("en-US");
  });

  it("requires a page address for a new-page site_builder run", async () => {
    vi.mocked(requireActorPermission).mockResolvedValueOnce(builderActor() as never);
    const create = vi.fn(async (_orgId: string, input: Record<string, unknown>) =>
      createdTask(input),
    );
    const routes = taskRoutes(create);

    const response = await routes.request("/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "orchestrate",
        prompt: "Build a page",
        registeredAgentId: "agent-1",
        input: {},
      }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: "page_address_required" });
    expect(create).not.toHaveBeenCalled();
  });

  it("still allows an editor site_builder run that targets an existing layout", async () => {
    vi.mocked(requireActorPermission).mockResolvedValueOnce(builderActor() as never);
    const create = vi.fn(async (_orgId: string, input: Record<string, unknown>) =>
      createdTask(input),
    );
    const routes = taskRoutes(create);

    const response = await routes.request("/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "orchestrate",
        prompt: "Adjust this page",
        registeredAgentId: "agent-1",
        input: { targetLayoutDocumentId: "layout-1" },
      }),
    });

    expect(response.status).toBe(201);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("does not create a task when page-address preflight rejects", async () => {
    vi.mocked(requireActorPermission).mockResolvedValueOnce(builderActor() as never);
    const create = vi.fn(async (_orgId: string, input: Record<string, unknown>) =>
      createdTask(input),
    );
    const checkPageAddress = vi.fn(async () => {
      throw new DomainError("This address is reserved by the platform", "VALIDATION_ERROR", 400);
    });
    const routes = taskRoutes(create, { checkPageAddress });

    const response = await routes.request("/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "orchestrate",
        prompt: "Build a page",
        registeredAgentId: "agent-1",
        input: { pageAddress: { path: "/admin/settings", locale: "en-US" } },
      }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(checkPageAddress).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses an address-free site_builder run whose target layout does not exist", async () => {
    vi.mocked(requireActorPermission).mockResolvedValueOnce(builderActor() as never);
    const create = vi.fn(async (_orgId: string, input: Record<string, unknown>) =>
      createdTask(input),
    );
    const routes = taskRoutes(create, undefined, {
      findDocumentById: vi.fn(async () => null),
    });

    const response = await routes.request("/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "orchestrate",
        prompt: "Adjust this page",
        registeredAgentId: "agent-1",
        input: { targetLayoutDocumentId: "missing-layout" },
      }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: "target_layout_not_found" });
    expect(create).not.toHaveBeenCalled();
  });
});

describe("POST /tasks LLM run choice (RFC §6.4)", () => {
  function adminRoutes(create: ReturnType<typeof vi.fn>) {
    const routes = new Hono();
    routes.use("*", async (c, next) => {
      c.set(ORG_ID_KEY, "org-1");
      await next();
    });
    registerAgentTaskRoutes(routes, {
      service: { create, get: vi.fn(), reject: vi.fn() } as never,
      taskStorage: {} as never,
      registryStorage: { findById: vi.fn(async () => null) } as never,
      drafts: { rejectForTask: vi.fn() } as never,
      identity,
    });
    routes.onError((error, c) => {
      if (error instanceof DomainError) {
        return c.json({ error: error.message, code: error.code }, error.httpStatus);
      }
      throw error;
    });
    return routes;
  }

  it("refuses a malformed model reference with a typed 400 before creating anything", async () => {
    const create = vi.fn(async (_orgId: string, input: Record<string, unknown>) =>
      createdTask(input),
    );
    const routes = adminRoutes(create);
    const response = await routes.request("/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "generate_layout",
        prompt: "Draft it",
        model: "openai/gpt-4o-mini",
      }),
    });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses a credential choice without a model with a typed 400", async () => {
    const create = vi.fn(async (_orgId: string, input: Record<string, unknown>) =>
      createdTask(input),
    );
    const routes = adminRoutes(create);
    const response = await routes.request("/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "generate_layout",
        prompt: "Draft it",
        credentialId: "cred-byok",
      }),
    });
    expect(response.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("passes the validated {model, credentialId} and the starter user to the service, never trusting input", async () => {
    const create = vi.fn(async (_orgId: string, input: Record<string, unknown>) =>
      createdTask(input),
    );
    const routes = adminRoutes(create);
    const response = await routes.request("/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "generate_layout",
        prompt: "Draft it",
        model: { providerId: "prov-openai", modelId: "gpt-a" },
        credentialId: "cred-byok",
        // A client cannot smuggle a different run choice through the free-form input.
        input: {
          model: { providerId: "prov-evil", modelId: "evil-model" },
          credentialId: "cred-evil",
          targetLayoutDocumentId: "layout-1",
        },
      }),
    });
    expect(response.status).toBe(201);
    const [, created] = create.mock.calls[0] as [string, Record<string, unknown>];
    expect(created).toMatchObject({
      requestedModel: { providerId: "prov-openai", modelId: "gpt-a" },
      requestedCredentialId: "cred-byok",
      starterUserId: "user-1",
    });
    expect(created.input).toEqual({
      actorGrant: { permissions: [PERMISSIONS.AGENT_MANAGE], verticalPermissions: [] },
      targetLayoutDocumentId: "layout-1",
    });
  });

  it("maps an llm policy refusal (model outside the allowlist) to its typed 400", async () => {
    const create = vi.fn(async () => {
      throw llmError("LLM_MODEL_NOT_ALLOWED", "Model gpt-x is not in the effective allowlist", {
        model: { providerId: "prov-openai", modelId: "gpt-x" },
      });
    });
    const routes = adminRoutes(create);
    const response = await routes.request("/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "generate_layout",
        prompt: "Draft it",
        model: { providerId: "prov-openai", modelId: "gpt-x" },
      }),
    });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: "LLM_MODEL_NOT_ALLOWED",
    });
  });

  it("redacts a platform-funded credential id on the response and exposes a BYOK one", async () => {
    const platformCreate = vi.fn(async (_orgId: string, input: Record<string, unknown>) =>
      createdTask(input, {
        funding: "platform",
        credentialId: "cred-plat",
        providerId: "prov-openai",
        model: "gpt-a",
      }),
    );
    const platformRoutes = adminRoutes(platformCreate);
    const platformResponse = await platformRoutes.request("/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "generate_layout", prompt: "Draft it" }),
    });
    expect(platformResponse.status).toBe(201);
    const platformBody = (await platformResponse.json()) as {
      data: { credentialId: string | null; funding: string | null; providerId: string | null };
    };
    expect(platformBody.data).toMatchObject({
      credentialId: null,
      funding: "platform",
      providerId: "prov-openai",
    });

    const byokCreate = vi.fn(async (_orgId: string, input: Record<string, unknown>) =>
      createdTask(input, {
        funding: "tenant",
        credentialId: "cred-byok",
        providerId: "prov-openai",
        model: "gpt-a",
      }),
    );
    const byokRoutes = adminRoutes(byokCreate);
    const byokResponse = await byokRoutes.request("/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "generate_layout", prompt: "Draft it" }),
    });
    expect(byokResponse.status).toBe(201);
    const byokBody = (await byokResponse.json()) as {
      data: { credentialId: string | null; funding: string | null };
    };
    expect(byokBody.data).toMatchObject({ credentialId: "cred-byok", funding: "tenant" });
  });
});
