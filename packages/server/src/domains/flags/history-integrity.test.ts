import { describe, expect, it } from "vitest";
import { createCursorCodec } from "../../kernel/http/pagination";
import { createInMemoryFlagStorage } from "./adapters/mock";
import { resetEvaluationThrottle } from "./evaluation";
import { createFlagService } from "./service";

const ALICE = { type: "human" as const, id: "alice" };
const BOB = { type: "human" as const, id: "bob" };
const codec = createCursorCodec({ keys: [{ version: "test", secret: "66".repeat(32) }] });

describe("flag edit history, preview and lifecycle invariants", () => {
  it("appends one revision per real change, never on a no-op, and preserves unarchive safety", async () => {
    resetEvaluationThrottle();
    const storage = createInMemoryFlagStorage();
    const service = createFlagService(storage, { cursorCodec: codec });
    const created = await service.create(
      "org-1",
      { key: "checkout", type: "boolean", defaultValue: false },
      ALICE,
    );
    await service.update("org-1", created.id, { description: "New checkout" }, BOB);
    await service.update("org-1", created.id, { description: "New checkout" }, BOB);
    await service.update("org-1", created.id, { status: "inactive" }, BOB);
    await service.archive("org-1", created.id, BOB);
    const unarchived = await service.unarchive("org-1", created.id, ALICE);
    await service.changeOwner("org-1", created.id, { type: "team", id: "team-1" }, ALICE);

    expect(unarchived.status).toBe("inactive");
    const history = await service.listRevisionsPage(
      "org-1",
      created.id,
      {},
      { limit: 50, position: null },
    );
    expect(history.items.map((row) => row.action)).toEqual([
      "owner_changed",
      "unarchived",
      "archived",
      "updated",
      "updated",
      "created",
    ]);
    expect(history.items[1]?.changes).toContainEqual({
      field: "status",
      before: "archived",
      after: "inactive",
    });
    expect(history.items[0]?.changes).toContainEqual({
      field: "owner",
      before: { type: "user", id: "alice" },
      after: { type: "team", id: "team-1" },
    });
    const lifecycle = await service.getLifecycle("org-1", created.id);
    expect(lifecycle?.owner).toEqual({ type: "team", id: "team-1" });
    expect((await service.get("org-1", created.id))?.status).toBe("inactive");
  });

  it("filters edit history by actor, action and changed field with stable pagination", async () => {
    resetEvaluationThrottle();
    const storage = createInMemoryFlagStorage();
    const service = createFlagService(storage, { cursorCodec: codec });
    const created = await service.create(
      "org-1",
      { key: "filtered", type: "boolean", defaultValue: false },
      ALICE,
    );
    await service.update("org-1", created.id, { description: "Alice edit" }, BOB);
    await service.update("org-1", created.id, { defaultValue: true }, ALICE);

    const byActor = await service.listRevisionsPage(
      "org-1",
      created.id,
      { actor: BOB.id },
      { limit: 50, position: null },
    );
    expect(byActor.items.map((row) => row.action)).toEqual(["updated"]);

    const byField = await service.listRevisionsPage(
      "org-1",
      created.id,
      { changedField: "defaultValue" },
      { limit: 50, position: null },
    );
    expect(byField.items).toHaveLength(2);
    expect(byField.items.every((row) => row.changes.some((c) => c.field === "defaultValue"))).toBe(
      true,
    );

    const first = await service.listRevisionsPage(
      "org-1",
      created.id,
      {},
      { limit: 1, position: null },
    );
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await service.listRevisionsPage(
      "org-1",
      created.id,
      {},
      { limit: 1, position: [first.items[0]!.revision, first.items[0]!.id] },
    );
    expect(second.items[0]?.revision).toBe(first.items[0]!.revision - 1);
  });

  it("previews saved configuration without writing evaluation, usage or history rows", async () => {
    resetEvaluationThrottle();
    const storage = createInMemoryFlagStorage();
    const service = createFlagService(storage, { cursorCodec: codec });
    const created = await service.create(
      "org-1",
      { key: "preview_only", type: "boolean", defaultValue: true },
      ALICE,
    );
    const beforeHistory = await service.listRevisionsPage(
      "org-1",
      created.id,
      {},
      { limit: 50, position: null },
    );
    const beforeUsage = await service.getLifecycle("org-1", created.id);

    const first = await service.preview("org-1", created.id, {
      subject: { kind: "account", key: "user-1" },
    });
    const second = await service.preview("org-1", created.id, {
      subject: { kind: "session", key: "session-1" },
    });

    expect(first.result.value).toBe(true);
    expect(second.evaluatedRevision).toBe(1);
    expect(first.wouldServe).toBe(true);
    const afterHistory = await service.listRevisionsPage(
      "org-1",
      created.id,
      {},
      { limit: 50, position: null },
    );
    const afterUsage = await service.getLifecycle("org-1", created.id);
    expect(afterHistory.items).toHaveLength(beforeHistory.items.length);
    expect(afterUsage?.usage.count).toBe(beforeUsage?.usage.count);
    expect(afterUsage?.usage.lastUsedAt).toBeNull();

    // A real evaluation writes usage, but no edit revision.
    await service.evaluate("org-1", { subject: { kind: "account", key: "user-1" } }, [
      "preview_only",
    ]);
    const afterRealEvaluation = await service.getLifecycle("org-1", created.id);
    expect(afterRealEvaluation?.usage.count).toBe(1);
    const afterRealHistory = await service.listRevisionsPage(
      "org-1",
      created.id,
      {},
      { limit: 50, position: null },
    );
    expect(afterRealHistory.items).toHaveLength(beforeHistory.items.length);
  });

  it("derives stale with owner missing and unused reasons, excludes archived flags", async () => {
    resetEvaluationThrottle();
    const storage = createInMemoryFlagStorage();
    const service = createFlagService(storage);
    const created = await service.create(
      "org-1",
      { key: "stale_check", type: "boolean", defaultValue: false },
      { type: "service", id: "system" },
    );
    await service.update("org-1", created.id, { status: "inactive" }, ALICE);
    await service.archive("org-1", created.id, ALICE);
    const archived = await service.getLifecycle("org-1", created.id);
    expect(archived?.archived).toBe(true);
    expect(archived?.stale).toEqual({ isStale: false, reasons: [] });
    await service.unarchive("org-1", created.id, ALICE);
    const active = await service.getLifecycle("org-1", created.id);
    expect(active?.stale.reasons).toContain("owner_missing");
  });

  it("treats reordered targeting keys as unchanged and records no spurious diff", async () => {
    resetEvaluationThrottle();
    const storage = createInMemoryFlagStorage();
    const service = createFlagService(storage, { cursorCodec: codec });
    const created = await service.create(
      "org-1",
      {
        key: "key_order",
        type: "boolean",
        defaultValue: false,
        targeting: [{ priority: 0, condition: { type: "always" }, value: false }],
      },
      ALICE,
    );
    const reordered = [{ condition: { type: "always" as const }, value: false, priority: 0 }];

    const same = await service.update("org-1", created.id, { targeting: reordered }, BOB);
    expect(same.revision).toBe(1);
    const afterNoop = await service.listRevisionsPage(
      "org-1",
      created.id,
      {},
      { limit: 50, position: null },
    );
    expect(afterNoop.items).toHaveLength(1);

    await service.update(
      "org-1",
      created.id,
      { description: "Changed only description", targeting: reordered },
      BOB,
    );
    const history = await service.listRevisionsPage(
      "org-1",
      created.id,
      {},
      { limit: 50, position: null },
    );
    expect(history.items[0]?.revision).toBe(2);
    expect(history.items[0]?.changes.map((change) => change.field)).toEqual(["description"]);
  });
});
