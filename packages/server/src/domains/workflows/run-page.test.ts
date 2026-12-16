import { describe, expect, it } from "vitest";
import { createCursorCodec } from "../../kernel/http/pagination";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowRunnerPorts, WorkflowRunStatus } from "./ports";
import {
  createWorkflowService,
  WORKFLOW_RUN_LIST_CURSOR_KIND,
  workflowRunListFingerprint,
} from "./service";

const ORG = "org-1";
const CODEC = createCursorCodec({ keys: [{ version: "test", secret: "44".repeat(32) }] });

async function runAt(
  store: ReturnType<typeof createMemoryWorkflowStore>,
  id: string,
  startedAtMicros: bigint,
  status: WorkflowRunStatus = "done",
) {
  const row = await store.createRun({
    orgId: ORG,
    workflowId: "wf-1",
    definitionId: "def-1",
    name: id,
    version: 1,
    driver: "durable",
    currentStep: null,
    input: {},
  });
  // Memory rows are live objects (the same reference is kept by the store), so this sets the exact
  // sort values the keyset predicate is proved against.
  row.id = id;
  row.startedAt = new Date(Number(startedAtMicros / 1000n));
  row.status = status;
  return row;
}

function serviceWith(store: ReturnType<typeof createMemoryWorkflowStore>) {
  return createWorkflowService({
    store,
    ports: {} as WorkflowRunnerPorts,
    cursorCodec: CODEC,
  });
}

const ID_A = "00000000-0000-4000-8000-00000000000a";
const ID_B = "00000000-0000-4000-8000-00000000000b";
const ID_C = "00000000-0000-4000-8000-00000000000c";
const ID_D = "00000000-0000-4000-8000-00000000000d";
const T1 = 1_790_000_000_000_000n;
const T2 = 1_790_000_000_001_000n;
const T3 = 1_790_000_000_002_000n;

describe("workflow run keyset pagination (memory adapter parity)", () => {
  it("orders startedAt DESC then id DESC, returns limit+1, and pages across ties without gaps", async () => {
    const store = createMemoryWorkflowStore();
    // T1 ties: id DESC is c, b, a; then an older row; a newer row at T2 sorts first.
    await runAt(store, ID_A, T1);
    await runAt(store, ID_B, T1);
    await runAt(store, ID_C, T1);
    await runAt(store, "00000000-0000-4000-8000-000000000009", 1_789_000_000_000_000n);
    await runAt(store, ID_D, T2);

    const rows = await store.listRuns(ORG, {}, { limit: 2, position: null });
    expect(rows.map((row) => row.id)).toEqual([ID_D, ID_C, ID_B]);

    const service = serviceWith(store);
    const first = await service.listRuns(ORG, {}, { limit: 2, position: null });
    expect(first.items.map((run) => run.id)).toEqual([ID_D, ID_C]);
    expect(first.nextCursor).not.toBeNull();
    const position = CODEC.decode<readonly [string, string]>(first.nextCursor ?? "", {
      kind: WORKFLOW_RUN_LIST_CURSOR_KIND,
      fingerprint: workflowRunListFingerprint({}),
    });
    // The position is the actual sort values of the last returned row (not an id-only lookup).
    expect(position).toEqual([String(T1), ID_C]);

    const second = await service.listRuns(ORG, {}, { limit: 2, position });
    expect(second.items.map((run) => run.id)).toEqual([ID_B, ID_A]);
    expect(second.nextCursor).not.toBeNull();
    const secondPosition = CODEC.decode<readonly [string, string]>(second.nextCursor ?? "", {
      kind: WORKFLOW_RUN_LIST_CURSOR_KIND,
      fingerprint: workflowRunListFingerprint({}),
    });
    const third = await service.listRuns(ORG, {}, { limit: 2, position: secondPosition });
    expect(third.items.map((run) => run.id)).toEqual(["00000000-0000-4000-8000-000000000009"]);
    expect(third.nextCursor).toBeNull();
  });

  it("keeps the boundary on a head insert and survives changed limits", async () => {
    const store = createMemoryWorkflowStore();
    await runAt(store, ID_A, T1);
    await runAt(store, ID_B, T1);
    await runAt(store, ID_C, T1);
    const service = serviceWith(store);
    const first = await service.listRuns(ORG, {}, { limit: 2, position: null });
    expect(first.items.map((run) => run.id)).toEqual([ID_C, ID_B]);
    const position = CODEC.decode<readonly [string, string]>(first.nextCursor ?? "", {
      kind: WORKFLOW_RUN_LIST_CURSOR_KIND,
      fingerprint: workflowRunListFingerprint({}),
    });

    // A new run at the head (newer than the cursor) must not shift the next page to repeat B.
    await runAt(store, ID_D, T3);
    // Changing limit keeps the same position; the predicate does not depend on limit.
    const second = await service.listRuns(ORG, {}, { limit: 1, position });
    expect(second.items.map((run) => run.id)).toEqual([ID_A]);
    // A fresh first page does see the inserted head row.
    const fresh = await service.listRuns(ORG, {}, { limit: 1, position: null });
    expect(fresh.items.map((run) => run.id)).toEqual([ID_D]);
  });

  it("counts exact failed runs by scope without adding a total to the page", async () => {
    const store = createMemoryWorkflowStore();
    await runAt(store, ID_A, T1, "failed");
    await runAt(store, ID_B, T1, "failed");
    await runAt(store, ID_C, T2, "done");
    const row = await runAt(store, ID_D, T3, "failed");
    row.orgId = "another-org";

    expect(await store.countRuns(ORG, {})).toBe(3);
    expect(await store.countRuns(ORG, { status: "failed" })).toBe(2);
    expect(await store.countRuns(ORG, { workflowId: "wf-1", status: "failed" })).toBe(2);
    expect(await store.countRuns(ORG, { workflowId: "wf-other" })).toBe(0);
    expect(await store.countRuns("another-org", { status: "failed" })).toBe(1);

    const page = await serviceWith(store).listRuns(
      ORG,
      { status: "failed" },
      { limit: 50, position: null },
    );
    expect(page.items).toHaveLength(2);
    expect(page).not.toHaveProperty("total");
  });

  it("keeps org and status/workflow filters in the store query", async () => {
    const store = createMemoryWorkflowStore();
    await runAt(store, ID_A, T2, "failed");
    await runAt(store, ID_B, T1, "done");
    const filtered = await store.listRuns(ORG, { status: "done" }, { limit: 10, position: null });
    expect(filtered.map((row) => row.id)).toEqual([ID_B]);
    expect(await store.listRuns("other-org", {}, { limit: 10, position: null })).toEqual([]);
  });
});
