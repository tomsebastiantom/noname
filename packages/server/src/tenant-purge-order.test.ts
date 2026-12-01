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
  const source = readFileSync("packages/server/src/bootstrap.ts", "utf8");
  const start = source.indexOf("async function purgeTenant(");
  const end = source.indexOf("const tenantDirectory = createTenantDirectoryDomain({", start);
  const body = source.slice(start, end === -1 ? undefined : end).replace(/\s+/g, " ");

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
    const wiring = source.replace(/\s+/g, " ");
    // The write lives inside the transaction seam, which is where the delete is too.
    expect(wiring).toContain("commitControlStep:");
    expect(wiring).toContain("purgeState: state as unknown as Record<string, unknown>");
    // And the status route reads it, distinguishing present / purged / unknown rather than answering one null for all three.
    expect(wiring).toContain("purgeStatus: async ({ orgId }) =>");
    expect(wiring).toContain('tenant: "purged" as const');
  });
});
