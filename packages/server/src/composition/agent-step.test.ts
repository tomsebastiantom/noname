import { PERMISSIONS } from "@noname/auth";
import { agentCatalogueEntry } from "@noname/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentTaskDTO, AgentTaskStorage } from "../domains/agent/ports";
import { createAgentService } from "../domains/agent/service";
import { createLlmDomain } from "../domains/llm";
import {
  byokCredential,
  createMemoryLlmStorage,
  memberPolicy,
  model,
  NOW,
  orgPolicy,
  platformPolicy,
  provider,
  ref,
  usageRow,
} from "../domains/llm/testing/fixtures";
import type { HandlerRunInput, HandlerRunTree, RunRefRow } from "../domains/run-tree";
import { agentStepChildRunId } from "../domains/workflows/agent-step";
import type { AgentStepStartInput } from "../domains/workflows/ports";
import { createWorkflowAgentStep } from "./agent-step";
import { createLlmRunAdmission } from "./llm-run-admission";

const h = vi.hoisted(() => ({
  refs: new Map<string, Record<string, unknown>>(),
  enqueueCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock("../domains/agent/queue", () => ({
  enqueueAgentTask: vi.fn(async (task: Record<string, unknown>) => {
    h.enqueueCalls.push(task);
  }),
}));

vi.mock("../domains/run-tree/service", () => ({
  getRunRef: vi.fn(async (_db: unknown, orgId: string, runId: string) => {
    const ref = h.refs.get(runId);
    return ref && ref.orgId === orgId ? ref : null;
  }),
}));

const ORG = "org-1";
const PARENT = "11111111-1111-4111-8111-111111111111";
const CHILD = agentStepChildRunId(ORG, PARENT, "draft", 0);
const TRACE = {
  traceId: "a".repeat(32),
  spanId: "b".repeat(16),
  parentSpanId: null,
  runId: CHILD,
  rootRunId: PARENT,
  parentRunId: PARENT,
};

function parentRef(overrides: Record<string, unknown> = {}) {
  return {
    id: PARENT,
    orgId: ORG,
    kind: "workflow",
    parentRunId: null,
    rootRunId: PARENT,
    depth: 0,
    agentType: null,
    registeredAgentId: null,
    actorUserId: "user-1",
    actorAgentKind: null,
    actorAgentId: null,
    grantId: null,
    channel: "internal",
    effectiveCaps: ["storefront:view"],
    createdAt: new Date(),
    ...overrides,
  };
}

function childRef(overrides: Record<string, unknown> = {}) {
  return {
    id: CHILD,
    orgId: ORG,
    kind: "agent",
    parentRunId: PARENT,
    rootRunId: PARENT,
    depth: 1,
    agentType: "site_builder",
    registeredAgentId: null,
    actorUserId: "user-1",
    actorAgentKind: "internal",
    actorAgentId: "site_builder",
    grantId: null,
    channel: "internal",
    effectiveCaps: ["storefront:view"],
    createdAt: new Date(),
    ...overrides,
  };
}

interface MemoryStorage extends AgentTaskStorage {
  rows: Map<string, AgentTaskDTO>;
  created: AgentTaskDTO[];
}

function memoryStorage(): MemoryStorage {
  const rows = new Map<string, AgentTaskDTO>();
  const created: AgentTaskDTO[] = [];
  return {
    rows,
    created,
    async create(_orgId, input) {
      const row = { ...input };
      rows.set(input.id, row);
      created.push(row);
      return row;
    },
    async findById(orgId, id) {
      const row = rows.get(id);
      return row && row.orgId === orgId ? { ...row } : null;
    },
    async update(_orgId, id, patch) {
      const current = rows.get(id);
      if (!current) throw new Error("missing task");
      const next = { ...current, ...patch };
      rows.set(id, next);
      return { ...next };
    },
    async cancelActive(_orgId, id, error) {
      const row = rows.get(id);
      if (!row) return null;
      if (!["pending", "running", "awaiting_approval"].includes(row.status)) return null;
      const next = { ...row, status: "failed" as const, error };
      rows.set(id, next);
      return { ...next };
    },
  } as unknown as MemoryStorage;
}

function recordingTree(created: HandlerRunInput[]): HandlerRunTree {
  return {
    async create(input) {
      created.push(input);
      h.refs.set(
        input.runId,
        childRef({
          id: input.runId,
          orgId: input.orgId,
          kind: input.kind,
          parentRunId: input.parentRunId ?? null,
          agentType: input.agentType ?? null,
          actorUserId: input.actor.userId ?? null,
          actorAgentId: input.actor.agent?.id ?? null,
        }),
      );
      return {} as RunRefRow;
    },
  };
}

function request(overrides: Partial<AgentStepStartInput> = {}): AgentStepStartInput {
  return {
    orgId: ORG,
    parentRunId: PARENT,
    stepId: "draft",
    childRunId: CHILD,
    attempt: 0,
    agentType: "site_builder",
    prompt: "Draft the landing page",
    input: { targetLocale: "en" },
    actorPermissions: [PERMISSIONS.CONTENT_DRAFT_WRITE, "commerce:orders_view"],
    trace: TRACE,
    ...overrides,
  };
}

function setup() {
  const storage = memoryStorage();
  const createdTree: HandlerRunInput[] = [];
  const taskService = createAgentService(storage, {
    runDeps: { runTree: recordingTree(createdTree) },
  });
  const drafts = {
    listAllForTask: vi.fn(async (_orgId: string, taskId: string) =>
      taskId === CHILD ? [{ id: "33333333-3333-4333-8333-333333333333" }] : [],
    ),
  };
  const handler = createWorkflowAgentStep({
    db: {} as never,
    taskService,
    taskStorage: storage,
    drafts: drafts as never,
  });
  return { storage, createdTree, handler, drafts };
}

describe("AR-D1 production agent-step adapter", () => {
  beforeEach(() => {
    h.refs.clear();
    h.enqueueCalls.length = 0;
    h.refs.set(PARENT, parentRef());
  });

  it("creates the real agent child through the production service, run tree and enqueue path", async () => {
    const { storage, createdTree, handler } = setup();
    const child = await handler.start(request());
    expect(child).toMatchObject({
      runId: CHILD,
      status: "pending",
      error: null,
      killSwitch: null,
    });

    expect(storage.created).toHaveLength(1);
    const task = storage.created[0];
    expect(task?.id).toBe(CHILD);
    expect(task?.type).toBe("orchestrate");
    expect(task?.prompt).toBe("Draft the landing page");

    const catalogue = agentCatalogueEntry("site_builder");
    expect(createdTree).toHaveLength(1);
    expect(createdTree[0]).toMatchObject({
      orgId: ORG,
      runId: CHILD,
      kind: "agent",
      parentRunId: PARENT,
      agentType: "site_builder",
      registeredAgentId: null,
      allowedTools: catalogue?.tools,
      permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE, "commerce:orders_view"],
      actor: {
        userId: "user-1",
        agent: { kind: "internal", id: "site_builder" },
        channel: "internal",
      },
    });
    expect(task?.input).toMatchObject({
      targetLocale: "en",
      agentType: "site_builder",
      allowedTools: catalogue?.tools,
      __workflow: { parentRunId: PARENT, stepId: "draft", attempt: 0 },
      __workflowTrace: TRACE,
    });
    // The delegator grant is the parent's recorded permissions, split by vocabulary.
    expect(task?.input.actorGrant).toEqual({
      permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE],
      verticalPermissions: ["commerce:orders_view"],
    });

    // The durable carrier is the child input; the job's OTel carrier is injected from the same
    // active context when the server's tracing context manager is loaded.
    expect(h.enqueueCalls).toHaveLength(1);
    expect(h.enqueueCalls[0]).toMatchObject({ id: CHILD, type: "orchestrate" });
  });

  it("finds the existing child by id on a retried dispatch and never creates a second task or child row", async () => {
    const { storage, createdTree, handler } = setup();
    await handler.start(request());
    const again = await handler.start(request());
    expect(again.runId).toBe(CHILD);
    expect(storage.created).toHaveLength(1);
    expect(createdTree).toHaveLength(1);
    // A still-pending child is re-enqueued; the worker skips a job whose row is not pending.
    expect(h.enqueueCalls).toHaveLength(2);
  });

  it("refuses to join a child whose run-tree parent is another run", async () => {
    const { storage, handler } = setup();
    await handler.start(request());
    h.refs.set(CHILD, childRef({ parentRunId: "44444444-4444-4444-8444-444444444444" }));
    await expect(handler.start(request())).rejects.toThrow("not linked to workflow step");
    expect(storage.created).toHaveLength(1);
  });

  it("refuses before creating anything when the workflow parent is missing or another org", async () => {
    const { storage, handler } = setup();
    h.refs.delete(PARENT);
    await expect(handler.start(request())).rejects.toThrow("not found");
    expect(storage.created).toHaveLength(0);
    h.refs.set(PARENT, parentRef({ orgId: "org-2" }));
    await expect(handler.start(request())).rejects.toThrow("not found");
    expect(storage.created).toHaveLength(0);
  });

  it("cannot widen authority from workflow input: agent type and allowlist are overwritten by the step", async () => {
    const { storage, handler } = setup();
    await handler.start(
      request({
        input: {
          allowedTools: ["patchLayoutDraft"],
          agentType: "ops",
          actorGrant: { permissions: ["auth:manage"] },
          registeredAgentId: "forged-agent-id",
          agentSlug: "forged-slug",
          agentLabel: "Forged label",
          maxSteps: 999,
          actionCeiling: 999,
          onBehalfOf: "evil-user",
          taskId: "forged-task",
        },
      }),
    );
    const task = storage.created[0];
    expect(task?.input.agentType).toBe("site_builder");
    expect(task?.input.allowedTools).toEqual(agentCatalogueEntry("site_builder")?.tools);
    expect(task?.input.actorGrant).toEqual({
      permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE],
      verticalPermissions: ["commerce:orders_view"],
    });
    expect(task?.input.onBehalfOf).toBe("user-1");
    for (const key of [
      "registeredAgentId",
      "agentSlug",
      "agentLabel",
      "maxSteps",
      "actionCeiling",
      "taskId",
    ]) {
      expect(task?.input).not.toHaveProperty(key);
    }
    expect(task?.input.__workflow).toMatchObject({
      parentRunId: PARENT,
      stepId: "draft",
      agentType: "site_builder",
    });
  });

  it("settles only its own child and reports a foreign child as missing", async () => {
    const { handler } = setup();
    await handler.start(request());
    const own = await handler.settle({
      orgId: ORG,
      parentRunId: PARENT,
      stepId: "draft",
      childRunId: CHILD,
    });
    expect(own.status).toBe("pending");
    expect(own.trace).toEqual(TRACE);
    const foreign = await handler.settle({
      orgId: ORG,
      parentRunId: "44444444-4444-4444-8444-444444444444",
      stepId: "draft",
      childRunId: CHILD,
    });
    expect(foreign.status).toBe("missing");
  });

  it("cancels through the CAS and returns the parent link from the shared run tree", async () => {
    const { storage, handler } = setup();
    await handler.start(request());
    await handler.cancel({
      orgId: ORG,
      parentRunId: PARENT,
      stepId: "draft",
      childRunId: CHILD,
      error: "timeout: step deadline",
    });
    expect(storage.rows.get(CHILD)?.status).toBe("failed");
    expect(storage.rows.get(CHILD)?.error).toBe("timeout: step deadline");
    expect(await handler.parentOf(ORG, CHILD)).toBe(PARENT);
    expect(await handler.parentOf(ORG, PARENT)).toBeNull();
  });

  it("lists the child's draft ids and propagates them on settle", async () => {
    const { handler } = setup();
    await handler.start(request());
    const child = await handler.settle({
      orgId: ORG,
      parentRunId: PARENT,
      stepId: "draft",
      childRunId: CHILD,
    });
    expect(child.draftIds).toEqual(["33333333-3333-4333-8333-333333333333"]);
  });

  it("refuses before writing the task when the run-tree child (authority/envelope) is refused", async () => {
    const storage = memoryStorage();
    const taskService = createAgentService(storage, {
      runDeps: {
        runTree: {
          async create() {
            throw new Error("RUN_TREE_PARENT_SNAPSHOT_MISSING");
          },
        },
      },
    });
    const handler = createWorkflowAgentStep({
      db: {} as never,
      taskService,
      taskStorage: storage,
      drafts: { listAllForTask: vi.fn(async () => []) } as never,
    });
    await expect(handler.start(request())).rejects.toThrow("RUN_TREE_PARENT_SNAPSHOT_MISSING");
    // The task row, and therefore an executable orphan child, is never written.
    expect(storage.created).toHaveLength(0);
    expect(h.enqueueCalls).toHaveLength(0);
  });

  it("reconciles an existing run-tree child after a failed task insert instead of conflicting", async () => {
    const storage = memoryStorage();
    const createdTree: HandlerRunInput[] = [];
    const originalCreate = storage.create.bind(storage);
    let failures = 1;
    storage.create = async (orgId, input) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("task insert failed");
      }
      return originalCreate(orgId, input);
    };
    const taskService = createAgentService(storage, {
      runDeps: { runTree: recordingTree(createdTree) },
    });
    const handler = createWorkflowAgentStep({
      db: {} as never,
      taskService,
      taskStorage: storage,
      drafts: { listAllForTask: vi.fn(async () => []) } as never,
    });
    await expect(handler.start(request())).rejects.toThrow("task insert failed");
    expect(createdTree).toHaveLength(1);
    expect(h.refs.has(CHILD)).toBe(true);
    expect(storage.created).toHaveLength(0);

    const child = await handler.start(request());
    expect(child.runId).toBe(CHILD);
    expect(createdTree).toHaveLength(1);
    expect(storage.created).toHaveLength(1);
  });

  describe("LLM RFC: workflow-child inheritance", () => {
    const GPT_A = ref("prov-openai", "gpt-a");

    function llmWithUserUsage(userTokens: number) {
      const storage = createMemoryLlmStorage({
        providers: [provider({ id: "prov-openai", name: "OpenAI" })],
        models: [model("prov-openai", "gpt-a"), model("prov-openai", "gpt-b")],
        platformPolicy: platformPolicy({
          defaultModel: GPT_A,
          limitDefaults: { monthlyTokens: 1000, runTokens: 100 },
          hardCaps: { monthlyTokens: 1000, runTokens: 100 },
        }),
        orgPolicy: orgPolicy({
          defaultModel: GPT_A,
          limits: { monthlyTokens: 1000 },
        }),
        memberPolicy: memberPolicy({
          userId: "user-1",
          limits: { monthlyTokens: 50, runTokens: 20 },
        }),
        credentials: [
          byokCredential({
            id: "cred-byok",
            providerId: "prov-openai",
            limits: { runTokens: 15 },
          }),
        ],
        usage:
          userTokens > 0
            ? [
                usageRow({
                  orgId: ORG,
                  userId: "user-1",
                  credentialId: "cred-byok",
                  model: "gpt-a",
                  funding: "tenant",
                  tokensIn: userTokens,
                  tokensOut: 0,
                }),
              ]
            : [],
      });
      const llm = createLlmDomain({
        storage,
        vault: {
          get: async () => ({ apiKey: "byok-key" }),
          put: async () => {},
          retire: async () => {},
        },
        now: () => NOW,
      });
      return { llm, runAdmission: createLlmRunAdmission(llm) };
    }

    function childStep(runAdmission: ReturnType<typeof createLlmRunAdmission>) {
      const storage = memoryStorage();
      const createdTree: HandlerRunInput[] = [];
      const taskService = createAgentService(storage, {
        runDeps: { runTree: recordingTree(createdTree), llm: runAdmission },
      });
      const handler = createWorkflowAgentStep({
        db: {} as never,
        taskService,
        taskStorage: storage,
        drafts: { listAllForTask: vi.fn(async () => []) } as never,
      });
      return { storage, createdTree, handler };
    }

    it("inherits the parent starter's user so the member cap cannot be escaped, and pins the resolved selection", async () => {
      const { runAdmission } = llmWithUserUsage(0);
      const { storage, createdTree, handler } = childStep(runAdmission);
      await handler.start(
        request({
          input: {
            targetLocale: "en",
            // A workflow definition cannot smuggle a run choice/ceiling into the child: these keys
            // are reserved and the child resolves its own selection under the inherited user.
            model: { providerId: "prov-evil", modelId: "evil-model" },
            credentialId: "cred-evil",
            funding: "platform",
            runTokensLimit: 1,
          },
        }),
      );
      const task = storage.created[0];
      // The child is resolved under the parent's starter user/org/agent context, so the member
      // policy narrows it exactly as it narrows the parent's actor.
      expect(task).toMatchObject({
        model: "gpt-a",
        providerId: "prov-openai",
        credentialId: "cred-byok",
        funding: "tenant",
      });
      expect(task?.input.model).toEqual(GPT_A);
      expect(task?.input).not.toHaveProperty("credentialId");
      expect(task?.input).not.toHaveProperty("funding");
      expect(task?.input).not.toHaveProperty("runTokensLimit");
      // Run-tree envelope gets the llm run-token ceiling: min(member run 20, key run 15) = 15.
      expect(createdTree[0]?.tokenLimit).toBe(15);
      expect(createdTree[0]?.actor.userId).toBe("user-1");
    });

    it("refuses the child before writing/queueing when the inherited user's monthly cap is exhausted", async () => {
      // user-1 already spent 51 of their 50-token member cap; a workflow child started by user-1
      // cannot escape that cap.
      const { runAdmission } = llmWithUserUsage(51);
      const { storage, handler } = childStep(runAdmission);
      await expect(handler.start(request())).rejects.toMatchObject({
        code: "LLM_LIMIT_EXCEEDED",
        details: { scope: "user" },
      });
      expect(storage.created).toHaveLength(0);
      expect(h.enqueueCalls).toHaveLength(0);
    });

    it("takes the user scope from the parent actor (a null parent user adds no user)", async () => {
      h.refs.set(PARENT, parentRef({ actorUserId: null }));
      const { runAdmission } = llmWithUserUsage(51);
      const { storage, handler } = childStep(runAdmission);
      // No inherited user → no member policy scope; the org/key path still applies (usage 51 is on
      // user-1 but is attributed to the same org BYOK aggregate, whose cap is 1000).
      await handler.start(request());
      expect(storage.created).toHaveLength(1);
      expect(storage.created[0]?.funding).toBe("tenant");
    });
  });
});
