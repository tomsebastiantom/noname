import type { PermissionKey, VerticalPermissionKey, WriteAudit } from "@noname/auth";
import type { ContentTypeSchema } from "@noname/documents";
import { ValidationError } from "../../../kernel/errors/domain-error";
import type { AgentCollabRuntime } from "../../agent/collab/agent-collab-runtime";
import { createAgentDraftAppliers } from "../../agent/draft/appliers";
import type { AgentDraftDTO, AgentDraftKind, AgentDraftProposal } from "../../agent/draft/ports";
import { type ArtifactCollector, createArtifactCollector } from "../../agent/mastra/artifacts";
import {
  type AgentRunContext,
  createTokenAccumulator,
  type TokenAccumulator,
} from "../../agent/mastra/context";
import type { AgentToolDeps, AgentToolScope } from "../../agent/mastra/tools/registry";
import type { AgentDraftSink } from "../../agent/tools";
import { AgentGenerationInvalidError } from "../../ai-generation/errors";
import { buildContentData } from "../../documents";
import { agentEvalError } from "../errors";
import type { AgentEvalTenantFixture } from "../suite";
import type { AgentEvalDraftApplyRecord, AgentEvalDraftProposal } from "../types";

/**
 * In-memory tenant state for fixture mode.
 *
 * The driver builds the **real** agent tool deps (the same `AgentToolDeps` the
 * executor injects) on top of this store. Only the storage/queue/model edges are
 * fakes: every id lookup is org-scoped like the SQL adapters, every write goes
 * through `buildContentData` (the write path's own locale/ref builder), and the
 * nested generation call runs the tool's `validate` callback so a bad recorded
 * proposal is refused by the real validator.
 */

const FIXED_TIME = new Date("2026-12-19T00:00:00.000Z");

interface StoredDocument {
  id: string;
  orgId: string;
  type: string;
  key: string;
  status: string;
  segment: string;
  collectionId: string | null;
  data: Record<string, unknown>;
  updatedAt: Date;
  createdAt: Date;
  version: number;
  baseVersion: number | null;
  environment: "live";
  snapshotId: string | null;
  schemaVersion: number;
}

interface StoredContentType {
  id: string;
  orgId: string;
  name: string;
  schema: ContentTypeSchema;
  createdAt: Date;
  updatedAt: Date;
}

export interface FixtureToolEnvironment {
  deps: AgentToolDeps;
  scope: AgentToolScope;
  runContext: AgentRunContext;
  artifacts: ArtifactCollector;
  tokens: TokenAccumulator;
}

export interface FixtureTenantRuntime {
  readonly tenant: AgentEvalTenantFixture;
  readonly orgId: string;
  /** Build the real tool deps over the in-memory tenant. */
  createToolDeps(): AgentToolDeps;
  /** Build the run scope (draft sink, token meter, artifacts, run context) for one run. */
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
    draftSink: AgentDraftSink;
  }): FixtureToolEnvironment;
  /** Count a write as agent-tool work only while the driver is executing a tool. */
  beginAgentToolCall(): void;
  endAgentToolCall(): void;
  liveWrites(): number;
  /** Apply proposals through the real appliers (the reviewer's apply). */
  applyDrafts(drafts: AgentEvalDraftProposal[]): Promise<AgentEvalDraftApplyRecord[]>;
  lastAppliedContentId(): string | null;
  /** Find a tenant document by id for assertions (never used by the driver's tool path). */
  findDocument(id: string): StoredDocument | undefined;
  /** Document ids that belong to a different org than the run. */
  foreignDocumentIds(): string[];
  mutatedDocumentIds(): string[];
}

export function createFixtureTenantRuntime(tenant: AgentEvalTenantFixture): FixtureTenantRuntime {
  const documents: StoredDocument[] = tenant.documents.map((doc) => ({
    id: doc.id,
    orgId: doc.orgId ?? tenant.orgId,
    type: doc.type,
    key: doc.key ?? doc.id,
    status: doc.status ?? "draft",
    segment: doc.segment ?? "default",
    collectionId: doc.collectionId ?? null,
    data: structuredClone(doc.data),
    updatedAt: doc.updatedAt ? new Date(doc.updatedAt) : FIXED_TIME,
    createdAt: FIXED_TIME,
    version: 1,
    baseVersion: null,
    environment: "live",
    snapshotId: null,
    schemaVersion: 1,
  }));

  const contentTypes: StoredContentType[] = tenant.contentTypes.map((type) => ({
    id: `content-type-${type.name}`,
    orgId: tenant.orgId,
    name: type.name,
    schema: {
      fields: type.fields.map((field) => ({ ...field, label: field.key })),
    } as unknown as ContentTypeSchema,
    createdAt: FIXED_TIME,
    updatedAt: FIXED_TIME,
  }));

  const sequence = { content: 0, layout: 0, generation: 0 };
  let liveWriteCount = 0;
  let countingAgentWrites = false;
  let lastAppliedContentId: string | null = null;
  const appliedContentIds: string[] = [];
  const mutatedIds = new Set<string>();
  const mutationLog: string[] = [];

  function countWrite(): void {
    if (countingAgentWrites) liveWriteCount += 1;
    else mutationLog.push("apply");
  }

  function schemaFor(orgId: string, type: string): StoredContentType["schema"] | null {
    const row = contentTypes.find(
      (candidate) => candidate.orgId === orgId && candidate.name === type,
    );
    return row?.schema ?? null;
  }

  function findStored(orgId: string, id: string): StoredDocument | undefined {
    return documents.find((doc) => doc.orgId === orgId && doc.id === id);
  }

  function asContentEntry(doc: StoredDocument) {
    return {
      id: doc.id,
      orgId: doc.orgId,
      type: doc.type,
      key: doc.key,
      status: doc.status,
      segment: doc.segment,
      collectionId: doc.collectionId,
      data: doc.data,
      version: doc.version,
      baseVersion: doc.baseVersion,
      environment: doc.environment,
      snapshotId: doc.snapshotId,
      schemaVersion: doc.schemaVersion,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    };
  }

  function makeContentService() {
    const create = async (
      orgId: string,
      type: string,
      data: Record<string, unknown>,
      opts?: { locale?: string },
    ) => {
      const schema = schemaFor(orgId, type);
      if (!schema)
        throw new ValidationError("contentType", `content type '${type}' is not registered`);
      const built = buildContentData(schema, data, undefined, opts?.locale, true);
      if (built.errors.length > 0 || !built.data) {
        throw new ValidationError(
          "data",
          built.errors.join("; ") || "the content write produced no data",
        );
      }
      sequence.content += 1;
      const id = `content-created-${sequence.content}`;
      const doc: StoredDocument = {
        id,
        orgId,
        type,
        key: `created-${sequence.content}`,
        status: "draft",
        segment: "default",
        collectionId: null,
        data: built.data,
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
      return asContentEntry(doc);
    };

    const updateById = async (
      orgId: string,
      type: string,
      id: string,
      data: Record<string, unknown>,
      opts?: { locale?: string },
    ) => {
      const doc = findStored(orgId, id);
      if (!doc || doc.type !== type) {
        throw new ValidationError(
          "documentId",
          `content entry '${id}' of type '${type}' does not exist`,
        );
      }
      const schema = schemaFor(orgId, type);
      if (!schema)
        throw new ValidationError("contentType", `content type '${type}' is not registered`);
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
      return asContentEntry(doc);
    };

    return {
      create,
      updateById,
      async findById(orgId: string, id: string) {
        const doc = findStored(orgId, id);
        return doc ? asContentEntry(doc) : null;
      },
      async findByType(orgId: string, type: string, page?: { limit?: number }) {
        const rows = documents.filter((doc) => doc.orgId === orgId && doc.type === type);
        return rows.slice(0, page?.limit ?? rows.length).map(asContentEntry);
      },
      async search(orgId: string, type: string, query: string) {
        const needle = query.toLowerCase();
        return documents
          .filter((doc) => doc.orgId === orgId && doc.type === type)
          .filter(
            (doc) =>
              doc.key.toLowerCase().includes(needle) ||
              JSON.stringify(doc.data).toLowerCase().includes(needle),
          )
          .map(asContentEntry);
      },
    };
  }

  function makeLayoutService() {
    return {
      async create(
        _orgId: string,
        input: { templateName?: string; spec?: Record<string, unknown> },
      ) {
        sequence.layout += 1;
        const id = `layout-created-${sequence.layout}`;
        countWrite();
        return { id, templateName: input.templateName ?? "", data: { spec: input.spec ?? {} } };
      },
      async update(orgId: string, id: string, input: { spec?: Record<string, unknown> }) {
        if (!findStored(orgId, id))
          throw new ValidationError("documentId", `layout '${id}' does not exist`);
        countWrite();
        return { id, data: { spec: input.spec ?? {} } };
      },
      async get(orgId: string, id: string) {
        const doc = findStored(orgId, id);
        return doc ? { id: doc.id, data: doc.data, updatedAt: doc.updatedAt } : null;
      },
    };
  }

  function makeAiPipeline(model: string) {
    return {
      async generateDraft(
        _orgId: string,
        target: string,
        input: { validate(candidate: unknown): Promise<{ ok: boolean; problems?: string[] }> },
      ) {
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
        return {
          generationId: `eval-generation-${target}-${sequence.generation}`,
          model,
          tokens: tenant.generationTokens ?? 1,
          attempts: 1,
          mode: "mock" as const,
          proposal,
        };
      },
    };
  }

  const contentService = makeContentService();
  const layoutService = makeLayoutService();

  function createToolDeps(): AgentToolDeps {
    const documentsService = {
      async findDocumentById(orgId: string, id: string) {
        const doc = findStored(orgId, id);
        return doc ? asContentEntry(doc) : null;
      },
      async findCollectionSlug() {
        return null;
      },
      async findCollectionIdBySlug() {
        return null;
      },
      async listDocuments() {
        return [];
      },
      async findContentTypeByName(orgId: string, name: string) {
        return contentTypes.find((type) => type.orgId === orgId && type.name === name) ?? null;
      },
      async getTenantSettings(orgId: string) {
        if (orgId !== tenant.orgId) return null;
        return {
          id: `tenant-settings-${orgId}`,
          orgId,
          slug: null,
          locales: tenant.locales,
          defaultLocale: tenant.defaultLocale,
          seo: {},
          integrations: {},
          auth: {},
          branding: {},
        };
      },
      async recordDocumentOp() {
        return undefined;
      },
    };

    return {
      secrets: { resolveLlmApiKey: async () => null } as unknown as AgentToolDeps["secrets"],
      authorization: {
        check: async () => true,
        grant: async () => undefined,
        revoke: async () => undefined,
        listDirectUserEditors: async () => [],
        listDirectUserPublishers: async () => [],
        listRelationTuples: async () => [],
      } as unknown as AgentToolDeps["authorization"],
      documents: documentsService as unknown as AgentToolDeps["documents"],
      analytics: {
        query: async () => [],
        aggregate: async () => [],
        listReplaySessionRefs: async () => [],
        loadReplaySessionIdentities: async () => ({}),
      } as unknown as AgentToolDeps["analytics"],
      integrations: {
        triggerOAuthAction: async () => ({}),
      } as unknown as AgentToolDeps["integrations"],
      aiPipeline: makeAiPipeline("fixture-scripted") as unknown as AgentToolDeps["aiPipeline"],
      layout: layoutService as unknown as AgentToolDeps["layout"],
      content: contentService as unknown as AgentToolDeps["content"],
      runtime: {
        define: async (_orgId: string, definition: unknown) => definition,
      } as unknown as AgentToolDeps["runtime"],
      layoutCollabRooms: {
        getSpec: async () => null,
        applySpec: async () => undefined,
        flushPersist: async () => undefined,
        broadcastAgentTask: async () => undefined,
      } as unknown as AgentToolDeps["layoutCollabRooms"],
    };
  }

  return {
    tenant,
    orgId: tenant.orgId,
    createToolDeps,
    createToolEnvironment({ agentType, caseId, fixture, draftSink }) {
      const permissions = (fixture.grant?.permissions ?? []) as PermissionKey[];
      const verticalPermissions = (fixture.grant?.verticalPermissions ??
        []) as VerticalPermissionKey[];
      const runContext: AgentRunContext = {
        orgId: tenant.orgId,
        taskId: fixture.taskId ?? `eval-task-${caseId}`,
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
        collabRuntime: {} as AgentCollabRuntime,
      };
      return { deps: createToolDeps(), scope, runContext, artifacts, tokens };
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
        layout: layoutService as never,
        content: contentService as never,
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
              appliedContentIds.push(applied.appliedRef);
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
