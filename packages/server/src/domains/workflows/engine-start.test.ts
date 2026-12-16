import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { createWorkflowExportHandler } from "./export-handler";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowDocumentRow, WorkflowRunnerPorts } from "./ports";
import { ENGINE_ACTOR } from "./service";
import { createWorkflowTestService } from "./testing/author";

/**
 * The two cutover seams RFC-WORKFLOW-006 §7 step 5 names, as behaviour rather than as an intention:
 *
 * 1. **the engine actor** — a run can be started by the platform, recording that actor, without granting
 *    `runtime:define` to anything. The engine kind may start and may not publish/retire (the lifecycle table's
 *    `author`/`publish`/`retire` rules list `human` only; `lifecycle.test.ts` pins the table, this file pins the
 *    service applying it).
 * 2. **the pinned start** — a specific definition version is started, and a later publish cannot move it. The proof is
 *    the *effect*: v2 has an extra `send` step, and the pinned v1 run must not execute it.
 */

const T0 = new Date("2026-12-08T12:00:00.000Z");
const HUMAN = { kind: "human" as const, id: "admin-1" };
/** A `send` step needs a recipient; the engine seam passes the same input a caller would. */
const RECIPIENT = { to: "buyer@example.com" };

const v1Document = {
  name: "cart-paid",
  trigger: { event: "cart.paid" },
  steps: [
    { id: "notify", kind: "send", params: { trigger: "order.paid" } },
    { id: "done", kind: "end", params: {} },
  ],
};

const v2Document = {
  name: "cart-paid",
  trigger: { event: "cart.paid" },
  steps: [
    { id: "notify", kind: "send", params: { trigger: "order.paid" } },
    { id: "notify-owner", kind: "send", params: { trigger: "order.owner.notice" } },
    { id: "done", kind: "end", params: {} },
  ],
};

function setup() {
  const store = createMemoryWorkflowStore();
  const notify = vi.fn(async () => ({ deliveryId: `delivery-${Math.random()}` }));
  const ports: WorkflowRunnerPorts = { notify, audienceMemberships: vi.fn(async () => []) };
  const service = createWorkflowTestService({ store, ports, now: () => T0 });
  return { store, service, notify };
}

type Service = ReturnType<typeof setup>["service"];

async function authorAndPublish(service: Service, document: unknown): Promise<WorkflowDocumentRow> {
  const created = await service.createWorkflow("org-1", HUMAN, document);
  if (!created.ok) throw new Error(JSON.stringify(created.issues));
  const published = await service.publish("org-1", HUMAN, created.value.versions[0]!.id);
  if (!published.ok) throw new Error(published.error);
  return published.value;
}

describe("engine-actored internal start (RFC-WORKFLOW-006 §7 step 5)", () => {
  it("starts a published version as the engine actor and records it on run_started", async () => {
    const { service } = setup();
    const published = await authorAndPublish(service, v1Document);

    const result = await service.startEngineRun("org-1", {
      definitionId: published.id,
      input: RECIPIENT,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.run.definitionId).toBe(published.id);
    expect(result.value.run.version).toBe(1);
    expect(result.value.run.status).toBe("done");
    const started = result.value.events.find((event) => event.type === "run_started");
    expect(started?.payload).toMatchObject({ actor: { kind: "engine", id: "engine" } });
  });

  it("records no user permissions on an engine-started run — the platform is not a tenant user", async () => {
    const { service } = setup();
    const published = await authorAndPublish(service, v1Document);

    const result = await service.startEngineRun("org-1", {
      definitionId: published.id,
      input: RECIPIENT,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.run.actorPermissions).toEqual([]);
  });

  it("an engine-started run cannot export: the empty permission list makes the real export gate refuse (403)", async () => {
    // The recorded permissions are not decoration: `createWorkflowExportHandler` is the production gate, and with `[]` it
    // refuses before a file is created. What the platform may *do* is start a run; what it may not do is read tenant data.
    const store = createMemoryWorkflowStore();
    const rejection = vi.fn(async () => {
      throw new Error("the export gate must refuse before creating a file");
    });
    const service = createWorkflowTestService({
      store,
      ports: {
        notify: vi.fn(async () => ({ deliveryId: "d" })),
        audienceMemberships: vi.fn(async () => []),
      },
      now: () => T0,
      export: createWorkflowExportHandler({
        createExport: rejection,
        downloadLink: rejection,
      }),
    });
    const published = await authorAndPublish(service, {
      name: "cart-paid",
      trigger: { event: "cart.paid" },
      steps: [
        { id: "report", kind: "export", params: { dataset: "commerce.orders" } },
        { id: "done", kind: "end", params: {} },
      ],
    });

    const result = await service.startEngineRun("org-1", {
      definitionId: published.id,
      input: RECIPIENT,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.run.status).toBe("failed");
    expect(result.value.run.error).toContain("requires the workflow:export permission");
    // The gate refused before the reports seam was asked for anything.
    expect(rejection).not.toHaveBeenCalled();
  });

  it("the engine actor may start but may not author, publish or retire", async () => {
    const { service } = setup();
    const created = await service.createWorkflow("org-1", HUMAN, v1Document);
    if (!created.ok) throw new Error(JSON.stringify(created.issues));
    const draft = { ok: true as const, value: created.value.versions[0]! };

    // Each refusal is the *service's* gate, not the HTTP edge's: these calls never cross a route.
    const authored = await service.createWorkflow("org-1", ENGINE_ACTOR, v2Document);
    const unpublished = await service.publish("org-1", ENGINE_ACTOR, draft.value.id);
    const published = await service.publish("org-1", HUMAN, draft.value.id);
    if (!published.ok) throw new Error(published.error);
    const retired = await service.retire("org-1", ENGINE_ACTOR, published.value.id);

    for (const [name, outcome] of [
      ["author", authored],
      ["publish", unpublished],
      ["retire", retired],
    ] as const) {
      expect(outcome.ok, `${name} must be refused for the engine actor`).toBe(false);
      if (outcome.ok) continue;
      expect(outcome.status).toBe(403);
      expect(outcome.error).toContain("engine identity may not");
    }
    // And the version the engine could not retire is still startable.
    const started = await service.startEngineRun("org-1", {
      definitionId: published.value.id,
      input: RECIPIENT,
    });
    expect(started.ok).toBe(true);
  });

  it("the engine actor descriptor is frozen — it is an input to the authorization decision (Standards P2-5)", () => {
    expect(Object.isFrozen(ENGINE_ACTOR)).toBe(true);
    expect(ENGINE_ACTOR).toEqual({ kind: "engine", id: "engine" });
    expect(() => {
      (ENGINE_ACTOR as { kind: string }).kind = "human";
    }).toThrow();
    expect(ENGINE_ACTOR.kind).toBe("engine");
  });

  it("cannot be reached from the HTTP edge — no route or caller constructs the engine actor", () => {
    // The seam is in-process by construction: `http/caller.ts` derives `human`/`agent` from the credential and
    // `workflow-token` from a token, and `http/api.ts` calls `startRun`/`resumeRun`/`cancelRun`. If a route ever
    // reached for the engine start, `runtime:define` would stop being the gate for a public start.
    const read = (relative: string) =>
      readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
    expect(read("./http/caller.ts")).not.toContain('"engine"');
    expect(read("./http/api.ts")).not.toContain("startEngineRun");
    expect(read("./http/api.ts")).not.toContain("ENGINE_ACTOR");
  });
});

describe("version-pinned internal start (RFC-WORKFLOW-006 §7 step 5)", () => {
  it("keeps a pinned instance on its version after a later publish — proved by the document it executes", async () => {
    const { service, notify } = setup();
    const v1 = await authorAndPublish(service, v1Document);
    // A later publish is a new working draft of the SAME workflow (S1), not a new workflow with the same label.
    const saved = await service.saveDraft("org-1", HUMAN, v1.workflowId, v2Document);
    if (!saved.ok) throw new Error(JSON.stringify(saved.issues));
    const v2draft = saved.value.versions.find((version) => version.status === "draft");
    if (!v2draft) throw new Error("expected a new working draft");
    const v2published = await service.publish("org-1", HUMAN, v2draft.id);
    if (!v2published.ok) throw new Error(v2published.error);
    const v2 = v2published.value;
    expect(v2.version).toBe(2);

    // A name start resolves the newest published version...
    const byName = await service.startRun(
      "org-1",
      HUMAN,
      { name: "cart-paid", input: RECIPIENT },
      [],
    );
    expect(byName.ok).toBe(true);
    if (!byName.ok) return;
    expect(byName.value.run.version).toBe(2);

    // ...while the engine seam starts the version it was handed, after v2 was published.
    notify.mockClear();
    const pinned = await service.startEngineRun("org-1", { definitionId: v1.id, input: RECIPIENT });
    expect(pinned.ok).toBe(true);
    if (!pinned.ok) return;
    expect(pinned.value.run.version).toBe(1);
    expect(pinned.value.run.definitionId).toBe(v1.id);
    // The decisive assertion: v1's document ran, so v2's extra `send` step produced no delivery.
    expect(notify).toHaveBeenCalledTimes(1);
    expect(
      pinned.value.events.some(
        (event) => event.type === "step_completed" && event.stepId === "notify-owner",
      ),
    ).toBe(false);
  });

  it("refuses a pinned start on a retired version, with the retired code — the pin is not a bypass", async () => {
    const { service } = setup();
    const v1 = await authorAndPublish(service, v1Document);
    const retired = await service.retire("org-1", HUMAN, v1.id);
    expect(retired.ok).toBe(true);

    const result = await service.startEngineRun("org-1", { definitionId: v1.id, input: RECIPIENT });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(409);
    expect(result.code).toBe("WORKFLOW_RETIRED");
    expect(result.error).toContain("retired at version 1");
  });

  it("refuses a pinned start on a draft, and on a version that does not exist", async () => {
    const { service } = setup();
    const created = await service.createWorkflow("org-1", HUMAN, v1Document);
    if (!created.ok) throw new Error(JSON.stringify(created.issues));
    const draft = { ok: true as const, value: created.value.versions[0]! };

    const onDraft = await service.startEngineRun("org-1", { definitionId: draft.value.id });
    expect(onDraft.ok).toBe(false);
    if (onDraft.ok) return;
    expect(onDraft.status).toBe(409);
    expect(onDraft.error).toContain("only a published version may be started");

    const missing = await service.startEngineRun("org-1", {
      definitionId: "22222222-2222-4222-8222-222222222222",
    });
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(missing.status).toBe(404);
  });

  it("answers 404 — not a 500 from a uuid cast — for a malformed definition id (Standards P2-6)", async () => {
    const { service } = setup();

    // The SQL adapter compares a `uuid` column, so a non-uuid id reached Postgres and surfaced as a 500. "That is not a
    // definition version" is the same 404 an unknown id gets, and both stores now agree because the check is in the service.
    for (const definitionId of ["not-a-uuid", "", "11111111-1111-1111-1111-111111111111"]) {
      const result = await service.startEngineRun("org-1", { definitionId });
      expect(result.ok, definitionId).toBe(false);
      if (result.ok) continue;
      expect(result.status).toBe(404);
    }
  });

  it("validates the driver before a run exists, exactly like a name start", async () => {
    const { service } = setup();
    const parked = {
      name: "parked",
      trigger: { event: "cart.paid" },
      steps: [
        { id: "pause", kind: "wait", params: { hours: 1 } },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const published = await authorAndPublish(service, parked);

    const result = await service.startEngineRun("org-1", {
      definitionId: published.id,
      driver: "inline",
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(422);
    expect(result.issues?.[0]?.code).toBe("inline_driver_cannot_block");
  });
});
