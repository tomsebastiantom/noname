#!/usr/bin/env tsx
/**
 * RFC-WORKFLOW-006 §7 steps 2–3 — the backfill plan over a real database, **dry run by default**, `--apply` to publish.
 *
 * The plan is pure (`planMachineBackfill`) and the read is a real table (`machine_definition_versions`, through
 * `createMachineDefinitionVersionReader`). This script is the operator's half:
 *
 * - **dry run (default)**: read, plan, run the parity harness, print the plan, the gates and the
 *   **machine-version → workflow-version mapping** — writing nothing;
 * - **`--apply --operator <id>`**: the same dry run, then publish every planned document through RFC-005's lifecycle
 *   (author → publish, under the named human operator), then re-plan and require the converged answer (`reuse` everywhere).
 *   The gate is the exit code, and the re-plan is not optional: "exit 0" means "published **and** the plan now says reuse".
 *
 * **Exit contract** (owned and tested in `domains/workflows/backfill-cli.ts`, not here):
 *
 * | code | meaning |
 * |---|---|
 * | `0` | a plan was produced and every gate passed (dry run); or the documents were published and the re-plan converged (`--apply`) |
 * | `1` | a plan was produced and a gate failed; or the apply was refused/failed; or the re-plan did not converge |
 * | `2` | no verdict was reached: missing `DATABASE_URL`, no org argument, a usage error, or a read/plan failure |
 *
 * **This script always returns, and here is the mechanism.** `createDatabase` opens a `postgres` pool (`max: 10`); an open
 * pool keeps Node's event loop alive, so a script that only calls `process.exit()` on its failure paths hangs on success.
 * The first version of this file did exactly that (found by the coordinator's DB run: it printed `GATES OK` and never
 * returned). `runBackfillCli` now awaits the pool close in a `finally` on every path, and this file exits once, explicitly,
 * with the returned code — so neither a leaked handle nor a lazily-set `process.exitCode` decides when the command ends.
 *
 * Usage:
 *   DATABASE_URL=postgres://… pnpm --dir packages/server plan:machine-backfill -- <orgId> [orgId…]
 *   DATABASE_URL=postgres://… pnpm --dir packages/server plan:machine-backfill -- <orgId> [orgId…] \
 *     --apply --operator <operator-id>
 */
import { createDatabase } from "../src/drizzle";
import { createMachineDefinitionVersionReader } from "../src/domains/machines/adapters/postgres";
import { applyBackfillPlan } from "../src/domains/workflows/backfill-apply";
import { parseBackfillCliArgs, runBackfillCli } from "../src/domains/workflows/backfill-cli";
import { planBackfillOverStores } from "../src/domains/workflows/backfill-plan";
import { createWorkflowService } from "../src/domains/workflows/service";
import { createWorkflowPostgresStore } from "../src/domains/workflows/store";
import { COMMERCE_GUARD_TRANSLATIONS } from "../src/machine-migration";

const parsed = parseBackfillCliArgs(process.argv.slice(2), {
  DATABASE_URL: process.env.DATABASE_URL,
});
if (!parsed.ok) {
  console.error(parsed.message);
  process.exit(parsed.exitCode);
}

// `parseBackfillCliArgs` already refuses this pair; checked again here because the cast below depends on it, and a usage
// rule that exists only in the parser is one edit away from publishing under a nameless actor.
const operator = parsed.request.operator;
if (parsed.request.apply && !operator) {
  console.error("--apply requires --operator <id>");
  process.exit(2);
}

const db = createDatabase(process.env.DATABASE_URL as string);
const store = createWorkflowPostgresStore(db);
// The **normal definition service** (RFC-005's lifecycle): no writer beside it, no bypass. Its runner ports are empty on
// purpose — publishing validates a document, it does not execute one, so a send/export port here would only widen what a
// migration can do.
const service = createWorkflowService({ store, ports: {} });

const exitCode = await runBackfillCli({
  request: parsed.request,
  plan: (orgIds) =>
    planBackfillOverStores(
      {
        sources: createMachineDefinitionVersionReader(db),
        targets: store,
        guards: COMMERCE_GUARD_TRANSLATIONS,
      },
      orgIds,
    ),
  ...(parsed.request.apply
    ? {
        apply: (result) =>
          applyBackfillPlan({
            result,
            service,
            // A named human: `author`/`publish` list `human` only, and the service enforces the same table.
            actor: { kind: "human", id: operator as string },
            log: (line) => console.log(line),
          }),
      }
    : {}),
  // The close that used to be missing. `$client` is the drizzle handle on the postgres pool; the timeout is the sibling
  // scripts' idiom (`prove-document-history.mts`), so an unresponsive server cannot make the command hang either.
  close: () => db.$client.end({ timeout: 5 }),
  log: (line) => console.log(line),
  logError: (line) => console.error(line),
});

// Explicit, once, after the pool is closed: the code is the gate, and the process does not wait for an empty event loop.
process.exit(exitCode);
