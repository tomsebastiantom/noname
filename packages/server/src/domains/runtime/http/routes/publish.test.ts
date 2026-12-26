import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { StateMachineDefinition } from "@noname/contracts";
import { runtimeRouteTable } from "@noname/contracts";
import { cartStateMachine } from "@noname/verticals/commerce/aggregate-types";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { compileStateMachineDefinition, type GuardTranslation } from "../../../workflows/compile";
import { COMMERCE_GUARD_TRANSLATIONS } from "../../../workflows/compile-test-helpers";
import type { WorkflowDocumentAuditEvent } from "../../../workflows/definition-audit";
import { createMemoryWorkflowStore } from "../../../workflows/memory-store";
import type { WorkflowRunStore } from "../../../workflows/ports";
import { createWorkflowService } from "../../../workflows/service";
import { createCutoverTestStack } from "../../cutover-test-stack";
import type { StateMachineVersionLifecycle, StateMachineVersionRecord } from "../../ports";
import { createRuntimePublishRoutes } from "./publish";

/**
 * **Publishing a state machine version compiles it** (RFC-WORKFLOW-008 §4).
 *
 * The cases here are the properties the RFC names as required, driven through the real route and the real compilers:
 * the requested version's documents (and only those) are published; a re-publish reports `reused` and writes nothing;
 * a refusal is a 409 that leaves both tables untouched; the caller is the recorded author; another tenant is never
 * touched; and a start that refused before the publish succeeds after it — through the production start pin.
 *
 * The doubles are the repo's own: the memory workflow store, the real `createWorkflowService` (RFC-005's lifecycle), and
 * `createCutoverTestStack` for the engine side. Only `state_machine_versions` is in memory here, because the publish
 * route's only runtime-database read is that table's lifecycle.
 */

vi.mock("../../../../kernel/auth/http/deny-unless", () => ({ denyUnless: async () => null }));

interface VersionSeed {
  orgId: string;
  definition: StateMachineDefinition;
  version: number;
}

type MemoryVersions = StateMachineVersionLifecycle & { rows: StateMachineVersionRecord[] };

/** A `state_machine_versions` double: definitions are fixed, publish moves the lifecycle columns. */
function memoryVersions(seeds: readonly VersionSeed[]): MemoryVersions {
  const rows: StateMachineVersionRecord[] = seeds.map((seed) => ({
    orgId: seed.orgId,
    name: seed.definition.name,
    version: seed.version,
    definition: seed.definition,
    status: "draft",
    createdBy: null,
    publishedAt: null,
  }));
  return {
    rows,
    async findVersion(orgId, name, version) {
      const matching = rows.filter((row) => row.orgId === orgId && row.name === name);
      if (matching.length === 0) return null;
      // Head when omitted, exactly like the SQL adapter's `state_machines.version` pointer.
      const target = version ?? Math.max(...matching.map((candidate) => candidate.version));
      const row = matching.find((candidate) => candidate.version === target);
      return row ? { ...row } : null;
    },
    async markVersionPublished(orgId, name, version, actorId, at) {
      const row = rows.find(
        (candidate) =>
          candidate.orgId === orgId && candidate.name === name && candidate.version === version,
      );
      if (!row) throw new Error(`version ${name} v${version} does not exist`);
      row.status = "published";
      row.createdBy = actorId;
      row.publishedAt = at;
      return { ...row };
    },
  };
}

/** The cart with one extra event: a second version whose document set is a superset of v1's. */
function cartVersion2(): StateMachineDefinition {
  const paid = cartStateMachine.states.paid;
  return {
    ...cartStateMachine,
    version: 2,
    states: {
      ...cartStateMachine.states,
      paid: {
        ...paid,
        on: { ...(paid?.on ?? {}), V2_HOLD: { target: "fulfilled" } },
      },
    },
  };
}

function documentNames(definition: StateMachineDefinition): string[] {
  return compileStateMachineDefinition(definition, {
    guards: COMMERCE_GUARD_TRANSLATIONS as readonly GuardTranslation[],
  }).documents.map((entry) => entry.document.name);
}

interface HarnessOptions {
  versions: MemoryVersions;
  documents: WorkflowRunStore;
  documentAudit?: (event: WorkflowDocumentAuditEvent) => void | Promise<void>;
}

function harness(options: HarnessOptions): Hono {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("orgId", c.req.header("x-test-org") ?? "org-a");
    c.set("userId", c.req.header("x-test-user") ?? "user-1");
    await next();
  });
  app.route(
    "/",
    createRuntimePublishRoutes({
      versions: options.versions,
      documents: options.documents,
      service: createWorkflowService({
        store: options.documents,
        ports: {},
        ...(options.documentAudit ? { documentAudit: options.documentAudit } : {}),
      }),
      guards: COMMERCE_GUARD_TRANSLATIONS,
    }),
  );
  return app;
}

async function publish(
  app: Hono,
  name: string,
  body: Record<string, unknown> = {},
  identity: { org?: string; user?: string } = {},
): Promise<Response> {
  return app.request(`/definitions/${name}/publish`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(identity.org ? { "x-test-org": identity.org } : {}),
      ...(identity.user !== undefined ? { "x-test-user": identity.user } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function failedStart(work: Promise<unknown>): Promise<Error> {
  try {
    await work;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  throw new Error("expected the start to be refused, but it succeeded");
}

describe("POST /definitions/:name/publish", () => {
  it("compiles and publishes exactly the requested version's documents", async () => {
    const v1 = { ...cartStateMachine, version: 1 };
    const v2 = cartVersion2();
    const versions = memoryVersions([
      { orgId: "org-a", definition: v1, version: 1 },
      { orgId: "org-a", definition: v2, version: 2 },
    ]);
    const documents = createMemoryWorkflowStore();
    const app = harness({ versions, documents });

    const response = await publish(app, "cart", { version: 1 });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: unknown };
    // The route parses its own payload against the contract's descriptor; assert the wire carries exactly that shape.
    expect(runtimeRouteTable.publish.response.safeParse(body.data).success).toBe(true);

    const v1Documents = documentNames(v1);
    expect(v1Documents.length).toBe(13);
    expect(body.data).toEqual({
      stateMachine: "cart",
      version: 1,
      published: v1Documents.length,
      reused: 0,
      refused: [],
    });

    const rows = await documents.listDocuments("org-a");
    expect(rows).toHaveLength(v1Documents.length);
    expect(rows.every((row) => row.status === "published")).toBe(true);
    expect(rows.every((row) => row.version === 1)).toBe(true);
    // v2's extra event was not authored as a side effect of publishing v1.
    const v2Only = documentNames(v2).filter((name) => !v1Documents.includes(name));
    expect(v2Only.length).toBeGreaterThan(0);
    expect(rows.some((row) => v2Only.includes(row.name))).toBe(false);

    // The caller is the author of every document and the recorded publisher of the version.
    expect(rows.every((row) => row.createdBy === "user-1")).toBe(true);
    const stored = versions.rows.find((row) => row.version === 1);
    expect(stored).toMatchObject({ status: "published", createdBy: "user-1" });
    expect(stored?.publishedAt).toBeInstanceOf(Date);
    // The version that was not published stays a draft.
    expect(versions.rows.find((row) => row.version === 2)?.status).toBe("draft");
  });

  it("audits every generated authoring and publish act through the runtime publish service", async () => {
    const v1 = { ...cartStateMachine, version: 1 };
    const versions = memoryVersions([{ orgId: "org-a", definition: v1, version: 1 }]);
    const documents = createMemoryWorkflowStore();
    const recorded: WorkflowDocumentAuditEvent[] = [];
    const app = harness({
      versions,
      documents,
      documentAudit: (event) => {
        recorded.push(event);
      },
    });

    const response = await publish(app, "cart", { version: 1 });
    expect(response.status).toBe(200);

    const expected = documentNames(v1).length;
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
  });

  it("defaults to the head version", async () => {
    const v1 = { ...cartStateMachine, version: 1 };
    const v2 = cartVersion2();
    const versions = memoryVersions([
      { orgId: "org-a", definition: v1, version: 1 },
      { orgId: "org-a", definition: v2, version: 2 },
    ]);
    const documents = createMemoryWorkflowStore();
    const app = harness({ versions, documents });

    const response = await publish(app, "cart");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { version: number; published: number } };
    expect(body.data.version).toBe(2);
    expect(body.data.published).toBe(documentNames(v2).length);
    expect(versions.rows.find((row) => row.version === 1)?.status).toBe("draft");
    expect(versions.rows.find((row) => row.version === 2)?.status).toBe("published");
  });

  it("re-publishing reports reused and writes nothing", async () => {
    const versions = memoryVersions([
      { orgId: "org-a", definition: { ...cartStateMachine, version: 1 }, version: 1 },
    ]);
    const documents = createMemoryWorkflowStore();
    const app = harness({ versions, documents });

    const first = await publish(app, "cart");
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { data: { published: number } };
    expect(firstBody.data.published).toBe(13);

    const rowsBefore = JSON.stringify(await documents.listDocuments("org-a"));
    const versionBefore = JSON.stringify(versions.rows);

    const second = await publish(app, "cart");
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { data: unknown };
    expect(secondBody.data).toEqual({
      stateMachine: "cart",
      version: 1,
      published: 0,
      reused: 13,
      refused: [],
    });

    // Nothing was written: not a document, and not even a new publish time on the version row.
    expect(JSON.stringify(await documents.listDocuments("org-a"))).toBe(rowsBefore);
    expect(JSON.stringify(versions.rows)).toBe(versionBefore);
  });

  it("refuses a definition it cannot compile with a 409 and writes nothing", async () => {
    const uncompilable: StateMachineDefinition = {
      name: "gadget",
      initial: "idle",
      states: {
        // The guard has no declared equivalence, so the translator refuses the definition.
        idle: {
          on: { WIND: { target: "done", guard: { type: "not-declared" } } },
        },
        done: { final: true },
      },
    };
    const versions = memoryVersions([{ orgId: "org-a", definition: uncompilable, version: 1 }]);
    const documents = createMemoryWorkflowStore();
    const app = harness({ versions, documents });

    const response = await publish(app, "gadget", { version: 1 });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string; code: string };
    expect(body.code).toBe("PUBLISH_REFUSED");
    // The refusal names the refused construct, not just a count (RFC-WORKFLOW-008 §4 D3).
    expect(body.error).toContain("unsupported_guard");
    expect(body.error).toContain("not-declared");

    expect(await documents.listDocuments("org-a")).toEqual([]);
    expect(versions.rows[0]?.status).toBe("draft");
    expect(versions.rows[0]?.createdBy).toBeNull();
    expect(versions.rows[0]?.publishedAt).toBeNull();
  });

  it("answers 404 for a version that does not exist and writes nothing", async () => {
    const versions = memoryVersions([
      { orgId: "org-a", definition: { ...cartStateMachine, version: 1 }, version: 1 },
    ]);
    const documents = createMemoryWorkflowStore();
    const app = harness({ versions, documents });

    const response = await publish(app, "cart", { version: 7 });
    expect(response.status).toBe(404);
    expect(await documents.listDocuments("org-a")).toEqual([]);
    expect(versions.rows[0]?.status).toBe("draft");
  });

  it("requires an authenticated actor", async () => {
    const versions = memoryVersions([
      { orgId: "org-a", definition: { ...cartStateMachine, version: 1 }, version: 1 },
    ]);
    const documents = createMemoryWorkflowStore();
    const app = harness({ versions, documents });

    const response = await publish(app, "cart", {}, { user: "" });
    expect(response.status).toBe(401);
    expect(await documents.listDocuments("org-a")).toEqual([]);
    expect(versions.rows[0]?.status).toBe("draft");
  });

  it("publishes for the calling tenant only", async () => {
    const definition = { ...cartStateMachine, version: 1 };
    const versions = memoryVersions([
      { orgId: "org-a", definition, version: 1 },
      { orgId: "org-b", definition, version: 1 },
    ]);
    const documents = createMemoryWorkflowStore();
    const app = harness({ versions, documents });

    const response = await publish(app, "cart", { version: 1 }, { org: "org-a", user: "user-a" });
    expect(response.status).toBe(200);

    expect(await documents.listDocuments("org-a")).toHaveLength(13);
    expect(await documents.listDocuments("org-b")).toEqual([]);
    const orgA = versions.rows.find((row) => row.orgId === "org-a");
    const orgB = versions.rows.find((row) => row.orgId === "org-b");
    expect(orgA).toMatchObject({ status: "published", createdBy: "user-a" });
    expect(orgB).toMatchObject({ status: "draft", createdBy: null, publishedAt: null });
  });

  it("makes a start possible where the start pin refused before the publish", async () => {
    const definition = { ...cartStateMachine, version: 1 };
    const stack = await createCutoverTestStack({
      orgId: "org-a",
      definitions: [definition],
      // The half-published estate a fresh `define` leaves: the version exists, its documents are drafts.
      publish: false,
    });
    const versions = memoryVersions([{ orgId: "org-a", definition, version: 1 }]);
    const app = harness({ versions, documents: stack.workflowStore });

    // Before: the start pin answers `null` — there is no published document set for any version.
    const refusal = await failedStart(stack.engine.start("org-a", "cart", {}));
    expect(refusal.message).toContain("no published compiled document set");
    expect(refusal.message).toContain("POST /api/runtime/definitions/:name/publish");

    const response = await publish(app, "cart", { version: 1 });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { published: number; reused: number };
    };
    // The harness had authored the version's documents as drafts, so publish published the stored rows instead of
    // authoring duplicates (the plan's `publish` arm).
    expect(body.data).toMatchObject({ published: 13, reused: 0 });

    const started = await stack.engine.start("org-a", "cart", {});
    expect(started.stateMachine).toBe("cart");
    expect(started.typeVersion).toBe(1);
    expect(started.currentState).toBe(cartStateMachine.initial);
  });

  it("serves the action at the production mount path", async () => {
    // `composition/runtime.ts` attaches the publish surface to the runtime domain's own app, and `bootstrap.ts` mounts
    // that app at `/api/runtime` — so the shape below is the production one, not a test-only shortcut.
    const versions = memoryVersions([
      { orgId: "org-a", definition: { ...cartStateMachine, version: 1 }, version: 1 },
    ]);
    const documents = createMemoryWorkflowStore();
    const runtimeApp = new Hono();
    runtimeApp.get("/definitions", (c) => c.json({ data: [] }));
    runtimeApp.route(
      "/",
      createRuntimePublishRoutes({
        versions,
        documents,
        service: createWorkflowService({ store: documents, ports: {} }),
        guards: COMMERCE_GUARD_TRANSLATIONS,
      }),
    );

    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("orgId", "org-a");
      c.set("userId", "user-1");
      await next();
    });
    app.route("/api/runtime", runtimeApp);

    const response = await app.request("/api/runtime/definitions/cart/publish", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: 1 }),
    });
    expect(response.status).toBe(200);
    expect(await documents.listDocuments("org-a")).toHaveLength(13);
    // The rest of the runtime surface still answers beside it.
    expect((await app.request("/api/runtime/definitions")).status).toBe(200);
  });
});

/**
 * RFC-WORKFLOW-008 ?5.7, the sixth required test: **no compile command survives**.
 *
 * Deleting the CLI is a decision, so it gets a test like any other decision. A future change could reintroduce one
 * without noticing (a script is the obvious way to "just fix" an estate), and this is what would fail.
 */
describe("no compile command survives", () => {
  const repoRoot = (() => {
    let directory = dirname(fileURLToPath(import.meta.url));
    while (!existsSync(join(directory, "pnpm-workspace.yaml"))) {
      const parent = dirname(directory);
      if (parent === directory) throw new Error("repository root not found");
      directory = parent;
    }
    return directory;
  })();

  it("has no packages/server/scripts folder, and no npm script that compiles state machines", () => {
    expect(existsSync(join(repoRoot, "packages", "server", "scripts"))).toBe(false);
    const serverScripts =
      (
        JSON.parse(readFileSync(join(repoRoot, "packages", "server", "package.json"), "utf8")) as {
          scripts?: Record<string, string>;
        }
      ).scripts ?? {};
    const rootScripts =
      (
        JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
          scripts?: Record<string, string>;
        }
      ).scripts ?? {};
    const suspicious = Object.entries({ ...serverScripts, ...rootScripts }).filter(
      ([name, command]) =>
        /aggregate|translation|compil|state.?machine/i.test(`${name} ${command}`),
    );
    expect(suspicious).toEqual([]);
  });
});
