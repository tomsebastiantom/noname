import { describe, expect, it, vi } from "vitest";
import {
  initialPurgeState,
  type PurgeSagaDeps,
  type PurgeState,
  type PurgeTransaction,
  purgeComplete,
  runPurgeSaga,
} from "./purge-saga";

/**
 * `SRV-ID-07`: the purge resumes instead of repeating, and every step records where it stopped.
 *
 * The failures that matter are the ones the old straight-line version could not survive: a crash after the irreversible IdP delete, a
 * documents table big enough to need batching, and a control-plane step whose delete succeeded while its `done` write did not. The
 * drizzle/ZITADEL wiring lives in the composition root; what is decided here is the order and the state machine.
 */
const NOW = new Date("2026-12-01T12:00:00.000Z");

function deps(overrides: Partial<PurgeSagaDeps> = {}) {
  let state: PurgeState | null = null;
  const deleted: string[] = [];
  const writes: PurgeState[] = [];

  const tx: PurgeTransaction = {
    deleteProvisioning: async () => {
      deleted.push("provisioning");
    },
    deleteDirectory: async () => {
      deleted.push("directory");
    },
    writeState: async (_orgId, next) => {
      writes.push(next);
      state = next;
    },
  };

  const d: PurgeSagaDeps = {
    now: () => NOW,
    readState: async () => state,
    writeState: async (_orgId, next) => {
      state = next;
    },
    claimStep: async (_orgId, step) => {
      const current = state?.steps[step];
      if (current === "done" || current === "running") return false;
      if (state) state = { ...state, steps: { ...state.steps, [step]: "running" } };
      return true;
    },
    deleteDocumentsBatch: vi.fn(async () => ({ deleted: 0, lastId: null })),
    deleteIdpOrg: vi.fn(async () => undefined),
    isGone: (error) => (error as { status?: number }).status === 404,
    withTransaction: async (_orgId, work) => work(tx),
    audit: vi.fn(async () => undefined),
    slug: async () => "acme",
    ...overrides,
  };
  return {
    d,
    state: () => state,
    setState: (next: PurgeState | null) => (state = next),
    deleted,
    writes,
  };
}

describe("purge saga", () => {
  it("runs every step in order and reports completion", async () => {
    const { d, deleted } = deps();
    const order: string[] = [];
    d.deleteIdpOrg = vi.fn(async () => {
      order.push("idp");
    });
    d.audit = vi.fn(async () => {
      order.push("audit");
    });

    const state = await runPurgeSaga("org-1", "actor-1", d);

    expect(purgeComplete(state)).toBe(true);
    expect(order).toEqual(["idp", "audit"]);
    expect(deleted).toEqual(["provisioning", "directory"]);
  });

  it("batches the documents delete and records progress between batches", async () => {
    const batches = [
      { deleted: 2, lastId: "doc-2" },
      { deleted: 1, lastId: "doc-3" },
    ];
    const { d, state } = deps();
    const batch = vi.fn(async () => batches.shift() ?? { deleted: 0, lastId: null });
    d.deleteDocumentsBatch = batch;

    const result = await runPurgeSaga("org-1", "actor-1", d, { batchSize: 2 });

    expect(batch).toHaveBeenCalledTimes(2);
    expect(batch).toHaveBeenNthCalledWith(1, "org-1", null, 2);
    expect(batch).toHaveBeenNthCalledWith(2, "org-1", "doc-2", 2);
    expect(result.documentsDeleted).toBe(3);
    expect(purgeComplete(result)).toBe(true);
    expect(state()?.steps.documents).toBe("done");
  });

  it("resumes after a failure at the IdP step instead of repeating the earlier work", async () => {
    const { d, setState } = deps();
    d.deleteIdpOrg = vi.fn(async () => {
      throw new Error("ZITADEL is down");
    });
    setState({
      ...initialPurgeState(NOW),
      steps: { documents: "done", idp: "failed", provisioning: "pending", directory: "pending" },
      lastError: "ZITADEL is down",
    });

    await expect(runPurgeSaga("org-1", "actor-1", d)).rejects.toThrow("ZITADEL is down");
    expect(d.deleteDocumentsBatch).not.toHaveBeenCalled();
  });

  it("resumes at provisioning when the IdP step already finished", async () => {
    const { d, setState, deleted } = deps();
    setState({
      ...initialPurgeState(NOW),
      steps: { documents: "done", idp: "done", provisioning: "failed", directory: "pending" },
      lastError: "constraint violation",
    });

    const state = await runPurgeSaga("org-1", "actor-1", d);

    // No second IdP delete — the irreversible step is never repeated — and the run finishes from where it stopped.
    expect(d.deleteIdpOrg).not.toHaveBeenCalled();
    expect(deleted).toEqual(["provisioning", "directory"]);
    expect(purgeComplete(state)).toBe(true);
  });

  it("treats an already-deleted IdP org as success", async () => {
    const { d } = deps();
    // A purge that died after the irreversible step leaves exactly this behind: the org is gone, the rows are not.
    d.deleteIdpOrg = vi.fn(async () => {
      throw Object.assign(new Error("org not found"), { status: 404 });
    });

    const state = await runPurgeSaga("org-1", "actor-1", d);

    expect(state.steps.idp).toBe("done");
    expect(purgeComplete(state)).toBe(true);
  });

  it("writes the audit row before the directory row is removed", async () => {
    const order: string[] = [];
    const { d } = deps();
    d.audit = vi.fn(async () => {
      order.push("audit");
    });
    d.withTransaction = async (_orgId, work) =>
      work({
        deleteProvisioning: async () => undefined,
        deleteDirectory: async () => {
          order.push("delete");
        },
        writeState: async () => undefined,
      });

    await runPurgeSaga("org-1", "actor-1", d);

    expect(order).toEqual(["audit", "delete"]);
  });

  it("keeps the audit row when the directory delete fails", async () => {
    const { d, setState, state } = deps();
    const audit = vi.fn(async () => undefined);
    d.audit = audit;
    d.withTransaction = async (_orgId, work) =>
      work({
        deleteProvisioning: async () => undefined,
        deleteDirectory: async () => {
          throw new Error("deadlock detected");
        },
        writeState: async () => undefined,
      });
    setState({
      ...initialPurgeState(NOW),
      steps: { documents: "done", idp: "done", provisioning: "done", directory: "pending" },
    });

    await expect(runPurgeSaga("org-1", "actor-1", d)).rejects.toThrow("deadlock detected");

    // Evidence outlives the row: the audit was written before the delete that failed, the failure is recorded, and the step is not
    // marked done.
    expect(audit).toHaveBeenCalledTimes(1);
    expect(state()?.steps.directory).toBe("failed");
    expect(state()?.lastError).toBe("deadlock detected");
  });

  it("does not start a step another runner owns", async () => {
    const { d, setState } = deps();
    setState({
      ...initialPurgeState(NOW),
      steps: { documents: "done", idp: "running", provisioning: "pending", directory: "pending" },
    });

    const state = await runPurgeSaga("org-1", "actor-1", d);

    expect(d.deleteIdpOrg).not.toHaveBeenCalled();
    expect(purgeComplete(state)).toBe(false);
  });
});
