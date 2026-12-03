import type { ActorType, WriteAudit } from "@noname/auth";
import type { ServiceAccountKey } from "../../kernel/auth/zitadel-token";

export interface TaskAuditRecord {
  actorType: ActorType;
  actorId: string;
  onBehalfOf: string | null;
  at: Date;
}

export type AgentTaskType =
  | "generate_layout"
  | "generate_content"
  | "generate_machine"
  | "analyze_analytics"
  | "orchestrate";

export type AgentTaskStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "approved"
  | "rejected";

export interface AgentTaskDTO {
  id: string;
  orgId: string;
  type: AgentTaskType;
  status: AgentTaskStatus;
  prompt: string;
  input: Record<string, unknown>;
  output: Record<string, unknown> | null;
  error: string | null;
  model: string | null;
  tokens: number | null;
  registeredAgentId: string | null;
  createdBy: TaskAuditRecord | null;
  approvedBy: TaskAuditRecord | null;
  rejectedBy: TaskAuditRecord | null;
  createdAt: Date;
  updatedAt: Date;
  /** When the current run last reported progress (SRV-EX-01); null before it starts. */
  heartbeatAt: Date | null;
}

export interface CreateAgentTaskInput {
  type: AgentTaskType;
  prompt: string;
  input?: Record<string, unknown>;
  registeredAgentId?: string | null;
}

export interface AgentTaskFilters {
  status?: AgentTaskStatus;
  type?: AgentTaskType;
  registeredAgentIds?: string[];
  /** Matches `input.targetLayoutDocumentId` (editor agent thread restore). */
  targetLayoutDocumentId?: string;
  /** When set, returns the N most recent tasks (ascending by createdAt for display). */
  limit?: number;
}

export interface AgentTaskStorage {
  create(orgId: string, input: AgentTaskDTO): Promise<AgentTaskDTO>;
  findById(orgId: string, id: string): Promise<AgentTaskDTO | null>;
  list(orgId: string, filters?: AgentTaskFilters): Promise<AgentTaskDTO[]>;
  update(orgId: string, id: string, patch: Partial<AgentTaskDTO>): Promise<AgentTaskDTO>;
  /**
   * Record that a running task is still being worked on (SRV-EX-01).
   *
   * Without a heartbeat a task whose worker died is indistinguishable from a slow one, so nothing may safely claim it again.
   */
  heartbeat(orgId: string, id: string): Promise<void>;
  /**
   * Turn abandoned runs back into claimable work, and return what was reclaimed.
   *
   * "Abandoned" means `running` with a heartbeat older than the window. A row with **no** heartbeat is not reclaimed here: it never started, and deciding what to do with
   * the backlog is a separate act from reclaiming a live claim.
   */
  reclaimStale(olderThan: Date, limit?: number): Promise<AgentTaskDTO[]>;
}

export interface AgentService {
  create(orgId: string, input: CreateAgentTaskInput, audit?: WriteAudit): Promise<AgentTaskDTO>;
  list(orgId: string, filters?: AgentTaskFilters): Promise<AgentTaskDTO[]>;
  get(orgId: string, id: string): Promise<AgentTaskDTO | null>;
  approve(orgId: string, id: string, audit?: WriteAudit): Promise<AgentTaskDTO>;
  reject(orgId: string, id: string, audit?: WriteAudit): Promise<AgentTaskDTO>;
}

/** One agent row as ZITADEL provisioning needs it. */
export type ZitadelAgentRow = {
  id: string;
  slug: string;
  zitadelAgentUserId: string | null;
};

/**
 * Port: ZITADEL machine-user provisioning for agents. Adapter: `zitadel-provisioning.ts`, constructed
 * by the composition root (`bootstrap.ts`). It returns the user id instead of taking a persistence
 * callback, so persistence policy stays in the registry service that owns the storage.
 */
export type AgentProvisionerPort = {
  ensureAgentActor(
    agent: ZitadelAgentRow,
  ): Promise<{ key: ServiceAccountKey; zitadelUserId: string }>;
  deprovisionAgentActor(agent: { id: string; zitadelAgentUserId: string | null }): Promise<void>;
};
