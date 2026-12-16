import {
  WORKFLOW_DOCUMENT_NAME_PATTERN,
  WORKFLOW_EVENT_NAME_PATTERN,
  WORKFLOW_RESERVED_FACT_KEYS,
} from "@noname/contracts/workflows";
import { describe, expect, it } from "vitest";
import { DOCUMENT_NAME_PATTERN, EVENT_NAME_PATTERN } from "../document";
import { FOREACH_CURSOR_FACT, publicRunFacts, SUBFLOW_LINK_FACT } from "../runner";
import { runRow } from "../testing/rows";
import { projectRun } from "./projection";

/**
 * The pins that keep the projections honest across the package boundary.
 *
 * `@noname/contracts` cannot import the server (it is the wire package, and the server depends on it), so two
 * things it needs to know are declared there and **mirrored** here: the reserved fact keys, and the event-name
 * grammar. A mirror without a test is a second source of truth; these tests are the test.
 */

describe("reserved fact keys: the contract's list is the runner's list", () => {
  it("names exactly the runner's bookkeeping keys", () => {
    expect([...WORKFLOW_RESERVED_FACT_KEYS].sort()).toEqual(
      [FOREACH_CURSOR_FACT, SUBFLOW_LINK_FACT].sort(),
    );
  });

  it("strips them from a run's facts and keeps everything else", () => {
    const facts = {
      ask: { skipped: false },
      [FOREACH_CURSOR_FACT]: { loop: { index: 0 } },
      [SUBFLOW_LINK_FACT]: { join: { childRunId: "run-2", name: "child" } },
    };
    const projected = publicRunFacts(facts);
    expect(projected).toEqual({ ask: { skipped: false } });
    // The projection is a whitelist of published facts, not a redaction of everything.
    expect(Object.keys(projected)).toEqual(["ask"]);
  });

  it("leaves a facts object with no reserved key untouched (same reference, no copy per read)", () => {
    const facts = { ask: { skipped: false } };
    expect(publicRunFacts(facts)).toBe(facts);
  });

  it("never publishes a reserved key through the run projection", () => {
    const projected = projectRun(
      runRow({
        facts: {
          ask: { skipped: false },
          [FOREACH_CURSOR_FACT]: { loop: { index: 0 } },
          [SUBFLOW_LINK_FACT]: { join: { childRunId: "run-2", name: "child" } },
        },
      }),
    );
    expect(JSON.stringify(projected)).not.toContain(FOREACH_CURSOR_FACT);
    expect(JSON.stringify(projected)).not.toContain(SUBFLOW_LINK_FACT);
  });
});

describe("event-name grammar: the contract's pattern is the runner's pattern", () => {
  it("is the same expression", () => {
    expect(WORKFLOW_EVENT_NAME_PATTERN.source).toBe(EVENT_NAME_PATTERN.source);
    expect(WORKFLOW_EVENT_NAME_PATTERN.flags).toBe(EVENT_NAME_PATTERN.flags);
  });

  it("admits and refuses the same names", () => {
    for (const name of ["payment.succeeded", "cart.abandoned", "a_b", "a-b", "a1"]) {
      expect(WORKFLOW_EVENT_NAME_PATTERN.test(name)).toBe(EVENT_NAME_PATTERN.test(name));
      expect(WORKFLOW_EVENT_NAME_PATTERN.test(name)).toBe(true);
    }
    for (const name of ["", "Payment", "1abc", "has space", "a"]) {
      expect(WORKFLOW_EVENT_NAME_PATTERN.test(name)).toBe(EVENT_NAME_PATTERN.test(name));
      expect(WORKFLOW_EVENT_NAME_PATTERN.test(name)).toBe(false);
    }
  });
});

describe("document-name grammar: the contract's pattern is the server's pattern", () => {
  it("is the same expression and admits the same names", () => {
    expect(WORKFLOW_DOCUMENT_NAME_PATTERN.source).toBe(DOCUMENT_NAME_PATTERN.source);
    expect(WORKFLOW_DOCUMENT_NAME_PATTERN.flags).toBe(DOCUMENT_NAME_PATTERN.flags);
    for (const name of ["welcome-series", "cart-addtocart", "a1"]) {
      expect(WORKFLOW_DOCUMENT_NAME_PATTERN.test(name)).toBe(DOCUMENT_NAME_PATTERN.test(name));
      expect(WORKFLOW_DOCUMENT_NAME_PATTERN.test(name)).toBe(true);
    }
    for (const name of ["", "Welcome", "1flow", "has space", "a"]) {
      expect(WORKFLOW_DOCUMENT_NAME_PATTERN.test(name)).toBe(DOCUMENT_NAME_PATTERN.test(name));
      expect(WORKFLOW_DOCUMENT_NAME_PATTERN.test(name)).toBe(false);
    }
  });
});
