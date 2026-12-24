import { PERMISSIONS } from "@noname/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCapabilityHandlerRunTree } from "../../../composition/run-tree";
import { capabilityEntries, createCapabilityRegistry } from "../../capabilities";
import {
  type CreateRunRefInput,
  deriveEffectiveCapabilities,
  type RunAuthorityInput,
} from "../../run-tree";
import type { AgentTaskStorage } from "../ports";
import { createAgentService } from "../service";

const captured = vi.hoisted(() => [] as unknown[]);

vi.mock("../queue", () => ({ enqueueAgentTask: vi.fn(async () => {}) }));

// The run-tree writer is the composition under test; mock only the database writer it ends in.
vi.mock("../../run-tree/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../run-tree/service")>();
  return {
    ...actual,
    createRunRef: vi.fn(async (_db: unknown, input: unknown) => {
      captured.push(input);
      return { id: "run-captured" } as never;
    }),
    getBudgetEnvelope: vi.fn(async () => null),
  };
});

/**
 * AR-B2: the real `createCapabilityHandlerRunTree` → `createAgentService.create` path.
 *
 * This is the DB-free wiring proof: the run-tree writer ends in a mocked `createRunRef`, so the
 * captured authority input is what production composition would have stored. It holds the agent
 * type, the resolved tool allowlist from `resolveRunAllowedTools`, and the internal capability
 * names folded into the root snapshot; a registration that drops a tool drops its capability.
 */
const ORG = "org-1";

/** The llm effective-policy port the run-tree budget callback reads (run-token ceiling). */
function llmStub() {
  return {
    service: {
      getEffectivePolicy: async () => ({
        platformForced: false,
        byok: { available: false, limits: { runTokens: 1000 } },
        platform: { available: true, limits: { runTokens: 1000 } },
      }),
    },
  } as never;
}

function storage(): AgentTaskStorage {
  return {
    create: vi.fn(async (_orgId: string, dto: Record<string, unknown>) => ({
      ...dto,
      id: "task-1",
    })),
    sumTokensSince: vi.fn(async () => 0),
    sumTokensSinceForAgentType: vi.fn(async () => 0),
  } as unknown as AgentTaskStorage;
}

describe("AR-B2 run authority wiring through the real handler tree", () => {
  beforeEach(() => {
    captured.length = 0;
  });

  it("folds agentType and the resolved allowedTools into the internal capability snapshot", async () => {
    const registry = createCapabilityRegistry(
      capabilityEntries({
        "commerce.orders.read": {
          kind: "query",
          permission: PERMISSIONS.STOREFRONT_VIEW,
          handler: async () => ({}),
        },
      }),
    );
    const runTree = createCapabilityHandlerRunTree({
      db: {} as never,
      registry,
      llm: llmStub(),
    });
    const service = createAgentService(
      storage(),
      undefined,
      () => new Date("2026-12-20T00:00:00.000Z"),
      undefined,
      undefined,
      {
        runTree,
        agentTypeOf: async () => "site_builder",
        runToolsOf: async () => ["readDocument", "generateContentDraft"],
      },
    );

    await service.create(
      ORG,
      {
        type: "generate_layout",
        prompt: "A landing page",
        input: {
          actorGrant: {
            permissions: [
              PERMISSIONS.STOREFRONT_VIEW,
              PERMISSIONS.CONTENT_DRAFT_WRITE,
              PERMISSIONS.LAYOUT_DRAFT_WRITE,
            ],
          },
        },
        registeredAgentId: "agent-1",
      },
      { actorType: "human", actorId: "user-1" },
    );

    expect(captured).toHaveLength(1);
    const input = captured[0] as CreateRunRefInput;
    expect(input.agentType).toBe("site_builder");

    const effective = deriveEffectiveCapabilities(input.authority as RunAuthorityInput);
    expect(effective.ok).toBe(true);
    if (!effective.ok) return;
    // The registration allowed only these two tools, though site_builder's catalogue has four.
    expect(effective.capabilities).toContain("documents.read");
    expect(effective.capabilities).toContain("documents.content.propose");
    expect(effective.capabilities).not.toContain("documents.content.inventory");
    expect(effective.capabilities).not.toContain("documents.layout.propose");
    expect(effective.capabilities).not.toContain("documents.content.translate");
    // The pre-existing global ceiling is still intersected in.
    expect(effective.capabilities).toContain("commerce.orders.read");
  });

  it("passes the registered allowlist even when it is empty (no internal capability is granted)", async () => {
    const registry = createCapabilityRegistry(
      capabilityEntries({
        "commerce.orders.read": {
          kind: "query",
          permission: PERMISSIONS.STOREFRONT_VIEW,
          handler: async () => ({}),
        },
      }),
    );
    const runTree = createCapabilityHandlerRunTree({
      db: {} as never,
      registry,
      llm: llmStub(),
    });
    const service = createAgentService(
      storage(),
      undefined,
      () => new Date("2026-12-20T00:00:00.000Z"),
      undefined,
      undefined,
      {
        runTree,
        agentTypeOf: async () => "site_builder",
        runToolsOf: async () => [],
      },
    );

    await service.create(
      ORG,
      {
        type: "generate_layout",
        prompt: "A landing page",
        input: { actorGrant: { permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] } },
        registeredAgentId: "agent-1",
      },
      { actorType: "human", actorId: "user-1" },
    );

    const input = captured[0] as CreateRunRefInput;
    const effective = deriveEffectiveCapabilities(input.authority as RunAuthorityInput);
    if (!effective.ok) throw new Error("expected an effective capability set");
    expect(effective.capabilities).not.toContain("documents.read");
    expect(effective.capabilities).not.toContain("documents.content.propose");
    expect(effective.capabilities).not.toContain("documents.layout.propose");
  });
});
