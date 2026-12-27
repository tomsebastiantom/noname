import { randomUUID } from "node:crypto";
import type { CapabilityRun } from "@noname/verticals";
import { DomainError, ValidationError } from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";
import { type CapabilityRegistry, normalizeCapabilityName } from "../capabilities/registry";
import { capabilityRunAuthority } from "../capabilities/run-authority";
import { deriveEffectiveCapabilities } from "../run-tree/authority";
import type { CreateRunRefInput, RunAuthorityInput } from "../run-tree/types";
import { isExternallyExposed } from "./authority";
import type { ExternalConnectionStore } from "./store";
import {
  generateExternalConnectionToken,
  hashExternalConnectionToken,
  isExternalConnectionCredential,
} from "./token";
import type {
  CreateExternalConnectionInput,
  ExternalConnectionAudit,
  ExternalConnectionAuditEvent,
  ExternalConnectionCurrentPermissions,
  ExternalConnectionRecord,
  ExternalConnectionWithGrants,
  ReplaceExternalConnectionGrantsInput,
  ResolvedExternalConnection,
} from "./types";

const MAX_LABEL_LENGTH = 120;

export interface ExternalConnectionServiceDeps {
  store: ExternalConnectionStore;
  registry: CapabilityRegistry;
  isExtensionInstalled: (orgId: string, extension: string) => Promise<boolean>;
  currentPermissions: ExternalConnectionCurrentPermissions;
  audit?: ExternalConnectionAudit;
  now?: () => Date;
}

export interface ExternalConnectionService {
  create(
    input: CreateExternalConnectionInput,
  ): Promise<{ connection: ExternalConnectionWithGrants; token: string }>;
  list(orgId: string, userId: string): Promise<ExternalConnectionWithGrants[]>;
  revoke(orgId: string, userId: string, id: string): Promise<ExternalConnectionWithGrants | null>;
  replaceGrants(
    input: ReplaceExternalConnectionGrantsInput,
  ): Promise<ExternalConnectionWithGrants | null>;
  resolve(credential: string): Promise<ResolvedExternalConnection | null>;
}

function connectionError(
  code: string,
  message: string,
  httpStatus: 403 | 409 | 422 | 503 = 422,
  details?: Record<string, unknown>,
): DomainError {
  return new DomainError(message, code, httpStatus, details);
}

function runPositionOf(run: {
  id: string;
  rootRunId: string;
  parentRunId: string | null;
  depth: number;
}): CapabilityRun {
  return {
    runId: run.id,
    rootRunId: run.rootRunId,
    ...(run.parentRunId ? { parentRunId: run.parentRunId } : {}),
    depth: run.depth,
  };
}

/**
 * The external connection lifecycle and credential resolver (AR-B3).
 *
 * A connection always acts for exactly one user and carries an explicit named-capability grant list. The user's
 * current permissions are read server-side on every write and every MCP request (the same source B1 uses for live
 * revocation), so a grant can never exceed the user and losing a role takes effect on the next request (bounded by
 * the existing project-role cache). No operation accepts a user id other than the authenticated caller's.
 */
export function createExternalConnectionService(
  deps: ExternalConnectionServiceDeps,
): ExternalConnectionService {
  const now = () => deps.now?.() ?? new Date();

  async function audit(event: ExternalConnectionAuditEvent): Promise<void> {
    if (!deps.audit) return;
    try {
      await deps.audit(event);
    } catch (cause) {
      noteSwallowed("external-connections.service#audit", cause);
    }
  }

  async function permissionsFor(orgId: string, userId: string) {
    try {
      return await deps.currentPermissions(orgId, { userId, channel: "http" });
    } catch (cause) {
      noteSwallowed("external-connections.service#permissions", cause);
      throw connectionError(
        "EXTERNAL_CONNECTION_AUTHORIZATION_UNAVAILABLE",
        "Capability authorization is unavailable",
        503,
      );
    }
  }

  async function validateGrants(
    orgId: string,
    rawGrants: readonly string[] | undefined,
    permissions: readonly string[],
  ): Promise<string[]> {
    const permissionsSet = new Set(permissions);
    const normalized = new Set<string>();
    for (const raw of rawGrants ?? []) {
      if (typeof raw !== "string") {
        throw new ValidationError("grants", "each grant must be a capability name");
      }
      // `normalizeCapabilityName` rejects wildcards and malformed names before any registry lookup.
      const name = normalizeCapabilityName(raw);
      if (normalized.has(name)) continue;
      const definition = deps.registry.definition(name);
      if (!definition) {
        throw connectionError(
          "EXTERNAL_CONNECTION_UNKNOWN_CAPABILITY",
          "Capability not found",
          422,
          { capability: name },
        );
      }
      // Read the definition's current exposure, never a set cached when the service was constructed: bootstrap
      // registers the forms/public capabilities after this service is built.
      if (!isExternallyExposed(definition)) {
        throw connectionError(
          "EXTERNAL_CONNECTION_CAPABILITY_NOT_EXTERNAL",
          "Capability is not exposed to external connections",
          422,
          { capability: name },
        );
      }
      if (!definition.permission) {
        throw connectionError(
          "EXTERNAL_CONNECTION_CAPABILITY_POLICY_INCOMPLETE",
          "Capability policy is incomplete",
          422,
          { capability: name },
        );
      }
      if (!permissionsSet.has(definition.permission)) {
        throw connectionError(
          "EXTERNAL_CONNECTION_PERMISSION_CEILING",
          "Cannot grant a capability the user does not currently hold",
          403,
          { capability: name },
        );
      }
      if (definition.extension) {
        let installed: boolean;
        try {
          installed = await deps.isExtensionInstalled(orgId, definition.extension);
        } catch (cause) {
          noteSwallowed("external-connections.service#extension", cause);
          installed = false;
        }
        if (!installed) {
          throw connectionError(
            "EXTERNAL_CONNECTION_CAPABILITY_DISABLED",
            "Capability is disabled for this organization",
            422,
            { capability: name, extension: definition.extension },
          );
        }
      }
      normalized.add(name);
    }
    return [...normalized].sort();
  }

  function authorityFor(
    permissions: readonly string[],
    grants: readonly string[],
  ): RunAuthorityInput {
    return capabilityRunAuthority(deps.registry, {
      permissions,
      channel: "mcp",
      grantCapabilities: grants,
    });
  }

  function effectiveCaps(authority: RunAuthorityInput): string[] {
    const derived = deriveEffectiveCapabilities({
      grantCapabilities: authority.grantCapabilities,
      catalogueCapabilities: authority.catalogueCapabilities,
      userPermissions: authority.userPermissions,
      channelCapabilities: authority.channelCapabilities,
      permissionOf: authority.permissionOf,
    });
    if (!derived.ok) {
      throw connectionError(
        "EXTERNAL_CONNECTION_AUTHORITY_UNAVAILABLE",
        "External connection authority could not be derived",
        422,
      );
    }
    return derived.capabilities;
  }

  return {
    async create(input) {
      const label = input.label.trim();
      if (!label) throw new ValidationError("label", "must not be empty");
      if (label.length > MAX_LABEL_LENGTH) {
        throw new ValidationError("label", `must be at most ${MAX_LABEL_LENGTH} characters`);
      }
      const createdAt = now();
      const expiresAt = input.expiresAt ?? null;
      if (expiresAt && Number.isNaN(expiresAt.getTime())) {
        throw new ValidationError("expiresAt", "must be a valid date");
      }
      if (expiresAt && expiresAt.getTime() <= createdAt.getTime()) {
        throw new ValidationError("expiresAt", "must be in the future");
      }
      if (!input.orgId || !input.userId) {
        throw new ValidationError("connection", "an organization and a user are required");
      }

      const permissions = await permissionsFor(input.orgId, input.userId);
      const grants = await validateGrants(input.orgId, input.grants, permissions);
      const authority = authorityFor(permissions, grants);
      const id = randomUUID();
      const { token, tokenHash } = generateExternalConnectionToken();
      const connection: ExternalConnectionRecord = {
        id,
        orgId: input.orgId,
        userId: input.userId,
        label,
        status: "active",
        createdBy: input.userId,
        createdAt,
        expiresAt,
        revokedAt: null,
      };
      const run: CreateRunRefInput = {
        orgId: input.orgId,
        id,
        kind: "external_call",
        actor: {
          userId: input.userId,
          agent: { kind: "external", id },
          grantId: id,
          channel: "mcp",
        },
        authority,
      };
      await deps.store.create({ connection, tokenHash, grants, run });
      await audit({
        orgId: input.orgId,
        action: "external_connection.created",
        actorId: input.userId,
        connectionId: id,
        label,
        grants,
        expiresAt,
      });
      return { connection: { ...connection, grants }, token };
    },

    async list(orgId, userId) {
      return deps.store.listByUser(orgId, userId);
    },

    async revoke(orgId, userId, id) {
      const existing = await deps.store.findById(orgId, id);
      if (!existing || existing.userId !== userId) return null;
      if (existing.status === "revoked") return existing;
      const revoked = await deps.store.revoke(orgId, id, userId, now());
      if (!revoked) return null;
      if (revoked.won) {
        await audit({
          orgId,
          action: "external_connection.revoked",
          actorId: userId,
          connectionId: id,
          label: revoked.record.label,
          grants: existing.grants,
        });
      }
      return { ...revoked.record, grants: existing.grants };
    },

    async replaceGrants(input) {
      const existing = await deps.store.findById(input.orgId, input.connectionId);
      if (!existing || existing.userId !== input.userId) return null;
      if (existing.status === "revoked") {
        throw connectionError(
          "EXTERNAL_CONNECTION_REVOKED",
          "A revoked connection cannot have its grants changed",
          409,
          { connectionId: input.connectionId },
        );
      }
      const permissions = await permissionsFor(input.orgId, input.userId);
      const grants = await validateGrants(input.orgId, input.grants, permissions);
      const caps = effectiveCaps(authorityFor(permissions, grants));
      const updated = await deps.store.replaceGrants({
        orgId: input.orgId,
        connectionId: input.connectionId,
        userId: input.userId,
        grants,
        effectiveCaps: caps,
      });
      if (!updated) return null;
      await audit({
        orgId: input.orgId,
        action: "external_connection.grants_updated",
        actorId: input.userId,
        connectionId: input.connectionId,
        label: updated.label,
        grants,
      });
      return { ...updated, grants };
    },

    async resolve(credential) {
      if (!isExternalConnectionCredential(credential)) return null;
      const tokenHash = hashExternalConnectionToken(credential);
      const connection = await deps.store.findByTokenHash(tokenHash);
      if (!connection) return null;
      if (connection.status !== "active" || connection.revokedAt !== null) return null;
      if (connection.expiresAt && connection.expiresAt.getTime() <= now().getTime()) return null;
      const run = await deps.store.getRun(connection.orgId, connection.id);
      if (
        !run ||
        run.id !== connection.id ||
        run.kind !== "external_call" ||
        run.channel !== "mcp" ||
        run.actorUserId !== connection.userId ||
        run.actorAgentKind !== "external" ||
        run.actorAgentId !== connection.id ||
        run.grantId !== connection.id ||
        run.effectiveCaps === null
      ) {
        return null;
      }
      return {
        ...connection,
        grants: [...connection.grants],
        run: runPositionOf(run),
      };
    },
  };
}
