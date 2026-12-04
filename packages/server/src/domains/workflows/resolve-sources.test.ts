import { describe, expect, it } from "vitest";
import { RESOLVE_SOURCES, validateWorkflowDocument } from "./document";

/**
 * VER-03, item 5: the workflow grammar enumerated one vertical's nouns — `audience`, `cart`, `order`, `contact` — while the
 * runner wired only `audience`. The other three validated and then failed at run time with "not wired yet", which is the
 * worst of both: a document that looks correct and cannot execute.
 */
function documentWith(from: string) {
  return {
    name: "resolve-source",
    trigger: { event: "cart.abandoned" },
    steps: [{ id: "lookup", kind: "resolve", params: { fact: "subject", from, key: "vip" } }],
  };
}

describe("workflow resolve sources", () => {
  it("states only the sources the runner implements", () => {
    expect([...RESOLVE_SOURCES]).toEqual(["audience"]);
  });

  it("accepts a wired source", () => {
    expect(validateWorkflowDocument(documentWith("audience")).valid).toBe(true);
  });

  it("refuses a source that would fail at run time", () => {
    // These used to parse and then fail with "not wired yet" — validation is where that belongs.
    for (const unwired of ["cart", "order", "contact"]) {
      const result = validateWorkflowDocument(documentWith(unwired));
      expect(result.valid).toBe(false);
    }
  });
});
