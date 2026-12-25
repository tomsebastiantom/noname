import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bindCollectionTeamEditors,
  grantTeamEditor,
  grantTeamPublisher,
  linkDocumentToStoreEditors,
} from "./keto-tuples";

const requests: unknown[] = [];

beforeEach(() => {
  requests.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.body) requests.push(JSON.parse(String(init.body)));
      return { ok: true, text: async () => "" } as unknown as Response;
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("demo scope Keto tuples", () => {
  it("writes org-scoped Collection, Team and Document objects", async () => {
    await bindCollectionTeamEditors("org-1", "marketing", "marketing-team");
    await grantTeamEditor("org-1", "marketing-team", "user-1");
    await grantTeamPublisher("org-1", "marketing-team", "user-2");
    await linkDocumentToStoreEditors("doc-1", "org-1");

    expect(requests).toEqual([
      {
        namespace: "Collection",
        object: "org-1:marketing",
        relation: "editors",
        subject_set: { namespace: "Team", object: "org-1:marketing-team", relation: "editors" },
      },
      {
        namespace: "Team",
        object: "org-1:marketing-team",
        relation: "editors",
        subject_id: "User:user-1",
      },
      {
        namespace: "Team",
        object: "org-1:marketing-team",
        relation: "publishers",
        subject_id: "User:user-2",
      },
      {
        namespace: "Document",
        object: "org-1:doc-1",
        relation: "editors",
        subject_set: { namespace: "Store", object: "org-1", relation: "editors" },
      },
    ]);
  });
});
