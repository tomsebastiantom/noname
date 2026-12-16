import type { WorkflowDocumentDto } from "@noname/contracts/workflows";

/**
 * Grouping of workflow documents for the admin panel (DECISION-WORKFLOW-AUTHORING-UX D3).
 *
 * Publishing a state machine version compiles one document per event, so the raw list shows one row per event.
 * The panel shows one row per **state machine version** with its events underneath, and a separate group for
 * hand-authored flows. `source` is the stored provenance of a compiled document (`null` for a manual one), so the
 * grouping is a pure function of the server's own rows — no name matching, no compiler run on read.
 */

export type GroupedDocument = WorkflowDocumentDto;

export interface CompiledGroup {
  stateMachine: string;
  stateMachineVersion: number;
  /** Newest version first. */
  documents: GroupedDocument[];
  publishedCount: number;
  latestPublishedAt: string | null;
}

export interface WorkflowGroups {
  compiled: CompiledGroup[];
  manual: GroupedDocument[];
}

export function compiledGroupKey(stateMachine: string, stateMachineVersion: number): string {
  return `${stateMachine}\u0000${stateMachineVersion}`;
}

function byVersionDesc(left: GroupedDocument, right: GroupedDocument): number {
  return right.version - left.version;
}

export function groupWorkflowDocuments(documents: readonly GroupedDocument[]): WorkflowGroups {
  const compiled = new Map<string, CompiledGroup>();
  const manual: GroupedDocument[] = [];
  for (const document of documents) {
    if (document.source === null) {
      manual.push(document);
      continue;
    }
    const key = compiledGroupKey(document.source.stateMachine, document.source.stateMachineVersion);
    let group = compiled.get(key);
    if (!group) {
      group = {
        stateMachine: document.source.stateMachine,
        stateMachineVersion: document.source.stateMachineVersion,
        documents: [],
        publishedCount: 0,
        latestPublishedAt: null,
      };
      compiled.set(key, group);
    }
    group.documents.push(document);
    if (document.status === "published") group.publishedCount += 1;
    if (
      document.publishedAt !== null &&
      (group.latestPublishedAt === null || document.publishedAt > group.latestPublishedAt)
    ) {
      group.latestPublishedAt = document.publishedAt;
    }
  }
  for (const group of compiled.values()) {
    // State machine name, then version, then event for a deterministic list.
    group.documents.sort(
      (left, right) =>
        (left.source?.event ?? "").localeCompare(right.source?.event ?? "") ||
        byVersionDesc(left, right),
    );
  }
  manual.sort((left, right) => left.name.localeCompare(right.name) || byVersionDesc(left, right));
  return {
    compiled: [...compiled.values()].sort(
      (left, right) =>
        left.stateMachine.localeCompare(right.stateMachine) ||
        right.stateMachineVersion - left.stateMachineVersion,
    ),
    manual,
  };
}

/**
 * Copy a compiled (or manual) document into a new, independent, hand-authored draft.
 *
 * The copy gets a fresh name in the same family unless one is supplied, so it never lands in a family the
 * compiler owns (the server refuses that with `WORKFLOW_COMPILED_FAMILY`). The document body itself is copied
 * verbatim — the operator edits it in the ordinary builder and saves through the ordinary definitions route.
 */
export function forkDocument(document: WorkflowDocumentDto, name: string): Record<string, unknown> {
  const body = document.document as Record<string, unknown>;
  return { ...body, name };
}

/** The default name for a copy: `<name>-copy`, or `-copy-N` when that would collide with a visible name. */
const DOCUMENT_NAME_MAX = 64;

export function forkName(name: string, existingNames: readonly string[]): string {
  const taken = new Set(existingNames);
  const suffix = "-copy";
  const base = `${name.slice(0, DOCUMENT_NAME_MAX - suffix.length).replace(/-+$/, "")}${suffix}`;
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}
