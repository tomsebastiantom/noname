import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * SRV-ID-07: `purgeTenant` deleted the IdP org and the control-plane rows, but not the tenant's documents — so the
 * `tenant_settings` row that `/resolve/:slug` reads survived and the "purged" storefront kept serving.
 *
 * The function is a closure inside `createApp`, so this checks the shape it must have: the data plane is deleted, and it
 * is deleted **before** the irreversible external call. (An integration test would need a database; the ordering and the
 * presence of the delete are what the finding is about.)
 */
describe("tenant purge", () => {
  const source = readFileSync("packages/server/src/bootstrap.ts", "utf8");
  const start = source.indexOf("async function purgeTenant(");
  const end = source.indexOf("\n  }", source.indexOf("return { purged: true };", start));
  const body = source.slice(start, end === -1 ? undefined : end);

  it("deletes the tenant's documents", () => {
    expect(body).toContain("db.delete(documentsTable)");
  });

  it("deletes the data plane before the irreversible IdP call", () => {
    const documents = body.indexOf("db.delete(documentsTable)");
    const idp = body.indexOf("deleteZitadelOrg(");
    expect(documents).toBeGreaterThan(-1);
    expect(idp).toBeGreaterThan(-1);
    // The old order deleted the IdP first, so a failure afterwards left rows with no org to explain them.
    expect(documents).toBeLessThan(idp);
  });

  it("still removes the control-plane rows", () => {
    expect(body).toContain("db.delete(tenantProvisioningTable)");
    expect(body).toContain("db.delete(tenantDirectoryTable)");
  });
});
