import { describe, expect, it, vi } from "vitest";
import {
  initialPurgeState,
  type PurgeSagaDeps,
  type PurgeState,
  purgeComplete,
  runPurgeSaga,
} from "./purge-saga";

/**
 * `SRV-ID-07`: the purge resumes instead of repeating, and every step records where it stopped.
 *
 * The interesting failures are the ones the old straight-line version could not survive: a crash after the irreversible IdP delete, and a
 * documents table large enough that the delete must batch. Both are exercised here against fakes; the drizzle/ZITADEL wiring is in the
 * composition root and is not what this module decides.
 */
const NOW = new Date("2026-12-01T12:00:00.000Z");

function deps(overrides: Partial<PurgeSagaDeps> = {}) {
  let state: PurgeState | null = null;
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
    deleteProvisioning: vi.fn(async () => undefined),
    deleteDirectory: vi.fn(async () => undefined),
    audit: vi.fn(async () => undefined),
    slug: async () => "acme",
    ...overrides,
  };
  return { d, state: () => state, setState: (next: PurgeState | null) => (state = next) };
}

describe("purge saga", () => {
  it("runs every step in order and reports completion", async () => {
    const { d } = deps();
    const order: string[] = [];
    d.deleteIdpOrg = vi.fn(async () => {
      order.push("idp");
    });
    d.deleteProvisioning = vi.fn(async () => {
      order.push("provisioning");
    });
    d.deleteDirectory = vi.fn(async () => {
      order.push("directory");
    });

    const state = await runPurgeSaga("org-1", "actor-1", d);

    expect(purgeComplete(state)).toBe(true);
    expect(order).toEqual(["idp", "provisioning", "directory"]);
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

    // A full batch continues from the last id; the short batch ends the loop.
    expect(batch).toHaveBeenCalledTimes(2);
    expect(batch).toHaveBeenNthCalledWith(1, "org-1", null, 2);
    expect(batch).toHaveBeenNthCalledWith(2, "org-1", "doc-2", 2);
    expect(result.documentsDeleted).toBe(3);
    expect(purgeComplete(result)).toBe(true);
    expect(state()?.steps.documents).toBe("done");
  });

  it("resumes after a failure at the IdP step instead of repeating the earlier work", async () => {
    const { d, setState, state } = deps();
    d.deleteIdpOrg = vi.fn(async () => {
      throw new Error("ZITADEL is down");
    });

    // Seed a state where documents already finished, as a crashed earlier run would have left it.
    const seeded: PurgeState = {
      ...initialPurgeState(NOW),
      steps: { documents: "done", idp: "failed", provisioning: "pending", directory: "pending" },
      lastError: "ZITADEL is down",
    };
    setState(seeded);

    await expect(runPurgeSaga("org-1", "actor-1", d)).rejects.toThrow("ZITADEL is down");
    expect(d.deleteDocumentsBatch).not.toHaveBeenCalled();
    expect(state()?.steps.idp).toBe("failed");

    // Second attempt: the IdP answers "already gone", which must count as success and let the saga finish.
    const { d: retry } = deps();
    retry.deleteIdpOrg = vi.fn(async () => {
      throw Object.assign(new Error("org not found"), { status: 404 });
    });
    const finished = await runPurgeSaga("org-1", "actor-1", retry);

    expect(purgeComplete(finished)).toBe(true);
  });

  it("writes the audit row before the directory row is removed", async () => {
    const order: string[] = [];
    const { d } = deps();
    d.audit = vi.fn(async () => {
      order.push("audit");
    });
    d.deleteDirectory = vi.fn(async () => {
      order.push("delete");
    });

    await runPurgeSaga("org-1", "actor-1", d);

    expect(order).toEqual(["audit", "delete"]);
  });

  it("does not start a step another runner owns", async () => {
    const { d, setState } = deps();
    setState({
      ...initialPurgeState(NOW),
      steps: { documents: "done", idp: "running", provisioning: "pending", directory: "pending" },
    });

    const state = await runPurgeSaga("org-1", "actor-1", d);

    // Somebody else is purging: no IdP delete, and the recorded state is returned unchanged.
    expect(d.deleteIdpOrg).not.toHaveBeenCalled();
    expect(purgeComplete(state)).toBe(false);
  });
});
