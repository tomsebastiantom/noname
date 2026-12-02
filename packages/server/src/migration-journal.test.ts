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
});
