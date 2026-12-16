// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftDocument } from "../../../core/workflows/model";
import { WorkflowCanvas } from "./WorkflowCanvas";

const captured = vi.hoisted(() => ({
  props: null as null | {
    nodes: Array<{ id: string; data: { allowsNext: boolean; hasOutgoing: boolean } }>;
    edges: Array<{ source: string; id: string }>;
  },
}));

vi.mock("@xyflow/react", async () => {
  const React = await import("react");
  return {
    ReactFlow: (props: {
      nodes: Array<{ id: string; type: string; data: unknown }>;
      edges: unknown[];
      nodeTypes: Record<string, (input: { data: unknown }) => unknown>;
    }) => {
      captured.props = props as never;
      return React.createElement(
        "div",
        {},
        props.nodes.map((node) => {
          const Node = props.nodeTypes[node.type];
          return React.createElement(
            "div",
            { key: node.id, "data-node": node.id },
            Node ? React.createElement(Node as never, { data: node.data }) : null,
          );
        }),
      );
    },
    Background: () => null,
    Controls: () => null,
    Handle: (props: { type: string; isConnectable?: boolean }) =>
      React.createElement("span", {
        "data-handle": props.type,
        "data-connectable": String(props.isConnectable ?? true),
      }),
    Position: { Left: "left", Right: "right" },
  };
});
vi.mock("@xyflow/react/dist/style.css", () => ({}));

const DRAFT: DraftDocument = {
  name: "branching",
  trigger: { event: "order.paid" },
  steps: [
    {
      id: "route",
      kind: "switch",
      params: [{ when: { "facts.member": true }, goto: "returning" }, { goto: "newcomer" }],
    },
    { id: "returning", kind: "send", params: {} },
    { id: "newcomer", kind: "send", params: {} },
    {
      id: "each",
      kind: "foreach",
      params: {
        items: "facts.items",
        steps: [
          { id: "one", kind: "send", params: {} },
          { id: "two", kind: "send", params: {} },
        ],
      },
    },
    { id: "done", kind: "end", params: {} },
  ],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function renderCanvas() {
  await act(async () => {
    root.render(
      <WorkflowCanvas
        draft={DRAFT}
        readOnly={false}
        canvasHint="hint"
        canvasEditHint="edit hint"
        terminalLabel="End"
        timeoutLabel="On timeout"
        caseLabelTemplate="case {index}"
        defaultCaseLabel="default"
        allowsNextOf={(kind) => !["switch", "foreach", "end"].includes(kind)}
        onSelectStep={() => undefined}
        onConnectTarget={() => undefined}
      />,
    );
  });
}

function sourceHandle(id: string): Element | null {
  return container.querySelector(`[data-node="${id}"] [data-handle="source"]`);
}

describe("WorkflowCanvas handles", () => {
  it("draws attached source handles for switch cases and foreach bodies", async () => {
    await renderCanvas();

    const route = captured.props?.nodes.find((node) => node.id === "route");
    expect(route?.data.hasOutgoing).toBe(true);
    // A switch routes via its cases: the handle must exist for the edges to attach, but it is not a connectable next.
    expect(sourceHandle("route")?.getAttribute("data-connectable")).toBe("false");
    expect(sourceHandle("each")?.getAttribute("data-connectable")).toBe("false");
    expect(sourceHandle("each/one")?.getAttribute("data-connectable")).toBe("false");
    // A send may be given a next target by drawing from its handle.
    expect(sourceHandle("returning")?.getAttribute("data-connectable")).toBe("true");
    // An end has neither a next nor an outgoing edge.
    expect(sourceHandle("done")).toBeNull();
    // The graph really does carry the switch-case edges these handles are for.
    expect(captured.props?.edges.some((edge) => edge.source === "route")).toBe(true);
  });
});
