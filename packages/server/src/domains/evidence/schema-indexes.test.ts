import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { evidenceAuditEvents, evidenceLinks, evidenceRecords } from "./schema";

const names = (table: Parameters<typeof getTableConfig>[0]) =>
  getTableConfig(table).indexes.map((entry) => entry.config.name);

describe("evidence keyset indexes", () => {
  it("declares the record and link list keysets", () => {
    expect(names(evidenceRecords)).toEqual(
      expect.arrayContaining([
        "evidence_records_org_recorded_id_idx",
        "evidence_records_org_type_recorded_id_idx",
        "evidence_records_org_subject_recorded_id_idx",
        "evidence_records_org_correlation_recorded_id_idx",
      ]),
    );
    expect(names(evidenceLinks)).toEqual(
      expect.arrayContaining([
        "evidence_links_org_from_created_id_idx",
        "evidence_links_org_to_created_id_idx",
      ]),
    );
  });

  it("declares the per-org and cross-org audit keysets", () => {
    expect(names(evidenceAuditEvents)).toEqual(
      expect.arrayContaining([
        "evidence_audit_org_recorded_id_idx",
        "evidence_audit_org_subject_recorded_id_idx",
        "evidence_audit_recorded_id_idx",
        "evidence_audit_action_recorded_id_idx",
        "evidence_audit_actor_recorded_id_idx",
        "evidence_audit_org_occurred_id_idx",
        "evidence_audit_org_subject_occurred_id_idx",
        "evidence_audit_occurred_id_idx",
        "evidence_audit_action_occurred_id_idx",
        "evidence_audit_actor_occurred_id_idx",
      ]),
    );
  });
});
