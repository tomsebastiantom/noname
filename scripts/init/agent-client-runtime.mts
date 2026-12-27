/**
 * I/O half of `scripts/init/agent-client.mts`.
 *
 * Kept apart from the pure helpers so the HTTP adapter (URLs, Connect protocol headers, paging,
 * idempotent "No changes" handling), atomic env write, git-ignore guard and redacted error path
 * are unit-testable with an injected fetch and a temp directory — no live ZITADEL.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  AGENT_APP_NAME,
  AGENT_CLIENT_ID_ENV,
  AGENT_CLIENT_SECRET_ENV,
  type AgentApplicationCreateBody,
  type AgentApplicationSummary,
  type AgentApplicationUpdateBody,
  type AgentClientApi,
  type AgentClientInitResult,
  type CreatedAgentApplication,
  ensureAgentClient,
  ensureImpersonationPolicy,
  existingAgentApplication,
  isNoChangesError,
  readCreatedAgentApplication,
  readEnvValue,
  readGeneratedClientSecret,
  redactSecrets,
  type SecurityPolicyApi,
  type SecurityPolicyResult,
  type SecurityPolicyUpdate,
} from "./agent-client-helpers.mts";

export interface ZitadelRuntimeOptions {
  issuer: string;
  pat: string;
  projectId: string;
  /** Injected for tests; production uses the global fetch. */
  fetchImpl?: typeof fetch;
}

interface ApiRequestOptions {
  /** ZITADEL answers "No changes" for an idempotent UpdateApplication; that is success. */
  allowNoChanges?: boolean;
  /** A 404 means the application is absent (a stale id), not a fatal IdP error. */
  allowNotFound?: boolean;
}

function normalizedIssuer(issuer: string): string {
  return issuer.replace(/\/+$/, "");
}

/**
 * One authenticated ZITADEL request.
 *
 * Errors carry the HTTP status and ZITADEL's message/code only; the request body (which may hold
 * a secret) is never echoed. The caller redacts the PAT/client secret before printing.
 */
async function request<T>(
  options: ZitadelRuntimeOptions,
  method: string,
  path: string,
  body: unknown,
  requestOptions: ApiRequestOptions = {},
): Promise<T> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(`${normalizedIssuer(options.issuer)}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${options.pat}`,
      "Content-Type": "application/json",
      "Connect-Protocol-Version": "1",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: unknown = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = { message: text };
    }
  }
  if (response.status === 404 && requestOptions.allowNotFound === true) {
    return null as T;
  }
  if (!response.ok && !(requestOptions.allowNoChanges === true && isNoChangesError(parsed))) {
    const error = parsed as { code?: string; message?: string };
    const detail =
      [error.code, error.message].filter(Boolean).join(": ") ||
      text.slice(0, 500) ||
      "no error body";
    throw new Error(`${method} ${path} answered ${response.status} (${detail})`);
  }
  return parsed as T;
}

function listAllApplications(options: ZitadelRuntimeOptions): Promise<AgentApplicationSummary[]> {
  const { projectId } = options;
  const pageSize = 100;
  const applications: AgentApplicationSummary[] = [];
  const loadPage = async (offset: number): Promise<AgentApplicationSummary[]> => {
    const page = await request<{ result?: AgentApplicationSummary[] }>(
      options,
      "POST",
      `/management/v1/projects/${projectId}/apps/_search`,
      { queries: [], limit: pageSize, offset },
    );
    return page.result ?? [];
  };
  return (async () => {
    for (let offset = 0; ; offset += pageSize) {
      const result = await loadPage(offset);
      applications.push(...result);
      if (result.length < pageSize) return applications;
    }
  })();
}

/** Production `AgentClientApi` backed by the ZITADEL admin API. */
export function createZitadelAgentClientApi(options: ZitadelRuntimeOptions): AgentClientApi {
  return {
    listApplications: () => listAllApplications(options),

    async createApplication(body: AgentApplicationCreateBody): Promise<CreatedAgentApplication> {
      const response = await request<unknown>(
        options,
        "POST",
        "/zitadel.application.v2.ApplicationService/CreateApplication",
        body,
      );
      const created = readCreatedAgentApplication(response);
      let appId = created.appId;
      let clientId = created.clientId;
      if (!appId || !clientId) {
        // v2beta returned `appId`/`oidcConfig`, v2 returns `applicationId`/`oidcConfiguration`; if
        // the response names fewer ids than we need, the search is the fallback source of truth.
        const applications = await listAllApplications(options);
        const found = applications.find(
          (application) =>
            (appId !== undefined && application.id === appId) ||
            application.name === AGENT_APP_NAME,
        );
        const existing = existingAgentApplication(found);
        appId ??= existing?.appId;
        clientId ??= existing?.clientId;
      }
      if (!appId || !clientId) {
        throw new Error("CreateApplication succeeded but returned no usable application/client id");
      }
      return { ...created, appId, clientId };
    },

    async updateApplication(body: AgentApplicationUpdateBody): Promise<boolean> {
      const response = await request<unknown | null>(
        options,
        "POST",
        "/zitadel.application.v2.ApplicationService/UpdateApplication",
        body,
        { allowNoChanges: true, allowNotFound: true },
      );
      return response !== null;
    },

    getApplication: (applicationId: string) =>
      request<unknown | null>(
        options,
        "POST",
        "/zitadel.application.v2.ApplicationService/GetApplication",
        { applicationId },
        { allowNotFound: true },
      ),

    async reactivateApplication(input: { appId: string; projectId: string }): Promise<void> {
      await request(
        options,
        "POST",
        "/zitadel.application.v2.ApplicationService/ReactivateApplication",
        { applicationId: input.appId, projectId: input.projectId },
      );
    },

    async generateClientSecret(input: { appId: string; projectId: string }): Promise<string> {
      const response = await request<unknown>(
        options,
        "POST",
        "/zitadel.application.v2.ApplicationService/GenerateClientSecret",
        { applicationId: input.appId, projectId: input.projectId },
      );
      const secret = readGeneratedClientSecret(response);
      if (!secret) throw new Error("GenerateClientSecret returned no client secret");
      return secret;
    },
  };
}

/** Production `SecurityPolicyApi` backed by the v1 admin API. */
export function createZitadelSecurityPolicyApi(options: ZitadelRuntimeOptions): SecurityPolicyApi {
  return {
    getSecurityPolicy: () =>
      request<unknown>(options, "GET", "/admin/v1/policies/security", undefined),
    async setSecurityPolicy(policy: SecurityPolicyUpdate): Promise<void> {
      // Deliberately does not accept "No changes": GET just told us impersonation is off, so a
      // no-op PUT means the field was ignored, not that the desired state already holds.
      await request(options, "PUT", "/admin/v1/policies/security", policy);
    },
  };
}

export interface GitResult {
  status: number;
  stdout: string;
}

export type GitRunner = (args: readonly string[], cwd: string) => GitResult;

function defaultGitRunner(args: readonly string[], cwd: string): GitResult {
  try {
    const stdout = execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return { status: 0, stdout };
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    return { status: typeof status === "number" ? status : 1, stdout: "" };
  }
}

/**
 * Refuse to write a secret into a git-tracked file, and require the target to be gitignored when
 * it lives inside a work tree. A path outside every repository (an operator-chosen `ENV_FILE`) is
 * left to the operator.
 */
export function assertEnvFileSafeToWrite(
  filePath: string,
  runGit: GitRunner = defaultGitRunner,
): void {
  const target = resolve(filePath);
  const rootResult = runGit(["rev-parse", "--show-toplevel"], dirname(target));
  if (rootResult.status !== 0) return;
  const repositoryRoot = rootResult.stdout.trim();
  if (!repositoryRoot) return;

  const relativePath = relative(repositoryRoot, target).split("\\").join("/");
  if (relativePath === "" || relativePath.startsWith("..") || isAbsolute(relativePath)) return;

  if (runGit(["ls-files", "--error-unmatch", "--", relativePath], repositoryRoot).status === 0) {
    throw new Error(`Refusing to write a secret to the tracked file ${target}`);
  }
  if (runGit(["check-ignore", "--quiet", "--", relativePath], repositoryRoot).status !== 0) {
    throw new Error(
      `Refusing to write a secret to ${target}: it is not gitignored; add it to .gitignore or point ENV_FILE at an ignored path`,
    );
  }
}

/**
 * Replace a file atomically: write a same-directory temp file, fsync it, copy/preserve the target
 * mode, then rename over the target. A interruption or full disk leaves the previous file intact;
 * the newly generated (and not retrievable) client secret is never written into a truncated `.env`.
 */
export function writeEnvFileAtomic(filePath: string, content: string): void {
  const target = resolve(filePath);
  const directory = dirname(target);
  const mode = existsSync(target) ? statSync(target).mode & 0o777 : 0o600;
  const temporary = join(directory, `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporary, "wx", mode);
    const buffer = Buffer.from(content, "utf8");
    let offset = 0;
    while (offset < buffer.length) {
      const written = writeSync(descriptor, buffer, offset, buffer.length - offset);
      if (written <= 0) throw new Error(`Could not write the temporary env file ${temporary}`);
      offset += written;
    }
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    chmodSync(temporary, mode);
    renameSync(temporary, target);
  } catch (error) {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {
        // The original error is the one to report; the temp file is removed below.
      }
    }
    try {
      unlinkSync(temporary);
    } catch {
      // The temp file may not exist; the original error is still the one to report.
    }
    throw error;
  }
}

export interface RunAgentClientBootstrapOptions extends ZitadelRuntimeOptions {
  envFile: string;
  rotate?: boolean;
  log?: (line: string) => void;
  /** Injected for tests; production checks the real git work tree. */
  runGit?: GitRunner;
  /** Passed to ensureAgentClient; tests shorten the readback backoff. */
  readbackAttempts?: number;
  readbackDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface RunAgentClientBootstrapResult {
  clientId: string;
  appAction: AgentClientInitResult["appAction"];
  secretAction: AgentClientInitResult["secretAction"];
  policyStatus: SecurityPolicyResult["status"];
}

/** A non-Error rejection has no Error text to scrub; throw a redacted Error instead. */
function throwRedactedNonError(message: string): never {
  throw new Error(message);
}

/**
 * Full bootstrap run used by the CLI. Every error leaves this function with the PAT and any
 * known client secret replaced by `[REDACTED]`; the secret is registered the moment it is known
 * (including via `onClientSecret` before `ensureAgentClient` returns).
 */
export async function runAgentClientBootstrap(
  options: RunAgentClientBootstrapOptions,
): Promise<RunAgentClientBootstrapResult> {
  const secrets: (string | undefined)[] = [options.pat];
  const log = (line: string) => options.log?.(redactSecrets(line, secrets));
  try {
    assertEnvFileSafeToWrite(options.envFile, options.runGit);
    const envContent = existsSync(options.envFile) ? readFileSync(options.envFile, "utf8") : "";
    secrets.push(readEnvValue(envContent, AGENT_CLIENT_SECRET_ENV));

    const client = await ensureAgentClient({
      api: createZitadelAgentClientApi(options),
      projectId: options.projectId,
      envContent,
      rotate: options.rotate,
      onClientSecret: (secret) => secrets.push(secret),
      readbackAttempts: options.readbackAttempts,
      readbackDelayMs: options.readbackDelayMs,
      sleep: options.sleep,
    });
    secrets.push(client.clientSecret);
    for (const line of client.logs) log(line);

    writeEnvFileAtomic(options.envFile, client.envContent);
    log(
      `Updated ${options.envFile}: ${AGENT_CLIENT_ID_ENV} (client ${client.clientId}) and ${AGENT_CLIENT_SECRET_ENV} (secret not shown; other keys preserved).`,
    );

    const policy = await ensureImpersonationPolicy(createZitadelSecurityPolicyApi(options));
    for (const line of policy.logs) log(line);

    log("ZITADEL agent client bootstrap complete. Restart the API, then retry agent mint.");
    return {
      clientId: client.clientId,
      appAction: client.appAction,
      secretAction: client.secretAction,
      policyStatus: policy.status,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const redacted = redactSecrets(message, secrets);
    if (!(error instanceof Error)) throwRedactedNonError(redacted);
    // The wrapper message is redacted; the cause must be too, or a ZITADEL response that echoed
    // the PAT/client secret would leave through `cause.message`.
    error.message = redacted;
    if (typeof error.stack === "string") error.stack = redactSecrets(error.stack, secrets);
    throw new Error(redacted, { cause: error });
  }
}
