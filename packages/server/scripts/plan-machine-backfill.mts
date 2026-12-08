#!/usr/bin/env tsx
/**
 * RFC-WORKFLOW-006 §7 step 2 — the **dry-run backfill plan over a real database**.
 *
 * The plan is pure (`planMachineBackfill`) and the read is a real table (`machine_definition_versions`, through
 * `createMachineDefinitionVersionReader`). This script is the operator's half: it reads, plans, runs the parity harness, and
 * prints the plan, the gates and the **machine-version → workflow-version mapping** — writing nothing.
 *
 * Gates (all must hold before the cutover): `refused === []`, `collisions === []`, parity green for every version. The exit
 * code is the gate: 0 when ok, 1 when any gate fails, 2 on a usage/environment error.
 *
 * It deliberately writes nothing and applies no migration: `plan.dryRun` is `true` by type and this module never imports a
 * writer. Re-running is safe and converges (a partial author/publish becomes a `publish`, never a second version).
 *
 * Usage:
 *   DATABASE_URL=postgres://… pnpm --dir packages/server plan:machine-backfill -- <orgId> [orgId…]
 */
import { createDatabase } from "../src/drizzle";
import { createMachineDefinitionVersionReader } from "../src/domains/machines/adapters/postgres";
import {
  formatBackfillReadResult,
  machineVersionMapping,
  planBackfillOverStores,
} from "../src/domains/workflows/backfill-plan";
import { createWorkflowPostgresStore } from "../src/domains/workflows/store";
import { COMMERCE_GUARD_TRANSLATIONS } from "../src/machine-migration";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is required");
  process.exit(2);
}

const orgIds = process.argv.slice(2).filter((argument) => !argument.startsWith("-"));
if (orgIds.length === 0) {
  console.error(
    "Usage: DATABASE_URL=… pnpm --dir packages/server plan:machine-backfill -- <orgId> [orgId…]",
  );
  process.exit(2);
}

const rollback = process.argv.includes("--rollback");
const db = createDatabase(url);

try {
  const result = await planBackfillOverStores(
    {
      sources: createMachineDefinitionVersionReader(db),
      targets: createWorkflowPostgresStore(db),
      guards: COMMERCE_GUARD_TRANSLATIONS,
    },
    orgIds,
  );

  console.log(formatBackfillReadResult(result));

  // The mapping on its own, machine-readable, so L30 can resolve "which workflow version serves cart v1" from this run
  // rather than from a query against a table that does not exist yet (RFC-006 §8: a persisted mapping is the alternative).
  console.log("\n--- mapping (json) ---");
  console.log(JSON.stringify(machineVersionMapping(result.plan), null, 2));

  if (rollback) {
    // The rollback of a dry run is "do nothing" — said explicitly, so nobody runs it expecting an undo.
    console.log("\n--rollback: a dry run writes nothing, so there is nothing to undo.");
  }

  if (!result.gates.ok) {
    console.error("\nGATES FAILED: the cutover must not proceed (see the gate line above).");
    process.exit(1);
  }
  console.log("\nGATES OK: refused none, collisions none, parity green for every version.");
} catch (error) {
  console.error(error);
  process.exit(1);
}
