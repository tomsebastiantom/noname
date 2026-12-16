/**
 * The **apply path against a real database** (L30 round 2, P2: "no DB-gated apply test").
 *
 * Every other apply case runs over the memory store, which proves the *logic* and nothing about the SQL: a version row's
 * `status` transition, `next_version`, the fingerprint the plan compares, and the published-only pin the document computer
 * relies on are all adapter behaviour. This file runs the same two commands an operator runs — dry run, then
 * `--apply --operator` — against `state_machine_versions` and `workflow_documents`, and then asserts the converged
 * re-plan, which is the exit-code contract's whole point.
 *
 * Skipped unless `DATABASE_URL` points at a live database with `db:migrate` applied:
 *
 *   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:5432/app \
 *     pnpm vitest run packages/server/src/domains/workflows/backfill-apply.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { cartStateMachine } from "@noname/verticals/commerce/aggregate-types";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import { createStateMachineVersionReader } from "../runtime/adapters/postgres";
import { stateMachineVersions } from "../runtime/schema";
import { compileStateMachineDefinition } from "./compile";
import { applyCompilation } from "./compile-apply";
import { planCompilation } from "./compile-plan";
import { COMMERCE_GUARD_TRANSLATIONS } from "./compile-test-helpers";
import { workflowDocuments, workflows } from "./schema";
import { createWorkflowPostgresStore } from "./store";
import { createWorkflowTestService } from "./testing/author";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-apply-${randomUUID()}`;
const OPERATOR = { kind: "human" as const, id: "operator-l30-db" };

let db: Database;

describe.skipIf(!databaseUrl)("the apply path over the real store", () => {
  beforeAll(async () => {
    db = createDatabase(databaseUrl as string);
    // One stored aggregate definition version — what the reader the operator's command uses reads.
    await db.insert(stateMachineVersions).values({
      orgId: ORG,
      type: cartStateMachine.name,
      version: cartStateMachine.version ?? 1,
      definition: {
        name: cartStateMachine.name,
        initial: cartStateMachine.initial,
        states: cartStateMachine.states,
      },
    });
  });

  afterAll(async () => {
    if (!db) return;
    // FK order: versions → owning workflows (no runs were started by this test).
    await db.delete(workflowDocuments).where(eq(workflowDocuments.orgId, ORG));
    await db.delete(workflows).where(eq(workflows.orgId, ORG));
    await db.delete(stateMachineVersions).where(eq(stateMachineVersions.orgId, ORG));
    await db.$client.end({ timeout: 5 });
  });

  it("publishes every planned document through the service and converges to `reuse`", async () => {
    const target = createWorkflowPostgresStore(db);
    const plan = () =>
      planCompilation(
        {
          sources: createStateMachineVersionReader(db),
          targets: target,
          guards: COMMERCE_GUARD_TRANSLATIONS,
        },
        [ORG],
      );

    const before = await plan();
    expect(before.gates.ok).toBe(true);
    const documents = before.plan.documents.length;
    expect(documents).toBeGreaterThan(0);
    expect(before.plan.counts.create).toBe(documents);

    const service = createWorkflowTestService({ store: target, ports: {} });
    const applied = await applyCompilation({ result: before, service, actor: OPERATOR });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.counts.authored).toBe(documents);
    expect(applied.counts.published).toBe(documents);

    // Every row is published and answers the operator's id as its author.
    const rows = await target.listDocuments(ORG);
    expect(rows).toHaveLength(documents);
    expect(rows.every((row) => row.status === "published")).toBe(true);
    expect(rows.every((row) => row.createdBy === OPERATOR.id)).toBe(true);

    // The convergence gate: the same read, the same plan, every document `reuse` at the same version.
    const after = await plan();
    expect(after.gates.ok).toBe(true);
    expect(after.plan.counts.reuse).toBe(documents);
    expect(after.plan.counts.create).toBe(0);
    expect(after.plan.counts.publish).toBe(0);

    // And a second apply writes nothing.
    const second = await applyCompilation({ result: after, service, actor: OPERATOR });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.counts.authored).toBe(0);
    expect(second.counts.published).toBe(0);
    expect(second.counts.unchanged).toBe(documents);

    // The published-only pin the shadow (and the cutover) rely on: the store resolves the id for a published version.
    const translated = compileStateMachineDefinition(cartStateMachine, {
      guards: COMMERCE_GUARD_TRANSLATIONS,
    });
    const one = translated.documents[0];
    if (!one) throw new Error("the cart must translate at least one event");
    const published = rows.find((row) => row.name === one.document.name);
    expect(published).toBeDefined();
    expect(published?.version).toBe(1);
  }, 60_000);
});
