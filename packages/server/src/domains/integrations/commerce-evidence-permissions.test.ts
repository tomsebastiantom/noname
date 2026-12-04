import { readFileSync } from "node:fs";
import { COMMERCE_PERMISSION_KEYS } from "@noname/verticals/commerce";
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
      expect(permission).toBe(COMMERCE_PERMISSION_KEYS.ORDERS_VIEW);
    }
  });

  it("leave core's composition free of commerce record types", () => {
    // The merge lives with the evidence routes since SRV-C-01; the property under test is unchanged:
    // core merges the vertical's maps instead of naming commerce rows itself.
    const evidenceRoutes = readFileSync("packages/server/src/routes/evidence.ts", "utf8");
    const evidenceBlock = evidenceRoutes.slice(
      evidenceRoutes.indexOf("permissionsByRecordType"),
      evidenceRoutes.indexOf("permissionsBySubjectType"),
    );

    // The block is merged from the vertical now; a literal "commerce." here is the drift this finding records.
    expect(evidenceBlock).not.toMatch(/"commerce\./);
    // VER-04 moved the source one step back: the routes take the map as a REQUIRED option, and bootstrap fills it from the vertical's manifest. Both halves are asserted, because
    // an optional option that silently merges nothing would reintroduce the very defect this test exists for.
    expect(evidenceBlock).toContain("options.evidencePermissions.recordTypes");
    expect(evidenceBlock).not.toContain("?:");
    const bootstrap = readFileSync("packages/server/src/bootstrap.ts", "utf8");
    expect(bootstrap).toContain("evidencePermissions: commerceStatic.evidencePermissions");
  });
});
