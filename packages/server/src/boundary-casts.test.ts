import { describe, expect, it } from "vitest";
import {
  countCasts,
  readAllowlist,
  totalCasts,
} from "../../../packages/client/tools/boundary-casts";

/**
 * CON-01's remaining work was prose — "the other ~296 routes still cast" — with no number anything could check, so a migrated
 * family could regress and a new cast could appear unseen.
 *
 * This is the counter, and it is honest about what it counts. The finding's unit is **server route registrations** (297) and
 * nothing enumerates those; what is countable is the client side — every read whose payload type is declared by cast
 * (`apiFetch<T>`, `apiFetchData<T>`, `unwrapData<T>`, `json() as X`), because a cast is precisely "the type claims the shape
 * and nothing checks it".
 *
 * Two versions of this counter were wrong before it was sound: the first counted only `apiFetch<` (so `apiFetchData<T>` and
 * `json() as X` were invisible), the second counted the generic *declarations* in `api.ts` as casts — 2 of its "casts" were
 * the cure. Shrinking this number is progress, not closure: it cannot say which of the 297 routes lack a contract.
 *
 * The guard lives here, in `packages/server/src`, because the counter is a Node tool outside the client's `rootDir`; the
 * server tsconfig excludes `*.test.ts`, and vitest runs this regardless.
 */
describe("client boundary casts", () => {
  const counts = countCasts();
  const allowed = readAllowlist();

  it("has no cast outside the allowlist", () => {
    const unlisted = Object.keys(counts).filter((file) => !(file in allowed));

    // A new casting read belongs in `apiFetchDataParsed` with a contract, or in the allowlist with a reason.
    expect(unlisted).toEqual([]);
  });

  it("does not change an allowlisted count", () => {
    const changed = Object.keys(counts)
      .filter((file) => file in allowed)
      .filter((file) => counts[file] !== allowed[file])
      .map((file) => `${file}: ${allowed[file]} → ${counts[file]}`);

    expect(changed).toEqual([]);
  });

  it("makes the allowlist shrink when a file stops casting", () => {
    const stale = Object.keys(allowed).filter((file) => !(file in counts));

    // `node scripts/boundary-casts.mts --write` regenerates the snapshot; a stale entry means the list is behind the code.
    expect(stale).toEqual([]);
  });

  it("reports the same total the snapshot was built from", () => {
    expect(totalCasts(counts)).toBe(totalCasts(allowed));
  });
});
