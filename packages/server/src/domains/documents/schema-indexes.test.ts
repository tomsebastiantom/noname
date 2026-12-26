import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { contentCollections, contentSnapshots, contentTeams, documents } from "./schema";

describe("document keyset indexes", () => {
  it("declares the asset and published-content keyset indexes on documents", () => {
    const names = getTableConfig(documents).indexes.map((entry) => entry.config.name);

    expect(names).toContain("documents_org_type_created_id_idx");
    expect(names).toContain("documents_org_type_status_env_created_id_idx");
    expect(names).toContain("documents_live_key_id_idx");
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

  it("declares C-collated keyset indexes for the team and collection catalog", () => {
    expect(getTableConfig(contentTeams).indexes.map((entry) => entry.config.name)).toContain(
      "content_teams_org_slug_c_idx",
    );
    expect(getTableConfig(contentCollections).indexes.map((entry) => entry.config.name)).toContain(
      "content_collections_org_slug_c_id_idx",
    );
  });

  it("declares the platform admin panel/route list, publication and path-family indexes", () => {
    const names = getTableConfig(documents).indexes.map((entry) => entry.config.name);

    expect(names).toContain("documents_platform_admin_panels_list_idx");
    expect(names).toContain("documents_platform_admin_panels_status_list_idx");
    expect(names).toContain("documents_platform_admin_routes_list_idx");
    expect(names).toContain("documents_platform_admin_routes_status_list_idx");
    expect(names).toContain("documents_platform_admin_panels_published_idx");
    expect(names).toContain("documents_platform_admin_routes_published_idx");
    expect(names).toContain("documents_admin_route_platform_path_unique");
    expect(names).toContain("documents_admin_route_tenant_path_unique");
  });
});
