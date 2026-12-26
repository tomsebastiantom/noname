import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const DRIZZLE = path.join(process.cwd(), "packages/server/drizzle");

/**
 * `drizzle-kit migrate` applies what `meta/_journal.json` lists, not what the directory contains. A migration file outside the journal is invisible: it never
 * runs, and the code that depends on it fails only at runtime. That happened to `0039` and `0040` in this session.
 */
describe("migration journal", () => {
  const files = fs
    .readdirSync(DRIZZLE)
    .filter((name) => /^\d{4}_.*\.sql$/.test(name))
    .map((name) => name.replace(/\.sql$/, ""))
    .sort();

  const journal = JSON.parse(fs.readFileSync(path.join(DRIZZLE, "meta", "_journal.json"), "utf8"));
  const tags = journal.entries.map((entry: { tag: string }) => entry.tag);

  it("journals every migration file", () => {
    expect(files.filter((file) => !tags.includes(file))).toEqual([]);
  });

  it("has a file for every journal entry", () => {
    expect(tags.filter((tag: string) => !files.includes(tag))).toEqual([]);
  });

  it("keeps the journal in ascending index order without gaps", () => {
    const idx = journal.entries.map((entry: { idx: number }) => entry.idx);
    expect(idx).toEqual(idx.map((_: number, position: number) => position));
  });

  it("keeps journal timestamps strictly increasing so Drizzle cannot skip a later migration", () => {
    // drizzle-orm applies journal entries whose `when` is greater than the last applied migration's
    // creation time. A branch migration generated earlier than a sibling's entry must raise its
    // `when` (or rebase) or it is silently skipped after the sibling is applied.
    const whens = journal.entries.map((entry: { when: number }) => entry.when);
    expect(whens.every((when: number) => typeof when === "number")).toBe(true);
    for (let index = 1; index < whens.length; index += 1) {
      expect(whens[index]).toBeGreaterThan(whens[index - 1]);
    }
  });

  it("has a snapshot for every journalled migration", () => {
    // drizzle-kit generate diffs schema.ts against meta/*_snapshot.json. A migration without a snapshot is invisible to the generator, so it re-emits the same
    // DDL as a new migration — which then cannot be applied, because the columns already exist.
    // Empty on purpose: 0039 and 0040 were backfilled, so there is no exception left to excuse. Anything added here needs its own justification.
    const HAND_WRITTEN_WITHOUT_SNAPSHOT = new Set<string>([]);

    const metaDir = path.join(DRIZZLE, "meta");
    const snapshots = new Set(
      fs
        .readdirSync(metaDir)
        .filter((name) => name.endsWith("_snapshot.json"))
        .map((name) => name.replace(/_snapshot\.json$/, "")),
    );

    const missing = journal.entries
      .map((entry: { tag: string }) => entry.tag)
      .filter(
        (tag: string) => !snapshots.has(tag.slice(0, 4)) && !HAND_WRITTEN_WITHOUT_SNAPSHOT.has(tag),
      );

    expect(missing).toEqual([]);
  });
});
