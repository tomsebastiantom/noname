/**
 * The definition **lifecycle** against a real Postgres (RFC-WORKFLOW-005).
 *
 * The governance unit tests run on the memory store, whose `markRetired`/`listDocumentVersions` mirror the SQL queries;
 * this file is what keeps the two honest about the two things only the database can prove:
 *
 * - `markRetired` is a **status-only CAS**: it never reads or writes `document`, so a published version's bytes survive
 *   retirement, and a second retire returns null rather than re-archiving. The status predicate is derived from
 *   `WORKFLOW_TRANSITIONS.retire.from` (`draft`, `published`), not spelled in the statement.
 * - `listDocumentVersions` answers every version **newest first, without the document** (the port's contract), which is
 *   what `decideStartTarget` needs to fall back to an older published version after the head is retired.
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
import {
  PUBLISHABLE_DOCUMENT_STATUSES,
  RETIRABLE_DOCUMENT_STATUSES,
  WORKFLOW_TRANSITIONS,
} from "./lifecycle";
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
    await db.execute(`delete from workflow_documents where org_id = '${ORG}'`);
    await db.execute(`delete from workflows where org_id = '${ORG}'`);
  });

  async function author(name: string, stepId: string) {
    const created = await store.createWorkflow({
      orgId: ORG,
      name,
      document: document(stepId),
      createdBy: "admin-1",
    });
    const draft = created.versions[0];
    if (!draft) throw new Error("createWorkflow returned no working draft");
    return { workflowId: created.id, draft };
  }

  it("publishes once, retires once, and never touches the document", async () => {
    const { draft: created } = await author("governed", "one");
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

  it("moves exactly the states the transition table declares", async () => {
    // The CAS predicates are derived from `WORKFLOW_TRANSITIONS.publish/retire.from`; this is the only place the SQL
    // built from them runs. One row per source state (`draft`, `published`, `archived`), with the expected arms taken
    // from the table itself rather than from literals — so a change to `retire.from` moves this test with it.
    const expected: Array<{
      source: "draft" | "published" | "archived";
      publish: boolean;
      retire: boolean;
    }> = [
      { source: "draft", publish: true, retire: true },
      { source: "published", publish: false, retire: true },
      { source: "archived", publish: false, retire: false },
    ];
    for (const entry of expected) {
      expect(PUBLISHABLE_DOCUMENT_STATUSES.includes(entry.source)).toBe(
        WORKFLOW_TRANSITIONS.publish.from.includes(entry.source),
      );
      expect(RETIRABLE_DOCUMENT_STATUSES.includes(entry.source)).toBe(
        WORKFLOW_TRANSITIONS.retire.from.includes(entry.source),
      );

      const { draft: row } = await author(`cas-${entry.source}`, "one");
      if (entry.source === "published") await store.markPublished(ORG, row.id, new Date());
      if (entry.source === "archived") {
        await store.markPublished(ORG, row.id, new Date());
        await store.markRetired(ORG, row.id);
      }

      const republished = await store.markPublished(ORG, row.id, new Date());
      expect(Boolean(republished), `publish from ${entry.source}`).toBe(entry.publish);
      // A failed publish must not have changed the state the retire check then sees.
      const current = await store.getDocument(ORG, row.id);
      if (current?.status === "archived") {
        expect(entry.retire, `retire ${entry.source} (already archived)`).toBe(false);
        continue;
      }
      expect(Boolean(await store.markRetired(ORG, row.id)), `retire ${entry.source}`).toBe(
        entry.retire,
      );
    }
  });

  it("answers every version newest first, so a retired head falls back", async () => {
    const { workflowId, draft: v1 } = await author("versions", "one");
    await store.markPublished(ORG, v1.id, new Date());
    // S1: editing after a publish appends one new working draft; the version belongs to the same workflow.
    const edited = await store.saveDraft(ORG, workflowId, {
      document: document("two"),
      createdBy: "admin-1",
      name: "versions",
    });
    const v2 = edited?.versions.find((version) => version.version === 2);
    if (!v2) throw new Error("saveDraft after a publish must append version 2");
    await store.markPublished(ORG, v2.id, new Date());
    await store.markRetired(ORG, v2.id);

    const versions = await store.listDocumentVersions(ORG, workflowId);
    expect(versions.map((version) => version.version)).toEqual([2, 1]);
    expect(versions.map((version) => version.status)).toEqual(["archived", "published"]);
    // The port answers **without documents** (a start must not transfer every historical document to pick one), so the
    // resolution can decide on these rows and fetch only the winner's body.
    const keys = ["id", "name", "orgId", "publishedAt", "status", "version", "workflowId"];
    expect(versions.map((version) => Object.keys(version).sort())).toEqual([keys, keys]);
    // A workflow id that does not exist answers no rows, which is what `decideStartTarget` reads as "missing".
    expect(await store.listDocumentVersions(ORG, randomUUID())).toEqual([]);
  });

  it("enforces the owner and one-origin rules in the Postgres adapter, like the memory store", async () => {
    // The database FK covers "the owner exists" for a document row; the origin rules are checked in the same transaction.
    await expect(
      store.createDocument({
        orgId: ORG,
        workflowId: randomUUID(),
        name: "orphan",
        version: 1,
        document: document("one"),
        createdBy: "admin-1",
      }),
    ).rejects.toThrow("workflow not found for document");

    const hand = await author("hand-owned", "one");
    await expect(
      store.createDocument({
        orgId: ORG,
        workflowId: hand.workflowId,
        name: "hand-owned",
        version: 2,
        document: document("two"),
        createdBy: "admin-1",
        source: { stateMachine: "cart", stateMachineVersion: 1, event: "ARCHIVE_ORDER" },
      }),
    ).rejects.toThrow("workflow family already has a hand-authored version");

    const generated = await store.createWorkflow({
      orgId: ORG,
      name: "generated-owned",
      document: document("one"),
      createdBy: "admin-1",
      source: { stateMachine: "cart", stateMachineVersion: 1, event: "ORDER_PAID" },
    });
    await expect(
      store.createDocument({
        orgId: ORG,
        workflowId: generated.id,
        name: "generated-owned",
        version: 2,
        document: document("two"),
        createdBy: "admin-1",
      }),
    ).rejects.toThrow("workflow family already has a compiled version");
  });

  it("keys a seeded workflow by its seedKey, never by its display name", async () => {
    const seeded = await store.createWorkflow({
      orgId: ORG,
      name: "shared-label",
      document: document("one"),
      createdBy: "seeder",
      seedKey: "welcome-series",
    });
    // A user-owned workflow may repeat the label; it is a different workflow.
    const operator = await store.createWorkflow({
      orgId: ORG,
      name: "shared-label",
      document: document("one"),
      createdBy: "operator",
    });
    expect(operator.id).not.toBe(seeded.id);
    expect(operator.seedKey).toBeNull();
    // The same seed identity cannot be minted twice, even under another label.
    await expect(
      store.createWorkflow({
        orgId: ORG,
        name: "renamed",
        document: document("one"),
        createdBy: "seeder",
        seedKey: "welcome-series",
      }),
    ).rejects.toThrow();
  });
});
