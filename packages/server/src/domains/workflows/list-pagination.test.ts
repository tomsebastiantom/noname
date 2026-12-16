import { describe, expect, it } from "vitest";
import {
  createCursorCodec,
  InvalidCursorError,
} from "../../kernel/http/pagination";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowRunnerPorts, WorkflowRunStore } from "./ports";
import {
  assertWorkflowListCursorPosition,
  createWorkflowService,
  WORKFLOW_LIST_CURSOR_KIND,
  workflowListFingerprint,
} from "./service";
import type { WorkflowView } from "./ports";

const ACTOR = { kind: "human" as const, id: "admin-1" };
const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "55".repeat(32) }],
});

function ports(): WorkflowRunnerPorts {
  return {
    notify: async () => ({ deliveryId: "delivery-1" }),
    audienceMemberships: async () => [],
  };
}

function document(name: string) {
  return {
    name,
    trigger: { event: "order.paid" },
    steps: [{ id: "finish", kind: "end", params: {} }],
  };
}

function setup(clock: () => Date, overrides: Partial<WorkflowRunStore> = {}) {
  const base = createMemoryWorkflowStore({ now: clock });
  const store: WorkflowRunStore = { ...base, ...overrides };
  const service = createWorkflowService({
    store,
    ports: ports(),
    cursorCodec: TEST_CURSOR_CODEC,
  });
  return { service, store };
}

async function create(
  service: ReturnType<typeof setup>["service"],
  name: string,
): Promise<WorkflowView> {
  const result = await service.createWorkflow("org-1", ACTOR, document(name));
  if (!result.ok) throw new Error(`create refused: ${result.error}`);
  return result.value;
}

function positionOf(token: string): readonly [string, string] {
  return assertWorkflowListCursorPosition(
    TEST_CURSOR_CODEC.decode(token, {
      kind: WORKFLOW_LIST_CURSOR_KIND,
      fingerprint: workflowListFingerprint(),
    }),
  );
}

describe("workflow management list pagination", () => {
  it("walks tied updatedAt rows in id DESC order at page size 1 without gaps or duplicates", async () => {
    let now = new Date("2026-12-05T10:00:00.000Z");
    const { service } = setup(() => now);
    const views: WorkflowView[] = [];
    for (const name of ["alpha", "beta", "gamma", "delta", "epsilon"]) {
      views.push(await create(service, name));
    }
    // The injected clock is frozen, so every updatedAt ties; the id is the total-order tie-breaker.
    const expected = views
      .map((view) => view.id)
      .sort()
      .reverse();

    const seen: string[] = [];
    let position: readonly [string, string] | null = null;
    for (let page = 0; page < 8; page += 1) {
      const result = await service.listWorkflowPage("org-1", { limit: 1, position });
      expect(result.items.every((item) => item.versions.length === 1)).toBe(true);
      seen.push(...result.items.map((item) => item.id));
      if (result.nextCursor === null) break;
      position = positionOf(result.nextCursor);
    }
    expect(seen).toEqual(expected);
    expect(new Set(seen).size).toBe(5);
  });

  it("orders strictly newer updatedAt first, survives a head insert, and continues with a changed limit", async () => {
    let now = new Date("2026-12-05T10:00:00.000Z");
    const { service } = setup(() => now);
    const first = await create(service, "first");
    now = new Date(now.getTime() + 1000);
    const second = await create(service, "second");
    now = new Date(now.getTime() + 1000);
    const third = await create(service, "third");

    const page1 = await service.listWorkflowPage("org-1", { limit: 1, position: null });
    expect(page1.items.map((item) => item.id)).toEqual([third.id]);
    if (!page1.nextCursor) throw new Error("expected a continuation");
    const position = positionOf(page1.nextCursor);

    // A row inserted ahead of the cursor must not shift the next keyset page.
    now = new Date(now.getTime() + 1000);
    const inserted = await create(service, "inserted");
    const page2 = await service.listWorkflowPage("org-1", { limit: 2, position });
    expect(page2.items.map((item) => item.id)).toEqual([second.id, first.id]);
    expect(page2.items.map((item) => item.id)).not.toContain(inserted.id);
    expect(page2.nextCursor).toBeNull();
  });

  it("keeps a self-contained cursor valid after its boundary workflow disappears", async () => {
    let now = new Date("2026-12-05T10:00:00.000Z");
    const base = createMemoryWorkflowStore({ now: () => now });
    let hidden: string | null = null;
    const store: WorkflowRunStore = {
      ...base,
      listWorkflowPage: async (orgId, page) =>
        (await base.listWorkflowPage(orgId, page)).filter((row) => row.id !== hidden),
      getWorkflowView: async (orgId, workflowId) =>
        workflowId === hidden ? null : base.getWorkflowView(orgId, workflowId),
    };
    const service = createWorkflowService({
      store,
      ports: ports(),
      cursorCodec: TEST_CURSOR_CODEC,
    });
    const first = await create(service, "first");
    now = new Date(now.getTime() + 1000);
    const second = await create(service, "second");
    now = new Date(now.getTime() + 1000);
    const third = await create(service, "third");

    const page1 = await service.listWorkflowPage("org-1", { limit: 1, position: null });
    expect(page1.items.map((item) => item.id)).toEqual([third.id]);
    if (!page1.nextCursor) throw new Error("expected a continuation");
    const position = positionOf(page1.nextCursor);

    hidden = third.id;
    const page2 = await service.listWorkflowPage("org-1", { limit: 1, position });
    expect(page2.items.map((item) => item.id)).toEqual([second.id]);
    expect(position).toEqual([
      String(third.updatedAt.getTime() * 1000),
      third.id,
    ]);
    if (!page2.nextCursor) throw new Error("expected a continuation");
    const page3 = await service.listWorkflowPage("org-1", {
      limit: 1,
      position: positionOf(page2.nextCursor),
    });
    expect(page3.items.map((item) => item.id)).toEqual([first.id]);
    expect(page3.nextCursor).toBeNull();
  });

  it("refuses a malformed decoded position tuple instead of querying with it", async () => {
    const { service } = setup(() => new Date("2026-12-05T10:00:00.000Z"));
    await expect(
      service.listWorkflowPage("org-1", { limit: 10, position: ["not-micros", "not-a-uuid"] }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });
});
