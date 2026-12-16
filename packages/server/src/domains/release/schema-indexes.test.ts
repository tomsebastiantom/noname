import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { releases } from "./schema";

describe("release keyset indexes", () => {
  it("declares the release list keyset", () => {
    const names = getTableConfig(releases).indexes.map((entry) => entry.config.name);

    expect(names).toContain("releases_org_created_id_idx");
  });
});
