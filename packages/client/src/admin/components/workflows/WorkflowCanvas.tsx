import {
  Background,
  Controls,
  type Edge,
  Handle,
  type Node,
  Position,
  ReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useMemo } from "react";
import { workflowGraph } from "../../../core/workflows/graph";
import { type DraftDocument, END_TARGET } from "../../../core/workflows/model";
import { fillWorkflowLabel } from "./workflows-admin-labels";

/**
 * The workflow canvas (DECISION-WORKFLOW-AUTHORING-UX D6).
 *
 * React Flow renders the graph the pure `workflowGraph` layout computes. The canvas itself never decides legality:
 * selecting a step opens the edit dialog (the step list is the single editor), and connecting a handle writes an
 * explicit `next` through the same `onDraftChange` callback the list uses. Hand-authored drafts are editable; compiled
 * documents are displayed with `readOnly` and no callbacks, so a generated flow is inspectable but never editable.
 */

export interface WorkflowCanvasProps {
  draft: DraftDocument;
  readOnly: boolean;
  canvasHint: string;
  canvasEditHint: string;
  terminalLabel: string;
  timeoutLabel: string;
  caseLabelTemplate: string;
  defaultCaseLabel: string;
  /** Which step kinds accept an explicit `next` (the manifest's `allowsNext`), so a draw cannot produce an invalid one. */
  allowsNextOf: (kind: string) => boolean;
  onSelectStep: ((index: number) => void) | null;
  onConnectTarget: ((stepId: string, target: string) => void) | null;
}

type StepNodeData = {
  label: string;
  kind: string;
  nested: boolean;
  stepIndex: number | null;
  allowsNext: boolean;
};

function StepNode({ data }: { data: StepNodeData }) {
  return (
    <div
      className={`min-w-[160px] rounded border px-2 py-1 text-xs ${
        data.nested
          ? "border-dashed border-muted-foreground/60 bg-muted/40"
          : "border-border bg-background"
      }`}
    >
      <Handle type="target" position={Position.Left} />
      <div className="font-mono">{data.label}</div>
      <div className="text-muted-foreground">{data.kind}</div>
      {data.allowsNext && data.stepIndex !== null ? (
        <Handle type="source" position={Position.Right} />
      ) : null}
    </div>
  );
}

const NODE_TYPES = { step: StepNode };

export function WorkflowCanvas({
  draft,
  readOnly,
  canvasHint,
  canvasEditHint,
  terminalLabel,
  timeoutLabel,
  caseLabelTemplate,
  defaultCaseLabel,
  allowsNextOf,
  onSelectStep,
  onConnectTarget,
}: WorkflowCanvasProps) {
  const graph = useMemo(() => workflowGraph(draft), [draft]);
  const nodes = useMemo<Node<StepNodeData>[]>(
    () =>
      graph.nodes.map((node) => ({
        id: node.id,
        type: "step",
        position: { x: node.x, y: node.y },
        data: {
          label: node.stepIndex === null ? terminalLabel : node.stepId,
          kind: node.stepIndex === null ? "" : node.kind,
          nested: node.nested,
          stepIndex: node.stepIndex,
          allowsNext: node.stepIndex !== null && !node.nested && allowsNextOf(node.kind),
        },
      })),
    [graph, terminalLabel, allowsNextOf],
  );
  const edges = useMemo<Edge[]>(
    () =>
      graph.edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        label:
          edge.caseIndex !== undefined
            ? fillWorkflowLabel(caseLabelTemplate, { index: edge.caseIndex })
            : edge.isDefault
              ? defaultCaseLabel
              : edge.kind === "timeout"
                ? timeoutLabel
                : undefined,
        type: "smoothstep",
        animated: false,
        style: edge.kind === "catch" ? { strokeDasharray: "4 4" } : undefined,
      })),
    [graph, timeoutLabel, caseLabelTemplate, defaultCaseLabel],
  );
  if (graph.nodes.length === 0) {
    return <p className="text-sm text-muted-foreground">{canvasHint}</p>;
  }
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground">{readOnly ? canvasHint : canvasEditHint}</p>
      <div className="h-[360px] rounded border border-border">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          fitView
          nodesDraggable={false}
          nodesConnectable={!readOnly && onConnectTarget !== null}
          elementsSelectable
          onNodeClick={(_event, node) => {
            if (node.data.stepIndex === null) return;
            onSelectStep?.(node.data.stepIndex);
          }}
          onConnect={(connection) => {
            if (readOnly || !onConnectTarget) return;
            if (!connection.source || !connection.target) return;
            // A connection from a foreach body node addresses the enclosing top-level step's `next`.
            const sourceGraphNode = graph.nodes.find((node) => node.id === connection.source);
            const targetGraphNode = graph.nodes.find((node) => node.id === connection.target);
            if (!sourceGraphNode || !targetGraphNode) return;
            if (sourceGraphNode.nested || targetGraphNode.nested) return;
            if (sourceGraphNode.stepIndex === null) return;
            if (!allowsNextOf(sourceGraphNode.kind)) return;
            onConnectTarget(
              sourceGraphNode.stepId,
              targetGraphNode.stepIndex === null ? END_TARGET : targetGraphNode.stepId,
            );
          }}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={16} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </div>
  );
}
