import fs from "node:fs";
import path from "node:path";
import { adminAccountSpec, adminAuthSpec } from "@noname/layout-defaults/specs";
import { describe, expect, it } from "vitest";

/**
 * Shipped source must be UTF-8 that means what it says (L60 round 2, P1-1).
 *
 * A formatter pipeline that decodes a child process's UTF-8 output as Windows-1252 and writes the result back converts
 * every non-ASCII character into mojibake: an ellipsis becomes the cp1252 decode of its UTF-8 bytes, an arrow loses a
 * byte outright, and a section sign gains a stray lead character. Typecheck, tests and the contract gate all stay green
 * while the product shows garbage, so the only reliable trap is a text check over the shipped tree.
 *
 * The markers are written as escapes on purpose: this file must not itself contain the corruption it looks for.
 */
const MOJIBAKE = [
  /\u00c3/, // "A-tilde": the first byte of almost every UTF-8 sequence decoded as cp1252
  /\u00e2\u20ac/, // the "a-hat euro" prefix of an em dash, arrow or ellipsis
  /\u00c2/, // "A-circumflex": the cp1252 decode of a two-byte UTF-8 lead (section sign, middot)
  /\ufffd/, // the replacement character: bytes were already lost, not merely mangled
];

const ROOT = path.join(process.cwd(), "packages");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("shipped source encoding", () => {
  // The scanner reads >1000 files; under the parallel suite's disk contention it can pass the default 30s budget.
  it("contains no cp1252-mojibake or replacement characters anywhere under packages/", () => {
    const files = sourceFiles(ROOT);
    // Guard the guard: an empty walk would pass silently.
    expect(files.length).toBeGreaterThan(1000);

    const offenders: string[] = [];
    for (const file of files) {
      const text = fs.readFileSync(file, "utf8");
      const marker = MOJIBAKE.find((pattern) => pattern.test(text));
      if (!marker) continue;
      const firstLine = text.split(/\r?\n/).find((line) => marker.test(line)) ?? "";
      offenders.push(
        `${path.relative(process.cwd(), file).replaceAll("\\", "/")}: ${firstLine.trim()}`,
      );
    }

    expect(offenders).toEqual([]);
  }, 120_000);

  it("keeps the account/auth label copy readable and complete", async () => {
    function panelProps(key: string, type: string): Record<string, unknown> {
      const seed = key === "admin_account" ? adminAccountSpec : adminAuthSpec;
      const spec = seed as
        | { elements?: Record<string, { type?: string; props?: Record<string, unknown> }> }
        | undefined;
      const panel = Object.values(spec?.elements ?? {}).find((element) => element.type === type);
      if (!panel?.props) throw new Error(`${key} has no ${type} props`);
      return panel.props;
    }

    // A spot check that the shipped copy is real text, not just marker-free: these are the strings an operator reads.
    const account = panelProps("admin_account", "AccountAdminForm");
    expect(account.uploadAvatarLabel).toBe("Upload photo");
    expect(account.avatarRemovedMessage).toBe("Profile photo removed.");
    expect(String(account.avatarHintTeam).length).toBeGreaterThan(10);
    expect(String(account.avatarHintPublic).length).toBeGreaterThan(10);

    const auth = panelProps("admin_auth", "AuthSettingsForm");
    expect(auth.avatarVisibilityLegend).toBe("Profile photos");
    expect(String(auth.avatarVisibilityPublicWarning).length).toBeGreaterThan(40);
  });
});
