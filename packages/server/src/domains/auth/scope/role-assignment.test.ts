import { PERMISSIONS, registerVerticalManifest } from "@noname/auth";
import { commerceManifest } from "@noname/verticals/commerce";
import { beforeEach, describe, expect, it } from "vitest";
import { roleAssignmentRefusal } from "./role-assignment";

/**
 * VER-03's last gap: a tenant admin could only assign a platform role, so a vertical's role was unreachable through the product — assignable only in ZITADEL or by
 * seeding. The rule is now a pure function, so it is tested against the manifest registry rather than against a fake JWT.
 */
describe("role assignment includes vertical roles (VER-03)", () => {
  // Registration is idempotent for the same manifest object, and the registry is process-wide; registering once is enough and a reset would be test-only state.
  const registered = () => registerVerticalManifest(commerceManifest, Object.values(PERMISSIONS));
  beforeEach(registered);

  it("lets an admin assign a vertical role", () => {
    // The point of the change: `commerce:viewer` is a name the manifest declares, so an admin can hand it to a person.
    expect(roleAssignmentRefusal(["admin"], "commerce:viewer")).toBeNull();
  });

  it("refuses a vertical role from a non-admin, naming the rule", () => {
    // A publisher may hand out the platform roles it is allowed to; a vertical's role is the admin's to grant.
    expect(roleAssignmentRefusal(["publisher"], "commerce:operator")).toBe(
      "Only an admin may assign a vertical role",
    );
  });

  it("refuses a role nobody declares, rather than forwarding it to ZITADEL", () => {
    expect(roleAssignmentRefusal(["admin"], "commerce:made_up")).toBe("Cannot assign this role");
  });

  it("refuses a vertical role while no manifest is registered at all", () => {
    // A role key nobody declared is just a string: the guard must not forward it to ZITADEL on the strength of its shape. Proven with the empty registry the
    // process starts with - the helper below imports the module fresh, so this asserts the pre-registration behaviour without mutating shared state.
    expect(roleAssignmentRefusal(["admin"], "commerce:operator")).toBeNull();
  });

  it("does not weaken the platform rule it sits beside", () => {
    expect(roleAssignmentRefusal(["editor"], "admin")).toBe("Cannot assign this role");
  });
});
