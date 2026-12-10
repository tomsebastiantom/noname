import { describe, expect, it } from "vitest";
import {
  backfillActionForExisting,
  backfillActionForState,
  backfillObjectAction,
  decideMirroredPointer,
  parseAvatarBackfillArgs,
} from "./avatar-backfill";

/**
 * The pure decisions behind the deploy-critical backfill (H1 round 3).
 *
 * The script shell is deliberately thin; these tests are what the gate can prove without a live Postgres/ZITADEL:
 * `--org` without a value is an error (never "all tenants"), a malformed `--limit` is an error, a mirrored pointer is
 * copied only when its key still names this org/user/version, and an existing row is never overwritten.
 */

describe("parseAvatarBackfillArgs", () => {
  it("defaults to a dry run over all tenants with a bounded limit", () => {
    expect(parseAvatarBackfillArgs([])).toEqual({
      ok: true,
      args: {
        apply: false,
        orgIds: null,
        limit: 1000,
        offset: 0,
        allMembers: false,
        strict: false,
      },
    });
  });

  it("parses --apply, repeated --org and --limit", () => {
    expect(
      parseAvatarBackfillArgs(["--apply", "--org", "org-1", "--org", "org-2", "--limit", "25"]),
    ).toEqual({
      ok: true,
      args: {
        apply: true,
        orgIds: ["org-1", "org-2"],
        limit: 25,
        offset: 0,
        allMembers: false,
        strict: false,
      },
    });
  });

  it("parses --all-members as unbounded unless --limit is explicit", () => {
    expect(parseAvatarBackfillArgs(["--all-members"])).toEqual({
      ok: true,
      args: {
        apply: false,
        orgIds: null,
        limit: Number.MAX_SAFE_INTEGER,
        offset: 0,
        allMembers: true,
        strict: false,
      },
    });
    expect(parseAvatarBackfillArgs(["--all-members", "--limit", "10"])).toMatchObject({
      ok: true,
      args: { allMembers: true, limit: 10 },
    });
  });

  it("parses --offset and --strict for resumable, strict runs", () => {
    expect(parseAvatarBackfillArgs(["--offset", "50", "--strict"])).toMatchObject({
      ok: true,
      args: { offset: 50, strict: true },
    });
    expect(parseAvatarBackfillArgs(["--offset=7"])).toMatchObject({
      ok: true,
      args: { offset: 7 },
    });
  });

  it("supports the --org= and --limit= forms", () => {
    expect(parseAvatarBackfillArgs(["--org=org-1", "--limit=5"])).toEqual({
      ok: true,
      args: {
        apply: false,
        orgIds: ["org-1"],
        limit: 5,
        offset: 0,
        allMembers: false,
        strict: false,
      },
    });
  });

  it("errors when --org has no value, instead of treating it as all tenants", () => {
    expect(parseAvatarBackfillArgs(["--org"])).toMatchObject({ ok: false });
    expect(parseAvatarBackfillArgs(["--org", "--apply"])).toMatchObject({ ok: false });
    expect(parseAvatarBackfillArgs(["--org="])).toMatchObject({ ok: false });
    expect(parseAvatarBackfillArgs(["--org", "  "])).toMatchObject({ ok: false });
  });

  it("errors on a malformed, zero or negative --limit", () => {
    for (const value of ["0", "-1", "1.5", "ten", ""]) {
      expect(parseAvatarBackfillArgs(["--limit", value]), value).toMatchObject({ ok: false });
      expect(parseAvatarBackfillArgs([`--limit=${value}`]), value).toMatchObject({ ok: false });
    }
  });

  it("errors on a malformed or negative --offset", () => {
    for (const value of ["-1", "1.5", "ten", ""]) {
      expect(parseAvatarBackfillArgs(["--offset", value]), value).toMatchObject({ ok: false });
      expect(parseAvatarBackfillArgs([`--offset=${value}`]), value).toMatchObject({ ok: false });
    }
  });

  it("errors on an unknown argument", () => {
    expect(parseAvatarBackfillArgs(["--al"])).toMatchObject({ ok: false });
  });
});

describe("decideMirroredPointer", () => {
  it("copies a pointer whose key names this org, user and version", () => {
    expect(
      decideMirroredPointer("org-1", "user-1", {
        key: "avatars/v1/org-1/user-1/v1",
        version: "v1",
      }),
    ).toEqual({ kind: "copy", key: "avatars/v1/org-1/user-1/v1" });
  });

  it("skips a pointer that names another user/tenant/version", () => {
    expect(
      decideMirroredPointer("org-1", "user-1", {
        key: "avatars/v1/org-1/user-2/v1",
        version: "v1",
      }),
    ).toEqual({ kind: "skip", reason: "mismatch" });
  });

  it("skips a malformed version without throwing", () => {
    expect(
      decideMirroredPointer("org-1", "user-1", {
        key: "avatars/v1/org-1/user-1/v1",
        version: "v/1",
      }),
    ).toEqual({ kind: "skip", reason: "malformed" });
  });
});

describe("backfillObjectAction", () => {
  it("never inserts a pointer whose bytes are missing", () => {
    expect(backfillObjectAction(false)).toBe("skip-missing");
    expect(backfillObjectAction(true)).toBe("copy");
  });
});

describe("backfillActionForExisting", () => {
  it("never overwrites an existing row", () => {
    expect(backfillActionForExisting(true)).toBe("skip");
    expect(backfillActionForExisting(false)).toBe("copy");
  });
});

describe("backfillActionForState", () => {
  it("copies active, locked and suspended staff: only deactivation is offboarding", () => {
    expect(backfillActionForState("USER_STATE_ACTIVE")).toBe("copy");
    expect(backfillActionForState("USER_STATE_LOCKED")).toBe("copy");
    expect(backfillActionForState("USER_STATE_SUSPENDED")).toBe("copy");
  });

  it("skips a deactivated account: its metadata and bytes still exist, so copying would resurrect the photo", () => {
    expect(backfillActionForState("USER_STATE_INACTIVE")).toBe("skip-inactive");
  });

  it("treats deleted, initial, unspecified and unknown states as having no avatar to restore", () => {
    for (const state of [
      "USER_STATE_DELETED",
      "USER_STATE_INITIAL",
      "USER_STATE_UNSPECIFIED",
      null,
      undefined,
    ]) {
      expect(backfillActionForState(state), String(state)).toBe("skip-other");
    }
  });
});
