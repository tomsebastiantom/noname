import { fingerprintOf } from "./canonical";
import type { GuardTranslation } from "./compile";
import { buildCompilationPlan, type CompilationSource } from "./compile-plan-build";
import type {
  StateMachineInstancePinnedCounts,
  StateMachineRetirementBlastRadius,
  StateMachineRetirementBlastRadiusPort,
  WorkflowDocumentRow,
} from "./ports";

/**
 * The **state-machine-version → workflow-version map**, derived rather than persisted (RFC-WORKFLOW-006 §7 step 2 / §12.5; round
 * 2, P1-4).
 *
 * The dry run's plan already answers "which workflow document serves `cart` v1, event `PAYMENT_SUCCEEDED`", but a plan is a
 * document an operator reads, not a lookup the cutover can call per transition. So this module turns the same computation
 * into the two things the cutover actually needs:
 *
 * 1. **the map**: `stateMachine + typeVersion + event → {documentName, workflowVersion, documentId | null}`, indexed in
 *    both directions ({@link indexStateMachineVersionMap});
 * 2. **the retirement blast radius** ({@link createStateMachineRetirementBlastRadius}): for a workflow version, the state machine
 *    versions it serves and how many live instances are pinned to each — the forward-looking cost of retiring it *after*
 *    the cutover, when an instance's transitions run through that document (P1-3).
 *
 * **Why this is derived, not a stored row.** A mapping table (or a label on the definition) is a second source of truth
 * beside the documents and needs a migration; the documents are `strictObject`s, so the state machine version cannot be a field.
 * Deriving it from the two facts that already exist — `state_machine_versions` and `workflow_documents` — means the
 * cutover can rebuild it deterministically at boot, and a re-run converges (the plan's `reuse`/`publish` actions).
 *
 * **What survives the deletion (P1-4).** `state_machine_versions` and its reader
 * (`createStateMachineVersionReader`) are inputs of the map, so they **survive RFC-006 §7 step 6** even though the
 * XState path does not: the reader is *not* part of the transition computer. The deletion order in the RFC says so
 * explicitly, and the map is the reason.
 *
 * **What the map yields.** `documentName` + `workflowVersion`, not a `documentId`: the plan decides versions, and the id is
 * whatever row currently holds `(name, version)`. This module fills `documentId` in when that row exists, and leaves it
 * `null` when the document has not been authored/published yet — so a caller that needs an id (an engine-started run is
 * pinned by id) resolves it from the map and refuses when it is `null`, rather than passing a name the service would
 * re-resolve (which is the bug this seam exists to prevent).
 */

/** One source construct's resolution: a state machine version + event, and the workflow document that serves it. */
export interface StateMachineVersionMapping {
  /** `<stateMachine>/v<typeVersion>/<event>` — the plan's identity for this source version. */
  identity: string;
  /** The stable workflow item id for this event (one across machine versions), or null before it is authored. */
  workflowId: string | null;
  stateMachine: string;
  typeVersion: number;
  event: string;
  documentName: string;
  /** The workflow version this identity resolves to (stored, or the one the plan would author). */
  workflowVersion: number;
  /** `workflow_documents.id` for that (name, version), or `null` while it has not been authored/published. */
  documentId: string | null;
  /** What the plan would do — `reuse` once the cutover is complete. */
  action: "create" | "new-version" | "publish" | "reuse";
}

export interface StateMachineVersionMapDeps {
  /** Every definition version of the tenant: `createStateMachineVersionReader` satisfies it. */
  sources: {
    listStateMachineVersions(
      orgId: string,
    ): Promise<{ rows: readonly CompilationSource[]; truncated: boolean }>;
  };
  /** The workflow documents that already exist: `createWorkflowPostgresStore` satisfies it. */
  workflowDocuments: {
    listDocuments(orgId: string): Promise<readonly WorkflowDocumentRow[]>;
  };
  guards?: readonly GuardTranslation[];
}

export interface StateMachineVersionMapResult {
  entries: StateMachineVersionMapping[];
  /** True when the version read hit its bound: the map then covers part of the estate, and a caller must say so. */
  truncated: boolean;
  /** Definitions the target model cannot express; they have no entries and a cutover cannot be planned around them. */
  refused: number;
  /**
   * Two source constructs claiming one document name (L31 round 3, review P2-4). The plan drops the loser, so the estate is
   * **not complete**: the collided identity has no document and a version that looks fully published is not.
   */
  collisions: number;
}

/** Build one tenant's map. Deterministic: same rows, same entries. */
export async function buildStateMachineVersionMap(
  orgId: string,
  deps: StateMachineVersionMapDeps,
): Promise<StateMachineVersionMapResult> {
  const { rows, truncated } = await deps.sources.listStateMachineVersions(orgId);
  const definitions = await deps.workflowDocuments.listDocuments(orgId);

  const plan = buildCompilationPlan(
    rows,
    definitions.map((definition) => ({
      orgId: definition.orgId,
      workflowId: definition.workflowId,
      version: definition.version,
      fingerprint: fingerprintOf(definition.document),
      published: definition.status === "published",
      draft: definition.status === "draft",
      source: definition.source,
    })),
    deps.guards ? { guards: deps.guards } : {},
  );

  // The id for (name, version), **only when that row is published** (round 2, P1-4). The plan says which version the identity
  // resolves to; the store says whether it is there — and "there as a draft" is not "startable". A definitionId filled for a
  // draft let the shadow (and, before the cutover, the document computer) execute a version the service refuses to start
  // (RFC-005 §D3: only `published` is pinnable), so the measurement would have proven documents production cannot run.
  const idByVersion = new Map<string, string>();
  for (const definition of definitions) {
    if (definition.status !== "published") continue;
    idByVersion.set(`${definition.workflowId}\u0000${definition.version}`, definition.id);
  }

  return {
    entries: plan.documents.map((document) => ({
      identity: document.identity,
      workflowId: document.workflowId,
      stateMachine: document.stateMachine,
      typeVersion: document.stateMachineVersion,
      event: document.event,
      documentName: document.documentName,
      workflowVersion: document.version,
      documentId: document.workflowId
        ? (idByVersion.get(`${document.workflowId}\u0000${document.version}`) ?? null)
        : null,
      action: document.action,
    })),
    truncated,
    refused: plan.refused.length,
    collisions: plan.collisions.length,
  };
}

/** The map, indexed for the two questions a caller asks: "what serves this aggregate version?" and "what does retiring this serve?" */
export interface StateMachineVersionMap {
  entries: readonly StateMachineVersionMapping[];
  /** Every event of one aggregate version. Empty when the version is not planned (refused, or not read). */
  forStateMachineVersion(aggregate: string, version: number): StateMachineVersionMapping[];
  /** The aggregate identities a workflow version serves. Empty when the document is not a translated aggregate. */
  forWorkflowVersion(workflowId: string, version: number): StateMachineVersionMapping[];
}

export function indexStateMachineVersionMap(
  entries: readonly StateMachineVersionMapping[],
): StateMachineVersionMap {
  const byStateMachine = new Map<string, StateMachineVersionMapping[]>();
  const byDocument = new Map<string, StateMachineVersionMapping[]>();
  for (const entry of entries) {
    const stateMachineKey = `${entry.stateMachine}\u0000${entry.typeVersion}`;
    const documentKey = `${entry.workflowId ?? entry.identity}\u0000${entry.workflowVersion}`;
    byStateMachine.set(stateMachineKey, [...(byStateMachine.get(stateMachineKey) ?? []), entry]);
    byDocument.set(documentKey, [...(byDocument.get(documentKey) ?? []), entry]);
  }
  return {
    entries,
    forStateMachineVersion(aggregate, version) {
      return byStateMachine.get(`${aggregate}\u0000${version}`) ?? [];
    },
    forWorkflowVersion(workflowId, version) {
      return byDocument.get(`${workflowId}\u0000${version}`) ?? [];
    },
  };
}

/**
 * The retirement blast radius, as the service sees it (P1-3, RFC-005 §D3b).
 *
 * Under one-run-per-transition, archiving a version means every future transition of an instance pinned to the aggregate
 * version that document serves is refused — and `publishedCallersOf` counts only *workflow* callers, so the operator saw
 * nothing. This port answers the missing half: which aggregate versions a workflow version serves, and how many live
 * instances are pinned to each.
 *
 * The count excludes instances sitting in a **final** state (the definition says which), so "live" means "will still try to
 * transition". The number is a snapshot: an instance created after the read is not counted, exactly like `callers`.
 *
 * The port is a **function of the composition root** (it needs the runtime tables), which is why the service takes it as an
 * optional dependency: absent, the answer says `null` — "not measured" — rather than an empty list that would read as
 * "nothing affected".
 */
export function createStateMachineRetirementBlastRadius(
  deps: StateMachineVersionMapDeps & { instances: StateMachineInstancePinnedCounts },
): StateMachineRetirementBlastRadiusPort {
  return {
    /**
     * No per-process cache (round 3, P1-2). The round-2 version cached the map for the life of the process, so a version
     * defined or published *after* the first retirement was invisible to every later one — and an invisible version
     * produces `[]`, which reads as "nothing affected". RFC-005 already budgets one version read per retirement (it is a
     * rare, human act), so the fix is to read every time and let the answer be honest.
     *
     * Truncation and refusals are first-class: the map cannot be complete over a bounded read or over a definition the
     * translator cannot express, so the answer is `null` — "not measured" — rather than a partial list (round 3, P1-2).
     */
    async forWorkflowVersion(orgId, workflowId, version) {
      const index = await buildIndex(orgId, deps);
      if (index.truncated || index.refused > 0 || index.collisions > 0) return null;
      const entries = index.map.forWorkflowVersion(workflowId, version);
      return Promise.all(
        entries.map(
          async (entry): Promise<StateMachineRetirementBlastRadius> => ({
            stateMachine: entry.stateMachine,
            typeVersion: entry.typeVersion,
            documentName: entry.documentName,
            workflowVersion: entry.workflowVersion,
            instances: await deps.instances.countPinnedTo(
              orgId,
              entry.stateMachine,
              entry.typeVersion,
              index.terminalStates.get(`${entry.stateMachine}\u0000${entry.typeVersion}`) ?? [],
            ),
          }),
        ),
      );
    },
  };
}

/**
 * The **per-transition lookup** the shadow and the cutover call (RFC-WORKFLOW-006 §7 step 4/5, L30).
 *
 * A map is built from two reads and a plan, so it cannot be rebuilt inside a transition: a storefront cart transition
 * would pay two table reads plus a parity run per event. This resolver builds it per tenant and caches it, and the cache
 * is the interesting decision:
 *
 * - **It expires** (`ttlMs`, default 30 s). Round 3 removed a permanent per-process cache from the retirement blast
 *   radius for exactly this reason: a version published after the first lookup was invisible for the life of the process,
 *   and an invisible document answers "no such mapping", which reads as "nothing to migrate". A bounded TTL keeps a
 *   freshly published document visible within one window without a read per transition.
 * - **A miss refreshes**, subject to `missRefreshMs` (default 1 s per tenant) so a genuinely missing document cannot turn
 *   every transition into two reads. That is what makes "publish, then shadow" work without a restart: the first shadowed
 *   transition after the publish sees the document at the cost of one rebuild.
 * - **Ambiguity is not guessed.** The resolver answers exactly one entry per `(aggregate, version, event)`; a truncated read
 *   or a refused definition means the map is *not* complete, so the resolver answers `null` (a shadow failure, a named
 *   cutover failure) rather than a plausible-looking wrong document.
 *
 * `definitionId` is required, not optional, and that is the pin: `WorkflowService.startEngineRun` names an id, so a
 * document that is planned but not authored/published has no id and cannot be started. The resolver therefore never lets a
 * caller fall back to resolving by name (the bug the pinned start exists to prevent).
 */
export interface ResolvedStateMachineDocument {
  /** `<aggregate>/v<typeVersion>/<event>` — the plan's identity, carried for the run's provenance. */
  identity: string;
  documentName: string;
  workflowVersion: number;
  /** The pinned `workflow_documents.id`. Never null: the resolver refuses instead. */
  documentId: string;
}

export interface StateMachineDocumentResolver {
  /** The document that serves this state machine version + event, or `null` when none is **published**. */
  resolve(input: {
    orgId: string;
    stateMachine: string;
    typeVersion: number;
    event: string;
  }): Promise<ResolvedStateMachineDocument | null>;
  /**
   * The version a **new instance** of this state machine may start on (L31 round 2, review P1-4).
   *
   * The highest version whose **every** compiled event resolves to a published document. `null` when the tenant has no
   * startable version (no documents, some documents missing, a truncated read, or a refused definition) — the caller must
   * refuse the start rather than invent a version, because an instance pinned to a half-published version strands on its
   * first missing event.
   *
   * It uses the same cached index as {@link resolve} — one map read per tenant per TTL, not a second source — and the same
   * miss-refresh rule, so publishing the documents makes a start possible without a restart.
   */
  startableVersion(input: { orgId: string; stateMachine: string }): Promise<number | null>;
  /**
   * Drop one tenant's cache now, instead of waiting for the TTL.
   *
   * The TTL is the production staleness bound (30 s) and the miss-refresh is what makes a freshly published document visible
   * without this call, so nothing *must* call it — it exists for two callers that want it exact (round 2, P2: the method had
   * no caller, so this is the decision, not an accident): a test proving publish-then-shadow without waiting, and a future
   * composition that publishes inside the process and would rather invalidate than wait one window.
   */
  invalidate(orgId: string): void;
}

export interface StateMachineDocumentResolverOptions extends StateMachineVersionMapDeps {
  /** How long a tenant's map stays valid. Default 30_000 ms. */
  ttlMs?: number;
  /** Minimum spacing between refreshes triggered by a miss, per tenant. Default 1_000 ms. */
  missRefreshMs?: number;
  /**
   * How many tenants' maps are kept. Default 64.
   *
   * The cache is per tenant and a process serves many; unbounded it would keep one built map (two table reads' worth of rows)
   * per tenant forever. Insertion order is the eviction order, the same rule the compiled-expression cache uses.
   */
  maxTenants?: number;
  now?: () => number;
}

export function createStateMachineDocumentResolver(
  options: StateMachineDocumentResolverOptions,
): StateMachineDocumentResolver {
  const ttlMs = options.ttlMs ?? 30_000;
  const missRefreshMs = options.missRefreshMs ?? 1_000;
  const maxTenants = options.maxTenants ?? 64;
  const now = options.now ?? (() => Date.now());
  const cache = new Map<
    string,
    { index: ReturnType<typeof indexStateMachineVersionMap>; builtAt: number; complete: boolean }
  >();

  async function build(orgId: string): Promise<{
    index: ReturnType<typeof indexStateMachineVersionMap>;
    builtAt: number;
    complete: boolean;
  }> {
    const built = await buildStateMachineVersionMap(orgId, {
      sources: options.sources,
      workflowDocuments: options.workflowDocuments,
      ...(options.guards ? { guards: options.guards } : {}),
    });
    const entry = {
      index: indexStateMachineVersionMap(built.entries),
      builtAt: now(),
      // A truncated read or a refused definition means the map covers part of the estate: "no entry" for such a tenant
      // is "not known", never "not a translated aggregate".
      complete: !built.truncated && built.refused === 0 && built.collisions === 0,
    };
    // Refresh the tenant's insertion order, then evict the oldest beyond the bound.
    cache.delete(orgId);
    cache.set(orgId, entry);
    while (cache.size > maxTenants) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return entry;
  }

  function lookup(
    index: ReturnType<typeof indexStateMachineVersionMap>,
    stateMachine: string,
    typeVersion: number,
    event: string,
  ): ResolvedStateMachineDocument | null {
    const entry = index
      .forStateMachineVersion(stateMachine, typeVersion)
      .find((candidate) => candidate.event === event);
    if (!entry || entry.documentId === null) return null;
    return {
      identity: entry.identity,
      documentName: entry.documentName,
      workflowVersion: entry.workflowVersion,
      documentId: entry.documentId,
    };
  }

  return {
    async resolve({ orgId, stateMachine, typeVersion, event }) {
      let entry = cache.get(orgId);
      if (!entry || now() - entry.builtAt >= ttlMs) entry = await build(orgId);
      const found = lookup(entry.index, stateMachine, typeVersion, event);
      if (found) return found;
      if (!entry.complete) return null;
      // The document may have been published after this map was built; one rebuild per `missRefreshMs` makes that visible
      // without a read per transition.
      if (now() - entry.builtAt < missRefreshMs) return null;
      const rebuilt = await build(orgId);
      return lookup(rebuilt.index, stateMachine, typeVersion, event);
    },

    async startableVersion({ orgId, stateMachine }) {
      let entry = cache.get(orgId);
      if (!entry || now() - entry.builtAt >= ttlMs) entry = await build(orgId);
      // **An incomplete map cannot answer this question** (review P1-4): the answer is "the highest startable version", and a
      // truncated read or a refused definition means a *higher* version may exist beyond what was read. Answering from the
      // partial set would pin a new instance to an older version than the published documents can serve — the very drift this pin exists
      // to prevent — so the honest answer is `null` (refuse the start), never a guess.
      if (!entry.complete) return null;
      const found = startableVersionIn(entry.index, stateMachine);
      if (found !== null) return found;
      // Same miss-refresh as `resolve`: a publish that just happened must make a start possible without a restart.
      if (now() - entry.builtAt < missRefreshMs) return null;
      const rebuilt = await build(orgId);
      return rebuilt.complete ? startableVersionIn(rebuilt.index, stateMachine) : null;
    },

    invalidate(orgId) {
      cache.delete(orgId);
    },
  };
}

/**
 * The highest version whose **every** mapped event has a published `definitionId`, or `null`.
 *
 * "Every" is the point (review P1-4): a version with only some documents resolves each missing event to `null` and would
 * strand an instance on it, so it is not startable. A version with no mapped event at all (a refused definition, or a
 * version the plan never saw) is not startable either.
 */
function startableVersionIn(
  index: ReturnType<typeof indexStateMachineVersionMap>,
  stateMachine: string,
): number | null {
  const byVersion = new Map<number, boolean>();
  for (const entry of index.entries) {
    if (entry.stateMachine !== stateMachine) continue;
    const published = entry.documentId !== null;
    byVersion.set(entry.typeVersion, (byVersion.get(entry.typeVersion) ?? true) && published);
  }
  let best: number | null = null;
  for (const [version, allPublished] of byVersion) {
    if (!allPublished) continue;
    if (best === null || version > best) best = version;
  }
  return best;
}

interface BlastRadiusIndex {
  map: StateMachineVersionMap;
  /** The definition's `final` states per `aggregate\0version` — an instance there will never transition again. */
  terminalStates: Map<string, string[]>;
  /** True when the version read hit its bound: the map covers part of the estate, so no answer can claim completeness. */
  truncated: boolean;
  /** Definitions the target model cannot express: their aggregate versions are absent from the map. */
  refused: number;
  /** Colliding document names: the map cannot cover the estate, so no answer may claim completeness. */
  collisions: number;
}

async function buildIndex(
  orgId: string,
  deps: StateMachineVersionMapDeps,
): Promise<BlastRadiusIndex> {
  const rows = await deps.sources.listStateMachineVersions(orgId);
  const built = await buildStateMachineVersionMap(orgId, {
    ...deps,
    // Reuse the rows already read: one version read per build, not one per entry.
    sources: { listStateMachineVersions: async () => rows },
  });
  const terminalStates = new Map<string, string[]>();
  for (const row of rows.rows) {
    terminalStates.set(
      `${row.name}\u0000${row.version}`,
      Object.entries(row.definition.states)
        .filter(([, state]) => state.final === true)
        .map(([name]) => name),
    );
  }
  return {
    map: indexStateMachineVersionMap(built.entries),
    terminalStates,
    truncated: built.truncated,
    refused: built.refused,
    collisions: built.collisions,
  };
}
