import { commerceMachineDefinitions } from "@noname/verticals/commerce/machines";
import { describe, expect, it } from "vitest";
import { type GuardTranslation, translateMachineDefinition } from "./translate";
import {
  type BackfillSource,
  type BackfillTarget,
  formatBackfillPlan,
  planMachineBackfill,
} from "./translate-backfill";

/**
 * A5b (L28) — the backfill plan is a **dry run by construction**: pure data in, data out, `dryRun: true` in the type.
 *
 * The L29 handoff is "read the definition versions, call this, print it, then execute the plan through the governance
 * lifecycle". These cases pin the three answers a migration needs (create / new-version / reuse) and the one it must
 * never take quietly (refuse).
 */

const COMMERCE_GUARDS: GuardTranslation[] = [
  // The real equivalence lives with the guard's owner (L29); the plan only needs *a* declaration to translate.
  { guard: "commerce.payment.matches-checkout", kind: "expression", expr: "true", unproven: true },
];

function sources(version = 1): BackfillSource[] {
  return commerceMachineDefinitions.map((definition) => ({
    orgId: "org-1",
    name: definition.name,
    version,
    definition: { ...definition, version },
  }));
}

describe("planning the machine → workflow backfill", () => {
  it("plans one document per machine event and never writes", () => {
    const plan = planMachineBackfill(sources(), [], { guards: COMMERCE_GUARDS });

    expect(plan.dryRun).toBe(true);
    expect(plan.sources).toBe(2);
    expect(plan.refused).toEqual([]);
    expect(plan.documents).toHaveLength(17);
    expect(plan.counts).toEqual({ create: 17, reuse: 0, "new-version": 0, refused: 0 });
    expect(plan.documents.every((document) => document.action === "create")).toBe(true);
    expect(plan.documents.filter((document) => document.machine === "cart")).toHaveLength(13);
  });

  it("is idempotent: a re-run against the published results reuses everything", () => {
    const first = planMachineBackfill(sources(), [], { guards: COMMERCE_GUARDS });
    const published: BackfillTarget[] = first.documents.map((document) => ({
      orgId: document.orgId,
      name: document.documentName,
      version: 1,
      fingerprint: document.fingerprint,
      published: true,
    }));
    const second = planMachineBackfill(sources(), published, { guards: COMMERCE_GUARDS });

    expect(second.counts).toEqual({ create: 0, reuse: 17, "new-version": 0, refused: 0 });
    expect(second.documents.every((document) => document.action === "reuse")).toBe(true);
    // A reused document carries no payload: there is nothing to author.
    expect(second.documents.every((document) => document.document === undefined)).toBe(true);
    expect(published).toHaveLength(17);
  });

  it("authors a new version when the stored document's content differs", () => {
    const published: BackfillTarget[] = [
      {
        orgId: "org-1",
        name: "cart-addtocart",
        version: 2,
        fingerprint: "stale",
        published: true,
      },
    ];
    const plan = planMachineBackfill(sources(), published, { guards: COMMERCE_GUARDS });
    const entry = plan.documents.find((document) => document.documentName === "cart-addtocart");

    expect(entry?.action).toBe("new-version");
    expect(entry?.reason).toContain("v3");
    expect(entry?.document).toBeDefined();
    expect(plan.counts["new-version"]).toBe(1);
  });

  it("refuses a definition it cannot express, with the code and the constructs", () => {
    const plan = planMachineBackfill(sources(), []);

    // The cart machine's guard has no declaration here: the plan says so instead of migrating the machine unguarded.
    expect(plan.refused).toHaveLength(1);
    expect(plan.refused[0]).toMatchObject({
      machine: "cart",
      machineVersion: 1,
      code: "unsupported_guard",
    });
    expect(plan.refused[0]?.constructs.join("; ")).toContain("commerce.payment.matches-checkout");
    expect(plan.documents.every((document) => document.machine !== "cart")).toBe(true);
    // The machine that *can* be translated still is: a refusal is per definition, not a whole-plan abort.
    expect(plan.documents).toHaveLength(4);
    expect(formatBackfillPlan(plan)).toContain("never skipped");
  });

  it("carries the declared model differences once, so the operator sees what changes", () => {
    const plan = planMachineBackfill(sources(), [], { guards: COMMERCE_GUARDS });
    const codes = plan.declaredDifferences.map((difference) => difference.code);

    expect(codes).toContain("run_per_transition");
    expect(new Set(codes).size).toBe(codes.length);
  });

  it("prints a plan an operator can read before anything is written", () => {
    const text = formatBackfillPlan(
      planMachineBackfill(sources(), [], { guards: COMMERCE_GUARDS }),
    );

    expect(text).toContain(
      "Backfill plan (dry run): 2 definition versions → 17 workflow documents",
    );
    expect(text).toContain("| create | cart-addtocart | cart/v1/addToCart |");
  });

  it("plans an older pinned version, not only the head", () => {
    const definition = commerceMachineDefinitions.find((entry) => entry.name === "cart");
    if (!definition) throw new Error("the cart definition must be seeded");
    const plan = planMachineBackfill(
      [
        { orgId: "org-1", name: "cart", version: 1, definition: { ...definition, version: 1 } },
        { orgId: "org-1", name: "cart", version: 2, definition: { ...definition, version: 2 } },
      ],
      [],
      { guards: COMMERCE_GUARDS },
    );

    expect(plan.documents).toHaveLength(26);
    expect(plan.documents.map((document) => document.identity)).toContain("cart/v1/addToCart");
    expect(plan.documents.map((document) => document.identity)).toContain("cart/v2/addToCart");
    // Two versions of the same event are two documents with different content, because the description pins the
    // version — which is what keeps a machine version ≙ one workflow version.
    const fingerprints = new Set(
      plan.documents
        .filter((document) => document.event === "addToCart")
        .map((document) => document.fingerprint),
    );
    expect(fingerprints.size).toBe(2);
  });
});

describe("the plan depends on the translator, not on its own copy of the rules", () => {
  it("agrees with a direct translation, event for event", () => {
    const definition = commerceMachineDefinitions.find((entry) => entry.name === "cart");
    if (!definition) throw new Error("the cart definition must be seeded");
    const translated = translateMachineDefinition(definition, { guards: COMMERCE_GUARDS });
    const plan = planMachineBackfill(
      [{ orgId: "org-1", name: "cart", version: 1, definition }],
      [],
      { guards: COMMERCE_GUARDS },
    );

    expect(plan.documents.map((document) => document.fingerprint).sort()).toEqual(
      translated.documents.map((entry) => entry.fingerprint).sort(),
    );
  });
});
