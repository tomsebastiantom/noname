import { PERMISSIONS } from "@noname/auth";
import { AGENT_CATALOGUE } from "@noname/contracts";
import type { DocumentStorage } from "../../../../kernel/documents/ports";
import { ContractError } from "../../../../kernel/errors/domain-error";
import type { AIPipeline } from "../../../ai-generation";
import { createArtifactCollector } from "../../artifacts";
import { createPermissiveAgentCapabilityRuntime } from "../../capabilities/fixtures";
import type { AgentCollabRuntime } from "../../collab/agent-collab-runtime";
import { type AgentActorGrant, createTokenAccumulator } from "../../context";
import type { AgentToolDeps, AgentToolReadPorts, AgentToolScope } from "../registry";

/**
 * The fixtures the six agent lanes (L38–L43) assert their catalogue lines with.
 *
 * Two jobs, both deliberate:
 *
 * 1. **The expected tool set per catalogue type** — {@link expectedToolIdsFor} reads it from `AGENT_CATALOGUE`, so a
 *    lane's test can hold the *declaration* in the module (literal ids, P2 S5) against the *contract* here. This is
 *    test-only by construction: no production module imports this file any more, so the equality assertion is a real
 *    cross-check instead of a fixture compared with itself.
 * 2. **Fake services** — every tool is exercised with fakes, no model, no network (F4 §5.7). Plain functions, not
 *    `vi.fn`, so a fixture can be used from any test file without importing a runner.
 *
 * **Why the catalogue helpers stay in this file (T2).** They are two pure functions over `AGENT_CATALOGUE`, and every
 * agent test that needs them already imports this module for the fakes; splitting them into a third module would add an
 * import edge without removing one. What T2 objected to was a *production* module deriving its declaration from a test
 * fixture — that edge is gone (the six modules declare their ids literally), and this file is now imported by tests
 * only, which is the property that matters.
 *
 * The six F4 agent lanes own one module each; L36 owns this file, which is why no lane has to invent its own fake.
 */

/** The six agents F4 builds (L38–L43); `inbox_reply` is out of scope and `automation` already exists. */
export const F4_AGENT_TYPES = [
  "site_builder",
  "audience",
  "migration",
  "localization",
  "ops",
  "analyst",
] as const;

export type F4AgentType = (typeof F4_AGENT_TYPES)[number];

/**
 * The tool ids an agent type's catalogue line names, sorted — **the tests' expectation**, never a module's declaration.
 *
 * Each per-agent module writes its ids out literally (`ANALYST_TOOL_IDS`, `OPS_TOOL_IDS`, …) and its test asserts them
 * equal to this: two independent declarations, so a catalogue edit and a module edit are visible to each other.
 */
export function expectedToolIdsFor(agentType: string): string[] {
  const entry = AGENT_CATALOGUE.find((candidate) => candidate.type === agentType);
  if (!entry)
    throw new ContractError("agent catalogue fixture", [`unknown catalogue type: ${agentType}`]);
  return [...entry.tools].sort();
}

/** The draft kinds an agent type may propose, sorted. */
export function expectedDraftKindsFor(agentType: string): string[] {
  const entry = AGENT_CATALOGUE.find((candidate) => candidate.type === agentType);
  if (!entry)
    throw new ContractError("agent catalogue fixture", [`unknown catalogue type: ${agentType}`]);
  return [...entry.draftKinds].sort();
}

export const FIXTURE_ORG_ID = "org-fixture";
export const FIXTURE_TASK_ID = "task-fixture";
export const FIXTURE_AGENT_ID = "agent-fixture";

/**
 * A delegating grant wide enough for every read tool.
 *
 * Both vocabularies are present because they are separate on purpose: `commerce:orders_view` is the commerce vertical's
 * key, and a grant carrying only kernel keys would (correctly) fail `readOrders`.
 */
export const FIXTURE_GRANT: AgentActorGrant = {
  permissions: [
    PERMISSIONS.CONTENT_DRAFT_WRITE,
    PERMISSIONS.LAYOUT_DRAFT_WRITE,
    PERMISSIONS.ANALYTICS_VIEW,
    PERMISSIONS.SESSION_REPLAY,
    PERMISSIONS.TENANT_MANAGE,
    PERMISSIONS.REPORTS_READ,
  ],
  verticalPermissions: ["commerce:orders_view" as never],
};

/** A run scope with a sink, an artifact collector and a grant — what one agent tool call receives. */
export function fixtureToolScope(
  overrides: Partial<AgentToolScope> & { agentType?: string } = {},
): AgentToolScope {
  const { agentType, ...rest } = overrides;
  return {
    orgId: FIXTURE_ORG_ID,
    artifacts: createArtifactCollector(),
    tokens: createTokenAccumulator(),
    runContext: {
      orgId: FIXTURE_ORG_ID,
      taskId: FIXTURE_TASK_ID,
      registeredAgentId: FIXTURE_AGENT_ID,
      agentSlug: agentType ?? "fixture-agent",
      onBehalfOf: "user-fixture",
      ...(agentType ? { agentType } : {}),
      actorGrant: FIXTURE_GRANT,
    },
    drafts: async () => ({ id: "draft-fixture" }),
    collabRuntime: {} as AgentCollabRuntime,
    ...rest,
  };
}

/** The read ports, with one row so an assertion can see the shape a tool returns. */
export function fixtureReadPorts(overrides: Partial<AgentToolReadPorts> = {}): AgentToolReadPorts {
  return {
    orders: {
      async rows() {
        return [
          {
            orderRef: "order-1",
            occurredAt: new Date("2026-12-01T00:00:00.000Z"),
            paymentRef: "payment-1",
            paymentStatus: "paid",
            fulfillmentStatus: "unfulfilled",
            amountMinor: 4200,
            currency: "USD",
            minorUnitExponent: 2,
            lineItemCount: 2,
            detailCompleteness: "complete",
            aggregateInstanceId: "instance-1",
            correlationId: "corr-1",
          },
        ];
      },
    },
    deliveries: {
      async rows() {
        return [
          {
            id: "delivery-1",
            createdAt: new Date("2026-12-01T00:00:00.000Z"),
            channel: "email",
            provider: "resend",
            purpose: "transactional",
            status: "sent",
            trigger: "order-paid",
            templateId: "receipt",
            attemptCount: 1,
            sentAt: new Date("2026-12-01T00:01:00.000Z"),
            queuedAt: new Date("2026-12-01T00:00:30.000Z"),
          },
        ];
      },
    },
    datasets: () => ({
      get: (key: string) =>
        key === "commerce.orders"
          ? {
              key,
              title: "Orders",
              permission: "commerce:orders_view" as never,
              pii: "low",
              maxRows: 25_000,
              async resolve() {
                return { dataset: key, filters: {}, range: {}, columns: [], timezone: "UTC" };
              },
              async rows() {
                return { headers: ["order_ref"], rows: [["order-1"]] };
              },
            }
          : undefined,
      list: () => [],
    }),
    flags: {
      async listPage() {
        return {
          items: [
            {
              id: "flag-1",
              orgId: FIXTURE_ORG_ID,
              key: "new-checkout",
              type: "boolean" as never,
              description: "Checkout rollout",
              defaultValue: false,
              targeting: [],
              status: "active" as never,
              schemaId: null,
              variantId: null,
              revision: 1,
              createdAt: new Date("2026-11-01T00:00:00.000Z"),
              updatedAt: new Date("2026-11-02T00:00:00.000Z"),
            },
          ],
          nextCursor: null,
        };
      },
      async count() {
        return 1;
      },
    },
    activityTypes: {
      register() {},
      get() {
        return undefined;
      },
      list: () => [],
      validate: () => undefined,
    } as unknown as AgentToolDeps["reads"] extends infer R
      ? R extends { activityTypes: infer A }
        ? A
        : never
      : never,
    ...overrides,
  };
}

/**
 * The deployment half of the tools, faked.
 *
 * `documents` and `content` are cast from partial objects on purpose: the tools use a handful of methods, and a fixture
 * that implemented 34 storage methods would be a second definition of the storage port to keep in sync.
 */
export function fixtureToolDeps(overrides: Partial<AgentToolDeps> = {}): AgentToolDeps {
  const documents = {
    orgId: FIXTURE_ORG_ID,
    findDocumentById: async () => null,
    findCollectionSlug: async () => null,
    findCollectionIdBySlug: async () => null,
    listDocuments: async () => [],
    // A realistic tenant: the page content type + both locales the site_builder tests request. A null content type
    // would skip generateContentDraft's validation, hiding an unregistered-type draft (D-029) from these tests.
    findContentTypeByName: async (_orgId: string, name: string) =>
      name === "page"
        ? {
            name: "page",
            schema: {
              fields: [
                { key: "title", type: "text", required: true, isLocalizable: true, label: "Title" },
                {
                  key: "body",
                  type: "longText",
                  required: false,
                  isLocalizable: true,
                  label: "Body",
                },
              ],
            },
          }
        : null,
    getTenantSettings: async () => ({ locales: ["en-US", "fr-CA"], defaultLocale: "en-US" }),
    recordDocumentOp: async () => undefined,
  } as unknown as DocumentStorage;

  return {
    authorization: {
      check: async () => true,
      grant: async () => undefined,
      revoke: async () => undefined,
      listDirectUserEditors: async () => [],
      listDirectUserPublishers: async () => [],
      listRelationTuples: async () => [],
    },
    documents,
    analytics: {
      query: async () => [],
      aggregate: async () => [],
      listReplaySessionRefs: async () => [
        { sessionId: "session-1", lastTimestamp: "2026-12-04T12:00:00.000Z" },
      ],
      loadReplaySessionIdentities: async () => ({
        "session-1": { userId: "user-1", identifiedMidSession: false },
      }),
    } as unknown as AgentToolDeps["analytics"],
    integrations: { triggerOAuthAction: async () => ({}) },
    aiPipeline: {
      generateDraft: async () => ({
        generationId: "generation-1",
        model: "mock",
        tokens: 7,
        attempts: 1,
        mode: "mock" as const,
        proposal: {},
      }),
      generateLayout: async () => ({
        id: "generation-1",
        orgId: FIXTURE_ORG_ID,
        prompt: "p",
        response: {},
        model: "mock",
        tokens: 1,
        createdAt: new Date(),
      }),
    } as unknown as AIPipeline,
    layout: {
      create: async () => ({ id: "layout-1" }),
      update: async () => ({ id: "layout-1" }),
      get: async () => null,
    } as unknown as AgentToolDeps["layout"],
    content: {
      create: async () => ({ id: "content-1" }),
      updateById: async () => ({ id: "content-1" }),
      findById: async () => null,
      findByType: async () => [],
      search: async () => [],
    } as unknown as AgentToolDeps["content"],
    runtime: { define: async (_orgId, definition) => definition },
    layoutCollabRooms: {
      getSpec: async () => null,
      applySpec: async () => undefined,
      flushPersist: async () => undefined,
      broadcastAgentTask: async () => undefined,
    } as unknown as AgentToolDeps["layoutCollabRooms"],
    reads: fixtureReadPorts(),
    // AR-B2: the fixture runtime allows the first-slice capability seam without a database.
    capabilities: createPermissiveAgentCapabilityRuntime(),
    ...overrides,
  };
}
