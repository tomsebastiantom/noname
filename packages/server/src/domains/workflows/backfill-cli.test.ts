import type { AggregateTypeDefinition } from "@noname/contracts";
import { cartAggregateType } from "@noname/verticals/commerce/aggregate-types";
import { describe, expect, it } from "vitest";
import { applyBackfillPlan } from "./backfill-apply";
import {
  BACKFILL_EXIT_CODE,
  BACKFILL_USAGE,
  type BackfillCliDeps,
  parseBackfillCliArgs,
  runBackfillCli,
} from "./backfill-cli";
import { type BackfillReadDeps, planBackfillOverStores } from "./backfill-plan";
import { createMemoryWorkflowStore } from "./memory-store";
import { createWorkflowService } from "./service";
import type { BackfillSource } from "./translate-backfill";
import { COMMERCE_GUARD_TRANSLATIONS } from "./translate-test-helpers";

/**
 * The dry-run CLI's contract (RFC-WORKFLOW-006 §7 step 2), tested **without a database** — which is the point of the
 * extraction.
 *
 * The defect this file exists for: the first version of `scripts/plan-aggregate-backfill.mts` printed `GATES OK` on the
 * coordinator's DB run and then hung. Mechanism: `createDatabase` opens a `postgres` pool, an open pool keeps the event
 * loop alive, and the script only ever called `process.exit()` on its failure paths — so the success path fell off the end
 * with live handles. A unit test cannot create a live driver handle, so what it locks instead is the property that makes
 * the hang impossible: **the closer is awaited on every path before the code is returned**, and the code is explicit
 * rather than `process.exitCode`.
 */

function sources(rows: readonly BackfillSource[]): BackfillReadDeps["sources"] {
  return {
    async listDefinitionVersions() {
      return { rows: [...rows], truncated: false };
    },
  };
}

function targets(): BackfillReadDeps["targets"] {
  return {
    async listDefinitions() {
      return [];
    },
  };
}

/** A real plan over fake stores, so the exit-code cases are decided by actual gate values. */
function realPlan(definition: AggregateTypeDefinition) {
  return (orgIds: readonly string[]) =>
    planBackfillOverStores(
      {
        sources: sources([
          { orgId: orgIds[0] ?? "org-1", name: definition.name, version: 1, definition },
        ]),
        targets: targets(),
        guards: COMMERCE_GUARD_TRANSLATIONS,
      },
      orgIds,
    );
}

function fakeDeps(
  options: {
    request?: BackfillCliDeps["request"];
    plan?: BackfillCliDeps["plan"];
    close?: () => Promise<void>;
  } = {},
) {
  const logged: string[] = [];
  const errors: string[] = [];
  /** Records "plan finished" and "close finished" in order, which is what "always awaited" means. */
  const order: string[] = [];
  const innerPlan = options.plan ?? realPlan(cartAggregateType);
  const innerClose = options.close ?? (async () => undefined);
  const deps: BackfillCliDeps = {
    request: options.request ?? { orgIds: ["org-1"], rollback: false },
    plan: async (orgIds) => {
      const result = await innerPlan(orgIds);
      order.push("plan");
      return result;
    },
    close: async () => {
      try {
        await innerClose();
      } finally {
        order.push("close");
      }
    },
    log: (line) => logged.push(line),
    logError: (line) => errors.push(line),
  };
  return { deps, logged, errors, order };
}

describe("backfill dry-run CLI: exit contract", () => {
  it("parses a real invocation, and a --rollback flag is not an org id", () => {
    const parsed = parseBackfillCliArgs(["org-1", "org-2", "--rollback"], {
      DATABASE_URL: "postgres://x",
    });
    expect(parsed).toEqual({
      ok: true,
      request: { orgIds: ["org-1", "org-2"], rollback: true },
    });
  });

  it("answers 2 before opening anything when DATABASE_URL is missing", () => {
    const parsed = parseBackfillCliArgs(["org-1"], { DATABASE_URL: undefined });
    expect(parsed).toEqual({
      ok: false,
      exitCode: 2,
      message: "DATABASE_URL is required",
    });
  });

  it("answers 2 with the usage line when no org is named", () => {
    const parsed = parseBackfillCliArgs([], { DATABASE_URL: "postgres://x" });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.exitCode).toBe(2);
    expect(parsed.message).toBe(BACKFILL_USAGE);
  });

  it("returns 0, prints the gates, the plan and the mapping, and closes the pool — in that order", async () => {
    const { deps, logged, order } = fakeDeps({});

    await expect(runBackfillCli(deps)).resolves.toBe(BACKFILL_EXIT_CODE.ok);

    expect(order).toEqual(["plan", "close"]);
    const output = logged.join("\n");
    expect(output).toContain("Backfill dry run — gates: OK");
    expect(output).toContain("--- mapping (json) ---");
    expect(output).toContain('"identity": "cart/v1/PAYMENT_SUCCEEDED"');
  });

  it("returns 1 when a gate fails, and still closes the pool", async () => {
    const unexpressible: AggregateTypeDefinition = {
      name: "has-actions",
      initial: "a",
      states: {
        a: { entry: ["notify"], on: { GO: { target: "b" } } },
        b: { final: true },
      } as AggregateTypeDefinition["states"],
    };
    const { deps, errors, order } = fakeDeps({ plan: realPlan(unexpressible) });

    await expect(runBackfillCli(deps)).resolves.toBe(BACKFILL_EXIT_CODE.gateFailed);

    expect(order).toEqual(["plan", "close"]);
    expect(errors.join("\n")).toContain("GATES FAILED");
  });

  it("returns 2 when no plan could be produced, and still closes the pool", async () => {
    const { deps, errors, order } = fakeDeps({
      plan: async () => {
        throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
      },
    });

    await expect(runBackfillCli(deps)).resolves.toBe(BACKFILL_EXIT_CODE.noVerdict);

    expect(order).toEqual(["close"]);
    expect(errors.join("\n")).toContain("No plan was produced");
    expect(errors.join("\n")).toContain("ECONNREFUSED");
  });

  it("keeps the verdict when the close itself fails, and says the command may not have exited cleanly", async () => {
    const { deps, errors } = fakeDeps({
      close: async () => {
        throw new Error("socket already closed");
      },
    });

    await expect(runBackfillCli(deps)).resolves.toBe(BACKFILL_EXIT_CODE.ok);
    expect(errors.join("\n")).toContain("may not exit cleanly");
  });

  it("says a dry run has nothing to undo when --rollback is passed", async () => {
    const { deps, logged } = fakeDeps({
      request: { orgIds: ["org-1"], rollback: true },
    });

    await runBackfillCli(deps);
    expect(logged.join("\n")).toContain("a dry run writes nothing, so there is nothing to undo");
  });
});

/**
 * `--apply` (RFC-WORKFLOW-006 §7 step 3, L30) — the write half of the same command.
 *
 * The dry run stays the default; `--apply` runs the **same** plan first and refuses on any gate failure, so an operator
 * who typed the wrong flag still sees what would have been written before anything is. The verdict the script exits with is
 * the convergence gate, not "the writes returned": the re-plan is what says the documents are published.
 */
describe("backfill CLI: --apply", () => {
  function applyDeps(
    options: {
      request?: BackfillCliDeps["request"];
      apply?: BackfillCliDeps["apply"];
      plan?: BackfillCliDeps["plan"];
    } = {},
  ) {
    const store = createMemoryWorkflowStore();
    const service = createWorkflowService({ store, ports: {} });
    const innerPlan =
      options.plan ??
      ((orgIds: readonly string[]) =>
        planBackfillOverStores(
          {
            sources: sources([
              {
                orgId: orgIds[0] ?? "org-1",
                name: cartAggregateType.name,
                version: 1,
                definition: cartAggregateType,
              },
            ]),
            targets: store,
            guards: COMMERCE_GUARD_TRANSLATIONS,
          },
          orgIds,
        ));
    const innerApply =
      options.apply ??
      ((result: Parameters<NonNullable<BackfillCliDeps["apply"]>>[0]) =>
        applyBackfillPlan({
          result,
          service,
          actor: { kind: "human", id: "operator-l30" },
        }));
    const logged: string[] = [];
    const errors: string[] = [];
    const calls: string[] = [];
    const deps: BackfillCliDeps = {
      request: options.request ?? {
        orgIds: ["org-1"],
        rollback: false,
        apply: true,
        operator: "operator-l30",
      },
      plan: async (orgIds) => {
        calls.push("plan");
        return innerPlan(orgIds);
      },
      apply: async (result) => {
        calls.push("apply");
        return innerApply(result);
      },
      close: async () => {
        calls.push("close");
      },
      log: (line) => logged.push(line),
      logError: (line) => errors.push(line),
    };
    return { deps, logged, errors, calls, store };
  }

  it("parses --apply with a named operator, and refuses it without one", () => {
    const ok = parseBackfillCliArgs(["org-1", "--apply", "--operator", "ops-1"], {
      DATABASE_URL: "postgres://x",
    });
    expect(ok).toEqual({
      ok: true,
      request: { orgIds: ["org-1"], rollback: false, apply: true, operator: "ops-1" },
    });

    const equalsForm = parseBackfillCliArgs(["org-1", "--apply", "--operator=ops-2"], {
      DATABASE_URL: "postgres://x",
    });
    expect(equalsForm.ok && equalsForm.request.operator).toBe("ops-2");

    const missing = parseBackfillCliArgs(["org-1", "--apply"], { DATABASE_URL: "postgres://x" });
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(missing.exitCode).toBe(BACKFILL_EXIT_CODE.noVerdict);
    expect(missing.message).toContain("--operator");
    expect(missing.message).toContain("human");

    // A typo'd flag must not be read as a tenant id: that would plan an empty org and read as "nothing to migrate".
    const typo = parseBackfillCliArgs(["org-1", "--aply"], { DATABASE_URL: "postgres://x" });
    expect(typo.ok).toBe(false);
    if (typo.ok) return;
    expect(typo.message).toContain('unknown option "--aply"');
  });

  it("applies, re-plans, prints what changed and exits 0 only when the plan converges", async () => {
    const { deps, logged, calls } = applyDeps();

    await expect(runBackfillCli(deps)).resolves.toBe(BACKFILL_EXIT_CODE.ok);

    // The order is the contract: plan (the dry run the operator reviews) → apply → re-plan (the convergence gate) → close.
    expect(calls).toEqual(["plan", "apply", "plan", "close"]);
    const output = logged.join("\n");
    expect(output).toContain("GATES OK");
    expect(output).toContain("Backfill apply — PUBLISHED");
    expect(output).toContain("authored and published");
    expect(output).toContain("CONVERGED");
    expect(output).toContain("13 reuse");
    expect(output).toContain("APPLIED: 13 authored");
  });

  it("refuses to apply when a gate fails, and never calls the writer", async () => {
    const unexpressible: AggregateTypeDefinition = {
      name: "has-actions",
      initial: "a",
      states: {
        a: { entry: ["notify"], on: { GO: { target: "b" } } },
        b: { final: true },
      } as AggregateTypeDefinition["states"],
    };
    const { deps, errors, calls } = applyDeps({
      plan: (orgIds) =>
        planBackfillOverStores(
          {
            sources: sources([
              { orgId: "org-1", name: unexpressible.name, version: 1, definition: unexpressible },
            ]),
            targets: createMemoryWorkflowStore(),
            guards: COMMERCE_GUARD_TRANSLATIONS,
          },
          orgIds,
        ),
    });

    await expect(runBackfillCli(deps)).resolves.toBe(BACKFILL_EXIT_CODE.gateFailed);
    expect(calls).toEqual(["plan", "close"]);
    expect(errors.join("\n")).toContain("GATES FAILED");
  });

  it("exits 2 when --apply is asked for on an invocation with no definition service", async () => {
    const store = createMemoryWorkflowStore();
    const logged: string[] = [];
    const errors: string[] = [];
    const deps: BackfillCliDeps = {
      request: { orgIds: ["org-1"], rollback: false, apply: true, operator: "operator-l30" },
      plan: (orgIds) =>
        planBackfillOverStores(
          {
            sources: sources([
              {
                orgId: "org-1",
                name: cartAggregateType.name,
                version: 1,
                definition: cartAggregateType,
              },
            ]),
            targets: store,
            guards: COMMERCE_GUARD_TRANSLATIONS,
          },
          orgIds,
        ),
      close: async () => undefined,
      log: (line) => logged.push(line),
      logError: (line) => errors.push(line),
    };

    await expect(runBackfillCli(deps)).resolves.toBe(BACKFILL_EXIT_CODE.noVerdict);
    expect(errors.join("\n")).toContain("no definition service wired");
    expect(await store.listDefinitions("org-1")).toHaveLength(0);
  });

  it("exits 1 when the re-plan does not converge, even though the writes succeeded", async () => {
    const { deps, errors } = applyDeps({
      // A writer that reports success without publishing anything: the re-plan is what catches it.
      apply: async () => ({
        ok: true,
        applied: [],
        counts: { authored: 0, published: 0, unchanged: 0 },
      }),
    });

    await expect(runBackfillCli(deps)).resolves.toBe(BACKFILL_EXIT_CODE.gateFailed);
    expect(errors.join("\n")).toContain("NOT CONVERGED");
    expect(errors.join("\n")).toContain("re-planned as `create`");
  });

  it("exits 1 when the apply itself is refused, and prints the reason", async () => {
    const { deps, errors } = applyDeps({
      apply: async () => ({
        ok: false,
        reason: "refusing to publish: the plan's gates failed (refused 1)",
        applied: [],
        counts: { authored: 0, published: 0, unchanged: 0 },
      }),
    });

    await expect(runBackfillCli(deps)).resolves.toBe(BACKFILL_EXIT_CODE.gateFailed);
    expect(errors.join("\n")).toContain("APPLY REFUSED OR FAILED");
    expect(errors.join("\n")).toContain("refused 1");
  });
});
