import type { MachineDefinition } from "@noname/contracts";
import { cartMachineDefinition } from "@noname/verticals/commerce/machines";
import { describe, expect, it } from "vitest";
import {
  BACKFILL_EXIT_CODE,
  BACKFILL_USAGE,
  type BackfillCliDeps,
  parseBackfillCliArgs,
  runBackfillCli,
} from "./backfill-cli";
import { type BackfillReadDeps, planBackfillOverStores } from "./backfill-plan";
import type { BackfillSource } from "./translate-backfill";
import { COMMERCE_GUARD_TRANSLATIONS } from "./translate-test-helpers";

/**
 * The dry-run CLI's contract (RFC-WORKFLOW-006 §7 step 2), tested **without a database** — which is the point of the
 * extraction.
 *
 * The defect this file exists for: the first version of `scripts/plan-machine-backfill.mts` printed `GATES OK` on the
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
function realPlan(definition: MachineDefinition) {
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
  const innerPlan = options.plan ?? realPlan(cartMachineDefinition);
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
    const unexpressible: MachineDefinition = {
      name: "has-actions",
      initial: "a",
      states: {
        a: { entry: ["notify"], on: { GO: { target: "b" } } },
        b: { final: true },
      } as MachineDefinition["states"],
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
