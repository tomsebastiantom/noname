import {
  type BackfillReadResult,
  formatBackfillReadResult,
  machineVersionMapping,
} from "./backfill-plan";

/**
 * RFC-WORKFLOW-006 §7 step 2 — the **dry-run CLI's contract**, as a pure function.
 *
 * Why this is a module and not five statements inside `scripts/plan-machine-backfill.mts` (L29's first shape, defect found
 * by the coordinator's DB run):
 *
 * 1. **The process must always end.** The script built a `postgres` pool (`createDatabase`, `max: 10`) and only ever left
 *    through `process.exit(1)` on a *failure* path, so the success path fell off the end of the file with live socket
 *    handles and the command hung after printing `GATES OK`. The pool close is therefore not a footnote: it is part of the
 *    contract, it is awaited in a `finally`, and it happens on every path.
 * 2. **The exit code is a verdict, not a side effect.** `process.exitCode` leaves the code to whatever the event loop does;
 *    here the code is returned by a function, so the three outcomes are testable without a database:
 *    `0` = the plan was produced and every gate passed, `1` = the plan was produced and a gate failed, `2` = no verdict was
 *    reached (missing `DATABASE_URL`, no org argument, or a read/plan failure — usage and environment share a code because
 *    in both cases the operator must fix something before the gate can speak).
 * 3. **A CLI whose contract lives in a script file cannot be tested.** This function takes its work as dependencies, so
 *    `backfill-cli.test.ts` drives all three codes, the "print the plan" path and the close-always rule with fakes.
 *
 * The script is the only caller and stays thin: parse → build the real readers → `runBackfillCli` → `process.exit(code)`.
 */

/** The three outcomes, named so the script and its tests cannot disagree about a literal. */
export const BACKFILL_EXIT_CODE = {
  /** A plan was produced and every gate passed: the cutover may proceed to the measurement step. */
  ok: 0,
  /** A plan was produced and at least one gate failed: the cutover must not proceed. */
  gateFailed: 1,
  /** No verdict was reached (usage, missing configuration, or a read/plan failure). */
  noVerdict: 2,
} as const;

export type BackfillExitCode = (typeof BACKFILL_EXIT_CODE)[keyof typeof BACKFILL_EXIT_CODE];

export interface BackfillCliRequest {
  orgIds: string[];
  /** `--rollback` is accepted and does nothing but say so: a dry run has nothing to undo. */
  rollback: boolean;
}

export type BackfillCliParse =
  | { ok: true; request: BackfillCliRequest }
  | { ok: false; exitCode: BackfillExitCode; message: string };

export const BACKFILL_USAGE =
  "Usage: DATABASE_URL=… pnpm --dir packages/server plan:machine-backfill -- <orgId> [orgId…]";

/**
 * Parse what the operator typed, and answer the **exit code before anything is opened**.
 *
 * Deliberately synchronous and dependency-free: a usage error must not create a connection pool (the old script created
 * none either, but nothing enforced it — a refactor could have opened one before validating).
 */
export function parseBackfillCliArgs(
  argv: readonly string[],
  env: { DATABASE_URL?: string | undefined },
): BackfillCliParse {
  if (!env.DATABASE_URL) {
    return {
      ok: false,
      exitCode: BACKFILL_EXIT_CODE.noVerdict,
      message: "DATABASE_URL is required",
    };
  }
  const positional = argv.filter((argument) => !argument.startsWith("-"));
  if (positional.length === 0) {
    return { ok: false, exitCode: BACKFILL_EXIT_CODE.noVerdict, message: BACKFILL_USAGE };
  }
  return { ok: true, request: { orgIds: positional, rollback: argv.includes("--rollback") } };
}

export interface BackfillCliDeps {
  request: BackfillCliRequest;
  /** The real read + plan (the script passes `planBackfillOverStores`); a fake in the tests. */
  plan: (orgIds: readonly string[]) => Promise<BackfillReadResult>;
  /**
   * Release whatever the plan held open — for the script, the postgres pool (`db.$client.end`).
   *
   * **Always awaited, on every path, including a failed plan and a failed close.** This is the fix for the defect where the
   * success path never returned: the pool's live handles were the only thing keeping the process alive, and nothing closed
   * them.
   */
  close: () => Promise<void>;
  log: (line: string) => void;
  logError: (line: string) => void;
}

/**
 * Run the dry run and answer the exit code. Prints the gates, the plan, the parity rows and the mapping (as JSON, so L30
 * can resolve a machine version to a workflow version from the run itself).
 */
export async function runBackfillCli(deps: BackfillCliDeps): Promise<BackfillExitCode> {
  let exitCode: BackfillExitCode = BACKFILL_EXIT_CODE.ok;
  try {
    const result = await deps.plan(deps.request.orgIds);
    for (const line of formatBackfillReadResult(result).split("\n")) deps.log(line);

    // Machine-readable on purpose: the mapping of record is this projection (RFC-006 §12), and L30 reads it from here
    // rather than from a table that does not exist.
    deps.log("\n--- mapping (json) ---");
    for (const line of JSON.stringify(machineVersionMapping(result.plan), null, 2).split("\n")) {
      deps.log(line);
    }

    if (deps.request.rollback) {
      deps.log("\n--rollback: a dry run writes nothing, so there is nothing to undo.");
    }

    if (result.gates.ok) {
      deps.log("\nGATES OK: refused none, collisions none, parity green for every version.");
    } else {
      deps.logError("\nGATES FAILED: the cutover must not proceed (see the gate line above).");
      exitCode = BACKFILL_EXIT_CODE.gateFailed;
    }
  } catch (error) {
    // No verdict was reached: the plan could not be computed (a read failure, a driver problem). Environmental, so `2` —
    // `1` is reserved for "the plan exists and says no", which is what an operator's CI branches on.
    deps.logError(
      `\nNo plan was produced: ${error instanceof Error ? error.message : String(error)}`,
    );
    deps.logError("The cutover gate could not be evaluated; fix the read/environment and re-run.");
    exitCode = BACKFILL_EXIT_CODE.noVerdict;
  } finally {
    try {
      await deps.close();
    } catch (error) {
      // A failed close must not change the verdict, but it is never silent: an unclosed pool is the hang this contract
      // exists to prevent, and the operator needs to know the process may not have returned cleanly.
      deps.logError(
        `\nFailed to release the database pool: ${error instanceof Error ? error.message : String(error)}; the command may not exit cleanly`,
      );
    }
  }
  return exitCode;
}
