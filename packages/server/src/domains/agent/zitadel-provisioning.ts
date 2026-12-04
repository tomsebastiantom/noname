import * as nodeFs from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type FetchLike,
  type ServiceAccountKey,
  serviceAccountToken,
} from "../../kernel/auth/zitadel-token";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { recordAgentKeyRotation } from "../../kernel/runtime/metrics";
import type { AgentProvisionerPort, ZitadelAgentRow } from "./ports";

/**
 * ZITADEL machine-user provisioning adapter for agents.
 *
 * Audit finding: this module used to bind the repository root, the backend key path, the agent key
 * directory and the network at **module scope**, so it could only be tested by touching the real
 * `zitadel_keys/` tree and the global fetch. It is a factory now: paths, fetch, issuer, clock and
 * rotation age are dependencies, and `bootstrap.ts` builds the default instance as the composition
 * root. The filesystem itself is not injected — only its roots are — because the defect was the
 * hard-coded paths, not the use of `node:fs`.
 */

export type ZitadelProvisionerDeps = {
  /** Where the backend service-account key lives. Defaults to `ZITADEL_MACHINE_KEY_PATH` or the repo key. */
  backendKeyPath?: string;
  /** Where per-agent key files are written. Defaults to `<repo>/zitadel_keys/agents`. */
  agentKeyDir?: string;
  fetchImpl?: FetchLike;
  issuer: () => string;
  now?: () => number;
  /** Key age after which a rotation happens. Defaults to `ZITADEL_AGENT_KEY_MAX_AGE_DAYS` (30). */
  maxKeyAgeDays?: number;
};

export function createZitadelAgentProvisioner(deps: ZitadelProvisionerDeps): AgentProvisionerPort {
  const repoRoot = fileURLToPath(new URL("../../../../../", import.meta.url));
  const backendKeyPath =
    deps.backendKeyPath ??
    process.env.ZITADEL_MACHINE_KEY_PATH?.trim() ??
    join(repoRoot, "zitadel_keys/noname-backend-sa.json");
  const agentKeyDir = deps.agentKeyDir ?? join(repoRoot, "zitadel_keys/agents");
  const http: FetchLike = deps.fetchImpl ?? fetch;
  const issuer = deps.issuer;
  const now = deps.now ?? Date.now;
  const maxAgeDays = deps.maxKeyAgeDays ?? Number(process.env.ZITADEL_AGENT_KEY_MAX_AGE_DAYS ?? 30);
  const rotationEnabled = Number.isFinite(maxAgeDays) && maxAgeDays > 0;

  async function managementToken(): Promise<string> {
    const key = JSON.parse(nodeFs.readFileSync(backendKeyPath, "utf8")) as ServiceAccountKey;
    const token = await serviceAccountToken(
      {
        issuer: issuer(),
        key,
        scopes: "openid urn:zitadel:iam:org:project:id:zitadel:aud",
      },
      http,
    );
    return token.accessToken;
  }

  async function post(token: string, path: string, body: unknown): Promise<unknown> {
    const response = await http(`${issuer()}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "Connect-Protocol-Version": "1",
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new ServiceUnavailableError(
        `ZITADEL agent provisioning failed at ${path}: HTTP ${response.status}`,
      );
    }
    return response.json();
  }

  /** DELETE that tolerates a missing resource, shared by key rotation and deprovisioning. */
  async function deleteResource(token: string, path: string, failure: string): Promise<void> {
    const response = await http(`${issuer()}${path}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    });
    if (!response.ok && response.status !== 404) {
      throw new ServiceUnavailableError(`${failure}: HTTP ${response.status}`);
    }
  }

  async function createAgentKey(token: string, userId: string): Promise<ServiceAccountKey> {
    const keyResponse = (await post(token, `/management/v1/users/${userId}/keys`, {
      type: "KEY_TYPE_JSON",
      expirationDate: "2029-01-01T00:00:00Z",
    })) as { keyDetails?: string };
    if (!keyResponse.keyDetails) {
      throw new ServiceUnavailableError("ZITADEL agent provisioning returned no key");
    }
    const details = JSON.parse(Buffer.from(keyResponse.keyDetails, "base64").toString("utf8")) as {
      keyId: string;
      key: string;
      userId: string;
    };
    return {
      type: "serviceaccount",
      keyId: details.keyId,
      key: details.key,
      userId: details.userId,
    };
  }

  function writeKeyFile(agentId: string, key: ServiceAccountKey): string {
    const keyPath = join(agentKeyDir, `${agentId}.json`);
    nodeFs.mkdirSync(agentKeyDir, { recursive: true });
    const tempPath = `${keyPath}.tmp`;
    nodeFs.writeFileSync(tempPath, JSON.stringify(key, null, 2));
    nodeFs.renameSync(tempPath, keyPath);
    return keyPath;
  }

  async function rotateActorKey(
    userId: string,
    agentId: string,
    oldKeyId: string,
  ): Promise<ServiceAccountKey> {
    const token = await managementToken();
    const next = await createAgentKey(token, userId);
    writeKeyFile(agentId, next);
    await deleteResource(
      token,
      `/management/v1/users/${userId}/keys/${oldKeyId}`,
      "ZITADEL agent key rotation failed to delete the old key",
    );
    recordAgentKeyRotation();
    return next;
  }

  /**
   * One ZITADEL machine user per agent, provisioned lazily on first token request. The private key is
   * written under the injected `agentKeyDir`; only the machine user id is stored in the database. The
   * machine user receives the narrow `IAM_ADMIN_IMPERSONATOR` role.
   */
  async function ensureAgentActor(
    agent: ZitadelAgentRow,
  ): Promise<{ key: ServiceAccountKey; zitadelUserId: string }> {
    const keyPath = join(agentKeyDir, `${agent.id}.json`);
    if (agent.zitadelAgentUserId && nodeFs.existsSync(keyPath)) {
      const current = JSON.parse(nodeFs.readFileSync(keyPath, "utf8")) as ServiceAccountKey;
      const ageMs = now() - nodeFs.statSync(keyPath).mtimeMs;
      if (rotationEnabled && ageMs > maxAgeDays * 24 * 60 * 60 * 1000) {
        return {
          key: await rotateActorKey(current.userId, agent.id, current.keyId),
          zitadelUserId: current.userId,
        };
      }
      return { key: current, zitadelUserId: agent.zitadelAgentUserId };
    }

    const token = await managementToken();
    const created = (await post(token, "/management/v1/users/machine", {
      userName: `agent-${agent.slug}-${agent.id.slice(0, 8)}`,
      name: agent.slug,
      description: `Agent identity for ${agent.slug}`,
      accessTokenType: "ACCESS_TOKEN_TYPE_JWT",
    })) as { userId?: string };
    const userId = created.userId;
    if (!userId) {
      throw new ServiceUnavailableError("ZITADEL agent provisioning returned no userId");
    }

    const actorKey = await createAgentKey(token, userId);
    writeKeyFile(agent.id, actorKey);

    const member = await http(`${issuer()}/admin/v1/members`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ userId, roles: ["IAM_ADMIN_IMPERSONATOR"] }),
    });
    if (!member.ok && member.status !== 409) {
      throw new ServiceUnavailableError(
        `ZITADEL agent impersonation grant failed: HTTP ${member.status}`,
      );
    }

    return { key: actorKey, zitadelUserId: userId };
  }

  /**
   * Remove the agent's ZITADEL machine user and private key. Called before the registry row is deleted
   * so a failed deprovision aborts the delete instead of leaving an orphaned credential.
   */
  async function deprovisionAgentActor(agent: {
    id: string;
    zitadelAgentUserId: string | null;
  }): Promise<void> {
    if (agent.zitadelAgentUserId) {
      const token = await managementToken();
      await deleteResource(
        token,
        `/management/v1/users/${agent.zitadelAgentUserId}`,
        "ZITADEL agent deprovisioning failed",
      );
    }

    const keyPath = join(agentKeyDir, `${agent.id}.json`);
    if (nodeFs.existsSync(keyPath)) nodeFs.unlinkSync(keyPath);
  }

  return { ensureAgentActor, deprovisionAgentActor };
}
