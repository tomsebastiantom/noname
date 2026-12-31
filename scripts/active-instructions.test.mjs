import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import test from "node:test";

const ROOT = resolve(import.meta.dir, "..");
const SKILL_DIRS = [
  "change-coordinator",
  "feature-coordinator",
  "hotfix-coordinator",
  "debt-coordinator",
  "noname-change-coordinator",
];
const FORBIDDEN = [
  { pattern: /backlog-coordinator/, reason: "old coordinator skill name" },
  {
    pattern: /\benv\s+lease\s+(?:acquire|renew|release)\b/,
    reason: "removed session lease command",
  },
  { pattern: /\bHOST_LEASES\b/, reason: "old session lease registry reference" },
  { pattern: /2026-12-30\//, reason: "link to a dated 2026-12-30 working doc" },
];

function markdownFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return markdownFiles(path);
    return path.endsWith(".md") ? [path] : [];
  });
}

test("active instructions use the current coordinator skills without removed or dated references", () => {
  const activeFiles = [
    join(ROOT, "AGENTS.md"),
    join(ROOT, "docs/AGENT-OPERATING-CONTRACT.md"),
    ...SKILL_DIRS.flatMap((name) => markdownFiles(join(ROOT, ".dsh/skills", name))),
  ];

  for (const oldName of ["backlog-coordinator", "noname-backlog-coordinator"]) {
    assert.equal(
      existsSync(join(ROOT, ".dsh/skills", oldName, "SKILL.md")),
      false,
      `old skill ${oldName} must stay deleted (no alias)`,
    );
  }

  const violations = [];
  for (const file of activeFiles) {
    assert.equal(
      existsSync(file),
      true,
      `active instruction file missing: ${relative(ROOT, file)}`,
    );
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, index) => {
      for (const { pattern, reason } of FORBIDDEN) {
        if (pattern.test(line)) {
          violations.push(`${relative(ROOT, file)}:${index + 1} (${reason}): ${line.trim()}`);
        }
      }
    });
  }
  assert.deepEqual(violations, []);
});
