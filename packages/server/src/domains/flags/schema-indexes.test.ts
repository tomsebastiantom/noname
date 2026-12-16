import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { flagEvaluations, flags } from "./schema";

const names = (table: Parameters<typeof getTableConfig>[0]) =>
  getTableConfig(table).indexes.map((entry) => entry.config.name);

describe("flag keyset indexes", () => {
  it("declares the flag list and evaluation history keysets", () => {
    expect(names(flags)).toContain("flags_org_status_key_id_idx");
    expect(names(flagEvaluations)).toContain("flag_evals_flag_time_id_idx");
  });
});
