import { createCommerceStaticContribution } from "@noname/verticals/commerce";
import { cartStateMachine } from "@noname/verticals/commerce/aggregate-types";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  StateMachineVersionLifecycle,
  StateMachineVersionRecord,
} from "../domains/runtime/ports";
import { compileStateMachineDefinition } from "../domains/workflows/compile";
import type { WorkflowDocumentAuditEvent } from "../domains/workflows/definition-audit";
import { createMemoryWorkflowStore } from "../domains/workflows/memory-store";
import type { WorkflowRunStore } from "../domains/workflows/ports";
import type { Database } from "../drizzle";
import { COMMERCE_GUARD_TRANSLATIONS } from "../guard-translations";
import { createRuntimeComposition, type RuntimeCompositionDeps } from "./runtime";

/**
 * L107 — composition forwarding for the runtime publish path.
 *
 * `createRuntimeComposition` builds the generated-workflow service used by
 * `POST /definitions/:name/publish`. This test replaces the Postgres-backed store and version lifecycle with the
 * repo's memory doubles, keeps the real compile/apply path and route, and proves the composition's `documentAudit`
 * reaches that service: one drafted + one published row per generated document. It also proves the production
 * missing-sink warning is emitted by construction, not by the route.
 */
const wiring = vi.hoisted(() => ({
  store: null as WorkflowRunStore | null,
  lifecycle: null as StateMachineVersionLifecycle | null,
}));

vi.mock("../domains/workflows/store", () => ({
  createWorkflowPostgresStore: () => {
    if (!wiring.store) throw new Error("test workflow store is not set");
    return wiring.store;
  },
}));

vi.mock("../domains/runtime/adapters/postgres", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../domains/runtime/adapters/postgres")>();
  return {
    ...actual,
    createStateMachineVersionLifecycle: () => {
      if (!wiring.lifecycle) throw new Error("test version lifecycle is not set");
      return wiring.lifecycle;
    },
  };
});

vi.mock("../kernel/auth/http/deny-unless", () => ({ denyUnless: async () => null }));

function memoryVersions(definition: typeof cartStateMachine): StateMachineVersionLifecycle {
  const row: StateMachineVersionRecord = {
    orgId: "org-a",
    name: definition.name,
    version: 1,
    definition,
    status: "draft",
    createdBy: null,
    publishedAt: null,
  };
  return {
    async findVersion(orgId, name, version) {
      if (orgId !== row.orgId || name !== row.name) return null;
      if (version !== undefined && version !== row.version) return null;
      return { ...row };
    },
    async markVersionPublished(orgId, name, version, actorId, at) {
      if (orgId !== row.orgId || name !== row.name || version !== row.version) {
        throw new Error(`version ${name} v${version} does not exist`);
      }
      row.status = "published";
      row.createdBy = actorId;
      row.publishedAt = at;
      return { ...row };
    },
  };
}

describe("createRuntimeComposition forwards documentAudit to its generated-workflow service", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("audits generated publish through the composed runtime route and warns when the sink is missing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubEnv("NODE_ENV", "production");
    const missingWarning = () =>
      warn.mock.calls.some(
        ([line]) => typeof line === "string" && line.includes("workflows.definition.audit.missing"),
      );

    const v1 = { ...cartStateMachine, version: 1 };
    const workflowStore = createMemoryWorkflowStore();
    wiring.store = workflowStore;
    wiring.lifecycle = memoryVersions(v1);
    const tenantSettings: RuntimeCompositionDeps["tenantSettings"] = {
      get: async () => ({ id: null }) as never,
    };
    const recorded: WorkflowDocumentAuditEvent[] = [];
    const composition = createRuntimeComposition({
      db: {} as Database,
      tenantSettings,
      commerce: createCommerceStaticContribution(),
      documentAudit: (event) => {
        recorded.push(event);
      },
    });

    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("orgId", "org-a");
      c.set("userId", "user-1");
      await next();
    });
    app.route("/", composition.runtime.routes);
    const response = await app.request("/definitions/cart/publish", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: 1 }),
    });
    expect(response.status).toBe(200);

    const expected = compileStateMachineDefinition(v1, {
      guards: COMMERCE_GUARD_TRANSLATIONS,
    }).documents.length;
    expect(recorded).toHaveLength(expected * 2);
    expect(recorded.filter((event) => event.action === "workflow.definition.drafted")).toHaveLength(
      expected,
    );
    expect(
      recorded.filter((event) => event.action === "workflow.definition.published"),
    ).toHaveLength(expected);
    for (const event of recorded) {
      expect(event).toMatchObject({
        orgId: "org-a",
        actorId: "user-1",
        actorKind: "human",
        source: { stateMachine: "cart", stateMachineVersion: 1 },
      });
    }
    expect(missingWarning()).toBe(false);

    // Positive control: a composition built without the sink warns at service construction.
    wiring.store = createMemoryWorkflowStore();
    wiring.lifecycle = memoryVersions(v1);
    createRuntimeComposition({
      db: {} as Database,
      tenantSettings,
      commerce: createCommerceStaticContribution(),
    });
    expect(missingWarning()).toBe(true);
  });
});
