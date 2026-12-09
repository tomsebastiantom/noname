import {
  type BackfillApplyResult,
  convergenceVerdict,
  formatBackfillApplyResult,
} from "./backfill-apply";
import {
  aggregateTypeVersionMapping,
  type BackfillReadResult,
  formatBackfillReadResult,
} from "./backfill-plan";

/**
 * RFC-WORKFLOW-006 §7 step 2 — the **dry-run CLI's contract**, as a pure function.
 *
 * Why this is a module and not five statements inside `scripts/plan-aggregate-backfill.mts` (L29's first shape, defect found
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

export interface BackfillCliInput {
  orgIds: string[];
  /**
   * `--rollback` is accepted and does nothing but say so. A dry run has nothing to undo, and after the cutover (L31) an
   * applied estate is cancelled by **retiring versions through the definition service**, not by a script — a published
   * version is the computation, so a "rollback" flag that unpublishes would be a second lifecycle authority.
   */
  rollback: boolean;
  /**
   * `--apply` — publish the planned documents (RFC-WORKFLOW-006 §7 step 3, L30). Absent means a **dry run**, which is the
   * default and stays the default: the command an operator runs first must not be the one that writes.
   */
  apply?: boolean;
  /**
   * `--operator <id>` — the **named human** who publishes. Required with `--apply`: publishing is human-only (the
   * lifecycle table lists `human` for `author`/`publish`), so the write is attributable to a person, not to "a script".
   */
  operator?: string;
}

export type BackfillCliParse =
  | { ok: true; request: BackfillCliInput }
  | { ok: false; exitCode: BackfillExitCode; message: string };

export const BACKFILL_USAGE =
  "Usage: DATABASE_URL=… pnpm --dir packages/server plan:aggregate-backfill -- <orgId> [orgId…] [--rollback]\n" +
  "       DATABASE_URL=… pnpm --dir packages/server plan:aggregate-backfill -- <orgId> [orgId…] --apply --operator <id>";

/**
 * Parse what the operator typed, and answer the **exit code before anything is opened**.
 *
 * Deliberately synchronous and dependency-free: a usage error must not create a connection pool (the old script created
 * none either, but nothing enforced it — a refactor could have opened one before validating).
 *
 * `--apply` without `--operator` is a usage error (exit 2, nothing opened), not a default operator: the whole point of the
 * named actor is that a person is accountable for the publish.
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
  const orgIds: string[] = [];
  let apply = false;
  let operator: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) continue;
    if (argument === "--apply") {
      apply = true;
      continue;
    }
    if (argument === "--rollback") continue;
    if (argument.startsWith("--operator=")) {
      operator = argument.slice("--operator=".length);
      continue;
    }
    if (argument === "--operator") {
      operator = argv[index + 1];
      index += 1;
      if (!operator) {
        return {
          ok: false,
          exitCode: BACKFILL_EXIT_CODE.noVerdict,
          message: `--operator needs an id\n${BACKFILL_USAGE}`,
        };
      }
      continue;
    }
    if (argument.startsWith("-")) {
      // An unknown flag is a usage error rather than a positional: silently treating `--dryrun` as a tenant id would run the
      // plan for an org that does not exist and read as "no runtime to migrate".
      return {
        ok: false,
        exitCode: BACKFILL_EXIT_CODE.noVerdict,
        message: `unknown option "${argument}"\n${BACKFILL_USAGE}`,
      };
    }
    orgIds.push(argument);
  }
  if (orgIds.length === 0) {
    return { ok: false, exitCode: BACKFILL_EXIT_CODE.noVerdict, message: BACKFILL_USAGE };
  }
  if (apply && !operator) {
    return {
      ok: false,
      exitCode: BACKFILL_EXIT_CODE.noVerdict,
      message: `--apply requires --operator <id>: publishing is a human act and must be attributable\n${BACKFILL_USAGE}`,
    };
  }
  return {
    ok: true,
    request: {
      orgIds,
      rollback: argv.includes("--rollback"),
      ...(apply ? { apply: true as const } : {}),
      ...(operator ? { operator } : {}),
    },
  };
}

export interface BackfillCliDeps {
  request: BackfillCliInput;
  /** The real read + plan (the script passes `planBackfillOverStores`); a fake in the tests. */
  plan: (orgIds: readonly string[]) => Promise<BackfillReadResult>;
  /**
   * The writer, for `--apply` (the script passes `applyBackfillPlan` bound to the real service and the operator actor).
   * Absent means this invocation cannot write: `--apply` then answers "no verdict" rather than pretending to have applied.
   */
  apply?: (result: BackfillReadResult) => Promise<BackfillApplyResult>;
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
 * Run the dry run — and the apply, when `--apply` was asked for — and answer the exit code.
 *
 * The **dry run always runs and always prints first**, even on an apply invocation: the plan the operator is asked to trust
 * is the one computed immediately before the write, not one from a previous run. An apply then:
 *
 * 1. refuses when any gate fails (nothing is written);
 * 2. publishes through the definition service (see `backfill-apply.ts`);
 * 3. re-plans and requires the **converged** answer — every document `reuse`, at the same version — before it answers `0`.
 *
 * That third step is the point: "the command exited 0" has to mean "the documents are published and the plan now says so",
 * which is the only state from which L31's shadow can be measured.
 */
export async function runBackfillCli(deps: BackfillCliDeps): Promise<BackfillExitCode> {
  let exitCode: BackfillExitCode = BACKFILL_EXIT_CODE.ok;
  try {
    const result = await deps.plan(deps.request.orgIds);
    for (const line of formatBackfillReadResult(result).split("\n")) deps.log(line);

    // Structured on purpose: the mapping of record is this projection (RFC-006 §12), and L30 reads it from here
    // rather than from a table that does not exist.
    deps.log("\n--- mapping (json) ---");
    for (const line of JSON.stringify(aggregateTypeVersionMapping(result.plan), null, 2).split(
      "\n",
    )) {
      deps.log(line);
    }

    if (deps.request.rollback) {
      deps.log(
        deps.request.apply
          ? "\n--rollback: nothing to undo. Publishing is monotonic and a published version is the computation since the cutover (L31): to stop it being used, retire it through the definition service (RFC-005), which now reports the aggregate instances it would strand."
          : "\n--rollback: a dry run writes nothing, so there is nothing to undo.",
      );
    }

    if (!result.gates.ok) {
      deps.logError("\nGATES FAILED: the cutover must not proceed (see the gate line above).");
      exitCode = BACKFILL_EXIT_CODE.gateFailed;
    } else if (!deps.request.apply) {
      deps.log("\nGATES OK: refused none, collisions none, parity green for every version.");
    } else {
      exitCode = await applyAndConfirm(deps, result);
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

/** The `--apply` half: publish, then prove convergence with a second plan. */
async function applyAndConfirm(
  deps: BackfillCliDeps,
  result: BackfillReadResult,
): Promise<BackfillExitCode> {
  if (!deps.apply) {
    deps.logError(
      "\n--apply was requested but this invocation has no definition service wired: nothing was written.",
    );
    return BACKFILL_EXIT_CODE.noVerdict;
  }
  deps.log(
    `\nGATES OK: refused none, collisions none, parity green, estate complete — applying as operator "${deps.request.operator}"`,
  );
  const applied = await deps.apply(result);
  for (const line of formatBackfillApplyResult(applied, result.plan).split("\n")) deps.log(line);
  if (!applied.ok) {
    deps.logError(`\nAPPLY REFUSED OR FAILED: ${applied.reason}`);
    return BACKFILL_EXIT_CODE.gateFailed;
  }

  // The convergence gate (RFC §7 step 3): the same read, the same plan, and every document must now be `reuse` at the
  // version the apply left in place. Anything else means the store disagrees with what was written.
  const after = await deps.plan(deps.request.orgIds);
  const verdict = convergenceVerdict(result.plan, after.plan);
  if (!verdict.converged || !after.gates.ok) {
    deps.logError(
      `\nNOT CONVERGED: the re-plan does not agree with what was published${after.gates.ok ? "" : " (and its gates now fail)"}:`,
    );
    for (const problem of verdict.problems) deps.logError(`- ${problem}`);
    return BACKFILL_EXIT_CODE.gateFailed;
  }
  deps.log(
    `\nCONVERGED: all ${after.plan.documents.length} documents re-plan as \`reuse\` at the same versions ` +
      `(${after.plan.counts.reuse} reuse, ${after.plan.counts.create} create, ${after.plan.counts["new-version"]} new-version, ${after.plan.counts.publish} publish).`,
  );
  deps.log(
    `\nAPPLIED: ${applied.counts.authored} authored · ${applied.counts.published} published · ${applied.counts.unchanged} unchanged.`,
  );
  return BACKFILL_EXIT_CODE.ok;
}
