import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { workflows } from "./schema";

describe("workflow management keyset indexes", () => {
  it("declares the workflow list update-time/id order index", () => {
    const names = getTableConfig(workflows).indexes.map((entry) => entry.config.name);
    expect(names).toContain("workflows_org_updated_id_idx");
  });
});
