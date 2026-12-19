import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { budgetEnvelopes, budgetLedger, budgetReservations, runRefs } from "./schema";

function indexNames(table: PgTable): string[] {
  return getTableConfig(table).indexes.flatMap((index) =>
    index.config.name ? [index.config.name] : [],
  );
}

function checkNames(table: PgTable): string[] {
  return getTableConfig(table).checks.map((check) => check.name);
}

describe("run-tree schema invariants", () => {
  it("declares one envelope per run and the parent-envelope lookup index", () => {
    expect(indexNames(budgetEnvelopes)).toEqual(
      expect.arrayContaining(["budget_envelopes_run_unique", "budget_envelopes_parent_idx"]),
    );
    expect(indexNames(budgetEnvelopes)).not.toContain("budget_envelopes_org_run_idx");
    expect(checkNames(budgetEnvelopes)).toEqual(
      expect.arrayContaining([
        "budget_envelopes_token_totals_check",
        "budget_envelopes_cost_totals_check",
      ]),
    );
  });

  it("guards reserve retries and ledger postings with unique keys", () => {
    expect(indexNames(budgetReservations)).toContain(
      "budget_reservations_envelope_idempotency_unique",
    );
    expect(indexNames(budgetReservations)).not.toContain("budget_reservations_envelope_idx");
    expect(indexNames(budgetLedger)).toContain("budget_ledger_reservation_kind_unique");
    expect(indexNames(budgetLedger)).toContain("budget_ledger_org_reservation_idx");
  });

  it("keeps the run snapshot nullable but type-checked, and constrains the tree vocabulary", () => {
    expect(checkNames(runRefs)).toEqual(
      expect.arrayContaining([
        "run_refs_kind_check",
        "run_refs_depth_check",
        "run_refs_channel_check",
        "run_refs_effective_caps_check",
      ]),
    );
  });
});
