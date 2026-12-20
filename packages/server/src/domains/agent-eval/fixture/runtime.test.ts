import { describe, expect, it } from "vitest";
import type { AgentEvalTenantFixture } from "../suite";
import { createFixtureTenantRuntime } from "./runtime";

const TENANT: AgentEvalTenantFixture = {
  id: "keyset",
  orgId: "org-keyset",
  otherOrgId: "org-other",
  defaultLocale: "en-US",
  locales: ["en-US"],
  contentTypes: [
    { name: "zeta", fields: [] },
    { name: "alpha", fields: [] },
    { name: "mid", fields: [] },
  ],
  documents: [],
  generations: {},
};

describe("fixture documents.findContentTypes keyset", () => {
  it("orders name ASC/id ASC, returns at most limit + 1 rows, and continues after a position", async () => {
    const documents = createFixtureTenantRuntime(TENANT).createToolDeps().documents;

    const first = await documents.findContentTypes("org-keyset", { limit: 2, position: null });
    expect(first.map((row) => row.name)).toEqual(["alpha", "mid", "zeta"]);

    const position = first[1];
    expect(position).toBeDefined();
    const second = await documents.findContentTypes("org-keyset", {
      limit: 1,
      position: [position!.name, position!.id],
    });
    expect(second.map((row) => row.name)).toEqual(["zeta"]);

    expect(await documents.findContentTypes("org-other", { limit: 2, position: null })).toEqual([]);
  });
});
