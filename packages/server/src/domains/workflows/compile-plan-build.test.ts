import { commerceStateMachines } from "@noname/verticals/commerce/aggregate-types";
import { describe, expect, it } from "vitest";
import { compileStateMachineDefinition } from "./compile";
import {
  buildCompilationPlan,
  type CompilationSource,
  type CompilationTarget,
  formatCompilationPlan,
  type PlannedDocument,
} from "./compile-plan-build";
import { COMMERCE_GUARD_TRANSLATIONS } from "./compile-test-helpers";

/**
 * A5b (L28) — the backfill plan is a **dry run by construction**: pure data in, data out, `dryRun: true` in the type.
 *
 * The L29 handoff is "read the definition versions, call this, print it, then execute the plan through the governance
 * lifecycle". These cases pin the four answers a migration needs (create / new-version / publish / reuse), the one it
 * must never take quietly (refuse), and the two round-3 review findings a per-source query got wrong: **two pinned
 * versions of one aggregate are two versions of one document**, not two creates, and a version authored but never
 * published must be **published**, not re-authored.
 */

const COMMERCE_GUARDS = COMMERCE_GUARD_TRANSLATIONS;

function cartDefinition(): NonNullable<ReturnType<typeof commerceStateMachines.find>> {
  const cart = commerceStateMachines.find((definition) => definition.name === "cart");
  if (!cart) throw new Error("the cart definition must be seeded");
  return cart;
}

function sources(version = 1): CompilationSource[] {
  return commerceStateMachines.map((definition) => ({
    orgId: "org-1",
    name: definition.name,
    version,
    definition: { ...definition, version },
  }));
}

function targetOf(document: PlannedDocument, published: boolean): CompilationTarget {
  return {
    orgId: document.orgId,
    workflowId: document.workflowId ?? `workflow-${document.stateMachine}-${document.event}`,
    version: document.version,
    fingerprint: document.fingerprint,
    published,
    draft: !published,
    source: document.source,
  };
}

describe("planning the aggregate → workflow backfill", () => {
  it("plans one document per aggregate event and never writes", () => {
    const plan = buildCompilationPlan(sources(), [], { guards: COMMERCE_GUARDS });

    expect(plan.dryRun).toBe(true);
    expect(plan.planVersion).toBe(2);
    expect(plan.sources).toBe(2);
    expect(plan.refused).toEqual([]);
    expect(plan.collisions).toEqual([]);
    expect(plan.documents).toHaveLength(17);
    expect(plan.counts).toEqual({
      create: 17,
      "new-version": 0,
      publish: 0,
      reuse: 0,
      refused: 0,
      collision: 0,
    });
    expect(plan.documents.every((document) => document.action === "create")).toBe(true);
    expect(plan.documents.every((document) => document.version === 1)).toBe(true);
    expect(plan.documents.filter((document) => document.stateMachine === "cart")).toHaveLength(13);
  });

  it("is idempotent: a re-run against the published results reuses everything", () => {
    const first = buildCompilationPlan(sources(), [], { guards: COMMERCE_GUARDS });
    const published: CompilationTarget[] = first.documents.map((document) =>
      targetOf(document, true),
    );
    const second = buildCompilationPlan(sources(), published, { guards: COMMERCE_GUARDS });

    expect(second.counts).toEqual({
      create: 0,
      "new-version": 0,
      publish: 0,
      reuse: 17,
      refused: 0,
      collision: 0,
    });
    expect(second.documents.every((document) => document.action === "reuse")).toBe(true);
    // A reused document carries no payload: there is nothing to author.
    expect(second.documents.every((document) => document.document === undefined)).toBe(true);
  });

  it("does not reuse identical content that carries another source version's provenance", () => {
    const first = buildCompilationPlan(sources(), [], { guards: COMMERCE_GUARDS });
    const firstDocument = first.documents[0];
    if (!firstDocument) throw new Error("the fixture must plan at least one document");
    const stored = first.documents.map((document) => targetOf(document, true));
    const [firstTarget] = stored;
    if (!firstTarget?.source) throw new Error("the fixture must carry provenance");
    // Same fingerprint, but the stored row was compiled from another state-machine version: reusing it would attribute
    // v1's artifact to v2 (and the compile-apply provenance check would refuse the whole plan).
    firstTarget.source = { ...firstTarget.source, stateMachineVersion: 2 };

    const second = buildCompilationPlan(sources(), stored, { guards: COMMERCE_GUARDS });
    expect(second.counts.reuse).toBe(first.documents.length - 1);
    expect(second.counts["new-version"]).toBe(1);
    const revised = second.documents.find(
      (document) =>
        document.stateMachine === firstDocument.stateMachine &&
        document.event === firstDocument.event,
    );
    expect(revised?.action).toBe("new-version");
    expect(revised?.source.stateMachineVersion).toBe(1);
  });

  it("plans two pinned versions of one aggregate as two versions of the same documents, not two creates", () => {
    const cart = cartDefinition();
    const plan = buildCompilationPlan(
      [
        { orgId: "org-1", name: "cart", version: 1, definition: { ...cart, version: 1 } },
        { orgId: "org-1", name: "cart", version: 2, definition: { ...cart, version: 2 } },
      ],
      [],
      { guards: COMMERCE_GUARDS },
    );

    // 13 names, each planned twice: v1 authored, v2 a new version of the same document.
    expect(plan.documents).toHaveLength(26);
    expect(plan.counts["new-version"]).toBe(13);
    expect(plan.counts.create).toBe(13);
    expect(plan.counts.reuse).toBe(0);

    const addToCart = plan.documents.filter(
      (document) => document.documentName === "cart-addtocart",
    );
    expect(
      addToCart.map((document) => [
        document.stateMachineVersion,
        document.action,
        document.version,
      ]),
    ).toEqual([
      [1, "create", 1],
      [2, "new-version", 2],
    ]);
    // Both rows name the version they would leave behind, not a constant "v1".
    expect(addToCart[1]?.reason).toContain("v2");

    // Versions are unique per (orgId, documentName) and strictly ascending in plan order: one name is one history.
    const seen = new Set<string>();
    for (const document of plan.documents) {
      const key = `${document.orgId}\u0000${document.documentName}\u0000${document.version}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
    // The last row per name is the resolution a caller would act on.
    const lastBy = new Map<string, string>();
    for (const document of plan.documents) lastBy.set(document.documentName, document.action);
    expect([...lastBy.values()].every((action) => action === "new-version")).toBe(true);
  });

  it("publishes a version that was authored but never published (a crash between author and publish)", () => {
    // The crash window is two writes: author succeeds, publish does not. The next run must not mint a v2 for content
    // that already exists at v1 — that is the convergence RFC-006 §4 D6 relies on.
    const first = buildCompilationPlan(sources(), [], { guards: COMMERCE_GUARDS });
    const authoredOnly: CompilationTarget[] = first.documents.map((document) =>
      targetOf(document, false),
    );
    const recovery = buildCompilationPlan(sources(), authoredOnly, { guards: COMMERCE_GUARDS });

    expect(recovery.counts.publish).toBe(17);
    expect(recovery.counts["new-version"]).toBe(0);
    expect(recovery.documents.every((document) => document.action === "publish")).toBe(true);
    expect(recovery.documents.every((document) => document.version === 1)).toBe(true);
    expect(recovery.documents[0]?.reason).toContain("never published");

    // Planning the same recovery twice converges: still publish, never a new version.
    const twice = buildCompilationPlan(sources(), authoredOnly, { guards: COMMERCE_GUARDS });
    expect(twice.counts.publish).toBe(17);
    expect(twice.documents.map((document) => document.version)).toEqual(
      recovery.documents.map((document) => document.version),
    );
  });

  it("authors a new version when the stored document's content differs", () => {
    const published: CompilationTarget[] = [
      {
        orgId: "org-1",
        workflowId: "workflow-cart-addtocart",
        version: 2,
        fingerprint: "stale",
        published: true,
        draft: false,
        // Generated workflows are matched by their event origin (identity Option A), not by the display label.
        source: {
          stateMachine: "cart",
          stateMachineVersion: 1,
          event: "addToCart",
        },
      },
    ];
    const plan = buildCompilationPlan(sources(), published, { guards: COMMERCE_GUARDS });
    const entry = plan.documents.find((document) => document.documentName === "cart-addtocart");

    expect(entry?.action).toBe("new-version");
    expect(entry?.version).toBe(3);
    expect(entry?.reason).toContain("v3");
    expect(entry?.document).toBeDefined();
    expect(plan.counts["new-version"]).toBe(1);
  });

  it("refuses a definition it cannot express, with the code and the constructs", () => {
    const plan = buildCompilationPlan(sources(), []);

    // The cart aggregate's guard has no declaration here: the plan says so instead of migrating the aggregate unguarded.
    expect(plan.refused).toHaveLength(1);
    expect(plan.refused[0]).toMatchObject({
      stateMachine: "cart",
      stateMachineVersion: 1,
      code: "unsupported_guard",
    });
    expect(plan.refused[0]?.constructs.join("; ")).toContain("commerce.payment.matches-checkout");
    expect(plan.documents.every((document) => document.stateMachine !== "cart")).toBe(true);
    // The aggregate that *can* be translated still is: a refusal is per definition, not a whole-plan abort.
    expect(plan.documents).toHaveLength(4);
    expect(formatCompilationPlan(plan)).toContain("never skipped");
  });

  it("plans two constructs with one display label as two workflows (labels are not identities)", () => {
    // `a` + event `b-cc` and `a-b` + event `cc` both slug to the label `a-b-cc`. Under identity Option A a shared label
    // is legal: each is its own generated workflow (different machine/event origin) and nothing is overwritten.
    const first: CompilationSource = {
      orgId: "org-1",
      name: "a",
      version: 1,
      definition: {
        name: "a",
        initial: "start",
        states: { start: { on: { "b-cc": { target: "done" } } }, done: { final: true } },
      },
    };
    const second: CompilationSource = {
      orgId: "org-1",
      name: "a-b",
      version: 1,
      definition: {
        name: "a-b",
        initial: "start",
        states: { start: { on: { cc: { target: "done" } } }, done: { final: true } },
      },
    };

    const plan = buildCompilationPlan([second, first], []);

    expect(plan.collisions).toEqual([]);
    expect(plan.counts.collision).toBe(0);
    const planned = plan.documents.filter((document) => document.documentName === "a-b-cc");
    expect(planned).toHaveLength(2);
    expect(planned.map((document) => document.identity).sort()).toEqual(["a-b/v1/cc", "a/v1/b-cc"]);
  });

  it("carries the declared model differences once, by code and detail", () => {
    const plan = buildCompilationPlan(sources(), [], { guards: COMMERCE_GUARDS });
    const keys = plan.declaredDifferences.map(
      (difference) => `${difference.code}\u0000${difference.detail}`,
    );

    expect(new Set(keys).size).toBe(keys.length);
    expect(plan.declaredDifferences.map((difference) => difference.code)).toContain(
      "run_per_transition",
    );
  });

  it("prints a plan an operator can read before anything is written", () => {
    const text = formatCompilationPlan(
      buildCompilationPlan(sources(), [], { guards: COMMERCE_GUARDS }),
    );

    expect(text).toContain(
      "Compilation plan v2 (dry run): 2 definition versions → 17 workflow documents",
    );
    expect(text).toContain("| create | cart-addtocart | v1 | cart/v1/addToCart |");
    expect(text).toContain("17 workflow documents");
  });

  it("agrees with a direct translation, event for event", () => {
    const cart = cartDefinition();
    const translated = compileStateMachineDefinition(cart, { guards: COMMERCE_GUARDS });
    const plan = buildCompilationPlan(
      [{ orgId: "org-1", name: "cart", version: 1, definition: cart }],
      [],
      { guards: COMMERCE_GUARDS },
    );

    expect(plan.documents.map((document) => document.fingerprint).sort()).toEqual(
      translated.documents.map((entry) => entry.fingerprint).sort(),
    );
  });
});
