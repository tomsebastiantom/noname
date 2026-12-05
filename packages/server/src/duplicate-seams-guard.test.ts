import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * D6 (B5 duplicate seams): a seam is a shape two runtimes must agree on, so it has exactly one definition.
 *
 * Both seams this guards were live and silently divergent:
 *  - the Automerge layout protocol existed as `client/src/editor/collab/automerge-spec.ts` and
 *    `server/src/domains/collab/automerge-spec.ts`, with different equality rules (`specValueEqual`
 *    versus `JSON.stringify`) and different exported sets, so a client and a server merge could take
 *    different code paths for the same edit;
 *  - the ZITADEL RFC 7523 exchange was re-spun five times: `@noname/eval`'s cached helper, the kernel's
 *    assertion builder, `management.ts`'s private `signAssertion`, `scripts/init/zitadel-oidc.ts` and
 *    `scripts/init/platform-accounts.ts`. A name match alone missed the last three (private helper,
 *    inline block, another private helper), so this file pins the **capability**, not just the name:
 *    which files may sign an RS256 assertion and post a `jwt-bearer` grant at all, with a stale-
 *    allowlist check so the list cannot rot into a no-op.
 *
 * The failing case on the parent (`a0a82fce`) is visible in every describe below. A re-appearing copy
 * is the regression this file exists for; style follows
 * `domains/auth/http/fetch-wrapper-single-source.test.ts` (scan the repo, name the offenders).
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");
const SELF = "packages/server/src/duplicate-seams-guard.test.ts";

/** Every root an agent or an operator can name a package/module from. */
const ROOTS = ["packages", "scripts", "apps", "config", "deploy"];
const SOURCE_FILE = /\.(?:ts|tsx|mts|cts|mjs|cjs|js)$/;
const TEST_FILE = /\.test\.(?:ts|tsx|mts|cts|mjs|cjs|js)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", ".wrangler"]);

const COLLAB_HOME = "packages/collab/src/";
const SPEC_EQUAL_HOME = "packages/collab/src/spec-equal.ts";
const TOKEN_HOME = "packages/auth/src/service-account.ts";
const TOKEN_SUBPATH = "@noname/auth/service-account";

/**
 * Files allowed to mint an RS256 service-account assertion. `fcm.ts` is a **provider adapter**
 * (Google service accounts, `oauth2.googleapis.com`), not a second ZITADEL implementation.
 */
const ASSERTION_SIGNER_ALLOWLIST = [
  TOKEN_HOME,
  "packages/server/src/domains/notifications/adapters/push/fcm.ts",
];

/** Files allowed to post a `jwt-bearer` grant at all (ZITADEL and Google alike). */
const JWT_BEARER_ALLOWLIST = [
  TOKEN_HOME,
  "packages/server/src/domains/notifications/adapters/push/fcm.ts",
];

/** Files allowed to post a ZITADEL `oauth/v2/token` jwt-bearer exchange — the one implementation. */
const ZITADEL_EXCHANGE_ALLOWLIST = [TOKEN_HOME];

/**
 * Packages allowed to import the Automerge runtime **directly**. The client is deliberately absent:
 * it reaches Automerge through `@noname/collab`, so the protocol stays a package boundary rather than
 * a direct dependency the editor can re-implement against.
 */
const AUTOMERGE_IMPORTERS = ["packages/collab/", "packages/server/"];

/** Packages that may name the node-only token subpath; anything else would drag it into a browser graph. */
const TOKEN_SUBPATH_CONSUMERS = [
  "packages/auth/",
  "packages/server/",
  "packages/cli/",
  "packages/eval/",
  "scripts/",
];

if (!fs.existsSync(path.join(ROOT, "pnpm-workspace.yaml"))) {
  throw new Error(
    `duplicate-seams guard: scan root ${ROOT} is not the repo root (run from the workspace, not a package)`,
  );
}

function sourceFiles(dir: string, found: string[] = []): string[] {
  if (!fs.existsSync(dir)) return found;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, found);
    else if (SOURCE_FILE.test(entry.name)) found.push(full);
  }
  return found;
}

const FILES = ROOTS.flatMap((dir) => sourceFiles(path.join(ROOT, dir)))
  .map((file) => path.relative(ROOT, file).replaceAll("\\", "/"))
  .filter((file) => file !== SELF);

const CONTENT = new Map<string, string>();

function read(relative: string): string {
  const cached = CONTENT.get(relative);
  if (cached !== undefined) return cached;
  const text = fs.readFileSync(path.join(ROOT, relative), "utf8");
  CONTENT.set(relative, text);
  return text;
}

function filesMatching(pattern: RegExp, { includeTests = true } = {}): string[] {
  return FILES.filter(
    (file) => (includeTests || !TEST_FILE.test(file)) && pattern.test(read(file)),
  );
}

function isUnder(file: string, prefix: string): boolean {
  return file.startsWith(prefix);
}

/** Every quoted module specifier in a file (static, dynamic, `vi.mock`, `require`). */
function specifiers(file: string): string[] {
  return [...read(file).matchAll(/["']([^"'\n]+)["']/g)].map((match) => match[1]!);
}

/**
 * Every exported *or private* definition of a protocol operation. The `(?:export\s+)?` is the point:
 * `management.ts`'s old `signAssertion` was private and a name rule requiring `export` never saw it.
 */
const PROTOCOL_OPERATION =
  /(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+(?:specToAutomergeDoc|automergeDocToSpec|pushLocalSpec|reorderChildrenListOps|reparentChildrenListOps|detectCrossParentReparent|detectSingleParentChildrenReorder|applySpecTreeDiffToDraft|applyLocalSpecToDraft|pushLocalSpecChange|safePushLocalSpecChange|applyAutomergeSyncMessage|initialAutomergeSyncMessage)\b/;

/** Every exported *or private* definition of the token helper or its key type. */
const TOKEN_OPERATION =
  /(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+(?:createServiceAccountToken|buildServiceAccountAssertion|requestServiceAccountToken|resetServiceAccountTokenCacheForTests|signAssertion)\b|(?:export\s+)?(?:interface\s+ServiceAccountKey\s*(?:\{|extends\b)|type\s+ServiceAccountKey\s*=)/;

const RSA_ASSERTION_SIGNER = /createSign\s*\(\s*["']RSA-SHA256["']\s*\)/;
const JWT_BEARER_GRANT = /urn:ietf:params:oauth:grant-type:jwt-bearer/;
const ZITADEL_TOKEN_URL = /\/oauth\/v2\/token\b/;
const PROTOCOL_SPECIFIER = /^.*automerge-spec(?:\.ts)?$/;

describe("the guard scans the repo, not one package's cwd", () => {
  it("resolves the workspace root and finds the seam files", () => {
    expect(fs.existsSync(path.join(ROOT, "pnpm-workspace.yaml"))).toBe(true);
    for (const root of ROOTS) expect(fs.existsSync(path.join(ROOT, root))).toBe(true);
    // `scripts/init` is the directory the first version of this guard missed.
    expect(FILES.some((file) => file.startsWith("scripts/init/"))).toBe(true);
    expect(FILES.some((file) => file.endsWith(".mjs"))).toBe(true);
  });
});

describe("one automerge layout protocol", () => {
  it("is defined only in @noname/collab, whether exported or private", () => {
    const offenders = filesMatching(PROTOCOL_OPERATION).filter(
      (file) => !isUnder(file, COLLAB_HOME),
    );

    expect(offenders).toEqual([]);
    expect(filesMatching(PROTOCOL_OPERATION)).toContain(`${COLLAB_HOME}automerge-spec.ts`);
  });

  it("has no same-named module on either side of the wire", () => {
    const offenders = FILES.filter(
      (file) => path.basename(file).startsWith("automerge-spec") && !isUnder(file, COLLAB_HOME),
    );

    expect(offenders).toEqual([]);
  });

  it("is imported by package name, not by any relative copy path", () => {
    // Catches `../collab/automerge-spec`, `./automerge-spec.ts`, `import(...)`, `vi.mock(...)` and
    // `require(...)` — every quoted specifier, in every scanned root. (No `from ` + path in this
    // comment: `test-imports-resolve.test.ts` reads raw text and would take it for a real import.)
    const offenders = FILES.filter(
      (file) =>
        !isUnder(file, COLLAB_HOME) &&
        specifiers(file).some((specifier) => PROTOCOL_SPECIFIER.test(specifier)),
    );

    expect(offenders).toEqual([]);
  });
});

describe("one spec equality rule", () => {
  it("is defined only in @noname/collab/spec-equal", () => {
    const offenders = filesMatching(
      /(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+specValueEqual\b/,
    ).filter((file) => file !== SPEC_EQUAL_HOME);

    expect(offenders).toEqual([]);
    expect(read(SPEC_EQUAL_HOME)).toMatch(/function\s+specValueEqual\b/);
  });
});

describe("one service-account token helper", () => {
  it("is defined only in @noname/auth, exported or private", () => {
    expect(filesMatching(TOKEN_OPERATION)).toEqual([TOKEN_HOME]);
  });

  it("is the only place that signs an RS256 service-account assertion", () => {
    const signers = filesMatching(RSA_ASSERTION_SIGNER, { includeTests: false });

    expect(signers.filter((file) => !ASSERTION_SIGNER_ALLOWLIST.includes(file))).toEqual([]);
    // A stale allowlist entry is a guard that silently stopped guarding.
    for (const file of ASSERTION_SIGNER_ALLOWLIST) {
      expect(RSA_ASSERTION_SIGNER.test(read(file))).toBe(true);
    }
  });

  it("is the only ZITADEL jwt-bearer exchange; FCM stays a provider adapter", () => {
    const exchanges = filesMatching(JWT_BEARER_GRANT, { includeTests: false });

    expect(exchanges.filter((file) => !JWT_BEARER_ALLOWLIST.includes(file))).toEqual([]);
    for (const file of JWT_BEARER_ALLOWLIST) {
      expect(JWT_BEARER_GRANT.test(read(file))).toBe(true);
    }

    const zitadel = exchanges.filter((file) => ZITADEL_TOKEN_URL.test(read(file)));
    expect(zitadel.filter((file) => !ZITADEL_EXCHANGE_ALLOWLIST.includes(file))).toEqual([]);
    for (const file of ZITADEL_EXCHANGE_ALLOWLIST) {
      expect(ZITADEL_TOKEN_URL.test(read(file))).toBe(true);
    }
  });

  it("is not re-exported through the @noname/eval barrel the API graph used to reach", () => {
    expect(read("packages/eval/src/index.ts")).not.toMatch(
      /createServiceAccountToken|ServiceAccountKey/,
    );
  });

  it("stays out of the browser-safe @noname/auth barrel", () => {
    // The helper imports `node:crypto`; the client and the edge both import this barrel.
    expect(read("packages/auth/src/index.ts")).not.toMatch(
      /service-account|createServiceAccountToken|ServiceAccountKey/,
    );
  });

  it("is named only by packages that run on Node, never by the client or the edge", () => {
    const named = filesMatching(new RegExp(TOKEN_SUBPATH));
    const offenders = named.filter(
      (file) => !TOKEN_SUBPATH_CONSUMERS.some((prefix) => isUnder(file, prefix)),
    );

    expect(offenders).toEqual([]);
    // Per-entry: a consumer that stopped naming the subpath is a stale allowlist row, not a pass.
    for (const prefix of TOKEN_SUBPATH_CONSUMERS) {
      expect(named.some((file) => isUnder(file, prefix))).toBe(true);
    }
  });
});

describe("the declared dependency arrows", () => {
  it("lets only the protocol package and the server import the Automerge runtime directly", () => {
    const importers = FILES.filter((file) =>
      specifiers(file).some((specifier) => /^@automerge\/automerge(?:\/|$)/.test(specifier)),
    );
    const offenders = importers.filter(
      (file) => !AUTOMERGE_IMPORTERS.some((prefix) => isUnder(file, prefix)),
    );

    expect(offenders).toEqual([]);
    // Per-entry: each declared arrow must still exist, so a rename cannot silently empty the rule.
    for (const prefix of AUTOMERGE_IMPORTERS) {
      expect(importers.some((file) => isUnder(file, prefix))).toBe(true);
    }
  });
});
