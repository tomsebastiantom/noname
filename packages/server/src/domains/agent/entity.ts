import { type WriteAudit, withWriteAudit } from "@noname/auth";
import { AggregateRoot } from "../../platform/aggregate-root";
import { AgentEvents } from "./events";
import { mergeOrchestrateProgress } from "./orchestrate-progress";
import type { AgentTaskDTO, AgentTaskStatus, AgentTaskType } from "./ports";

export class AgentTask extends AggregateRoot {
  constructor(
    public readonly id: string,
    public readonly orgId: string,
    public readonly type: AgentTaskType,
    public status: AgentTaskStatus,
    public readonly prompt: string,
    public input: Record<string, unknown>,
    public output: Record<string, unknown> | null,
    public error: string | null,
    public model: string | null,
    public providerId: string | null,
    public credentialId: string | null,
    public funding: AgentTaskDTO["funding"],
    public tokens: number | null,
    public readonly registeredAgentId: string | null,
    public readonly createdAt: Date,
    public updatedAt: Date,
  ) {
    super();
  }

  static create(
    orgId: string,
    type: AgentTaskType,
    prompt: string,
    input: Record<string, unknown>,
    audit?: WriteAudit,
    registeredAgentId: string | null = null,
    id: string | undefined = undefined,
  ): AgentTask {
    const task = new AgentTask(
      id ?? crypto.randomUUID(),
      orgId,
      type,
      "pending",
      prompt,
      input,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      registeredAgentId,
      new Date(),
      new Date(),
    );
    const payload = { taskId: task.id, orgId, type };
    task.apply(AgentEvents.CREATED, audit ? withWriteAudit(payload, audit) : payload);
    return task;
  }

  start(): void {
    this.status = "running";
    this.updatedAt = new Date();
    this.apply(AgentEvents.STARTED, {
      taskId: this.id,
      orgId: this.orgId,
    });
  }

  /** Partial orchestrate output while status is still running (for live UI polling). */
  setProgressOutput(output: Record<string, unknown>): void {
    if (this.status !== "running") return;
    if (this.output) {
      this.output = mergeOrchestrateProgress(this.output, output);
    } else {
      this.output = output;
    }
    this.updatedAt = new Date();
  }

  complete(output: Record<string, unknown>, model: string, tokens: number): void {
    this.status = "completed";
    this.output = output;
    this.model = model;
    this.tokens = tokens;
    this.updatedAt = new Date();
    this.apply(AgentEvents.COMPLETED, {
      taskId: this.id,
      orgId: this.orgId,
      type: this.type,
    });
  }

  fail(error: string): void {
    this.status = "failed";
    this.error = error;
    this.updatedAt = new Date();
    this.apply(AgentEvents.FAILED, {
      taskId: this.id,
      orgId: this.orgId,
      error,
    });
  }

  approve(audit?: WriteAudit): void {
    this.status = "approved";
    this.updatedAt = new Date();
    const payload = { taskId: this.id, orgId: this.orgId, type: this.type };
    this.apply(AgentEvents.APPROVED, audit ? withWriteAudit(payload, audit) : payload);
  }

  reject(audit?: WriteAudit): void {
    this.status = "rejected";
    this.updatedAt = new Date();
    const payload = { taskId: this.id, orgId: this.orgId, type: this.type };
    this.apply(AgentEvents.REJECTED, audit ? withWriteAudit(payload, audit) : payload);
  }

  toDTO(): AgentTaskDTO {
    return {
      id: this.id,
      orgId: this.orgId,
      type: this.type,
      status: this.status,
      prompt: this.prompt,
      input: this.input,
      output: this.output,
      error: this.error,
      model: this.model,
      providerId: this.providerId,
      credentialId: this.credentialId,
      funding: this.funding,
      tokens: this.tokens,
      registeredAgentId: this.registeredAgentId,
      createdBy: null,
      approvedBy: null,
      rejectedBy: null,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      heartbeatAt: null,
    };
  }

  static fromDTO(dto: AgentTaskDTO): AgentTask {
    return new AgentTask(
      dto.id,
      dto.orgId,
      dto.type,
      dto.status,
      dto.prompt,
      dto.input,
      dto.output,
      dto.error,
      dto.model,
      dto.providerId,
      dto.credentialId,
      dto.funding,
      dto.tokens,
      dto.registeredAgentId,
      dto.createdAt,
      dto.updatedAt,
    );
  }
}
