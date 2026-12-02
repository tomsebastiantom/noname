import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `SRV-CX-09` (owner decision 2026-12-01): an activity receipt **retains** the subject and facts after completion, so "why did this member see this?" is answerable
 * from the record rather than recomputed. The cost — this is the most personal data of the options — was accepted explicitly, which makes retention the control and
 * clearing a violation.
 *
 * This asserts the invariant where it lives (the completion update) because the adapter is database-backed and its integration tests are gated. A behavioural test
 * would be better and will be possible when the adapter gains a test database; until then, silence is the wrong answer.
 */
describe("activity receipt retention", () => {
  const adapter = fs.readFileSync(
    path.join(process.cwd(), "packages/server/src/domains/audiences/adapters/postgres.ts"),
    "utf8",
  );

  it("does not clear the subject or the facts when marking a receipt processed", () => {
    const completion =
      /update\(audienceActivityReceipts\)[\s\S]{0,400}?\.where\(/.exec(adapter)?.[0] ?? "";
    expect(completion).not.toBe("");
    expect(completion).not.toMatch(/subjectUserId:\s*null/);
    expect(completion).not.toMatch(/facts:\s*\{\s*\}/);
  });

  it("still marks the work done, which is not what the decision changed", () => {
    const completion =
      /update\(audienceActivityReceipts\)[\s\S]{0,400}?\.where\(/.exec(adapter)?.[0] ?? "";
    expect(completion).toMatch(/status:\s*"processed"/);
    expect(completion).toMatch(/processedAt/);
  });
});
