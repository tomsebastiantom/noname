import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { contentSnapshots, documents } from "./schema";

describe("document keyset indexes", () => {
  it("declares the asset and published-content keyset indexes on documents", () => {
    const names = getTableConfig(documents).indexes.map((entry) => entry.config.name);

    expect(names).toContain("documents_org_type_created_id_idx");
    expect(names).toContain("documents_org_type_status_env_created_id_idx");
  });

  it("declares the forms admin and workflow-token list keyset indexes on documents", () => {
    const names = getTableConfig(documents).indexes.map((entry) => entry.config.name);

    expect(names).toContain("documents_forms_admin_updated_id_idx");
    expect(names).toContain("documents_workflow_tokens_admin_list_idx");
  });

  it("declares the snapshot history keyset index", () => {
    const names = getTableConfig(contentSnapshots).indexes.map((entry) => entry.config.name);

    expect(names).toContain("content_snapshots_org_created_id_idx");
  });
});
