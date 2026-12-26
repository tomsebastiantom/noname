import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `llm` is a leaf domain (RFC boundary analysis section 5.3, plan v3).
 *
 * Allowlist model (review P2-12): a non-test file under `domains/llm/**` may import only
 *
 * - its own modules (inside `domains/llm/`);
 * - `kernel/*` (ports/errors/runtime helpers);
 * - `platform/swallowed` (observability helper used by every domain);
 * - `@noname/contracts` (wire vocabulary);
 * - adapter-only libraries: `drizzle-orm`/`drizzle-orm/pg-core` and the server `drizzle` handle in
 *   `adapters/**` / `schema.ts` / `seed-store.ts`; `ai`/`@ai-sdk/*` only in
 *   `runtime/adapters/ai-sdk.ts`.
 *
 * Anything else — including `agent`, `ai-generation`, `run-tree`, `secrets`, `integrations`,
 * `documents` and any other sibling domain — is a violation. The scan covers static `from` imports
 * and re-exports, side-effect imports, `import()` (a non-literal specifier is itself a violation)
 * and `require()`.
 *
 * The HTTP adapter layer (`domains/llm/http/**`, L2) is the one documented exception: like every
 * other domain's HTTP module it imports the framework (`hono`), the permission vocabulary
 * (`@noname/auth`), the repository HTTP helpers (`platform/acting-org`, `platform/parse-body`,
 * `platform/org`, `platform/site-id`) and the shared auth guard entry point
 * (`domains/auth/http/middleware`). It still may not import `agent`, `ai-generation`, `run-tree`,
 * `secrets`, `integrations`, `documents`, `evidence` or any other sibling's files — the audit sink
 * is injected structurally by the composition root instead.
 */

const REPO_ROOT = process.cwd();
const SERVER_SRC = resolve(REPO_ROOT, "packages/server/src");
const LLM_ROOT = resolve(SERVER_SRC, "domains/llm");
const HTTP_ROOT = resolve(LLM_ROOT, "http");
const COMPOSITION_ROOT = resolve(SERVER_SRC, "composition");
const SERVER_ALIAS = "@noname/server";
const AI_SDK_FILE = resolve(LLM_ROOT, "runtime/adapters/ai-sdk.ts");

/** Repository HTTP helpers the LLM HTTP adapter layer may use (never the core domain modules). */
const HTTP_ALLOWED_FILES = new Set([
  resolve(SERVER_SRC, "platform/acting-org.ts"),
  resolve(SERVER_SRC, "platform/parse-body.ts"),
  resolve(SERVER_SRC, "platform/org.ts"),
  resolve(SERVER_SRC, "platform/site-id.ts"),
  resolve(SERVER_SRC, "domains/auth/http/middleware.ts"),
]);

/** Framework/auth packages the LLM HTTP adapter layer may use. */
const HTTP_ALLOWED_PACKAGES = new Set(["hono", "@noname/auth"]);

function toPosix(path: string): string {
  return path.split(sep).join("/");
}

function isUnder(path: string, dir: string): boolean {
  return path === dir || path.startsWith(`${dir}${sep}`);
}

function isAdapterOwnedFile(file: string): boolean {
  const posix = toPosix(file);
  return (
    posix.includes("/adapters/") || posix.endsWith("/schema.ts") || posix.endsWith("/seed-store.ts")
  );
}

type ImportKind = "static" | "side-effect" | "dynamic" | "require";

interface FoundImport {
  specifier: string;
  kind: ImportKind;
  /** True when the call form (import()/require()) had no statically readable string literal. */
  dynamicNonLiteral?: boolean;
}

/** Strip comments so a prose mention of `from "..."` is never read as an import. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

/**
 * Positive-control fixtures are assembled from non-matching tokens so this test file's own source
 * does not look like an importer to the scanners it exercises (the composition guard scans
 * `**\/*.test.ts`, including this file, and would otherwise flag its own fixture text).
 */
const FIXTURE_FROM = `f${"rom"}`;
const FIXTURE_IMPORT = `im${"port"}`;
const FIXTURE_REQUIRE = `requ${"ire"}`;
const FIXTURE_EXPORT = `exp${"ort"}`;

function fixtureStaticImport(binding: string, specifier: string): string {
  return `${FIXTURE_IMPORT} ${binding} ${FIXTURE_FROM} "${specifier}";`;
}

function fixtureSideEffectImport(specifier: string): string {
  return `${FIXTURE_IMPORT} "${specifier}";`;
}

function fixtureExportFrom(binding: string, specifier: string): string {
  return `${FIXTURE_EXPORT} ${binding} ${FIXTURE_FROM} "${specifier}";`;
}

function fixtureDynamicImport(specifier: string): string {
  return `const x = await ${FIXTURE_IMPORT}("${specifier}");`;
}

function fixtureRequire(specifier: string): string {
  return `const y = ${FIXTURE_REQUIRE}("${specifier}");`;
}

function fixtureNonLiteralDynamic(): string {
  return `const p = "./x"; ${FIXTURE_IMPORT}(p);`;
}

function fixtureNonLiteralRequire(): string {
  return `const q = "./y"; ${FIXTURE_REQUIRE}(q);`;
}

function collectImports(source: string): FoundImport[] {
  const text = withoutComments(source);
  const found: FoundImport[] = [];
  for (const match of text.matchAll(/\bfrom\s+["']([^"']+)["']/g)) {
    found.push({ specifier: match[1]!, kind: "static" });
  }
  for (const match of text.matchAll(/\bimport\s+["']([^"']+)["']/g)) {
    found.push({ specifier: match[1]!, kind: "side-effect" });
  }
  for (const match of text.matchAll(/\bimport\s*\(\s*(["'])([^"']+)\1\s*\)/g)) {
    found.push({ specifier: match[2]!, kind: "dynamic" });
  }
  for (const match of text.matchAll(/\brequire\s*\(\s*(["'])([^"']+)\1\s*\)/g)) {
    found.push({ specifier: match[2]!, kind: "require" });
  }
  // Dynamic calls whose argument is not a string literal cannot be verified against the allowlist.
  const dynamicCalls = (text.match(/\bimport\s*\(/g) ?? []).length;
  const dynamicLiterals = found.filter((entry) => entry.kind === "dynamic").length;
  for (let i = 0; i < dynamicCalls - dynamicLiterals; i += 1) {
    found.push({ specifier: "<non-literal>", kind: "dynamic", dynamicNonLiteral: true });
  }
  const requireCalls = (text.match(/\brequire\s*\(/g) ?? []).length;
  const requireLiterals = found.filter((entry) => entry.kind === "require").length;
  for (let i = 0; i < requireCalls - requireLiterals; i += 1) {
    found.push({ specifier: "<non-literal>", kind: "require", dynamicNonLiteral: true });
  }
  return found;
}

type Violation = { file: string; specifier: string; kind: ImportKind; reason: string };

/** Evaluate one import specifier against the allowlist (exported via the self-test below). */
function violationFor(file: string, entry: FoundImport): Violation | null {
  const { specifier, kind } = entry;
  const base = { file: toPosix(relative(REPO_ROOT, file)), specifier, kind };
  if (entry.dynamicNonLiteral) {
    return {
      ...base,
      reason: "dynamic import/require with a non-literal specifier cannot be verified",
    };
  }
  if (specifier.startsWith(".")) {
    const target = resolve(dirname(file), specifier);
    const candidates = [target, `${target}.ts`, join(target, "index.ts")];
    const isHttp = isUnder(file, HTTP_ROOT);
    const allowed = candidates.some(
      (candidate) =>
        isUnder(candidate, LLM_ROOT) ||
        isUnder(candidate, resolve(SERVER_SRC, "kernel")) ||
        candidate === resolve(SERVER_SRC, "platform/swallowed.ts") ||
        (candidate === resolve(SERVER_SRC, "drizzle.ts") && isAdapterOwnedFile(file)) ||
        (isHttp && HTTP_ALLOWED_FILES.has(candidate)),
    );
    if (allowed) return null;
    return {
      ...base,
      reason:
        "relative import leaves the llm domain (allowed: own modules, kernel/*, platform/swallowed, and for http/** the repository HTTP/auth helpers)",
    };
  }
  if (specifier === "@noname/contracts") return null;
  if (isUnder(file, HTTP_ROOT) && HTTP_ALLOWED_PACKAGES.has(specifier)) return null;
  if (specifier === "drizzle-orm" || specifier === "drizzle-orm/pg-core") {
    if (isAdapterOwnedFile(file)) return null;
    return {
      ...base,
      reason: "drizzle-orm is allowed only in adapters/**, schema.ts or seed-store.ts",
    };
  }
  if (specifier === "ai" || specifier === "@ai-sdk/anthropic" || specifier === "@ai-sdk/openai") {
    if (file === AI_SDK_FILE) return null;
    return { ...base, reason: "AI SDK packages are allowed only in runtime/adapters/ai-sdk.ts" };
  }
  return { ...base, reason: "not in the llm import allowlist" };
}

function violationsIn(file: string, source: string): Violation[] {
  const result: Violation[] = [];
  for (const entry of collectImports(source)) {
    const violation = violationFor(file, entry);
    if (violation) result.push(violation);
  }
  return result;
}

/** Test files are exempt from the production allowlist, but not from the leaf-domain seam. */
function compositionViolationsIn(file: string, source: string): Violation[] {
  const result: Violation[] = [];
  for (const entry of collectImports(source)) {
    const violation = (reason: string): Violation => ({
      file: toPosix(relative(REPO_ROOT, file)),
      specifier: entry.specifier,
      kind: entry.kind,
      reason,
    });
    if (entry.dynamicNonLiteral) {
      // A non-literal specifier cannot be checked against the composition seam; fail closed like the
      // production allowlist scanner does.
      result.push(
        violation("dynamic import/require with a non-literal specifier cannot be verified"),
      );
      continue;
    }
    if (entry.specifier.startsWith(".")) {
      const target = resolve(dirname(file), entry.specifier);
      const candidates = [target, `${target}.ts`, join(target, "index.ts")];
      if (candidates.some((candidate) => isUnder(candidate, COMPOSITION_ROOT))) {
        result.push(
          violation(
            "an llm test must not import the composition root; use a domain seam/test helper",
          ),
        );
      }
      continue;
    }
    // Non-relative aliases: the verticals tsconfig maps `@noname/server/*` to `server/src/*`, so a
    // test could reach composition through the alias even though the relative check above passed.
    const aliasedTarget =
      entry.specifier === SERVER_ALIAS
        ? SERVER_SRC
        : entry.specifier.startsWith(`${SERVER_ALIAS}/`)
          ? resolve(SERVER_SRC, entry.specifier.slice(SERVER_ALIAS.length + 1))
          : null;
    const compositionAlias =
      entry.specifier === "composition" ||
      entry.specifier.startsWith("composition/") ||
      entry.specifier.includes("/composition/") ||
      entry.specifier.endsWith("/composition");
    if (aliasedTarget !== null) {
      const candidates = [aliasedTarget, `${aliasedTarget}.ts`, join(aliasedTarget, "index.ts")];
      if (candidates.some((candidate) => isUnder(candidate, COMPOSITION_ROOT))) {
        result.push(violation("an llm test must not import the composition root through an alias"));
      }
      continue;
    }
    if (compositionAlias) {
      result.push(violation("an llm test must not import the composition root through an alias"));
    }
  }
  return result;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      out.push(...sourceFiles(path));
      continue;
    }
    if (path.endsWith(".ts") && !path.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

function testFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      out.push(...testFiles(path));
      continue;
    }
    if (path.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

describe("llm domain boundary (leaf domain, allowlist)", () => {
  it("every non-test llm file imports only the allowlisted modules", () => {
    const files = sourceFiles(LLM_ROOT);
    expect(files.length).toBeGreaterThan(10);
    const offenders: Violation[] = [];
    for (const file of files) {
      offenders.push(...violationsIn(file, readFileSync(file, "utf8")));
    }
    expect(offenders).toEqual([]);
  });

  it("does not import any other domain's adapters/ or files (explicit sibling check)", () => {
    const files = sourceFiles(LLM_ROOT);
    const offenders: string[] = [];
    const authGuard = resolve(SERVER_SRC, "domains/auth/http/middleware.ts");
    for (const file of files) {
      for (const entry of collectImports(readFileSync(file, "utf8"))) {
        if (!entry.specifier.startsWith(".")) continue;
        const target = resolve(dirname(file), entry.specifier);
        if (isUnder(target, resolve(SERVER_SRC, "domains")) && !isUnder(target, LLM_ROOT)) {
          // HTTP adapter files may import only the shared auth guard entry point; any other
          // sibling-domain file is a violation even for them.
          if (isUnder(file, HTTP_ROOT) && [target, `${target}.ts`].includes(authGuard)) {
            continue;
          }
          const domain = relative(resolve(SERVER_SRC, "domains"), target).split(sep)[0];
          offenders.push(`${toPosix(relative(REPO_ROOT, file))} -> ${domain}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("llm tests never import composition/** (the domain test seam is a domain module)", () => {
    const files = testFiles(LLM_ROOT);
    expect(files.length).toBeGreaterThan(10);
    const offenders: Violation[] = [];
    for (const file of files) {
      offenders.push(...compositionViolationsIn(file, readFileSync(file, "utf8")));
    }
    expect(offenders).toEqual([]);
  });

  it("positive control: the composition-import guard catches domain tests reaching into composition", () => {
    const serviceTest = resolve(LLM_ROOT, "service.test.ts");
    const up2 = "../..";
    const up3 = "../../..";
    expect(
      compositionViolationsIn(
        serviceTest,
        fixtureStaticImport("{ enqueueLlmRefreshOn }", `${up2}/composition/llm-refresh-queue`),
      ),
    ).not.toEqual([]);
    expect(
      compositionViolationsIn(
        resolve(HTTP_ROOT, "routes.test.ts"),
        fixtureStaticImport("{ enqueueLlmRefreshOn }", `${up3}/composition/llm-refresh-queue`),
      ),
    ).not.toEqual([]);
    expect(
      compositionViolationsIn(
        serviceTest,
        fixtureStaticImport("{ processLlmRefreshJob }", "./refresh-job"),
      ),
    ).toEqual([]);
    // Non-relative aliases (`@noname/server/*` -> server/src/*) and bare composition paths must not
    // bypass the guard.
    expect(
      compositionViolationsIn(
        serviceTest,
        fixtureStaticImport(
          "{ enqueueLlmRefreshOn }",
          `${SERVER_ALIAS}/composition/llm-refresh-queue`,
        ),
      ),
    ).not.toEqual([]);
    expect(
      compositionViolationsIn(
        serviceTest,
        fixtureStaticImport("type { LlmComposition }", `${SERVER_ALIAS}/composition/llm`),
      ),
    ).not.toEqual([]);
    expect(
      compositionViolationsIn(serviceTest, fixtureStaticImport("{ x }", "@/composition/llm")),
    ).not.toEqual([]);
    // A non-literal dynamic import/require cannot be verified, so it fails closed.
    expect(compositionViolationsIn(serviceTest, fixtureNonLiteralDynamic())).not.toEqual([]);
    expect(compositionViolationsIn(serviceTest, fixtureNonLiteralRequire())).not.toEqual([]);
    // Non-composition alias and package imports stay clean.
    expect(
      compositionViolationsIn(
        serviceTest,
        fixtureStaticImport("type { LlmService }", `${SERVER_ALIAS}/domains/llm/service`),
      ),
    ).toEqual([]);
    expect(
      compositionViolationsIn(serviceTest, fixtureStaticImport("{ describe }", "vitest")),
    ).toEqual([]);
  });

  it("positive control: the scanner catches forbidden static, side-effect, dynamic and require imports", () => {
    const file = resolve(LLM_ROOT, "service.ts");
    // Fixture source text is assembled by the helpers above: the boundary scanner must still parse
    // the resulting import forms, while this file's own source stays free of fixture import syntax.
    const up2 = "../..";
    const forbidden = [
      fixtureStaticImport("{ x }", `${up2}/agent/index`),
      fixtureStaticImport("type { X }", `${up2}/ai-generation/ports`),
      fixtureSideEffectImport("../../secrets/adapters/vault"),
      fixtureDynamicImport("../../../agent/tool-deps"),
      fixtureRequire("../../documents/ports"),
      fixtureStaticImport("{ z }", "drizzle-orm"),
      fixtureExportFrom("{ y }", `${up2}/run-tree`),
      fixtureStaticImport("{ Ai }", "@ai-sdk/openai"),
      fixtureNonLiteralDynamic(),
      fixtureNonLiteralRequire(),
    ];
    for (const source of forbidden) {
      expect(violationsIn(file, source), source).not.toEqual([]);
    }
    // And the negative control: allowed imports on the same file are clean.
    const allowed = [
      fixtureStaticImport("{ DomainError }", "../../kernel/errors/domain-error"),
      fixtureStaticImport("{ noteSwallowed }", "../../platform/swallowed"),
      fixtureStaticImport("type { LlmFunding }", "@noname/contracts"),
      fixtureStaticImport("{ llmError }", "./errors"),
      fixtureExportFrom("{ x }", "./selection"),
    ];
    expect(violationsIn(file, allowed.join("\n"))).toEqual([]);
    // The L2 HTTP adapter layer may use the framework, the permission vocabulary, the repository
    // HTTP helpers and the shared auth guard entry point — nothing else from a sibling domain.
    // The boundary scanner resolves these synthetic specifiers against the HTTP file.
    const httpFile = resolve(HTTP_ROOT, "routes.ts");
    for (const source of [
      fixtureStaticImport("{ Hono }", "hono"),
      fixtureStaticImport("{ PERMISSIONS }", "@noname/auth"),
      fixtureStaticImport("{ assertActingOrg }", "../../../platform/acting-org"),
      fixtureStaticImport("{ parseBody }", "../../../platform/parse-body"),
      fixtureStaticImport("{ requireAuthenticatedActor }", "../../auth/http/middleware"),
    ]) {
      expect(violationsIn(httpFile, source), source).toEqual([]);
    }
    for (const source of [
      fixtureStaticImport("{ Hono }", "hono"),
      fixtureStaticImport("{ PERMISSIONS }", "@noname/auth"),
      fixtureStaticImport("{ assertActingOrg }", "../../../platform/acting-org"),
      fixtureStaticImport("{ requireAuthenticatedActor }", "../../auth/http/middleware"),
      fixtureStaticImport("{ evidenceAudit }", "../../evidence/ports"),
    ]) {
      expect(violationsIn(file, source), source).not.toEqual([]);
    }
    // Even the HTTP layer may not reach into evidence (audit is injected by the composition root).
    expect(
      violationsIn(httpFile, fixtureStaticImport("{ evidenceAudit }", "../../evidence/ports")),
    ).not.toEqual([]);
    // Adapter-only libraries are allowed only in their designated files.
    expect(
      violationsIn(
        resolve(LLM_ROOT, "adapters/postgres.ts"),
        fixtureStaticImport("{ and }", "drizzle-orm"),
      ),
    ).toEqual([]);
    expect(
      violationsIn(
        resolve(LLM_ROOT, "runtime/adapters/ai-sdk.ts"),
        fixtureStaticImport("{ createOpenAI }", "@ai-sdk/openai"),
      ),
    ).toEqual([]);
    expect(
      violationsIn(
        resolve(LLM_ROOT, "schema.ts"),
        fixtureStaticImport("{ pgTable }", "drizzle-orm/pg-core"),
      ),
    ).toEqual([]);
  });

  it("keeps the model-call runtime under llm/runtime (moved out of agent/native)", () => {
    for (const moved of [
      join(LLM_ROOT, "runtime", "types.ts"),
      join(LLM_ROOT, "runtime", "gateway.ts"),
      join(LLM_ROOT, "runtime", "usage.ts"),
      join(LLM_ROOT, "runtime", "adapters", "ai-sdk.ts"),
      join(LLM_ROOT, "adapters", "postgres.ts"),
      join(LLM_ROOT, "adapters", "vault.ts"),
      join(LLM_ROOT, "adapters", "provider-client.ts"),
      join(LLM_ROOT, "adapters", "policy-json.ts"),
      join(LLM_ROOT, "vault-paths.ts"),
      join(LLM_ROOT, "provider-url.ts"),
      join(LLM_ROOT, "validation.ts"),
    ]) {
      expect(existsSync(moved), moved).toBe(true);
    }
    for (const removed of [
      join("packages", "server", "src", "domains", "agent", "native", "gateway.ts"),
      join("packages", "server", "src", "domains", "agent", "native", "usage.ts"),
      join("packages", "server", "src", "domains", "agent", "native", "adapters", "ai-sdk.ts"),
      join("packages", "server", "src", "domains", "agent", "native", "index.ts"),
    ]) {
      expect(existsSync(removed), removed).toBe(false);
    }
  });

  it("does not depend on the ai-generation env helper", () => {
    expect(
      existsSync(join("packages", "server", "src", "domains", "ai-generation", "llm-env.ts")),
    ).toBe(false);
    for (const file of sourceFiles(LLM_ROOT)) {
      expect(readFileSync(file, "utf8"), file).not.toContain("llm-env");
    }
  });
});
