import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * SRV-ID-07: `purgeTenant` deleted the IdP org and the control-plane rows, but not the tenant's documents — so the `tenant_settings`
 * row that `/resolve/:slug` reads survived and the "purged" storefront kept serving.
 *
 * The order and the resumability now live in `domains/tenant-registry/purge-saga.ts` and are tested behaviourally there
 * (`purge-saga.test.ts`: batching, resume-after-IdP-failure, 404-as-success, audit before delete). What this file checks is that the
 * composition root actually delegates to it — a purge that stopped calling the saga would still type-check.
 */
describe("tenant purge wiring", () => {
  // The saga moved to routes/tenant-purge.ts and the directory wiring to routes/tenant-directory.ts (SRV-C-01),
  // so the check follows the code rather than the composition file.
  const source = readFileSync("packages/server/src/routes/tenant-purge.ts", "utf8");
  const directorySource = readFileSync("packages/server/src/routes/tenant-directory.ts", "utf8");
  const body = source.replace(/\s+/g, " ");

  it("runs the saga rather than a straight sequence", () => {
    expect(body).toContain("await runPurgeSaga(");
    expect(body).toContain("purgeComplete(state)");
  });

  it("supplies a batched documents delete, not one unbounded statement", () => {
    // The batch path must page by id and delete only the page it selected; `db.delete(documentsTable)` with no id filter is the
    // unbounded delete this row was about.
    expect(body).toContain("deleteDocumentsBatch");
    expect(body).toContain("inArray(");
    expect(body).toContain("documentsTable.id, rows.map((row) => row.id)");
    expect(body).toContain(".orderBy(documentsTable.id)");
    expect(body).toContain(".limit(limit)");
  });

  it("counts an already-deleted IdP org as success", () => {
    // This is the case that used to wedge the retry after a crash past the irreversible step.
    expect(body).toContain("isGone:");
    expect(body).toContain("already gone|not found");
  });

  it("records purge progress on the directory row and exposes it", () => {
    const wiring = `${source}\n${directorySource}`.replace(/\s+/g, " ");
    // The write lives inside the transaction seam, which is where the delete is too.
    expect(wiring).toContain("commitControlStep:");
    expect(wiring).toContain("purgeState: next as unknown as Record<string, unknown>");
    // And the status route reads it, distinguishing present / purged / unknown rather than answering one null for all three.
    expect(directorySource.replace(/\s+/g, " ")).toContain("purgeStatus: async ({ orgId }) =>");
    expect(wiring).toContain('tenant: "purged" as const');
  });

  it("removes the tenant's error issue catalog with the directory control step", () => {
    expect(body).toContain("errorIssuesTable");
    expect(body).toContain("delete(errorIssuesTable)");
    expect(body).toContain("eq(errorIssuesTable.orgId, tenantOrgId)");
  });
});
