import { describe, expect, it, vi } from "vitest";
import { validateWorkflowDocument } from "../../../../server/src/domains/workflows/document";
import { createMemoryWorkflowStore } from "../../../../server/src/domains/workflows/memory-store";
import { createWorkflowService } from "../../../../server/src/domains/workflows/service";
import {
  type SeededWorkflowDefinition,
  seedWelcomeSeries,
  WELCOME_SERIES_DOCUMENT,
  WELCOME_SERIES_NAME,
} from "./workflow-flow";

/**
 * The seeded flow is the *demonstrable* part of A1 (RFC-COMMS-005 §2). It is validated with the server's own publish gate,
 * not a copy of it, so a grammar change cannot leave a definition the seeder would store and the runner refuse.
 */
describe("the seeded welcome-series flow", () => {
  it("is publishable by the real grammar (durable driver)", () => {
    const result = validateWorkflowDocument(WELCOME_SERIES_DOCUMENT);

    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it("is the RFC's shape: send → wait → switch on an audience, with both branches ending the run", () => {
    const kinds = WELCOME_SERIES_DOCUMENT.steps.map((step) => step.kind);
    expect(kinds.slice(0, 2)).toEqual(["send", "wait"]);
    expect(kinds).toContain("switch");
    expect(kinds).toContain("resolve");

    const resolve = WELCOME_SERIES_DOCUMENT.steps.find((step) => step.kind === "resolve");
    expect(resolve?.params).toMatchObject({ from: "audience", key: "repeat-buyers" });

    const branches = WELCOME_SERIES_DOCUMENT.steps.filter(
      (step) => step.kind === "send" && step.id !== "hello",
    );
    expect(branches).toHaveLength(2);
    // A linear send continues to the following step, so each branch must say where it goes — otherwise the
    // `returning` branch would send the newcomer message too.
    for (const branch of branches) expect(branch.next).toBe("done");

    const route = WELCOME_SERIES_DOCUMENT.steps.find((step) => step.kind === "switch");
    if (route?.kind !== "switch") throw new Error("no switch");
    expect(route.params).toHaveLength(2);
    // The fallback is the last case and carries no `when` (the grammar refuses any other arrangement).
    expect(route.params[1]).not.toHaveProperty("when");
  });
});

function fakeApi(definitions: SeededWorkflowDefinition[] = []) {
  const created = vi.fn(async (_document: unknown) => ({ id: "def-new", version: 3 }));
  const published = vi.fn(async () => undefined);
  const api = {
    listDefinitions: vi.fn(async () => definitions),
    createDefinition: created,
    publishDefinition: published,
    log: vi.fn(),
  };
  return { api, created, published };
}

describe("seeding the flow is idempotent", () => {
  it("creates and publishes when the tenant has no such definition", async () => {
    const { api, created, published } = fakeApi();

    const outcome = await seedWelcomeSeries(api);

    expect(outcome).toEqual({ action: "created", definitionId: "def-new", version: 3 });
    expect(created).toHaveBeenCalledWith(WELCOME_SERIES_DOCUMENT);
    expect(published).toHaveBeenCalledWith("def-new");
  });

  it("leaves an identical published version alone (a re-seed must not mint a version)", async () => {
    const { api, created, published } = fakeApi([
      {
        id: "def-1",
        name: WELCOME_SERIES_NAME,
        version: 1,
        status: "published",
        document: WELCOME_SERIES_DOCUMENT,
      },
    ]);

    const outcome = await seedWelcomeSeries(api);

    expect(outcome).toMatchObject({ action: "unchanged", version: 1 });
    expect(created).not.toHaveBeenCalled();
    expect(published).not.toHaveBeenCalled();
  });

  it("publishes an identical draft instead of creating a duplicate", async () => {
    const { api, created, published } = fakeApi([
      {
        id: "def-draft",
        name: WELCOME_SERIES_NAME,
        version: 2,
        status: "draft",
        document: WELCOME_SERIES_DOCUMENT,
      },
    ]);

    const outcome = await seedWelcomeSeries(api);

    expect(outcome).toMatchObject({ action: "published", definitionId: "def-draft" });
    expect(published).toHaveBeenCalledWith("def-draft");
    expect(created).not.toHaveBeenCalled();
  });

  it("treats a stored document with a different key order as the same flow", async () => {
    // `jsonb` does not preserve the author's key order — Postgres returns keys by length, then bytes — so a string
    // comparison "authored literal vs stored row" is never equal and every seed minted a new version. This is the shape
    // the database actually hands back: same document, different key order.
    const reordered = <T>(value: T): T => {
      if (Array.isArray(value)) return value.map(reordered) as T;
      if (typeof value !== "object" || value === null) return value;
      const record = value as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(record)
          .reverse()
          .map((key) => [key, reordered(record[key])]),
      ) as T;
    };
    const { api, created, published } = fakeApi([
      {
        id: "def-1",
        name: WELCOME_SERIES_NAME,
        version: 1,
        status: "published",
        document: reordered(WELCOME_SERIES_DOCUMENT),
      },
    ]);

    const outcome = await seedWelcomeSeries(api);

    expect(outcome).toMatchObject({ action: "unchanged", version: 1 });
    expect(created).not.toHaveBeenCalled();
    expect(published).not.toHaveBeenCalled();
  });

  it("creates a new version when the published one has different content", async () => {
    const { api, created } = fakeApi([
      {
        id: "def-old",
        name: WELCOME_SERIES_NAME,
        version: 1,
        status: "published",
        document: { ...WELCOME_SERIES_DOCUMENT, description: "an older flow" },
      },
    ]);

    const outcome = await seedWelcomeSeries(api);

    expect(outcome.action).toBe("created");
    expect(created).toHaveBeenCalledTimes(1);
  });
});

/**
 * "Seeded and runnable" is one claim, so it is tested as one: the *seeded literal* is published and run through the real
 * service. This is not a live walk (a lane never starts a server); it is the execution proof the walk then confirms.
 */
describe("the seeded flow runs: send → wait → switch on a live audience", () => {
  const T0 = new Date("2026-12-05T12:00:00.000Z");

  async function runWith(memberships: string[]) {
    const store = createMemoryWorkflowStore();
    const notify = vi.fn(async () => ({ deliveryId: "delivery-1" }));
    let now = T0;
    const service = createWorkflowService({
      store,
      ports: { notify, audienceMemberships: vi.fn(async () => memberships) },
      now: () => now,
    });
    const draft = await service.createDraft(
      "org-1",
      { kind: "human", id: "admin" },
      WELCOME_SERIES_DOCUMENT,
    );
    if (!draft.ok) throw new Error(JSON.stringify(draft.issues));
    await service.publish("org-1", { kind: "human", id: "admin" }, draft.value.id);

    const started = await service.startRun(
      "org-1",
      { kind: "human", id: "admin" },
      {
        name: WELCOME_SERIES_NAME,
        input: { to: "buyer@example.com", userId: "user-1" },
      },
      // The demo admin's real grant: the kernel definition permission plus the commerce vertical key the manifest projects.
      ["machines:define", "commerce:orders_view"],
    );
    if (!started.ok) throw new Error(started.error);
    // The first send ran and the wait parks the run. A wait completes by elapsing, so the parked row already names the
    // step after it (RFC-002 §10, deviation 2) and `next_step_at` is the deadline.
    expect(started.value.run.status).toBe("waiting");
    expect(started.value.run.currentStep).toBe("member");
    expect(started.value.run.nextStepAt?.getTime()).toBe(T0.getTime() + 2 * 86_400_000);
    expect(notify).toHaveBeenCalledTimes(1);

    now = new Date(T0.getTime() + 3 * 86_400_000);
    const resumed = await service.resumeRun("org-1", started.value.run.id);
    if (!resumed.ok) throw new Error(resumed.error);
    return { run: resumed.value.run, events: resumed.value.events, notify };
  }

  it("takes the audience branch when the person is a member, and records the fact it decided on", async () => {
    const { run, events, notify } = await runWith(["repeat-buyers"]);

    expect(run.status).toBe("done");
    expect(run.facts.repeatBuyer).toEqual({ audienceKey: "repeat-buyers", member: true });
    const route = events.find(
      (event) => event.stepId === "route" && event.type === "step_completed",
    );
    expect(route?.payload.branch).toEqual({ "repeatBuyer.member": true });
    // hello + the `returning` branch only: the two branch sends are exclusive.
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("takes the default branch when the person is not a member", async () => {
    const { run, events, notify } = await runWith([]);

    expect(run.status).toBe("done");
    expect(run.facts.repeatBuyer).toEqual({ audienceKey: "repeat-buyers", member: false });
    const route = events.find(
      (event) => event.stepId === "route" && event.type === "step_completed",
    );
    expect(route?.payload.branch).toBe("default");
    expect(notify).toHaveBeenCalledTimes(2);
  });
});
