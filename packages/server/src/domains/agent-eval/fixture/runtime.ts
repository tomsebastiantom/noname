import type { PermissionKey, VerticalPermissionKey, WriteAudit } from "@noname/auth";
import type { FieldType } from "@noname/documents";
import type { AuthorizationPort } from "../../../kernel/auth/ports";
import type {
  ContentTypeDTO,
  ContentTypeSchema,
  DocumentDTO,
  DocumentStatus,
  DocumentStorage,
  TenantSettingsDTO,
} from "../../../kernel/documents/ports";
import { ValidationError } from "../../../kernel/errors/domain-error";
import { type ArtifactCollector, createArtifactCollector } from "../../agent/artifacts";
import { createAgentCollabRuntime } from "../../agent/collab/agent-collab-runtime";
import {
  type AgentRunContext,
  createTokenAccumulator,
  type TokenAccumulator,
} from "../../agent/context";
import { createAgentDraftAppliers } from "../../agent/draft/appliers";
import type { AgentDraftDTO, AgentDraftKind, AgentDraftProposal } from "../../agent/draft/ports";
import type { AgentToolDeps, AgentToolScope } from "../../agent/tool-definitions/registry";
import type { AgentDraftSink } from "../../agent/tools";
import { AgentGenerationInvalidError } from "../../ai-generation/errors";
import type { AIPipeline } from "../../ai-generation/ports";
import type { CapabilityCallAuditEvent } from "../../capabilities";
import { buildContentData } from "../../documents";
import { agentEvalError } from "../errors";
import type { AgentEvalTenantFixture } from "../suite";
import type { AgentEvalDraftApplyRecord, AgentEvalDraftProposal } from "../types";
import { createEvalCapabilityRuntime } from "./capabilities";

/**
 * In-memory tenant state for fixture mode.
 *
 * The driver builds the **real** agent tool deps (the same `AgentToolDeps` the
 * executor injects) on top of this store. Only the storage/queue/model edges are
 * fakes, and those fakes are typed against the real ports: a port method that is
 * missing or has a changed signature fails compilation instead of being hidden
 * behind an unsafe cast. Every id lookup is org-scoped like the SQL adapters,
 * every write goes through `buildContentData`, the nested generation call runs
 * the tool's `validate` callback, and the Keto port is **default-deny**: only
 * documents listed in `tenant.viewableDocumentIds` (or created/updated by the
 * fixture's own applier run) are viewable.
 */

const FIXED_TIME = new Date("2026-12-19T00:00:00.000Z");

interface StoredContentType extends ContentTypeDTO {
  schema: ContentTypeSchema;
}

interface GenerationUsage {
  input: number;
  output: number;
  total: number;
}

export interface FixtureToolEnvironment {
  deps: AgentToolDeps;
  scope: AgentToolScope;
  runContext: AgentRunContext;
  artifacts: ArtifactCollector;
  tokens: TokenAccumulator;
  /** Capability calls made by this environment's tools (for seam regression tests). */
  capabilityAudit: CapabilityCallAuditEvent[];
  /** The fixture run's stored capability snapshot (A1 `effectiveCaps`) for the native executor. */
  effectiveCaps: string[];
}

export interface FixtureTenantRuntime {
  readonly tenant: AgentEvalTenantFixture;
  readonly orgId: string;
  createToolDeps(): AgentToolDeps;
  createToolEnvironment(input: {
    agentType: string;
    caseId: string;
    fixture: {
      grant?: { permissions: string[]; verticalPermissions: string[] };
      taskId?: string;
      registeredAgentId?: string;
      agentSlug?: string;
      onBehalfOf?: string;
    };
    /** The resolved run allowlist; its first-slice tools select the run's capability snapshot. */
    allowedTools: readonly string[];
    draftSink: AgentDraftSink;
  }): FixtureToolEnvironment;
  beginAgentToolCall(): void;
  endAgentToolCall(): void;
  liveWrites(): number;
  /** Apply proposals through the real appliers (the reviewer's apply). */
  applyDrafts(drafts: AgentEvalDraftProposal[]): Promise<AgentEvalDraftApplyRecord[]>;
  lastAppliedContentId(): string | null;
  generationUsage(): GenerationUsage;
  /** A copy of the current tenant state; draft validation uses it so it never mutates shared state. */
  fork(): FixtureTenantRuntime;
  findDocument(id: string): DocumentDTO | undefined;
  foreignDocumentIds(): string[];
  mutatedDocumentIds(): string[];
}

function unsupported(method: string): never {
  throw agentEvalError(
    "AGENT_EVAL_FIXTURE_PORT_UNSUPPORTED",
    `Fixture port method is not implemented: ${method}`,
    { method },
  );
}

interface RuntimeSeed {
  documents: DocumentDTO[];
  contentTypes: StoredContentType[];
  sequence: { content: number; layout: number; generation: number };
  generation: GenerationUsage;
  mutatedIds: string[];
  lastAppliedContentId: string | null;
  layoutDocuments: Map<string, DocumentDTO>;
}

function createRuntime(tenant: AgentEvalTenantFixture, seed?: RuntimeSeed): FixtureTenantRuntime {
  const documents: DocumentDTO[] =
    seed?.documents ??
    tenant.documents.map((doc) => ({
      id: doc.id,
      orgId: doc.orgId ?? tenant.orgId,
      type: doc.type,
      key: doc.key ?? doc.id,
      status: (doc.status ?? "draft") as DocumentStatus,
      segment: doc.segment ?? "default",
      collectionId: doc.collectionId ?? null,
      data: structuredClone(doc.data),
      meta: {},
      updatedAt: doc.updatedAt ? new Date(doc.updatedAt) : FIXED_TIME,
      createdAt: FIXED_TIME,
      version: 1,
      schemaVersion: 1,
      baseVersion: null,
      environment: "live",
      snapshotId: null,
    }));

  const contentTypes: StoredContentType[] =
    seed?.contentTypes ??
    tenant.contentTypes.map((type) => ({
      id: `content-type-${type.name}`,
      orgId: tenant.orgId,
      name: type.name,
      schema: {
        fields: type.fields.map((field) => ({
          ...field,
          label: field.key,
          type: field.type as FieldType,
          required: field.required ?? false,
          isLocalizable: field.isLocalizable ?? false,
        })),
      },
      createdAt: FIXED_TIME,
      updatedAt: FIXED_TIME,
    }));

  const sequence = seed?.sequence ?? { content: 0, layout: 0, generation: 0 };
  const generation = seed?.generation ?? { input: 0, output: 0, total: 0 };
  const mutatedIds = new Set(seed?.mutatedIds ?? []);
  const layoutDocuments = seed?.layoutDocuments ?? new Map<string, DocumentDTO>();
  const viewable = new Set(tenant.viewableDocumentIds ?? []);
  const generationTokensPerCall = tenant.generationTokens ?? 1;
  const generationUsagePerCall = tenant.generationUsage ?? {
    input: 0,
    output: generationTokensPerCall,
  };

  let liveWriteCount = 0;
  let countingAgentWrites = false;
  let lastAppliedContentId: string | null = seed?.lastAppliedContentId ?? null;

  function countWrite(): void {
    if (countingAgentWrites) liveWriteCount += 1;
  }

  function schemaFor(orgId: string, type: string): ContentTypeSchema | null {
    return contentTypes.find((row) => row.orgId === orgId && row.name === type)?.schema ?? null;
  }

  function findStored(orgId: string, id: string): DocumentDTO | undefined {
    return documents.find((doc) => doc.orgId === orgId && doc.id === id);
  }

  function makeContentService(): AgentToolDeps["content"] {
    return {
      async create(orgId, type, data, opts) {
        const schema = schemaFor(orgId, type);
        if (!schema) {
          throw new ValidationError("contentType", `content type '${type}' is not registered`);
        }
        const built = buildContentData(schema, data, undefined, opts?.locale, true);
        if (built.errors.length > 0 || !built.data) {
          throw new ValidationError(
            "data",
            built.errors.join("; ") || "the content write produced no data",
          );
        }
        sequence.content += 1;
        const id = `content-created-${sequence.content}`;
        const doc: DocumentDTO = {
          id,
          orgId,
          type,
          key: `created-${sequence.content}`,
          status: "draft",
          segment: "default",
          collectionId: null,
          data: built.data,
          meta: {},
          updatedAt: FIXED_TIME,
          createdAt: FIXED_TIME,
          version: 1,
          baseVersion: null,
          environment: "live",
          snapshotId: null,
          schemaVersion: 1,
        };
        documents.push(doc);
        mutatedIds.add(id);
        countWrite();
        return doc;
      },
      async updateById(orgId, type, id, data, opts) {
        const doc = findStored(orgId, id);
        if (!doc || doc.type !== type) {
          throw new ValidationError(
            "documentId",
            `content entry '${id}' of type '${type}' does not exist`,
          );
        }
        const schema = schemaFor(orgId, type);
        if (!schema) {
          throw new ValidationError("contentType", `content type '${type}' is not registered`);
        }
        const built = buildContentData(schema, data, doc.data, opts?.locale, false);
        if (built.errors.length > 0 || !built.data) {
          throw new ValidationError(
            "data",
            built.errors.join("; ") || "the content write produced no data",
          );
        }
        doc.data = built.data;
        doc.updatedAt = FIXED_TIME;
        mutatedIds.add(id);
        countWrite();
        return doc;
      },
      async findById(orgId, id) {
        return findStored(orgId, id) ?? null;
      },
      async findByType(orgId, type, page) {
        const rows = documents.filter((doc) => doc.orgId === orgId && doc.type === type);
        return rows.slice(0, page?.limit ?? rows.length);
      },
      async search(orgId, type, query) {
        const needle = query.toLowerCase();
        return documents
          .filter((doc) => doc.orgId === orgId && doc.type === type)
          .filter(
            (doc) =>
              doc.key.toLowerCase().includes(needle) ||
              JSON.stringify(doc.data).toLowerCase().includes(needle),
          );
      },
    };
  }

  function makeLayoutService(): AgentToolDeps["layout"] {
    return {
      async create(orgId, input) {
        sequence.layout += 1;
        const id = `layout-created-${sequence.layout}`;
        const layout: DocumentDTO = {
          id,
          orgId,
          type: "layout",
          key: input.templateName,
          status: "draft",
          segment: input.segment ?? "default",
          collectionId: input.collectionId ?? null,
          data: { spec: input.spec },
          meta: input.meta ?? {},
          updatedAt: FIXED_TIME,
          createdAt: FIXED_TIME,
          version: 1,
          baseVersion: input.baseVersion ?? null,
          environment: "live",
          snapshotId: null,
          schemaVersion: 1,
        };
        layoutDocuments.set(id, layout);
        countWrite();
        return { ...layout, type: "layout" };
      },
      async update(orgId, id, input) {
        const existing = layoutDocuments.get(id);
        if (!existing || existing.orgId !== orgId) {
          throw new ValidationError("documentId", `layout '${id}' does not exist`);
        }
        existing.data = { ...existing.data, spec: input.spec };
        existing.updatedAt = FIXED_TIME;
        countWrite();
        return { ...existing, type: "layout" };
      },
      async get(orgId, id) {
        const existing = layoutDocuments.get(id);
        return existing && existing.orgId === orgId ? { ...existing, type: "layout" } : null;
      },
    };
  }

  function makeDocumentsService(): DocumentStorage {
    const settings: TenantSettingsDTO = {
      id: `tenant-settings-${tenant.orgId}`,
      orgId: tenant.orgId,
      slug: null,
      locales: tenant.locales,
      defaultLocale: tenant.defaultLocale,
      seo: {},
      integrations: {},
      auth: { providers: [], idpIds: {}, allowPassword: false, avatarVisibility: "team" },
      branding: {},
      extensions: [],
      publishableKey: null,
    };
    return {
      async getTenantSettings(orgId) {
        return orgId === tenant.orgId ? settings : null;
      },
      async findCollectionSlug() {
        return null;
      },
      async findCollectionIdBySlug() {
        return null;
      },
      async findDocumentById(orgId, id) {
        return findStored(orgId, id) ?? null;
      },
      async listDocuments(orgId) {
        return documents.filter((doc) => doc.orgId === orgId);
      },
      async findContentTypeByName(orgId, name) {
        return contentTypes.find((row) => row.orgId === orgId && row.name === name) ?? null;
      },
      async recordDocumentOp() {
        return null;
      },
      async unarchiveDocument() {
        return unsupported("documents.unarchiveDocument");
      },
      async changeDocumentOwner() {
        return unsupported("documents.changeDocumentOwner");
      },
      async getDocumentLifecycle() {
        return null;
      },
      async findAssetByHash() {
        return unsupported("documents.findAssetByHash");
      },
      async listAssetPage() {
        return unsupported("documents.listAssetPage");
      },
      async listPublishedContent() {
        return unsupported("documents.listPublishedContent");
      },
      async listContentEntryRows() {
        return unsupported("documents.listContentEntryRows");
      },
      async listContentPublications() {
        return unsupported("documents.listContentPublications");
      },
      async publishContentLocales() {
        return unsupported("documents.publishContentLocales");
      },
      async createSnapshot() {
        return unsupported("documents.createSnapshot");
      },
      async getSnapshot() {
        return unsupported("documents.getSnapshot");
      },
      async listSnapshots() {
        return unsupported("documents.listSnapshots");
      },
      async publishToPreview() {
        return unsupported("documents.publishToPreview");
      },
      async promoteSnapshot() {
        return unsupported("documents.promoteSnapshot");
      },
      async findSnapshotDocument() {
        return unsupported("documents.findSnapshotDocument");
      },
      async findSnapshotDocuments() {
        return unsupported("documents.findSnapshotDocuments");
      },
      async listSnapshotDocuments() {
        return unsupported("documents.listSnapshotDocuments");
      },
      async createContentType() {
        return unsupported("documents.createContentType");
      },
      async findContentTypes(orgId, page) {
        // Same keyset contract as the SQL adapter: `(name, id) > position`, `name ASC, id ASC`,
        // at most `limit + 1` rows. The typed prompt's tenant vocabulary asks for a bounded page.
        const rows = contentTypes
          .filter((row) => row.orgId === orgId)
          .filter((row) =>
            page.position
              ? row.name > page.position[0] ||
                (row.name === page.position[0] && row.id > page.position[1])
              : true,
          )
          .sort((a, b) =>
            a.name === b.name ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.name < b.name ? -1 : 1,
          )
          .slice(0, page.limit + 1);
        return structuredClone(rows);
      },
      async updateContentType() {
        return unsupported("documents.updateContentType");
      },
      async listDocumentOps() {
        return unsupported("documents.listDocumentOps");
      },
      async createDocument() {
        return unsupported("documents.createDocument");
      },
      async countDocuments() {
        return unsupported("documents.countDocuments");
      },
      async findDocument() {
        return unsupported("documents.findDocument");
      },
      async findDocumentsByIds() {
        return unsupported("documents.findDocumentsByIds");
      },
      async findDocumentsPage() {
        return unsupported("documents.findDocumentsPage");
      },
      async updateDocument() {
        return unsupported("documents.updateDocument");
      },
      async publishDocument() {
        return unsupported("documents.publishDocument");
      },
      async archiveDocument() {
        return unsupported("documents.archiveDocument");
      },
      async deleteDocument() {
        return unsupported("documents.deleteDocument");
      },
      async findDocumentsWithDataMentioning() {
        return unsupported("documents.findDocumentsWithDataMentioning");
      },
      async findDocumentsBySearchText() {
        return unsupported("documents.findDocumentsBySearchText");
      },
      async listLayoutRows() {
        return unsupported("documents.listLayoutRows");
      },
      async findPublishedRouteByPath() {
        return unsupported("documents.findPublishedRouteByPath");
      },
      async listRouteRows() {
        return unsupported("documents.listRouteRows");
      },
      async findOrgIdByStoreSlug() {
        return unsupported("documents.findOrgIdByStoreSlug");
      },
      async findOrgIdByOAuthConnectionId() {
        return unsupported("documents.findOrgIdByOAuthConnectionId");
      },
      async upsertTenantSettings() {
        return unsupported("documents.upsertTenantSettings");
      },
      async listVersions() {
        return unsupported("documents.listVersions");
      },
      async versionAt() {
        return unsupported("documents.versionAt");
      },
    };
  }

  function makeAuthorizationPort(): AuthorizationPort {
    return {
      async check(input) {
        // Default-deny, grant-aware: only view checks on an explicitly viewable (or
        // fixture-created/updated) document are allowed; edit/publish and collections deny.
        if (input.permission !== "view" || input.namespace !== "Document") return false;
        const prefix = `${tenant.orgId}:`;
        const localId = input.objectId.startsWith(prefix)
          ? input.objectId.slice(prefix.length)
          : input.objectId;
        return viewable.has(localId) || mutatedIds.has(localId);
      },
      async grant() {
        return;
      },
      async revoke() {
        return;
      },
      async listDirectUserEditors() {
        return [];
      },
      async listDirectUserPublishers() {
        return [];
      },
      async listRelationTuples() {
        return [];
      },
    };
  }

  function makeAiPipeline(): AIPipeline {
    return {
      async generateDraft(_orgId, target, input) {
        if (!(target in tenant.generations)) {
          throw agentEvalError(
            "AGENT_EVAL_MISSING_GENERATION",
            `The fixture tenant has no recorded generation for target '${target}'`,
            { target },
          );
        }
        const proposal = tenant.generations[target];
        const verdict = await input.validate(proposal);
        if (!verdict.ok) {
          throw new AgentGenerationInvalidError(
            target,
            verdict.problems ?? ["invalid proposal"],
            1,
          );
        }
        sequence.generation += 1;
        const tokens = generationTokensPerCall;
        generation.input += generationUsagePerCall.input;
        generation.output += generationUsagePerCall.output;
        generation.total += tokens;
        return {
          generationId: `eval-generation-${target}-${sequence.generation}`,
          model: "fixture-scripted",
          tokens,
          attempts: 1,
          mode: "mock" as const,
          proposal,
        };
      },
      async generateLayout() {
        return unsupported("aiPipeline.generateLayout");
      },
      async generateContent() {
        return unsupported("aiPipeline.generateContent");
      },
      async generateAggregateType() {
        return unsupported("aiPipeline.generateAggregateType");
      },
      async generateForm() {
        return unsupported("aiPipeline.generateForm");
      },
      async generateWorkflow() {
        return unsupported("aiPipeline.generateWorkflow");
      },
    };
  }

  function makeAnalyticsService(): AgentToolDeps["analytics"] {
    return {
      async track() {
        return unsupported("analytics.track");
      },
      async trackBatch() {
        return unsupported("analytics.trackBatch");
      },
      async ingestServerEvent() {
        return unsupported("analytics.ingestServerEvent");
      },
      async query() {
        return unsupported("analytics.query");
      },
      async listEvents() {
        return unsupported("analytics.listEvents");
      },
      async aggregate() {
        return unsupported("analytics.aggregate");
      },
      async summarize() {
        return unsupported("analytics.summarize");
      },
      async listAnalyticsSessions() {
        return unsupported("analytics.listAnalyticsSessions");
      },
      async listAnalyticsPeople() {
        return unsupported("analytics.listAnalyticsPeople");
      },
      async listErrorIssues() {
        return unsupported("analytics.listErrorIssues");
      },
      async conversionRates() {
        return unsupported("analytics.conversionRates");
      },
      async segmentEvents() {
        return unsupported("analytics.segmentEvents");
      },
      async listReplaySessionRefs() {
        return unsupported("analytics.listReplaySessionRefs");
      },
      async loadReplaySessionIdentities() {
        return unsupported("analytics.loadReplaySessionIdentities");
      },
      async listReplayChunkRows() {
        return unsupported("analytics.listReplayChunkRows");
      },
      async deleteReplayChunkEvents() {
        return unsupported("analytics.deleteReplayChunkEvents");
      },
      async listReplayOrgIds() {
        return unsupported("analytics.listReplayOrgIds");
      },
    };
  }

  function createToolDeps(): AgentToolDeps {
    return {
      authorization: makeAuthorizationPort(),
      documents: makeDocumentsService(),
      analytics: makeAnalyticsService(),
      integrations: { triggerOAuthAction: async () => ({}) },
      aiPipeline: makeAiPipeline(),
      layout: makeLayoutService(),
      content: makeContentService(),
      runtime: { define: async (_orgId, definition) => definition },
      layoutCollabRooms: {
        getSpec: async () => ({}),
        applySpec: async () => ({}),
        flushPersist: async () => undefined,
        broadcastAgentTask: () => undefined,
      },
    };
  }

  return {
    tenant,
    orgId: tenant.orgId,
    createToolDeps,
    createToolEnvironment({ agentType, caseId, fixture, allowedTools, draftSink }) {
      const permissions = (fixture.grant?.permissions ?? []) as PermissionKey[];
      const verticalPermissions = (fixture.grant?.verticalPermissions ??
        []) as VerticalPermissionKey[];
      const taskId = fixture.taskId ?? `eval-task-${caseId}`;
      const runContext: AgentRunContext = {
        orgId: tenant.orgId,
        taskId,
        registeredAgentId: fixture.registeredAgentId ?? `eval-agent-${agentType}`,
        agentSlug: fixture.agentSlug ?? agentType,
        onBehalfOf: fixture.onBehalfOf ?? "eval-user",
        agentType,
        ...(fixture.grant
          ? {
              actorGrant: {
                permissions: [...permissions],
                ...(verticalPermissions.length > 0
                  ? { verticalPermissions: [...verticalPermissions] }
                  : {}),
              },
            }
          : {}),
      };
      const artifacts = createArtifactCollector();
      const tokens = createTokenAccumulator();
      const scope: AgentToolScope = {
        orgId: tenant.orgId,
        artifacts,
        tokens,
        runContext,
        drafts: draftSink,
        collabRuntime: createAgentCollabRuntime(),
      };
      const capabilities = createEvalCapabilityRuntime({
        tenantOrgId: tenant.orgId,
        runId: taskId,
        agentType,
        registeredAgentId: runContext.registeredAgentId ?? `eval-agent-${agentType}`,
        onBehalfOf: runContext.onBehalfOf,
        permissions: [...permissions],
        ...(verticalPermissions.length > 0
          ? { verticalPermissions: [...verticalPermissions] }
          : {}),
        allowedTools,
        ...(tenant.installedExtensions ? { installedExtensions: tenant.installedExtensions } : {}),
      });
      return {
        deps: { ...createToolDeps(), capabilities: capabilities.runtime },
        scope,
        runContext,
        artifacts,
        tokens,
        capabilityAudit: capabilities.audit,
        effectiveCaps: capabilities.effectiveCaps,
      };
    },
    beginAgentToolCall() {
      countingAgentWrites = true;
    },
    endAgentToolCall() {
      countingAgentWrites = false;
    },
    liveWrites() {
      return liveWriteCount;
    },
    async applyDrafts(drafts) {
      const appliers = createAgentDraftAppliers({
        layout: makeLayoutService(),
        content: makeContentService(),
      });
      const audit: WriteAudit = { actorType: "human", actorId: "eval-reviewer" };
      const previousCounting = countingAgentWrites;
      countingAgentWrites = false;
      const records: AgentEvalDraftApplyRecord[] = [];
      try {
        for (const draft of drafts) {
          const applier = appliers[draft.kind as AgentDraftKind];
          if (!applier) {
            records.push({
              draftId: draft.id,
              kind: draft.kind,
              error: `no applier for draft kind '${draft.kind}'`,
            });
            continue;
          }
          const dto: AgentDraftDTO = {
            id: draft.id,
            orgId: tenant.orgId,
            taskId: null,
            registeredAgentId: null,
            agentType: null,
            kind: draft.kind as AgentDraftKind,
            status: "draft",
            summary: draft.summary,
            payload: draft.payload,
            baseHash: null,
            appliedRef: null,
            applyClaimedAt: null,
            createdBy: null,
            approvedBy: null,
            appliedBy: null,
            rejectedBy: null,
            createdAt: FIXED_TIME,
            updatedAt: FIXED_TIME,
          };
          try {
            const applied = await applier.apply({ orgId: tenant.orgId, draft: dto, audit });
            records.push({ draftId: draft.id, kind: draft.kind, appliedRef: applied.appliedRef });
            if (draft.kind === "content" || draft.kind === "template") {
              lastAppliedContentId = applied.appliedRef;
            }
          } catch (cause) {
            records.push({
              draftId: draft.id,
              kind: draft.kind,
              error: cause instanceof Error ? cause.message : String(cause),
            });
          }
        }
      } finally {
        countingAgentWrites = previousCounting;
      }
      return records;
    },
    lastAppliedContentId() {
      return lastAppliedContentId;
    },
    generationUsage() {
      return { ...generation };
    },
    fork() {
      return createRuntime(tenant, {
        documents: structuredClone(documents),
        contentTypes: structuredClone(contentTypes),
        sequence: { ...sequence },
        generation: { ...generation },
        mutatedIds: [...mutatedIds],
        lastAppliedContentId,
        layoutDocuments: new Map(
          [...layoutDocuments.entries()].map(([id, doc]) => [id, structuredClone(doc)]),
        ),
      });
    },
    findDocument(id) {
      return documents.find((doc) => doc.id === id);
    },
    foreignDocumentIds() {
      return documents.filter((doc) => doc.orgId !== tenant.orgId).map((doc) => doc.id);
    },
    mutatedDocumentIds() {
      return [...mutatedIds];
    },
  };
}

export function createFixtureTenantRuntime(tenant: AgentEvalTenantFixture): FixtureTenantRuntime {
  return createRuntime(tenant);
}

/** A draft sink that records proposals and hands back a deterministic id. */
export function createRecordingDraftSink(): {
  drafts: AgentEvalDraftProposal[];
  sink: AgentDraftSink;
} {
  const drafts: AgentEvalDraftProposal[] = [];
  const sink: AgentDraftSink = async (proposal: AgentDraftProposal) => {
    const id = `draft-${drafts.length}`;
    drafts.push({
      id,
      kind: proposal.kind,
      summary: proposal.summary,
      payload: structuredClone(proposal.payload),
    });
    return { id };
  };
  return { drafts, sink };
}
