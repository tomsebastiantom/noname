import { describe, expect, it } from "vitest";
import { SCHEDULE_DEFINITIONS } from "./definitions";

/**
 * The definitions file is the platform's list of scheduled work, so these are cheap guards against the mistakes that
 * are easy to make in it and hard to notice at runtime.
 */
describe("schedule definitions", () => {
  it("has unique names", () => {
    const names = SCHEDULE_DEFINITIONS.map((definition) => definition.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("uses names that read like identifiers, since they appear in URLs and audit rows", () => {
    for (const definition of SCHEDULE_DEFINITIONS) {
      expect(definition.name).toMatch(/^[a-z][a-z0-9-]*$/);
    }
  });

  it("describes what each job does", () => {
    for (const definition of SCHEDULE_DEFINITIONS) {
      expect(definition.description.trim().length).toBeGreaterThan(20);
    }
  });

  it("ships 5-field cron patterns, because BullMQ silently never fires on anything else", () => {
    for (const definition of SCHEDULE_DEFINITIONS) {
      expect(definition.defaultPattern.trim().split(/\s+/)).toHaveLength(5);
    }
  });

  /**
   * The rule, with its exceptions named.
   *
   * A schedule that acts on first deploy is how a destructive default ships unnoticed, so every definition starts dry. The allowlist below is for the cases where
   * **not running** is the defect the owner decided to fix — each entry has to say which decision, and the list is expected to stay empty for everything else.
   */
  const NOT_DRY_RUN_BY_DECISION: Record<string, string> = {
    // Retaining subject and facts makes the retention window the control, so a dry-run default would reproduce the bug SRV-CX-09 was decided to fix.
    "audience-receipts-retention": "SRV-CX-09",
    // Not running strands tasks: an abandoned claim stays `running` for ever. Reclaiming it is the fix, not a rehearsal.
    "agent-reclaim-stale": "SRV-EX-01",
  };

  it("starts every new schedule in dry-run, except where a decision says it must run", () => {
    for (const definition of SCHEDULE_DEFINITIONS) {
      const decision = NOT_DRY_RUN_BY_DECISION[definition.name];
      if (decision) {
        expect(definition.dryRunDefault).toBe(false);
        continue;
      }
      expect(definition.dryRunDefault).toBe(true);
    }
  });

  it("keeps the dry-run allowlist honest: every entry names a real schedule and a decision id", () => {
    const names = new Set(SCHEDULE_DEFINITIONS.map((definition) => definition.name));
    for (const [name, decision] of Object.entries(NOT_DRY_RUN_BY_DECISION)) {
      expect(names.has(name)).toBe(true);
      expect(decision).toMatch(/^[A-Z]+-[A-Z0-9]+-\d+$/);
    }
  });

  it("ships the replay-retention sweep dry, on a daily default, and says so to the operator", () => {
    // It deletes recordings, so the platform rule applies most sharply here — the definition must start dry and
    // name the enable decision in what the panel shows. The old two-minute default is retired, not valid state.
    const definition = SCHEDULE_DEFINITIONS.find((item) => item.name === "replay-retention-sweep");
    expect(definition).toBeDefined();
    expect(definition).toMatchObject({
      defaultPattern: "30 4 * * *",
      retiredDefaultPatterns: ["*/2 * * * *"],
      dryRunDefault: true,
    });
    expect(definition?.description).toMatch(/dry-run/i);
    expect(definition?.description).toMatch(/enable/i);
  });
});
