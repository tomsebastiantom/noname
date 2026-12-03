import { describe, expect, it } from "vitest";
import { remotePacksFor } from "./catalog-remotes";

/**
 * EXT-01: "a test asserts the client registers no remote extension in the default configuration." The default configuration is a manifest the server composes today —
 * and since the server stopped composing `private`, that is every manifest in the tree. The branch is kept for a future host decision, so it is pinned rather than
 * deleted: a manifest that names a pack still yields it.
 */
describe("remote extension packs", () => {
  it("registers nothing for the default configuration", () => {
    expect(
      remotePacksFor({ platform: { version: "1", hash: "init" }, extensions: [] } as never),
    ).toEqual([]);
    expect(remotePacksFor({ private: null })).toEqual([]);
  });

  it("still yields the pack when a manifest names one, so the host decision has a seam", () => {
    const pack = {
      name: "release",
      url: "https://cdn.example/pack.js",
      hash: "sha256:abc",
      version: "r_1",
    };

    expect(remotePacksFor({ private: pack })).toEqual([pack]);
  });
});
