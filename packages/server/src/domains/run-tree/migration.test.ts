import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  new URL("../../../drizzle/0018_run_tree_budget_envelopes.sql", import.meta.url),
  "utf8",
);

describe("0018 run-tree migration", () => {
  it("creates the shared registry, envelopes, reservations and ledger", () => {
    for (const table of ["run_refs", "budget_envelopes", "budget_reservations", "budget_ledger"]) {
      expect(migration).toContain(`CREATE TABLE "${table}"`);
    }
    expect(migration).toContain("budget_envelopes_token_totals_check");
    expect(migration).toContain("budget_ledger_reservation_kind_unique");
    expect(migration).toContain("budget_reservations_envelope_idempotency_unique");
    expect(migration).toContain("budget_ledger_org_reservation_idx");
    expect(migration).not.toContain("budget_envelopes_org_run_idx");
    expect(migration).not.toContain("budget_reservations_envelope_idx");
  });

  it("backfills existing workflow and agent ids without inventing an authority snapshot", () => {
    expect(migration).toMatch(
      /INSERT INTO run_refs[\s\S]*'workflow'[\s\S]*FROM workflow_runs w[\s\S]*ON CONFLICT \(id\) DO NOTHING;/,
    );
    expect(migration).toMatch(
      /INSERT INTO run_refs[\s\S]*'agent'[\s\S]*FROM agent_tasks t[\s\S]*ON CONFLICT \(id\) DO NOTHING;/,
    );
    expect(migration).toContain("effective_caps stays NULL");
    expect(migration).toContain("workflow_runs.actor_permissions is deliberately left untouched");
    expect(migration).toContain("cycle_min");
    expect(migration).toContain("topmost reachable same-org ancestor");
  });
});
