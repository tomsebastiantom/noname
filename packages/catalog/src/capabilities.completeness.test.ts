import { COMPONENT_PERMISSIONS } from "@noname/auth";
import { describe, expect, it } from "vitest";
import { adminComponentSchemas } from "./admin-components";

/**
 * The catalog is the only place that knows the full set of operator surfaces, so the completeness check lives here:
 * every admin component must be classified in `COMPONENT_PERMISSIONS` — including an explicit `{}` for "public".
 *
 * Rationale (RFC decision 17): an admin surface fails closed when unclassified, and this test turns "someone forgot"
 * into a red build instead of a panel that silently never appears (or, with the opposite default, one that appears for
 * everyone).
 */
describe("admin capability classification", () => {
  const components = Object.keys(adminComponentSchemas);

  it("has an admin registry to classify", () => {
    expect(components.length).toBeGreaterThan(10);
  });

  it("classifies every admin catalog component", () => {
    const unclassified = components.filter((type) => !(type in COMPONENT_PERMISSIONS));
    expect(unclassified).toEqual([]);
  });

  it("does not classify components that no longer exist", () => {
    // Extension panels classify their own components in `@noname/extensions/admin-panels`; this table is only the
    // platform's admin catalog.
    const known = new Set(components);
    const stale = Object.keys(COMPONENT_PERMISSIONS).filter((type) => !known.has(type));
    expect(stale).toEqual([]);
  });

  it("keeps structural surfaces public only where that is deliberate", () => {
    // Structural shells and self-service account surfaces carry no cross-tenant data of their own; every other admin
    // component must name at least one permission.
    const allowedPublic = new Set([
      "AdminShell",
      "AccessAdmin",
      "AccessTab",
      // The Agents workspace wrapper is structural like AccessAdmin: every tab route has its own permission rule.
      "AgentsAdmin",
      "LlmLimitsTabs",
      "LlmLimitTab",
      "IntegrationsTabs",
      "AdminTab",
      "AccountSecurityForm",
      // L59: the caller's own account page — self-service, like Account security.
      "AccountAdminForm",
      "AccountPage",
      // M3: the caller's own admin-UI language preference — self-service (self-only endpoints);
      // the card lives inside My account on both surfaces.
      "DisplayLanguageForm",
      "NoAccessPanel",
    ]);
    const publicComponents = components.filter((type) => {
      const rule = COMPONENT_PERMISSIONS[type];
      return !rule || ((rule.all?.length ?? 0) === 0 && (rule.any?.length ?? 0) === 0);
    });
    for (const type of publicComponents) expect(allowedPublic.has(type)).toBe(true);
  });
});
