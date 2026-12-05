import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * D6 (B5 duplicate seams): a seam is a shape two runtimes must agree on, so it has exactly one definition.
 *
 * Both seams this guards were live and silently divergent:
 *  - the Automerge layout protocol existed as `client/src/editor/collab/automerge-spec.ts` and
 *    `server/src/domains/collab/automerge-spec.ts`, with different equality rules (`specValueEqual`
 *    versus `JSON.stringify`) and different exported sets, so a client and a server merge could take
 *    different code paths for the same edit;
 *  - `createServiceAccountToken` was re-spun inside `@noname/eval` while the same RFC 7523 exchange
 *    (and a third copy in `kernel/auth/zitadel/management.ts`) already existed in the server kernel,
 *    so a token-refresh fix had to be found in three places and the API graph reached a browser-facing
 *    eval barrel for a node-only credential.
 *
 * The failing case on the parent (`a0a82fce`) is the first assertion in each describe: the base tree
 * has two protocol modules, two spec-equal definitions and one token definition outside `@noname/auth`.
 * A re-appearing copy is the regression this file exists for; style follows
 * `domains/auth/http/fetch-wrapper-single-source.test.ts` (scan the repo, name the offenders).
 */
const ROOT = process.cwd();
const SCANNED = ["packages", "scripts"];
const COLLAB_HOME = "packages/collab/src/";
const SPEC_EQUAL_HOME = "packages/collab/src/spec-equal.ts";
const TOKEN_HOME = "packages/auth/src/service-account.ts";

function sourceFiles(dir: string, found: string[] = []): string[] {
  if (!fs.existsSync(dir)) return found;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith("."))
      continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, found);
    else if (/\.(?:ts|tsx|mts)$/.test(entry.name)) found.push(full);
  }
  return found;
}

const FILES = SCANNED.flatMap((dir) => sourceFiles(path.join(ROOT, dir)));

function relative(file: string): string {
  return path.relative(ROOT, file).replaceAll("\\", "/");
}

function read(file: string): string {
  return fs.readFileSync(file, "utf8");
}

/** Every exported operation of the one collab protocol module. */
const PROTOCOL_OPERATION =
  /export\s+(?:async\s+)?function\s+(?:specToAutomergeDoc|automergeDocToSpec|pushLocalSpec|reorderChildrenListOps|reparentChildrenListOps|detectCrossParentReparent|detectSingleParentChildrenReorder|applySpecTreeDiffToDraft|applyLocalSpecToDraft|pushLocalSpecChange|safePushLocalSpecChange|applyAutomergeSyncMessage|initialAutomergeSyncMessage)\b/;

/** Every export of the one service-account token module (ZITADEL RFC 7523 private_key_jwt). */
const TOKEN_OPERATION =
  /export\s+(?:async\s+)?function\s+(?:createServiceAccountToken|buildServiceAccountAssertion|requestServiceAccountToken|resetServiceAccountTokenCache)\b|export\s+type\s+ServiceAccountKey\b/;

describe("one automerge layout protocol", () => {
  it("is defined only in @noname/collab", () => {
    const offenders = FILES.filter((file) => PROTOCOL_OPERATION.test(read(file))).map(relative);

    expect(offenders.filter((file) => !file.startsWith(COLLAB_HOME))).toEqual([]);
    expect(offenders).toContain(`${COLLAB_HOME}automerge-spec.ts`);
  });

  it("has no same-named module on either side of the wire", () => {
    const offenders = FILES.filter((file) => path.basename(file) === "automerge-spec.ts").map(
      relative,
    );

    expect(offenders).toEqual([`${COLLAB_HOME}automerge-spec.ts`]);
  });

  it("is imported from the package, not a relative copy", () => {
    const offenders = FILES.filter(
      (file) =>
        !relative(file).startsWith(COLLAB_HOME) &&
        /from\s+["']\.\/automerge-spec["']/.test(read(file)),
    ).map(relative);

    expect(offenders).toEqual([]);
  });
});

describe("one spec equality rule", () => {
  it("is defined only in @noname/collab/spec-equal", () => {
    const offenders = FILES.filter((file) =>
      /export\s+function\s+specValueEqual\b/.test(read(file)),
    ).map(relative);

    expect(offenders).toEqual([SPEC_EQUAL_HOME]);
  });
});

describe("one service-account token helper", () => {
  it("is defined only in @noname/auth", () => {
    const offenders = FILES.filter((file) => TOKEN_OPERATION.test(read(file))).map(relative);

    expect(offenders).toEqual([TOKEN_HOME]);
  });

  it("is not re-exported through the @noname/eval barrel the API graph used to reach", () => {
    expect(read(path.join(ROOT, "packages/eval/src/index.ts"))).not.toMatch(
      /createServiceAccountToken|ServiceAccountKey/,
    );
  });

  it("stays out of the browser-safe @noname/auth barrel", () => {
    // The helper imports `node:crypto`; the client and the edge both import this barrel.
    expect(read(path.join(ROOT, "packages/auth/src/index.ts"))).not.toMatch(
      /service-account|createServiceAccountToken|ServiceAccountKey/,
    );
  });
});
