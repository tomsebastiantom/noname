import type { StateMachineDefinition } from "@noname/contracts";
import type { CommerceStaticContribution } from "@noname/verticals/commerce";
import { createCommerceStaticContribution } from "@noname/verticals/commerce";
import { DomainError } from "../../kernel/errors/domain-error";
import { compileStateMachineDefinition } from "../workflows/compile";
import { COMMERCE_GUARD_TRANSLATIONS } from "../workflows/compile-test-helpers";
import { createDocumentInterpreter } from "../workflows/document-interpreter";
import { createMemoryWorkflowStore } from "../workflows/memory-store";
import type { WorkflowRunStore } from "../workflows/ports";
import type { StateMachineDocumentResolver } from "../workflows/state-machine-version-map";
import { createStateMachineDocumentResolver } from "../workflows/state-machine-version-map";
import { createRuntimeDomain } from ".";
import type { StateMachineRuntimeHooks } from "./engine";
import { createMemoryStateMachineStorage } from "./memory-storage";
import type { StateMachineRuntime, StateMachineStorage } from "./ports";
import { createStateMachineStartPin } from "./start-pin";

/**
 * **The cutover's composition, in memory** — the harness the aggregate path's tests drive (L31, RFC-WORKFLOW-006 §7 step 5).
 *
 * It exists because the production wiring is now three objects that must agree with each other (the instance store, the
 * published workflow-document store, and the `(aggregate, version, event) → published definitionId` resolver), and every test
 * of the path needs the same three. Building them per file is how a test ends up proving something the server does not run:
 * `bootstrap.ts` builds exactly this shape from Postgres, and the only difference here is the store behind the ports.
 *
 * It is a **test helper in source**, like `memory-storage.ts`, `domains/workflows/memory-store.ts` and
 * `translate-test-helpers.ts` before it: the repo keeps its in-memory doubles next to the port they stand in for so the
 * doubles cannot drift from the adapter.
 *
 * What it deliberately does NOT do: mock the computer, the engine, the routes or the resolver. Every one of those is the
 * production factory; only the two row stores are in memory.
 */
export interface CutoverTestStackOptions {
  orgId: string;
  /** Every definition **version** the tenant has: one row per `(name, version)`, exactly what the version map reads. */
  definitions: readonly StateMachineDefinition[];
  /**
   * Publish the translated documents. `false` builds the same stack with the documents stored as drafts — the case that
   * proves a transition cannot execute an unpublished pin (and that there is no XState fallback behind it).
   */
  publish?: boolean;
  /**
   * Publish only these definition versions' documents (default: every version when `publish` is not `false`).
   *
   * The half-published estate is a real state — `define` bumps a definition version, and the documents for it exist as
   * drafts until an operator runs the apply path — so the harness has to be able to build it: that is what makes
   * "a version with some documents is not startable" testable.
   */
  publishVersions?: readonly number[];
  commerce?: CommerceStaticContribution;
  hooks?: StateMachineRuntimeHooks;
  now?: () => Date;
}

export interface CutoverTestStack {
  storage: StateMachineStorage;
  workflowStore: WorkflowRunStore;
  resolver: StateMachineDocumentResolver;
  domain: ReturnType<typeof createRuntimeDomain>;
  engine: StateMachineRuntime;
  /** The published `(document name, version)` → definitionId map, as written by this harness. */
  documents: Map<string, string>;
}

export async function createCutoverTestStack(
  options: CutoverTestStackOptions,
): Promise<CutoverTestStack> {
  const now = options.now ?? (() => new Date("2026-12-08T12:00:00.000Z"));
  const publish = options.publish !== false;

  const storage = createMemoryStateMachineStorage({ now });
  for (const definition of options.definitions) {
    await storage.saveDefinition(options.orgId, definition);
  }

  // **The translated estate**, produced by the same translator the backfill uses and published through the store's own
  // lifecycle (`createDocument` → `markPublished`), so the resolver sees real rows with real ids.
  const workflowStore = createMemoryWorkflowStore();
  const documents = new Map<string, string>();
  for (const definition of options.definitions) {
    const translated = compileStateMachineDefinition(definition, {
      guards: COMMERCE_GUARD_TRANSLATIONS,
    });
    const version = definition.version ?? 1;
    const versionPublished =
      publish &&
      (options.publishVersions === undefined || options.publishVersions.includes(version));
    for (const entry of translated.documents) {
      // The workflow item is one per (machine, event) across versions; the version row is per machine version. The
      // harness publishes the translated version directly so a "half-published estate" is constructible per version.
      const existing = await workflowStore.findWorkflowByOrigin(options.orgId, {
        stateMachine: definition.name,
        event: entry.event,
      });
      let owner = existing;
      if (!owner) {
        const created = await workflowStore.createWorkflow({
          orgId: options.orgId,
          name: entry.document.name,
          document: entry.document,
          createdBy: "l31-cutover-harness",
          source: {
            stateMachine: definition.name,
            stateMachineVersion: version,
            event: entry.event,
          },
        });
        owner = await workflowStore.getWorkflow(options.orgId, created.id);
      }
      if (!owner) throw new DomainError("harness workflow was not created", "TEST_FIXTURE", 500);
      const hasRow = (await workflowStore.listDocumentVersions(options.orgId, owner.id)).some(
        (candidate) => candidate.version === version,
      );
      let rowId: string;
      if (hasRow) {
        // The createWorkflow already wrote v1 as a draft; source its row id.
        const row = (await workflowStore.listDocumentVersions(options.orgId, owner.id)).find(
          (candidate) => candidate.version === version,
        );
        if (!row) throw new DomainError("harness draft row missing", "TEST_FIXTURE", 500);
        rowId = row.id;
      } else {
        // A new machine version over an already-generated workflow: keep the same workflow id. The store's S1 save
        // would write the working draft; this harness only needs the row, so create it directly on that workflow.
        const last = await workflowStore.listDocumentVersions(options.orgId, owner.id);
        const newest = last.reduce((max, candidate) => Math.max(max, candidate.version), 0);
        const row = await workflowStore.createDocument({
          orgId: options.orgId,
          workflowId: owner.id,
          name: entry.document.name,
          version: newest + 1,
          document: entry.document,
          createdBy: "l31-cutover-harness",
          source: {
            stateMachine: definition.name,
            stateMachineVersion: version,
            event: entry.event,
          },
        });
        rowId = row.id;
      }
      if (versionPublished) {
        await workflowStore.markPublished(options.orgId, rowId, now());
        documents.set(`${entry.document.name}\u0000${version}`, rowId);
      }
    }
  }

  // The map's source is `state_machine_versions` in production (`createStateMachineVersionReader`); in memory it is
  // the rows the storage was seeded with. Same contract, same `truncated` flag.
  const sources = {
    async listStateMachineVersions() {
      return {
        rows: options.definitions.map((definition) => ({
          orgId: options.orgId,
          name: definition.name,
          version: definition.version ?? 1,
          definition,
        })),
        truncated: false,
      };
    },
  };

  const resolver = createStateMachineDocumentResolver({
    sources,
    workflowDocuments: workflowStore,
    guards: COMMERCE_GUARD_TRANSLATIONS,
    // No TTL and no miss spacing: a test that publishes a document and then transitions must see it on the next lookup.
    ttlMs: 0,
    missRefreshMs: 0,
  });

  const domain = createRuntimeDomain({
    storage,
    computer: createDocumentInterpreter({ store: workflowStore, resolver, now }),
    // The production start pin: the same map, so a start and its next event cannot disagree (review P1-4).
    startPin: createStateMachineStartPin(resolver),
    cartStateMachineType: (options.commerce ?? createCommerceStaticContribution()).cart
      .stateMachine,
    tenantSettings: { get: async () => ({ publishableKey: "store-key" }) } as never,
    ...(options.hooks ? { hooks: options.hooks } : {}),
  });

  return { storage, workflowStore, resolver, domain, engine: domain.engine, documents };
}
