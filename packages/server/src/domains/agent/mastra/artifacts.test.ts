import { describe, expect, it } from "vitest";
import { extractAggregateTypeDefinition, extractContentData, extractLayoutSpec } from "./artifacts";

describe("extractLayoutSpec", () => {
  it("unwraps nested spec objects", () => {
    expect(extractLayoutSpec({ spec: { type: "container", children: [] } })).toEqual({
      type: "container",
      children: [],
    });
  });

  it("returns a default container when response is empty", () => {
    expect(extractLayoutSpec(null)).toEqual({ type: "container", props: {}, children: [] });
  });
});

describe("extractContentData", () => {
  it("passes through object responses", () => {
    expect(extractContentData({ title: "Hello" })).toEqual({ title: "Hello" });
  });

  it("wraps primitive responses", () => {
    expect(extractContentData("Hello")).toEqual({ title: "Generated content", body: "Hello" });
  });
});

describe("extractAggregateTypeDefinition", () => {
  it("normalizes xstate-style final states", () => {
    const definition = extractAggregateTypeDefinition(
      {
        name: "order_flow",
        initial: "idle",
        states: {
          idle: { on: { pay: { target: "done" } } },
          done: { type: "final" },
        },
      },
      "order_flow",
    );

    expect(definition.name).toBe("order_flow");
    expect(definition.states.done?.final).toBe(true);
    expect(definition.states.idle?.on?.pay?.target).toBe("done");
  });
});
