import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A ratchet for CAT-02, not the fix.
 *
 * The finding is that extension components restated their catalogue schemas by hand — nine declarations — so a prop rename in the catalogue (which happened: `ctaLabel`
 * → `ctaText`) compiled everywhere and broke at render. `CommerceComponentProps<"X">` asks the catalogue instead. Conversion is mechanical but wide, so this records
 * how many hand-written copies remain and fails when a new one appears; it can only go down.
 *
 * Measured 2026-12-02: every extension component derives its props from the catalogue, so the ratchet is at zero and any hand-written copy is a regression.
 */
const HAND_WRITTEN = 0;
const ROOT = "packages/extensions/src";

function files(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files(full, found);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)) found.push(full);
  }
  return found;
}

/** `type FooProps = {` and `ComponentCtx<{`: the two shapes the finding counted. */
function handWritten(file: string): number {
  const source = readFileSync(file, "utf8");
  return (
    (source.match(/^type \w+Props = \{$/gm) ?? []).length +
    (source.match(/ComponentCtx<\{\s*$/gm) ?? []).length
  );
}

describe("extension prop declarations", () => {
  it("does not grow: new components derive their props from the catalogue", () => {
    const offenders = files(ROOT)
      .map((file) => ({ file, count: handWritten(file) }))
      .filter((entry) => entry.count > 0);

    const total = offenders.reduce((sum, entry) => sum + entry.count, 0);
    const detail = offenders.map((entry) => `${entry.file}: ${entry.count}`).join(", ");
    expect(total, `hand-written prop declarations — ${detail}`).toBeLessThanOrEqual(HAND_WRITTEN);
  });
});
