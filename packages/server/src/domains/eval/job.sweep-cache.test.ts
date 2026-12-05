import type { EvalResult } from "@noname/eval";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EvidenceRecordInput, EvidenceService } from "../evidence/ports";
import { executeEvalJob } from "./job";
import type { EvalResultStore } from "./ports";

/**
 * Audit F5, the acceptance test the register asks for: a second sweep with the same inputs reports a
 * reused pass (`reused > 0`) and does **not** run the checks. The store is substituted through the
 * injected port, so reintroducing an in-job `createEvalResultStore()` (or dropping the port) makes
 * this test fail.
 */

const { evaluate, reuseSpy } = vi.hoisted(() => ({ evaluate: vi.fn(), reuseSpy: vi.fn() }));

vi.mock("@noname/auth/service-account", () => ({
  createServiceAccountToken: async () => ({ accessToken: "token", userId: "user" }),
}));

vi.mock("@noname/eval", async () => {
  const actual = await vi.importActual<typeof import("@noname/eval")>("@noname/eval");
  return {
    computeChecksVersion: () => "checks-v1",
    createBrowserObserver: () => undefined,
    createHttpClient: () => ({}),
    evalBaseKey: () => "base-key",
    evalRunKey: () => "run-key",
    evaluate: (...args: unknown[]) => evaluate(...args),
    isCacheableRun: () => true,
    reuseCachedRun: (cached: any, runId: string, cacheKey?: string) => ({
      ...cached,
      runId,
      reused: true,
      ...(cacheKey ? { cacheKey } : {}),
      counts: { ...cached.counts, reused: cached.checks.length },
    }),
    loadRouteHashes: async () => ({ "/": "hash" }),
    readTenantEvalKey: async () => ({}),

    prepareEvalRun: actual.prepareEvalRun,
  };
});

vi.mock("../../kernel/runtime/metrics", () => ({
  recordEvalReuse: reuseSpy,
  recordEvalResult: vi.fn(),
}));

const PASSED: EvalResult = {
  runId: "run-1",
  checksVersion: "checks-v1",
  passed: true,
  counts: { pass: 1, fail: 0, skip: 0, unverified: 0 },
  checks: [{ id: "M4.machines", status: "pass", level: "error", detail: "ok" }],
};

const JOB = { orgId: "org-1", tenantSlug: "yogastore", mode: "sweep" as const, releaseId: "r_1" };

function memoryStore() {
  const values = new Map<string, unknown>();
  const get = vi.fn(async (key: string) => values.get(key) ?? null);
  const put = vi.fn(async (key: string, value: unknown) => {
    values.set(key, value);
  });
  return { store: { get, put } as EvalResultStore, get, put, values };
}

function evidenceSpy(): EvidenceService {
  return {
    async appendRecord(input: EvidenceRecordInput) {
      return { ...input, id: "ev-1", recordedAt: new Date() };
    },
  } as unknown as EvidenceService;
}

describe("eval sweep result cache (audit F5)", () => {
  const env = { ...process.env };

  beforeEach(() => {
    evaluate.mockReset();
    evaluate.mockResolvedValue(PASSED);
    reuseSpy.mockReset();
    process.env.WORKER_SERVER_SECRET = "test-secret";
    process.env.ZITADEL_PROJECT_ID = "test-project";
  });

  afterEach(() => {
    process.env = { ...env };
  });

  it("reuses a clean pass on the second sweep without running the checks", async () => {
    const { store, get, put } = memoryStore();

    const first = await executeEvalJob(JOB, { evidence: evidenceSpy(), results: store });
    const second = await executeEvalJob(JOB, { evidence: evidenceSpy(), results: store });

    expect(first.decision).toBe("pass");
    expect(second.decision).toBe("pass");
    // The checks ran once; the second sweep was served from the injected store.
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(2);
    expect(put).toHaveBeenCalledTimes(1);
    // The register's wording: the second sweep reports reused > 0.
    expect(reuseSpy).toHaveBeenCalled();
    expect(reuseSpy.mock.calls.at(-1)?.[0]).toMatchObject({ reused: 1 });
  });

  it("never touches the cache for a gate run", async () => {
    const { store, get, put } = memoryStore();

    await executeEvalJob({ ...JOB, mode: "gate" }, { evidence: evidenceSpy(), results: store });

    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });
});
