import { readFileSync } from "node:fs";
import { PERMISSIONS } from "@noname/auth";
import { commerceEvidencePermissions } from "@noname/verticals/commerce/evidence";
import { describe, expect, it } from "vitest";

/**
 * VER-03, item 3: the evidence domain's `permissionsByRecordType`/`permissionsBySubjectType` listed four commerce record
 * types and two commerce subject types inside `bootstrap.ts`, so core named the vertical's rows and a new commerce record
 * needed a core edit to become readable.
 */
describe("commerce evidence permissions", () => {
  it("are owned by the vertical and cover its rows", () => {
    expect(Object.keys(commerceEvidencePermissions.recordTypes)).toEqual([
      "commerce.order.created",
      "commerce.order.cancelled",
      "commerce.order.fulfilled",
      "commerce.payment.receipt",
    ]);
    expect(Object.keys(commerceEvidencePermissions.subjectTypes)).toEqual([
      "commerce.order",
      "commerce.payment",
    ]);
  });

  it("grant the orders permission, not the broad audit one", () => {
    for (const permission of Object.values(commerceEvidencePermissions.recordTypes)) {
      expect(permission).toBe(PERMISSIONS.COMMERCE_ORDERS_VIEW);
    }
  });

  it("leave core's composition free of commerce record types", () => {
    const bootstrap = readFileSync("packages/server/src/bootstrap.ts", "utf8");
    const evidenceBlock = bootstrap.slice(
      bootstrap.indexOf("permissionsByRecordType"),
      bootstrap.indexOf("permissionsBySubjectType"),
    );

    // The block is merged from the vertical now; a literal "commerce." here is the drift this finding records.
    expect(evidenceBlock).not.toMatch(/"commerce\./);
    expect(bootstrap).toContain("commerceEvidencePermissions.recordTypes");
  });
});
