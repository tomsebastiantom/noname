import type { DraftDocument, DraftStep } from "./model";

/**
 * A dependency-free layered layout for the workflow canvas (DECISION-WORKFLOW-AUTHORING-UX D6).
 *
 * The document grammar is already a graph: every step has an id; `next` and `catch` name targets; `switch` routes
 * through its cases; `foreach` nests its own linear steps. This module maps that to nodes and edges and assigns
 * each node a position by its **longest distance from the entry** (a classic layered DAG layout), so the canvas
 * needs no layout dependency and the mapping is testable without a DOM or React Flow.
 */

export interface GraphNode {
  id: string;
  /** The step's own id (nested steps are qualified as `parent/child`). */
  stepId: string;
  kind: string;
  /** Which top-level step this node belongs to; null for the terminal node. */
  stepIndex: number | null;
  /** True for a step nested inside a foreach body. */
  nested: boolean;
  x: number;
  y: number;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  /** Set when this edge is a switch case with a condition; 1-based position in the case list. */
  caseIndex?: number;
  /** Set when this edge is the switch's condition-less default case. */
  isDefault?: boolean;
  kind: "next" | "case" | "catch" | "body" | "timeout";
}

export interface WorkflowGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

const COLUMN_WIDTH = 240;
const ROW_HEIGHT = 110;
const TERMINAL_ID = "__end";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function switchTargets(step: DraftStep): Array<{
  target: string;
  caseIndex?: number;
  isDefault?: boolean;
}> {
  if (!Array.isArray(step.params)) return [];
  return step.params.flatMap<{
    target: string;
    caseIndex?: number;
    isDefault?: boolean;
  }>((entry, index) => {
    if (!isObject(entry) || typeof entry.goto !== "string" || !entry.goto) return [];
    return isObject(entry.when)
      ? [{ target: entry.goto, caseIndex: index + 1 }]
      : [{ target: entry.goto, isDefault: true }];
  });
}

function foreachSteps(step: DraftStep): DraftStep[] {
  if (!isObject(step.params) || !Array.isArray(step.params.steps)) return [];
  return step.params.steps.filter(isObject).map((raw) => ({
    id: typeof raw.id === "string" ? raw.id : "step",
    kind: typeof raw.kind === "string" ? raw.kind : "",
    params: raw.params ?? {},
  }));
}

/** The grammar spells the terminal target `end`; the graph node uses its own id so no step can collide with it. */
function targetNodeId(target: string): string {
  return target === "end" ? TERMINAL_ID : target;
}

export function workflowGraph(document: DraftDocument): WorkflowGraph {
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const addNode = (node: Omit<GraphNode, "x" | "y">) => {
    if (!nodes.has(node.id)) nodes.set(node.id, { ...node, x: 0, y: 0 });
  };
  const addEdge = (edge: GraphEdge) => {
    if (edges.some((existing) => existing.id === edge.id)) return;
    edges.push(edge);
  };
  const addCatchEdge = (step: DraftStep) => {
    if (!step.catch) return;
    addEdge({
      id: `${step.id}=>catch:${step.catch}`,
      source: step.id,
      target: targetNodeId(step.catch),
      kind: "catch",
    });
  };
  const following = (index: number): string =>
    index + 1 < document.steps.length
      ? (document.steps[index + 1]?.id ?? TERMINAL_ID)
      : TERMINAL_ID;

  document.steps.forEach((step, index) => {
    addNode({
      id: step.id,
      stepId: step.id,
      kind: step.kind,
      stepIndex: index,
      nested: false,
    });
    const fallthrough = following(index);
    if (step.kind === "switch") {
      for (const { target, caseIndex, isDefault } of switchTargets(step)) {
        addEdge({
          id: `${step.id}->${target}:case-${caseIndex ?? "default"}`,
          source: step.id,
          target: targetNodeId(target),
          kind: "case",
          ...(caseIndex === undefined ? {} : { caseIndex }),
          ...(isDefault ? { isDefault: true } : {}),
        });
      }
      // A switch routes through its cases but may still declare a catch target; the early return must not
      // drop that branch from the graph.
      addCatchEdge(step);
      return;
    }
    if (step.kind === "foreach") {
      const nested = foreachSteps(step);
      nested.forEach((child, childIndex) => {
        const id = `${step.id}/${child.id}`;
        addNode({ id, stepId: child.id, kind: child.kind, stepIndex: index, nested: true });
        const previous = childIndex === 0 ? step.id : `${step.id}/${nested[childIndex - 1]?.id}`;
        addEdge({
          id: `${previous}->${id}`,
          source: previous,
          target: id,
          kind: childIndex === 0 ? "body" : "next",
        });
      });
      const last = nested.length > 0 ? `${step.id}/${nested[nested.length - 1]?.id}` : step.id;
      addEdge({
        id: `${last}->${fallthrough}`,
        source: last,
        target: fallthrough,
        kind: "next",
      });
    } else if (step.kind !== "end") {
      const target = targetNodeId(step.next ?? fallthrough);
      addEdge({
        id: `${step.id}->${target}`,
        source: step.id,
        target,
        kind: "next",
      });
    }
    addCatchEdge(step);
    if (step.kind === "await") {
      const onTimeout = isObject(step.params) ? step.params.onTimeout : undefined;
      if (typeof onTimeout === "string" && onTimeout) {
        const target = targetNodeId(onTimeout);
        addEdge({
          id: `${step.id}->${target}:timeout`,
          source: step.id,
          target,
          kind: "timeout",
        });
      }
    }
  });

  if ([...nodes.keys()].some((id) => id !== TERMINAL_ID) || edges.length > 0) {
    addNode({ id: TERMINAL_ID, stepId: TERMINAL_ID, kind: "end", stepIndex: null, nested: false });
  }
  // Edges to an unknown id are a validation issue, not a graph to invent a node for: drop them here and leave
  // the server's issue list (shown in the step list) to name the problem.
  const knownNodes = new Set(nodes.keys());
  const keptEdges = edges.filter(
    (edge) => knownNodes.has(edge.source) && knownNodes.has(edge.target),
  );

  // Longest-path layering: process nodes until positions settle (bounded by the node count, so a cycle cannot
  // loop forever; the grammar is acyclic and validation is the judge of a hand-edited document).
  const depth = new Map<string, number>();
  const entry = document.steps[0]?.id ?? TERMINAL_ID;
  depth.set(entry, 0);
  for (let pass = 0; pass < nodes.size; pass += 1) {
    let changed = false;
    for (const edge of keptEdges) {
      if (edge.kind === "catch") continue;
      const from = depth.get(edge.source);
      if (from === undefined) continue;
      const next = from + 1;
      if ((depth.get(edge.target) ?? -1) < next && next <= nodes.size) {
        depth.set(edge.target, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  // Nodes not reachable from the entry (a disconnected step) sit one column past the last depth, so every step
  // is still visible.
  const maxDepth = Math.max(0, ...depth.values());
  const placed = new Map<number, number>();
  const ordered = [...nodes.values()].sort(
    (left, right) => (left.stepIndex ?? 999) - (right.stepIndex ?? 999),
  );
  for (const node of ordered) {
    const column = depth.get(node.id) ?? maxDepth + 1;
    const row = placed.get(column) ?? 0;
    placed.set(column, row + 1);
    node.x = column * COLUMN_WIDTH;
    node.y = row * ROW_HEIGHT;
  }
  return { nodes: [...nodes.values()], edges: keptEdges };
}

export const WORKFLOW_GRAPH_TERMINAL_ID = TERMINAL_ID;
