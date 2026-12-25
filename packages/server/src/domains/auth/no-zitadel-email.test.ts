import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * "No ZITADEL email dependency" (RFC D5, §1 item 4, §9.2): every active set-password/reset flow requests a
 * `returnCode` and sends Noname mail. A second `sendLink` payload or a resurrected `sendLink` helper would silently
 * re-introduce the ZITADEL-SMTP dependency and hide delivery from `emailQueued`; this guard fails the build.
 *
 * Scans non-test package and script source (tests and comments may name the removed mechanism); the patterns
 * target the active call/payload shapes, not prose. Review F5 widened the root from `server/src` to
 * `packages/` + `scripts/` — `git grep` found zero active occurrences repo-wide when this guard was widened.
 */
const ROOT = process.cwd();
const SERVER_SRC = path.join(ROOT, "packages/server/src");
const SCANNED = ["packages", "scripts"];
const SOURCE_EXTENSION = /\.(?:ts|tsx|mts|mjs|js|jsx)$/;
const TEST_OR_DECLARATION = /(?:\.test|\.spec|\.d)\.[a-z]+$/;

function sourceFiles(dir: string, found: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === "dist" ||
      entry.name === "coverage" ||
      entry.name.startsWith(".")
    )
      continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, found);
    else if (SOURCE_EXTENSION.test(entry.name) && !TEST_OR_DECLARATION.test(entry.name))
      found.push(full);
  }
  return found;
}

describe("no active ZITADEL email dependency", () => {
  it("has no sendLink payload and no requestPasswordResetEmail/passwordResetUrlTemplate helper in package/script source", () => {
    const offenders = SCANNED.flatMap((dir) => sourceFiles(path.join(ROOT, dir)))
      .filter((file) => {
        const text = fs.readFileSync(file, "utf8");
        return (
          /sendLink\s*:/.test(text) ||
          /\brequestPasswordResetEmail\b/.test(text) ||
          /\bpasswordResetUrlTemplate\b/.test(text)
        );
      })
      .map((file) => path.relative(ROOT, file));

    expect(offenders).toEqual([]);
  });

  it("requests reset codes with returnCode and never starts a ZITADEL-emailed reset", () => {
    const users = fs.readFileSync(
      path.join(SERVER_SRC, "domains/auth/adapters/zitadel/users.ts"),
      "utf8",
    );

    expect(users).toMatch(/returnCode\s*:\s*\{\s*\}/);
    expect(users).toMatch(/requestPasswordResetCode/);
    expect(users).not.toMatch(/notificationType/);
    expect(users).not.toMatch(/urlTemplate\s*:/);
  });
});
