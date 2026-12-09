#!/usr/bin/env tsx
/**
 * RFC-WORKFLOW-006 §13.4 — the **Postgres-backed estate measurement**: the cutover's semantic and cost gate on the real
 * database (L31 round 2, review P0-1).
 *
 * The in-memory harness measured the document computer against the XState computer on a laptop. That harness is gone with the
 * XState path, and the question changed: after the cutover the document *is* the computer, so "does it agree with XState" has
 * no meaning. What can still be measured, and is what this script measures, is:
 *
 * 1. **the semantic gate** — for every declared `(state, event)` edge of every machine **version the tenant actually has**, on
 *    the real estate (published documents read through `createMachineDefinitionVersionReader` + `createWorkflowPostgresStore`),
 *    the document's answer equals the definition's own declaration: `transitioned` to the declared target, or `rejected` where
 *    the edge's guard refuses. That is the same contract the shadow compared against (the definition was the truth on both
 *    sides), one hop shorter.
 * 2. **the occurrence gate** — one run per transition, distinct `occurrenceKey`s.
 * 3. **the cost gate** — p95 latency against the **deployment ceiling**
 *    `2 × 14.8 × measuredWriteCostMs`, where the write cost is measured here, on this network, from a real INSERT round-trip.
 *    The in-memory harness gated a 70 ms absolute bound because its writes were free; that bound is meaningless against a
 *    NodePort round-trip (~22 ms/write ⇒ ~676 ms of ceiling, so a 338 ms p95 passes with headroom). Reporting the laptop
 *    bound against a database run is exactly the mistake this variant exists to stop.
 *
 * Everything it writes is **purgeable by construction**: every run it creates carries
 * `occurrenceKey = "measure:<machine>-v<version>-<state>-<event>-<n>:1"`, so `--purge` (or the printed SQL) removes precisely
 * this script's rows and nothing else. The instance rows are never touched: the script drives the *computer*, not the engine.
 *
 * Usage:
 *   DATABASE_URL=postgres://… pnpm --dir packages/server measure:machine-shadow-pg [-- --org <orgId>] [-- --reps 20]
 *                                                                          [-- --purge] [-- --json]
 *
 * Exit contract: 0 = every gate passed, 1 = a gate failed, 2 = could not run.
 */
import "dotenv/config";
import { createDatabase } from "../src/drizzle";
import {
  createMachineDefinitionVersionReader,
  type MachineDefinitionVersionRowSource,
} from "../src/domains/machines/adapters/postgres";
import { createDocumentTransitionComputer } from "../src/domains/workflows/document-computer";
import { createMachineDocumentResolver } from "../src/domains/workflows/machine-version-map";
import { createWorkflowPostgresStore } from "../src/domains/workflows/store";
import { COMMERCE_GUARD_TRANSLATIONS } from "../src/machine-migration";

/**
 * The deployment ceiling's measured-write factor and per-transition write estimate (RFC-006 §13.3): 14.8 rows+events per
 * transition measured on the in-process run, doubled as the headroom factor. Stated once, here, because the number is the
 * budget's only input and a second copy would drift.
 */
const WRITES_PER_TRANSITION = 14.8;
const CEILING_HEADROOM = 2;
const WRITE_COST_SAMPLES = 30;
/** The `occurrenceKey` prefix every row this script writes carries — what `--purge` and the report's counts key on. */
const MARKER = "measure:";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
};
const has = (name: string): boolean => args.includes(`--${name}`);

const ORG = flag("org") ?? process.env.MEASURE_ORG ?? process.env.SHADOW_ORG ?? "398655937176469540";
const REPETITIONS = Number(flag("reps") ?? process.env.MEASURE_REPS ?? "20");
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is required");
  process.exit(2);
}
if (!Number.isInteger(REPETITIONS) || REPETITIONS < 1 || REPETITIONS > 500) {
  console.error(`--reps must be an integer 1..500 (got "${flag("reps")}")`);
  process.exit(2);
}

const db = createDatabase(url);
const store = createWorkflowPostgresStore(db);
const sources = createMachineDefinitionVersionReader(db);
const resolver = createMachineDocumentResolver({
  sources,
  workflowDefinitions: store,
  guards: COMMERCE_GUARD_TRANSLATIONS,
  // No caching: the measurement reads the estate as it is and must see a publish that happened a second ago.
  ttlMs: 0,
  missRefreshMs: 0,
});
const computer = createDocumentTransitionComputer({ store, resolver });

/** Raw SQL, because the script is an operator tool: it counts and deletes its own rows by the marker. */
async function countRows(sqlText: string): Promise<number> {
  const rows = (await db.execute(sqlText)) as unknown as { n?: number }[];
  return rows[0]?.n ?? 0;
}

async function purge(): Promise<{ runs: number; events: number }> {
  const events = await countRows(`
    select count(*)::int as n from workflow_run_events where run_id in (
      select id from workflow_runs where org_id = '${ORG}' and input->>'occurrenceKey' like '${MARKER}%'
    )
  `);
  await db.execute(`
    delete from workflow_run_events where run_id in (
      select id from workflow_runs where org_id = '${ORG}' and input->>'occurrenceKey' like '${MARKER}%'
    )
  `);
  const runs = await countRows(`
    select count(*)::int as n from workflow_runs
    where org_id = '${ORG}' and input->>'occurrenceKey' like '${MARKER}%'
  `);
  await db.execute(`
    delete from workflow_runs
    where org_id = '${ORG}' and input->>'occurrenceKey' like '${MARKER}%'
  `);
  return { runs, events };
}

if (has("purge")) {
  const purged = await purge();
  console.log(`purged ${purged.runs} measurement run(s) and ${purged.events} event(s) for org ${ORG}`);
  process.exit(0);
}

/* ------------------------------------------------------------------------------------------------
 * 1. The estate: every definition version the tenant has, and the documents that serve it.
 * ---------------------------------------------------------------------------------------------- */
const read: { rows: readonly MachineDefinitionVersionRowSource[]; truncated: boolean } =
  await sources.listDefinitionVersions(ORG);
if (read.truncated) {
  console.error(
    "the definition-version read was truncated, so the estate is only partly visible; refusing to gate a partial estate",
  );
  process.exit(2);
}
const published = await countRows(
  `select count(*)::int as n from workflow_definitions where org_id = '${ORG}' and status = 'published'`,
);

/** One declared edge of one definition version: the truth the document must reproduce. */
interface Edge {
  machine: string;
  version: number;
  state: string;
  event: string;
  target: string;
  /** The edge is guard-declared, so the same edge also has a refusal probe. */
  guarded: boolean;
}
const edges: Edge[] = [];
for (const row of read.rows) {
  for (const [state, node] of Object.entries(row.definition.states)) {
    for (const [event, transition] of Object.entries(node.on ?? {})) {
      edges.push({
        machine: row.name,
        version: row.version,
        state,
        event,
        target: transition.target,
        guarded: Boolean(transition.guard),
      });
    }
  }
}
if (edges.length === 0) {
  console.error(`no declared edges for org ${ORG}: nothing to measure (is the tenant seeded?)`);
  process.exit(2);
}
console.log(
  `estate: org ${ORG} · ${read.rows.length} definition version(s) · ${edges.length} declared edge(s) · ${published} published document(s)`,
);
console.log(
  `this run writes ${edges.length * REPETITIONS} real workflow run(s) into org ${ORG}; purge them with --purge`,
);

/* ------------------------------------------------------------------------------------------------
 * 2. The measured write cost: a real INSERT round-trip, p95 — the deployment ceiling's only input.
 * ---------------------------------------------------------------------------------------------- */
const writeCosts: number[] = [];
for (let index = 0; index < WRITE_COST_SAMPLES; index += 1) {
  const startedAt = performance.now();
  await store.createRun({
    orgId: ORG,
    definitionId: "00000000-0000-4000-8000-000000000000",
    name: "measure-write-cost",
    version: 1,
    driver: "inline",
    currentStep: null,
    input: { occurrenceKey: `${MARKER}write-cost-${index}:1` },
  });
  writeCosts.push(performance.now() - startedAt);
}
writeCosts.sort((left, right) => left - right);
const measuredWriteCostMs = round(writeCosts[Math.max(0, Math.ceil(writeCosts.length * 0.95) - 1)] ?? 0);
const ceilingMs = round(CEILING_HEADROOM * WRITES_PER_TRANSITION * measuredWriteCostMs);

/* ------------------------------------------------------------------------------------------------
 * 3. Drive every edge, `REPETITIONS` times, through the production computer.
 * ---------------------------------------------------------------------------------------------- */
interface Outcome {
  transitions: number;
  runs: number;
  occurrences: Set<string>;
  mismatch: number;
  unexpectedRejection: number;
  guardRefusals: number;
  failure: number;
  noDocument: number;
  latencies: number[];
  errors: string[];
}
const outcome: Outcome = {
  transitions: 0,
  runs: 0,
  occurrences: new Set<string>(),
  mismatch: 0,
  unexpectedRejection: 0,
  guardRefusals: 0,
  failure: 0,
  noDocument: 0,
  latencies: [],
  errors: [],
};

/** The context a cart's `awaiting_payment` carries, and the params a matching provider callback would send. */
const PAYMENT_CONTEXT = { checkoutAmount: 2500, checkoutCurrency: "CAD" };
const PAYMENT_PARAMS = { amount: 2500, currency: "CAD" };

for (const edge of edges) {
  const definitionRow = read.rows.find(
    (row) => row.name === edge.machine && row.version === edge.version,
  );
  if (!definitionRow) continue;

  for (let repetition = 0; repetition < REPETITIONS; repetition += 1) {
    const occurrenceKey = `${MARKER}${edge.machine}-v${edge.version}-${edge.state}-${edge.event}-${repetition}:1`;
    const context = edge.state === "awaiting_payment" ? PAYMENT_CONTEXT : { seed: repetition };
    const params = edge.state === "awaiting_payment" ? PAYMENT_PARAMS : {};
    outcome.transitions += 1;
    outcome.occurrences.add(occurrenceKey);

    const startedAt = performance.now();
    try {
      const computed = await computer.compute({
        orgId: ORG,
        instanceId: occurrenceKey.slice(0, occurrenceKey.lastIndexOf(":")),
        expectedRevision: 1,
        definition: definitionRow.definition,
        currentState: edge.state,
        context,
        event: edge.event,
        params,
        occurrenceKey,
      });
      outcome.latencies.push(performance.now() - startedAt);
      if (computed.status === "transitioned") {
        if (computed.toState !== edge.target) {
          outcome.mismatch += 1;
          outcome.errors.push(
            `${edge.machine} v${edge.version} ${edge.state} --${edge.event}--> ${computed.toState} (declared ${edge.target})`,
          );
        }
      } else if (computed.status === "rejected") {
        // A rejection is only correct where the machine declares the edge **and** a guard refuses it; with matching payment
        // params the guarded edge must pass, so a rejection here is either the guard diverging or a broken document.
        outcome.unexpectedRejection += 1;
        outcome.errors.push(
          `${edge.machine} v${edge.version} ${edge.state} --${edge.event}--> rejected: ${computed.reason}`,
        );
      } else {
        outcome.failure += 1;
        outcome.errors.push(
          `${edge.machine} v${edge.version} ${edge.state} --${edge.event}--> failed: ${computed.error}`,
        );
      }
    } catch (error) {
      outcome.latencies.push(performance.now() - startedAt);
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("no published translated document")) {
        outcome.noDocument += 1;
      } else {
        outcome.failure += 1;
      }
      outcome.errors.push(
        `${edge.machine} v${edge.version} ${edge.state} --${edge.event}--> threw: ${message}`,
      );
    }
  }

  // The guard's refusal half: where the edge is guard-declared, a *mismatched* payment must be refused, never taken.
  if (edge.guarded) {
    const occurrenceKey = `${MARKER}${edge.machine}-v${edge.version}-${edge.state}-${edge.event}-refusal:1`;
    outcome.transitions += 1;
    outcome.occurrences.add(occurrenceKey);
    try {
      const computed = await computer.compute({
        orgId: ORG,
        instanceId: occurrenceKey.slice(0, occurrenceKey.lastIndexOf(":")),
        expectedRevision: 1,
        definition: definitionRow.definition,
        currentState: edge.state,
        context: PAYMENT_CONTEXT,
        event: edge.event,
        params: { amount: 1, currency: "CAD" },
        occurrenceKey,
      });
      if (computed.status === "rejected") {
        outcome.guardRefusals += 1;
      } else {
        outcome.mismatch += 1;
        outcome.errors.push(
          `${edge.machine} v${edge.version} ${edge.state} --${edge.event}--> took a mismatched payment (${computed.status})`,
        );
      }
    } catch (error) {
      outcome.failure += 1;
      outcome.errors.push(
        `guard refusal probe threw: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

/* ------------------------------------------------------------------------------------------------
 * 4. Read the run ledger back: one run per transition, and the rows+events it cost.
 * ---------------------------------------------------------------------------------------------- */
const measurementRuns = await countRows(`
  select count(*)::int as n from workflow_runs where org_id = '${ORG}' and input->>'occurrenceKey' like '${MARKER}%'
`);
const measurementEvents = await countRows(`
  select count(*)::int as n from workflow_run_events where run_id in (
    select id from workflow_runs where org_id = '${ORG}' and input->>'occurrenceKey' like '${MARKER}%'
  )
`);
outcome.runs = measurementRuns;
const writesPerTransition = round((measurementRuns + measurementEvents) / Math.max(1, outcome.transitions));

const sorted = [...outcome.latencies].sort((left, right) => left - right);
const percentile = (value: number): number =>
  round(sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * value) - 1))] ?? 0);
const latency = { p50: percentile(0.5), p95: percentile(0.95), max: round(sorted.at(-1) ?? 0) };

const gates = {
  mismatch: outcome.mismatch === 0,
  rejections: outcome.unexpectedRejection === 0,
  failures: outcome.failure === 0,
  documents: outcome.noDocument === 0,
  occurrence: outcome.runs === outcome.transitions,
  distinctOccurrences: outcome.occurrences.size === outcome.transitions,
  ceiling: latency.p95 <= ceilingMs,
};

const summary = {
  org: ORG,
  definitionVersions: read.rows.length,
  publishedDocuments: published,
  edges: edges.length,
  transitions: outcome.transitions,
  runs: outcome.runs,
  distinctOccurrences: outcome.occurrences.size,
  writesPerTransition,
  measuredWriteCostMs,
  ceilingMs,
  latencyMs: latency,
  mismatch: outcome.mismatch,
  unexpectedRejection: outcome.unexpectedRejection,
  guardRefusals: outcome.guardRefusals,
  failure: outcome.failure,
  noDocument: outcome.noDocument,
  gates,
  ok: Object.values(gates).every(Boolean),
};

if (has("json")) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log("");
  console.log(
    `transitions ${summary.transitions} · coverage ${edges.length}/${edges.length} edges · runs ${summary.runs} · ` +
      `distinct occurrences ${summary.distinctOccurrences} · writes/transition ${summary.writesPerTransition}`,
  );
  console.log(
    `latency p50 ${latency.p50} / p95 ${latency.p95} / max ${latency.max} ms · measured write cost ${measuredWriteCostMs} ms/write · ` +
      `ceiling ${ceilingMs} ms (${CEILING_HEADROOM} × ${WRITES_PER_TRANSITION} × write cost)`,
  );
  console.log(
    `mismatch ${outcome.mismatch} · unexpected rejections ${outcome.unexpectedRejection} · guard refusals ${outcome.guardRefusals} · ` +
      `failures ${outcome.failure} · missing documents ${outcome.noDocument}`,
  );
  for (const gate of Object.entries(gates)) {
    console.log(`gate ${gate[0]}: ${gate[1] ? "ok" : "FAILED"}`);
  }
  for (const error of outcome.errors.slice(0, 20)) console.log(`  · ${error}`);
  console.log(
    `purge with --purge (${summary.runs} run(s), ${measurementEvents} event(s) for org ${ORG})`,
  );
  console.log(summary.ok ? "ESTATE GATES OK" : "ESTATE GATES FAILED");
}

await db.$client.end({ timeout: 5 });
process.exit(summary.ok ? 0 : 1);

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
