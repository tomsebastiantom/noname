#!/usr/bin/env tsx
/**
 * RFC-WORKFLOW-006 §13.4.1 — the **Postgres-backed estate measurement**: the cutover's semantic gate and cost gate on the real
 * database (L31 round 2; corrected in round 3 after a review found it could not pass its own occurrence gate).
 *
 * The in-process harness measured the document computer against the XState computer on a laptop. That harness is gone with the
 * XState path, and the question changed: after the cutover the document *is* the computer, so "does it agree with XState" has
 * no meaning. What this measures:
 *
 * 1. **the semantic gate** — for every declared `(state, event)` edge of every aggregate **version the tenant actually has**, on
 *    the real estate (published documents read through `createAggregateTypeVersionReader` + `createWorkflowPostgresStore`),
 *    the document's answer equals the definition's own declaration: `transitioned` to the declared target, and — for a
 *    guard-declared edge — `rejected` when the payment is mismatched.
 * 2. **the cost gate** — p95 latency against the **deployment ceiling** `2 × 14.8 × measuredWriteCostMs`, where the write cost
 *    is measured here, from a real INSERT round-trip (`estate-measure.ts` states the formula once). The in-process 70 ms bound
 *    is *not* applied: it measures a laptop with free writes, not this network.
 * 3. **a wiring check** — every compute persisted its run, under the occurrence key it was given. That is **true by
 *    construction** (one run per compute through the store), so it is reported as a wiring check; the *concurrency* property
 *    (two attempts racing one occurrence, one commit) is `domains/runtime/cutover-attempts.test.ts`'s and needs no database.
 *
 * **What it writes is purgeable and never counted as production history:** counted transition runs carry
 * `occurrenceKey = "measure:…"`; the 30 write-cost INSERTs carry `"measure-write-cost:…"` (a disjoint prefix) and are deleted
 * before the counted population is read. `--purge` removes the counted rows afterwards.
 *
 * Usage:
 *   DATABASE_URL=postgres://… pnpm --dir packages/server measure:runtime-estate-pg -- [orgId] [--org <orgId>] [--reps 20]
 *                                                                          [--purge] [--json]
 *   (the positional org id is the form the runbook uses; `--org` is accepted too)
 *
 * Exit contract: 0 = every gate passed, 1 = a gate failed, 2 = could not run.
 */
import "dotenv/config";
import { sql } from "drizzle-orm";
import { createDatabase } from "../src/drizzle";
import {
  createAggregateTypeVersionReader,
  type AggregateTypeVersionRowSource,
} from "../src/domains/runtime/adapters/postgres";
import { createDocumentTransitionComputer } from "../src/domains/workflows/document-computer";
import {
  type EstateProbe,
  measurementLikePattern,
  summariseEstateMeasure,
  writeCostLikePattern,
} from "../src/domains/workflows/estate-measure";
import { createAggregateTypeDocumentResolver } from "../src/domains/workflows/aggregate-type-version-map";
import { createWorkflowPostgresStore } from "../src/domains/workflows/store";
import { COMMERCE_GUARD_TRANSLATIONS } from "../src/guard-translations";

/** Real INSERT round-trips used to measure the deployment's write cost (the ceiling's only input). */
const WRITE_COST_SAMPLES = 30;
/** The context a cart's `awaiting_payment` carries, and the params a matching provider callback sends. */
const PAYMENT_CONTEXT = { checkoutAmount: 2500, checkoutCurrency: "CAD" };
const PAYMENT_PARAMS = { amount: 2500, currency: "CAD" };

function parseArgs(argv: readonly string[]): {
  org?: string;
  reps: number;
  purge: boolean;
  json: boolean;
  error?: string;
} {
  let org: string | undefined;
  let reps = 20;
  let purge = false;
  let json = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--purge") {
      purge = true;
      continue;
    }
    if (argument === "--json") {
      json = true;
      continue;
    }
    if (argument === "--org") {
      org = argv[index + 1];
      index += 1;
      continue;
    }
    if (argument === "--reps") {
      reps = Number(argv[index + 1]);
      index += 1;
      continue;
    }
    if (argument !== undefined && !argument.startsWith("--")) {
      org ??= argument;
      continue;
    }
    return { org, reps, purge, json, error: `unknown argument "${argument}"` };
  }
  if (!Number.isInteger(reps) || reps < 1 || reps > 500) {
    return { org, reps, purge, json, error: `--reps must be an integer 1..500 (got "${reps}")` };
  }
  return { org, reps, purge, json };
}

const parsed = parseArgs(process.argv.slice(2));
if (parsed.error) {
  console.error(parsed.error);
  process.exit(2);
}
const ORG = parsed.org ?? process.env.MEASURE_ORG ?? process.env.SHADOW_ORG ?? "398655937176469540";
const REPETITIONS = parsed.reps;
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is required");
  process.exit(2);
}

const db = createDatabase(url);
const store = createWorkflowPostgresStore(db);
const sources = createAggregateTypeVersionReader(db);
const resolver = createAggregateTypeDocumentResolver({
  sources,
  workflowDefinitions: store,
  guards: COMMERCE_GUARD_TRANSLATIONS,
  // No caching: the measurement reads the estate as it is and must see a publish that happened a second ago.
  ttlMs: 0,
  missRefreshMs: 0,
});
const computer = createDocumentTransitionComputer({ store, resolver });

/** Count the rows of a population, by `LIKE` pattern on the occurrence key (parameters, never string interpolation). */
async function countRuns(likePattern: string): Promise<number> {
  const rows = (await db.execute(
    sql`select count(*)::int as n from workflow_runs where org_id = ${ORG} and input->>'occurrenceKey' like ${likePattern}`,
  )) as unknown as { n?: number }[];
  return rows[0]?.n ?? 0;
}

async function countEvents(likePattern: string): Promise<number> {
  const rows = (await db.execute(
    sql`select count(*)::int as n from workflow_run_events where run_id in (
      select id from workflow_runs where org_id = ${ORG} and input->>'occurrenceKey' like ${likePattern}
    )`,
  )) as unknown as { n?: number }[];
  return rows[0]?.n ?? 0;
}

/** Delete a population (events first, then runs) — used for instrumentation before counting, and for `--purge`. */
async function deletePopulation(likePattern: string): Promise<{ runs: number; events: number }> {
  const events = await countEvents(likePattern);
  await db.execute(sql`
    delete from workflow_run_events where run_id in (
      select id from workflow_runs where org_id = ${ORG} and input->>'occurrenceKey' like ${likePattern}
    )
  `);
  const runs = await countRuns(likePattern);
  await db.execute(sql`
    delete from workflow_runs where org_id = ${ORG} and input->>'occurrenceKey' like ${likePattern}
  `);
  return { runs, events };
}

if (parsed.purge) {
  const purged = await deletePopulation(measurementLikePattern());
  console.log(`purged ${purged.runs} measurement run(s) and ${purged.events} event(s) for org ${ORG}`);
  await db.$client.end({ timeout: 5 });
  process.exit(0);
}

/* ------------------------------------------------------------------------------------------------
 * 1. The estate: every definition version the tenant has, and the documents that serve it.
 * ---------------------------------------------------------------------------------------------- */
const read: { rows: readonly AggregateTypeVersionRowSource[]; truncated: boolean } =
  await sources.listDefinitionVersions(ORG);
if (read.truncated) {
  console.error(
    "the definition-version read was truncated, so the estate is only partly visible; refusing to gate a partial estate",
  );
  await db.$client.end({ timeout: 5 });
  process.exit(2);
}
const publishedRows = (await db.execute(
  sql`select count(*)::int as n from workflow_definitions where org_id = ${ORG} and status = 'published'`,
)) as unknown as { n?: number }[];
const published = publishedRows[0]?.n ?? 0;

/** One declared edge of one definition version: the truth the document must reproduce. */
interface Edge {
  aggregate: string;
  version: number;
  state: string;
  event: string;
  target: string;
  /** The edge is guard-declared, so the same edge also has a refusal probe. */
  guarded: boolean;
  definition: AggregateTypeVersionRowSource["definition"];
}
const edges: Edge[] = [];
for (const row of read.rows) {
  for (const [state, node] of Object.entries(row.definition.states)) {
    for (const [event, transition] of Object.entries(node.on ?? {})) {
      edges.push({
        aggregate: row.name,
        version: row.version,
        state,
        event,
        target: transition.target,
        guarded: Boolean(transition.guard),
        definition: row.definition,
      });
    }
  }
}
if (edges.length === 0) {
  console.error(`no declared edges for org ${ORG}: nothing to measure (is the tenant seeded?)`);
  await db.$client.end({ timeout: 5 });
  process.exit(2);
}
console.log(
  `estate: org ${ORG} · ${read.rows.length} definition version(s) · ${edges.length} declared edge(s) · ${published} published document(s)`,
);
console.log(
  `this run writes ${edges.length * REPETITIONS} measured transition run(s) into org ${ORG}; purge them with --purge`,
);

/* ------------------------------------------------------------------------------------------------
 * 2. The measured write cost: a real INSERT round-trip, p95 — the ceiling's only input. These rows are
 *    instrumentation: they carry their own prefix and are deleted before the counted population is read.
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
    input: { occurrenceKey: `measure-write-cost:${index}:1` },
  });
  writeCosts.push(performance.now() - startedAt);
}
writeCosts.sort((left, right) => left - right);
const measuredWriteCostMs = writeCosts[Math.max(0, Math.ceil(writeCosts.length * 0.95) - 1)] ?? 0;
const purgedInstrumentation = await deletePopulation(writeCostLikePattern());
console.log(
  `measured write cost ${Math.round(measuredWriteCostMs * 100) / 100} ms/write (p95 of ${WRITE_COST_SAMPLES} INSERTs); ` +
    `deleted ${purgedInstrumentation.runs} instrumentation run(s) before counting`,
);

/* ------------------------------------------------------------------------------------------------
 * 3. Drive every edge, `REPETITIONS` times, through the production computer; plus a refusal probe per guarded edge.
 * ---------------------------------------------------------------------------------------------- */
const probes: EstateProbe[] = [];

for (const edge of edges) {
  for (let repetition = 0; repetition < REPETITIONS; repetition += 1) {
    const occurrenceKey = `measure:${edge.aggregate}-v${edge.version}-${edge.state}-${edge.event}-${repetition}:1`;
    const context = edge.state === "awaiting_payment" ? PAYMENT_CONTEXT : { seed: repetition };
    const params = edge.state === "awaiting_payment" ? PAYMENT_PARAMS : {};
    const startedAt = performance.now();
    const base = {
      edge: `${edge.aggregate} v${edge.version} ${edge.state} --${edge.event}--> ${edge.target}`,
      occurrenceKey,
      expected: { kind: "target" as const, target: edge.target },
    };
    try {
      const computed = await computer.compute({
        orgId: ORG,
        instanceId: occurrenceKey.slice(0, occurrenceKey.lastIndexOf(":")),
        expectedRevision: 1,
        definition: edge.definition,
        currentState: edge.state,
        context,
        event: edge.event,
        params,
        occurrenceKey,
      });
      const durationMs = performance.now() - startedAt;
      if (computed.status === "transitioned") {
        probes.push({ ...base, durationMs, answered: "transitioned", toState: computed.toState });
      } else if (computed.status === "rejected") {
        probes.push({ ...base, durationMs, answered: "rejected", reason: computed.reason });
      } else {
        probes.push({ ...base, durationMs, answered: "failed", error: computed.error });
      }
    } catch (error) {
      probes.push({
        ...base,
        durationMs: performance.now() - startedAt,
        answered: "threw",
        message: error instanceof Error ? error.message : String(error),
        missingDocument:
          error instanceof Error && /no published translated document/.test(error.message),
      });
    }
  }

  // The guard's refusal half: a guarded edge must refuse a mismatched payment, never take it.
  if (edge.guarded) {
    const occurrenceKey = `measure:${edge.aggregate}-v${edge.version}-${edge.state}-${edge.event}-refusal:1`;
    const startedAt = performance.now();
    const base = {
      edge: `${edge.aggregate} v${edge.version} ${edge.state} --${edge.event}--> (mismatched payment)`,
      occurrenceKey,
      expected: { kind: "refusal" as const },
    };
    try {
      const computed = await computer.compute({
        orgId: ORG,
        instanceId: occurrenceKey.slice(0, occurrenceKey.lastIndexOf(":")),
        expectedRevision: 1,
        definition: edge.definition,
        currentState: edge.state,
        context: PAYMENT_CONTEXT,
        event: edge.event,
        params: { amount: 1, currency: "CAD" },
        occurrenceKey,
      });
      const durationMs = performance.now() - startedAt;
      if (computed.status === "transitioned") {
        probes.push({ ...base, durationMs, answered: "transitioned", toState: computed.toState });
      } else if (computed.status === "rejected") {
        probes.push({ ...base, durationMs, answered: "rejected", reason: computed.reason });
      } else {
        probes.push({ ...base, durationMs, answered: "failed", error: computed.error });
      }
    } catch (error) {
      probes.push({
        ...base,
        durationMs: performance.now() - startedAt,
        answered: "threw",
        message: error instanceof Error ? error.message : String(error),
        missingDocument:
          error instanceof Error && /no published translated document/.test(error.message),
      });
    }
  }
}

/* ------------------------------------------------------------------------------------------------
 * 4. Read the counted population back and summarise (the arithmetic lives in `estate-measure.ts`).
 * ---------------------------------------------------------------------------------------------- */
const runs = await countRuns(measurementLikePattern());
const events = await countEvents(measurementLikePattern());
const summary = summariseEstateMeasure({ probes, runs, events, measuredWriteCostMs });

const report = {
  org: ORG,
  typeVersions: read.rows.length,
  publishedDocuments: published,
  edges: edges.length,
  ...summary,
};

if (parsed.json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log("");
  console.log(
    `transitions ${summary.transitions} · coverage ${edges.length}/${edges.length} edges · runs ${summary.runs} · ` +
      `distinct occurrences ${summary.distinctOccurrences} · inserted rows+events/transition ${summary.rowsPerTransition}`,
  );
  console.log(
    `latency p50 ${summary.latencyMs.p50} / p95 ${summary.latencyMs.p95} / max ${summary.latencyMs.max} ms · ` +
      `measured write cost ${summary.measuredWriteCostMs} ms/write · ceiling ${summary.ceilingMs} ms`,
  );
  console.log(
    `mismatch ${summary.mismatch} · unexpected rejections ${summary.unexpectedRejection} · ` +
      `guard refusals ${summary.guardRefusals} · failures ${summary.failure} · missing documents ${summary.noDocument}`,
  );
  console.log(
    "note: rows+events/transition is a ROW count; §13.3's 14.8 is a statement count (it includes updates), so they are not comparable",
  );
  console.log(
    "note: runs/occurrence is a wiring check, true by construction; the raced-attempt property is cutover-attempts.test.ts",
  );
  for (const [gate, passed] of Object.entries(summary.gates)) {
    console.log(`gate ${gate}: ${passed ? "ok" : "FAILED"}`);
  }
  for (const error of summary.errors.slice(0, 20)) console.log(`  · ${error}`);
  console.log(`purge with --purge (${summary.runs} run(s), ${summary.events} event(s) for org ${ORG})`);
  console.log(summary.ok ? "ESTATE GATES OK" : "ESTATE GATES FAILED");
}

await db.$client.end({ timeout: 5 });
process.exit(summary.ok ? 0 : 1);
