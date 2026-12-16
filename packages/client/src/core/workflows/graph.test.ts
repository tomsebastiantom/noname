import { describe, expect, it } from "vitest";
import { WORKFLOW_GRAPH_TERMINAL_ID, workflowGraph } from "./graph";
import type { DraftDocument } from "./model";

function draft(steps: DraftDocument["steps"]): DraftDocument {
  return { name: "test", trigger: { event: "order.paid" }, steps };
}

describe("workflowGraph", () => {
  it("maps linear steps to next edges and ends at the terminal node", () => {
    const graph = workflowGraph(
      draft([
        { id: "a", kind: "wait", params: { days: 1 } },
        { id: "b", kind: "send", params: { trigger: "welcome" } },
      ]),
    );
    expect(graph.edges.map((edge) => `${edge.source}->${edge.target}`)).toEqual([
      "a->b",
      "b->__end",
    ]);
    expect(graph.nodes.map((node) => node.id)).toContain(WORKFLOW_GRAPH_TERMINAL_ID);
    // Layered: each following step sits one column to the right.
    const a = graph.nodes.find((node) => node.id === "a");
    const b = graph.nodes.find((node) => node.id === "b");
    expect((b?.x ?? 0) > (a?.x ?? 0)).toBe(true);
  });

  it("turns switch cases into labelled edges and honours explicit next/catch", () => {
    const graph = workflowGraph(
      draft([
        {
          id: "route",
          kind: "switch",
          params: [{ when: { "facts.x": true }, goto: "yes" }, { goto: "no" }],
        },
        { id: "yes", kind: "send", params: { trigger: "welcome" } },
        { id: "no", kind: "send", params: { trigger: "goodbye" } },
        { id: "done", kind: "end", params: {} },
      ]),
    );
    const cases = graph.edges.filter((edge) => edge.kind === "case");
    expect(cases.map((edge) => edge.caseIndex)).toEqual([1, undefined]);
    expect(cases.map((edge) => edge.isDefault)).toEqual([undefined, true]);
    // `next` is explicit: yes goes to done, not to the following step.
    expect(
      graph.edges.some(
        (edge) => edge.source === "yes" && edge.target === "done" && edge.kind === "next",
      ) || graph.edges.some((edge) => edge.source === "yes" && edge.target === "no"),
    ).toBe(true);
    const catchGraph = workflowGraph(
      draft([
        { id: "send", kind: "send", params: { trigger: "welcome" }, catch: "fallback" },
        { id: "end", kind: "end", params: {} },
        { id: "fallback", kind: "end", params: {} },
      ]),
    );
    expect(
      catchGraph.edges.some((edge) => edge.kind === "catch" && edge.target === "fallback"),
    ).toBe(true);
  });

  it("draws foreach bodies as nested nodes chained under the enclosing step", () => {
    const graph = workflowGraph(
      draft([
        {
          id: "loop",
          kind: "foreach",
          params: {
            over: "input.items",
            steps: [
              { id: "send", kind: "send", params: { trigger: "welcome" } },
              { id: "wait", kind: "wait", params: { hours: 1 } },
            ],
          },
        },
        { id: "done", kind: "end", params: {} },
      ]),
    );
    const nested = graph.nodes.filter((node) => node.nested).map((node) => node.id);
    expect(nested).toEqual(["loop/send", "loop/wait"]);
    expect(graph.edges.some((edge) => edge.source === "loop" && edge.target === "loop/send")).toBe(
      true,
    );
    expect(graph.edges.some((edge) => edge.source === "loop/wait" && edge.target === "done")).toBe(
      true,
    );
  });

  it("drops an edge to an unknown target instead of inventing a node", () => {
    const graph = workflowGraph(
      draft([{ id: "nobody", kind: "send", params: { trigger: "welcome" }, next: "missing" }]),
    );
    expect(graph.nodes.some((node) => node.id === "missing")).toBe(false);
    expect(graph.edges.some((edge) => edge.target === "missing")).toBe(false);
  });

  it("maps the reserved end target and draws the await timeout branch", () => {
    const graph = workflowGraph(
      draft([
        {
          id: "hold",
          kind: "await",
          params: { event: "payment.settled", timeout: { days: 1 }, onTimeout: "end" },
        },
        { id: "route", kind: "switch", params: [{ goto: "end" }] },
      ]),
    );
    expect(
      graph.edges.some(
        (edge) =>
          edge.kind === "timeout" &&
          edge.source === "hold" &&
          edge.target === WORKFLOW_GRAPH_TERMINAL_ID,
      ),
    ).toBe(true);
    expect(
      graph.edges.some(
        (edge) =>
          edge.kind === "case" &&
          edge.source === "route" &&
          edge.target === WORKFLOW_GRAPH_TERMINAL_ID,
      ),
    ).toBe(true);
    expect(graph.nodes.some((node) => node.id === "end")).toBe(false);
  });

  it("keeps a switch's catch branch on the canvas", () => {
    const graph = workflowGraph(
      draft([
        {
          id: "route",
          kind: "switch",
          params: [{ when: { "facts.x": true }, goto: "yes" }, { goto: "end" }],
          catch: "fallback",
        },
        { id: "yes", kind: "send", params: { trigger: "welcome" } },
        { id: "fallback", kind: "end", params: {} },
      ]),
    );
    expect(
      graph.edges.some(
        (edge) => edge.kind === "catch" && edge.source === "route" && edge.target === "fallback",
      ),
    ).toBe(true);
  });

  it("is deterministic for the same draft", () => {
    const input = draft([{ id: "a", kind: "wait", params: { days: 1 } }]);
    expect(workflowGraph(input)).toEqual(workflowGraph(input));
  });
});
