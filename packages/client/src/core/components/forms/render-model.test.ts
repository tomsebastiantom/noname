import type { FormDefinition } from "@noname/documents";
import { describe, expect, it } from "vitest";
import { buildPages, fieldAnswers, pruneHiddenAnswers } from "./render-model";

/**
 * The renderer's model (RFC-FORM-002 §5): pages follow the *evaluation*, not a second reading of the conditions, and
 * an answer that hides a field stops being an answer.
 */

const stepped: FormDefinition = {
  title: "Stepped",
  fields: [
    {
      key: "interest",
      type: "select",
      label: "Interest",
      options: [
        { value: "enrol", label: "Enrol" },
        { value: "browse", label: "Browse" },
      ],
    },
    { key: "name", type: "text", label: "Name", required: true },
    { key: "topic", type: "text", label: "Topic" },
    { key: "notes", type: "text", label: "Notes" },
  ],
  steps: [
    { key: "intro", title: "Intro", fields: ["name"] },
    {
      key: "topic",
      title: "What you need",
      fields: ["topic"],
      visibleIf: { all: [{ field: "interest", operator: "equals", value: "enrol" }] },
    },
    { key: "details", title: "Details", fields: ["notes"] },
  ],
};

describe("buildPages", () => {
  it("returns one page per visible step, in the order the evaluation visited them", () => {
    const pages = buildPages(stepped, {
      visible: ["interest", "name", "topic", "notes"],
      visibleSteps: [0, 1, 2],
    });
    expect(pages.map((page) => [page.key, page.title])).toEqual([
      ["intro", "Intro"],
      ["topic", "What you need"],
      ["details", "Details"],
    ]);
  });

  it("skips a step the evaluation removed, and puts a step-less field on the first page", () => {
    const pages = buildPages(stepped, {
      visible: ["interest", "name", "notes"],
      visibleSteps: [0, 2],
    });
    expect(pages.map((page) => page.key)).toEqual(["intro", "details"]);
    // `interest` belongs to no step: it renders before step 1, i.e. on the first page.
    expect(pages[0]?.fieldKeys).toEqual(["interest", "name"]);
  });

  it("returns a single page when the form has no steps", () => {
    const pages = buildPages(
      { title: "Flat", fields: [{ key: "a", type: "text", label: "A" }] },
      { visible: ["a"], visibleSteps: [] },
    );
    expect(pages).toEqual([{ key: null, title: null, fieldKeys: ["a"] }]);
  });

  it("returns no page when nothing is visible", () => {
    expect(
      buildPages(
        { title: "Empty", fields: [{ key: "a", type: "text", label: "A" }] },
        { visible: [], visibleSteps: [] },
      ),
    ).toEqual([]);
  });
});

describe("pruneHiddenAnswers", () => {
  it("drops an answer to a field that is no longer visible, and keeps control keys", () => {
    const result = pruneHiddenAnswers(
      { name: "Ada", startDate: "2026-12-01", __hp: "" },
      ["name"],
      ["name", "startDate"],
    );
    expect(result.changed).toBe(true);
    expect(result.answers).toEqual({ name: "Ada", __hp: "" });
  });

  it("reports no change when every answer is still visible", () => {
    const answers = { name: "Ada" };
    const result = pruneHiddenAnswers(answers, ["name"], ["name", "startDate"]);
    expect(result.changed).toBe(false);
    expect(result.answers).toBe(answers);
  });
});

describe("fieldAnswers", () => {
  it("keeps only the field answers, never the transport keys", () => {
    expect(fieldAnswers({ name: "Ada", __hp: "x" }, ["name"])).toEqual({ name: "Ada" });
  });
});
