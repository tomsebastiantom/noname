/**
 * The definition **lifecycle** against a real Postgres (RFC-WORKFLOW-005).
 *
 * The governance unit tests run on the memory store, whose `markRetired`/`listDefinitionsByName` are a re-statement of the
 * SQL queries; this file is what keeps the two honest about the two things only the database can prove:
 *
 * - `markRetired` is a **status-only CAS** (`status <> 'archived'`): it never reads or writes `document`, so a published
 *   version's bytes survive retirement, and a second retire returns null rather than re-archiving;
 * - `listDefinitionsByName` answers every version **newest first**, which is what `decideStartTarget` needs to fall back
 *   to an older published version after the head is retired.
 *
 * Skipped unless `DATABASE_URL` points at a live database with `db:migrate` applied — the repo's unit tests never touch a
 * database. Run:
 *
 *   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:5432/app \
 *     pnpm vitest run packages/server/src/domains/workflows/store-lifecycle.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import type { WorkflowDocument } from "./document";
import { createWorkflowPostgresStore } from "./store";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-workflows-lifecycle-${randomUUID()}`;

function document(stepId: string): WorkflowDocument {
  return {
    name: "governed",
    trigger: { event: "order.paid" },
    steps: [{ id: stepId, kind: "end", params: {} }],
  };
}

describe.skipIf(!databaseUrl)("workflow store: definition lifecycle", () => {
  let db: Database;
  let store: ReturnType<typeof createWorkflowPostgresStore>;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    store = createWorkflowPostgresStore(db);
  });

  afterAll(async () => {
    // The org id is unique per run, so a cleanup failure cannot poison another run.
    await db.execute(`delete from workflow_definitions where org_id = '${ORG}'`);
  });

  it("publishes once, retires once, and never touches the document", async () => {
    const created = await store.createDefinition({
      orgId: ORG,
      name: "governed",
      version: 1,
      document: document("one"),
      createdBy: "admin-1",
    });
    expect(created.status).toBe("draft");

    const published = await store.markPublished(ORG, created.id, new Date("2026-12-08T10:00:00Z"));
    expect(published?.status).toBe("published");

    const retired = await store.markRetired(ORG, created.id);
    expect(retired?.status).toBe("archived");
    // The document is byte-identical: retirement is a status, and the store's statement never names the column.
    expect(retired?.document).toEqual(created.document);

    // The CAS: a second retire has nothing to move.
    expect(await store.markRetired(ORG, created.id)).toBeNull();
    // And a retired version cannot be published again.
    expect(await store.markPublished(ORG, created.id, new Date())).toBeNull();
  });

  it("answers every version newest first, so a retired head falls back", async () => {
    const v1 = await store.createDefinition({
      orgId: ORG,
      name: "versions",
      version: 1,
      document: document("one"),
      createdBy: "admin-1",
    });
    const v2 = await store.createDefinition({
      orgId: ORG,
      name: "versions",
      version: 2,
      document: document("two"),
      createdBy: "admin-1",
    });
    await store.markPublished(ORG, v1.id, new Date());
    await store.markPublished(ORG, v2.id, new Date());
    await store.markRetired(ORG, v2.id);

    const versions = await store.listDefinitionsByName(ORG, "versions");
    expect(versions.map((version) => version.version)).toEqual([2, 1]);
    expect(versions.map((version) => version.status)).toEqual(["archived", "published"]);
    // A name that does not exist answers no rows, which is what `decideStartTarget` reads as "missing".
    expect(await store.listDefinitionsByName(ORG, "absent")).toEqual([]);
  });
});
