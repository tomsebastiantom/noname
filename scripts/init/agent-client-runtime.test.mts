/**
 * Tests for the I/O half of the ZITADEL agent-client bootstrap: HTTP adapter, paging, NoChanges,
 * atomic env write, git-ignore guard, full bootstrap and redacted error paths. No live IdP —
 * fetch is injected and env files live in the OS temp directory.
 */
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_APP_NAME,
  AGENT_CLIENT_ID_ENV,
  AGENT_CLIENT_SECRET_ENV,
  createAgentApplicationBody,
  updateAgentApplicationBody,
} from "./agent-client-helpers.mts";
import {
  assertEnvFileSafeToWrite,
  createZitadelAgentClientApi,
  createZitadelSecurityPolicyApi,
  type GitResult,
  type GitRunner,
  runAgentClientBootstrap,
  writeEnvFileAtomic,
} from "./agent-client-runtime.mts";

const PROJECT_ID = "project-1";
const ISSUER = "https://zitadel.example";
const PAT = "test-admin-pat-123";
const GENERATED_SECRET = "created-secret-xyz";
const DESIRED = createAgentApplicationBody(PROJECT_ID).oidcConfiguration;

interface FakeRequest {
  method: string;
  url: string;
  headers: Headers;
  body: unknown;
}

interface FakeResponse {
  status?: number;
  body?: unknown;
}

function fakeFetch(handler: (request: FakeRequest) => FakeResponse) {
  const requests: FakeRequest[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    const raw = init?.body;
    const body = typeof raw === "string" && raw.length > 0 ? JSON.parse(raw) : undefined;
    const request: FakeRequest = { method: init?.method ?? "GET", url, headers, body };
    requests.push(request);
    const response = handler(request);
    return new Response(response.body === undefined ? "" : JSON.stringify(response.body), {
      status: response.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetchImpl, requests };
}

function readback(applicationId: string, configuration: object = DESIRED): unknown {
  return {
    application: {
      applicationId,
      state: "APPLICATION_STATE_ACTIVE",
      oidcConfiguration: { clientId: "client-1", ...configuration },
    },
  };
}

function runtimeOptions(fetchImpl: typeof fetch) {
  return { issuer: ISSUER, pat: PAT, projectId: PROJECT_ID, fetchImpl };
}

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "noname-l105-"));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("ZITADEL HTTP adapter", () => {
  it("sends Connect requests with bearer auth and the correct create enum/payload", async () => {
    let listCalls = 0;
    const { fetchImpl, requests } = fakeFetch((request) => {
      if (request.url.endsWith("/apps/_search")) {
        listCalls += 1;
        return { body: { result: [] } };
      }
      if (request.url.endsWith("/CreateApplication")) {
        return {
          body: {
            applicationId: "app-1",
            oidcConfiguration: { clientId: "client-1", clientSecret: "secret-1" },
          },
        };
      }
      throw new Error(`unexpected ${request.method} ${request.url}`);
    });
    const api = createZitadelAgentClientApi(runtimeOptions(fetchImpl));
    const created = await api.createApplication(createAgentApplicationBody(PROJECT_ID));
    expect(created).toMatchObject({
      appId: "app-1",
      clientId: "client-1",
      clientSecret: "secret-1",
    });
    expect(listCalls).toBe(0);

    const createRequest = requests.find((request) => request.url.endsWith("/CreateApplication"));
    expect(createRequest?.url).toBe(
      `${ISSUER}/zitadel.application.v2.ApplicationService/CreateApplication`,
    );
    expect(createRequest?.method).toBe("POST");
    expect(createRequest?.headers.get("authorization")).toBe(`Bearer ${PAT}`);
    expect(createRequest?.headers.get("connect-protocol-version")).toBe("1");
    expect(createRequest?.body).toEqual(createAgentApplicationBody(PROJECT_ID));
    if (!createRequest) throw new Error("CreateApplication request was not recorded");
    const createBody = createRequest.body as {
      oidcConfiguration: { applicationType: string };
    };
    expect(createBody.oidcConfiguration.applicationType).toBe("OIDC_APP_TYPE_WEB");
  });

  it("pages the v1 app search at 100 per page", async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      id: `app-${index}`,
      name: `other-${index}`,
      oidcConfig: { clientId: `client-${index}` },
    }));
    const secondPage = [
      { id: "app-agent", name: AGENT_APP_NAME, oidcConfig: { clientId: "client-agent" } },
    ];
    const { fetchImpl, requests } = fakeFetch((request) => {
      if (!request.url.endsWith("/apps/_search")) {
        throw new Error(`unexpected ${request.method} ${request.url}`);
      }
      const offset = (request.body as { offset: number }).offset;
      return { body: { result: offset === 0 ? firstPage : secondPage } };
    });
    const api = createZitadelAgentClientApi(runtimeOptions(fetchImpl));
    const applications = await api.listApplications();
    expect(applications).toHaveLength(101);
    expect(applications.at(-1)?.name).toBe(AGENT_APP_NAME);
    expect(requests.map((request) => (request.body as { offset: number }).offset)).toEqual([
      0, 100,
    ]);
  });

  it("treats UpdateApplication NoChanges as success but still rejects other failures", async () => {
    const { fetchImpl } = fakeFetch((request) => {
      if (request.url.endsWith("/UpdateApplication")) {
        return { status: 400, body: { code: "COMMAND-1m88i", message: "Errors.NoChangesFound" } };
      }
      throw new Error(`unexpected ${request.method} ${request.url}`);
    });
    const api = createZitadelAgentClientApi(runtimeOptions(fetchImpl));
    await expect(
      api.updateApplication(updateAgentApplicationBody(PROJECT_ID, "app-1")),
    ).resolves.toBe(true);

    const missing = fakeFetch((request) => {
      if (request.url.endsWith("/UpdateApplication")) {
        return {
          status: 404,
          body: { code: "QUERY-pCP8P", message: "Errors.App.NotExisting" },
        };
      }
      throw new Error(`unexpected ${request.method} ${request.url}`);
    });
    await expect(
      createZitadelAgentClientApi(runtimeOptions(missing.fetchImpl)).updateApplication(
        updateAgentApplicationBody(PROJECT_ID, "app-1"),
      ),
    ).resolves.toBe(false);

    const failure = fakeFetch((request) => {
      if (request.url.endsWith("/UpdateApplication")) {
        return { status: 500, body: { message: "Internal" } };
      }
      throw new Error(`unexpected ${request.method} ${request.url}`);
    });
    await expect(
      createZitadelAgentClientApi(runtimeOptions(failure.fetchImpl)).updateApplication(
        updateAgentApplicationBody(PROJECT_ID, "app-1"),
      ),
    ).rejects.toThrow("500 (Internal)");
  });

  it("reads an application and generates a secret with the expected request bodies", async () => {
    const { fetchImpl, requests } = fakeFetch((request) => {
      if (request.url.endsWith("/GetApplication")) return { body: readback("app-1") };
      if (request.url.endsWith("/ReactivateApplication")) return { body: {} };
      if (request.url.endsWith("/GenerateClientSecret")) {
        return { body: { clientSecret: "generated-secret" } };
      }
      throw new Error(`unexpected ${request.method} ${request.url}`);
    });
    const api = createZitadelAgentClientApi(runtimeOptions(fetchImpl));
    const application = await api.getApplication("app-1");
    expect(application).toEqual(readback("app-1"));
    await api.reactivateApplication({ appId: "app-1", projectId: PROJECT_ID });
    expect(await api.generateClientSecret({ appId: "app-1", projectId: PROJECT_ID })).toBe(
      "generated-secret",
    );
    expect(requests[0]?.url).toBe(
      `${ISSUER}/zitadel.application.v2.ApplicationService/GetApplication`,
    );
    expect(requests[0]?.body).toEqual({ applicationId: "app-1" });
    expect(requests[1]?.url).toBe(
      `${ISSUER}/zitadel.application.v2.ApplicationService/ReactivateApplication`,
    );
    expect(requests[1]?.body).toEqual({ applicationId: "app-1", projectId: PROJECT_ID });
    expect(requests[2]?.url).toBe(
      `${ISSUER}/zitadel.application.v2.ApplicationService/GenerateClientSecret`,
    );
    expect(requests[2]?.body).toEqual({ applicationId: "app-1", projectId: PROJECT_ID });
  });

  it("maps GetApplication 404 (stale id) to null instead of a fatal error", async () => {
    const { fetchImpl, requests } = fakeFetch((request) => {
      if (request.url.endsWith("/GetApplication")) {
        return {
          status: 404,
          body: { code: "QUERY-pCP8P", message: "Errors.App.NotExisting" },
        };
      }
      throw new Error(`unexpected ${request.method} ${request.url}`);
    });
    const api = createZitadelAgentClientApi(runtimeOptions(fetchImpl));
    await expect(api.getApplication("deleted-app-id")).resolves.toBeNull();
    expect(requests[0]?.body).toEqual({ applicationId: "deleted-app-id" });
  });

  it("reads and writes the v1 security policy with the Connect header", async () => {
    const { fetchImpl, requests } = fakeFetch((request) => {
      if (request.method === "GET") return { body: { policy: { enableImpersonation: false } } };
      if (request.method === "PUT") return { body: {} };
      throw new Error(`unexpected ${request.method} ${request.url}`);
    });
    const api = createZitadelSecurityPolicyApi(runtimeOptions(fetchImpl));
    await api.getSecurityPolicy();
    await api.setSecurityPolicy({
      enableImpersonation: true,
      enableIframeEmbedding: true,
      allowedOrigins: ["https://console.example"],
    });
    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
      `GET ${ISSUER}/admin/v1/policies/security`,
      `PUT ${ISSUER}/admin/v1/policies/security`,
    ]);
    expect(requests[1]?.headers.get("authorization")).toBe(`Bearer ${PAT}`);
    expect(requests[1]?.headers.get("connect-protocol-version")).toBe("1");
    expect(requests[1]?.body).toEqual({
      enableImpersonation: true,
      enableIframeEmbedding: true,
      allowedOrigins: ["https://console.example"],
    });
  });
});

describe("writeEnvFileAtomic", () => {
  it("replaces the target and leaves no temporary file behind", () => {
    const dir = tempDir();
    const target = join(dir, ".env");
    writeFileSync(target, "OLD=1\n");
    writeEnvFileAtomic(target, "NEW=2\n");
    expect(readFileSync(target, "utf8")).toBe("NEW=2\n");
    expect(readdirSync(dir)).toEqual([".env"]);
  });

  it("preserves the existing mode and gives a new file 0600 on POSIX", () => {
    const dir = tempDir();
    const target = join(dir, ".env");
    writeFileSync(target, "OLD=1\n");
    if (process.platform !== "win32") chmodSync(target, 0o640);
    writeEnvFileAtomic(target, "NEW=2\n");
    if (process.platform !== "win32") {
      expect(statSync(target).mode & 0o777).toBe(0o640);
    }
    const fresh = join(dir, ".env.fresh");
    writeEnvFileAtomic(fresh, "FRESH=3\n");
    expect(readFileSync(fresh, "utf8")).toBe("FRESH=3\n");
    if (process.platform !== "win32") {
      expect(statSync(fresh).mode & 0o777).toBe(0o600);
    }
  });

  it("throws without creating the target when the directory is missing", () => {
    const dir = tempDir();
    const target = join(dir, "missing", ".env");
    expect(() => writeEnvFileAtomic(target, "X=1\n")).toThrow();
    expect(existsSync(target)).toBe(false);
  });
});

describe("assertEnvFileSafeToWrite", () => {
  const repoRoot = join(tmpdir(), "noname-l105-fake-repo");
  const target = join(repoRoot, ".env");

  function fakeGit(overrides: {
    revParse?: GitResult;
    lsFiles?: GitResult;
    checkIgnore?: GitResult;
  }): { runGit: GitRunner; calls: { args: readonly string[]; cwd: string }[] } {
    const calls: { args: readonly string[]; cwd: string }[] = [];
    const runGit: GitRunner = (args, cwd) => {
      calls.push({ args, cwd });
      if (args[0] === "rev-parse") {
        return overrides.revParse ?? { status: 0, stdout: `${repoRoot}\n` };
      }
      if (args[0] === "ls-files") return overrides.lsFiles ?? { status: 1, stdout: "" };
      if (args[0] === "check-ignore") return overrides.checkIgnore ?? { status: 0, stdout: "" };
      return { status: 1, stdout: "" };
    };
    return { runGit, calls };
  }

  it("accepts an untracked, gitignored file inside a work tree", () => {
    const { runGit, calls } = fakeGit({});
    expect(() => assertEnvFileSafeToWrite(target, runGit)).not.toThrow();
    expect(calls.map((call) => call.args[0])).toEqual(["rev-parse", "ls-files", "check-ignore"]);
    expect(calls[1]).toMatchObject({
      cwd: repoRoot,
      args: ["ls-files", "--error-unmatch", "--", ".env"],
    });
    expect(calls[2]).toMatchObject({
      cwd: repoRoot,
      args: ["check-ignore", "--quiet", "--", ".env"],
    });
  });

  it("refuses a tracked file", () => {
    const { runGit } = fakeGit({ lsFiles: { status: 0, stdout: ".env\n" } });
    expect(() => assertEnvFileSafeToWrite(target, runGit)).toThrow(/tracked file/);
  });

  it("refuses an untracked file that is not gitignored", () => {
    const { runGit } = fakeGit({ checkIgnore: { status: 1, stdout: "" } });
    expect(() => assertEnvFileSafeToWrite(target, runGit)).toThrow(/not gitignored/);
  });

  it("leaves a path outside any repository to the operator", () => {
    const { runGit, calls } = fakeGit({ revParse: { status: 128, stdout: "" } });
    expect(() => assertEnvFileSafeToWrite(target, runGit)).not.toThrow();
    expect(calls).toHaveLength(1);
  });
});

describe("runAgentClientBootstrap", () => {
  const log: string[] = [];
  const outsideRepo: GitRunner = () => ({ status: 128, stdout: "" });

  function captureLog(line: string): void {
    log.push(line);
  }

  it("creates the app, writes .env atomically and enables impersonation", async () => {
    const dir = tempDir();
    const envFile = join(dir, ".env");
    writeFileSync(
      envFile,
      `# keep me\nOTHER=keep\n${AGENT_CLIENT_ID_ENV}=deleted-client\n${AGENT_CLIENT_SECRET_ENV}=old-env-secret\n`,
    );
    let policySet = false;
    const { fetchImpl, requests } = fakeFetch((request) => {
      if (request.url.endsWith("/apps/_search")) return { body: { result: [] } };
      if (request.url.endsWith("/CreateApplication")) {
        return {
          body: {
            applicationId: "app-1",
            oidcConfiguration: { clientId: "client-1", clientSecret: GENERATED_SECRET },
          },
        };
      }
      if (request.url.endsWith("/GetApplication")) return { body: readback("app-1") };
      if (request.url.endsWith("/admin/v1/policies/security")) {
        if (request.method === "PUT") {
          policySet = true;
          return { body: {} };
        }
        return {
          body: {
            policy: policySet
              ? {
                  enableImpersonation: true,
                  enableIframeEmbedding: true,
                  allowedOrigins: ["https://console.example"],
                }
              : {
                  enableImpersonation: false,
                  enableIframeEmbedding: true,
                  allowedOrigins: ["https://console.example"],
                },
          },
        };
      }
      throw new Error(`unexpected ${request.method} ${request.url}`);
    });
    log.length = 0;
    const result = await runAgentClientBootstrap({
      ...runtimeOptions(fetchImpl),
      envFile,
      runGit: outsideRepo,
      log: captureLog,
    });
    expect(result).toEqual({
      clientId: "client-1",
      appAction: "created",
      secretAction: "created",
      policyStatus: "enabled",
    });
    expect(readFileSync(envFile, "utf8")).toBe(
      `# keep me\nOTHER=keep\n${AGENT_CLIENT_ID_ENV}=client-1\n${AGENT_CLIENT_SECRET_ENV}=${GENERATED_SECRET}\n`,
    );
    expect(readdirSync(dir)).toEqual([".env"]);
    expect(log.join("\n")).not.toContain(GENERATED_SECRET);
    expect(log.join("\n")).not.toContain(PAT);
    expect(log.join("\n")).toContain("Created confidential OIDC app");
    expect(log.join("\n")).toContain("Security policy: enableImpersonation enabled.");
    expect(log.join("\n")).toContain("bootstrap complete");

    for (const request of requests) {
      expect(request.headers.get("authorization")).toBe(`Bearer ${PAT}`);
      expect(request.headers.get("connect-protocol-version")).toBe("1");
    }
    const policyPut = requests.find(
      (request) => request.method === "PUT" && request.url.endsWith("/policies/security"),
    );
    expect(policyPut?.body).toEqual({
      enableImpersonation: true,
      enableIframeEmbedding: true,
      allowedOrigins: ["https://console.example"],
    });
  });

  it("reuses a healthy app across NoChanges and leaves the env contents unchanged", async () => {
    const dir = tempDir();
    const envFile = join(dir, ".env");
    const envContent = `FOO=bar\n${AGENT_CLIENT_ID_ENV}=client-existing\n${AGENT_CLIENT_SECRET_ENV}=env-secret\n`;
    writeFileSync(envFile, envContent);
    const { fetchImpl, requests } = fakeFetch((request) => {
      if (request.url.endsWith("/apps/_search")) {
        return {
          body: {
            result: [
              {
                id: "app-existing",
                name: AGENT_APP_NAME,
                oidcConfig: { clientId: "client-existing" },
              },
            ],
          },
        };
      }
      if (request.url.endsWith("/UpdateApplication")) {
        return { status: 400, body: { code: "COMMAND-1m88i", message: "Errors.NoChangesFound" } };
      }
      if (request.url.endsWith("/GetApplication")) {
        return {
          body: {
            application: {
              applicationId: "app-existing",
              state: "APPLICATION_STATE_ACTIVE",
              oidcConfiguration: { ...DESIRED, clientId: "client-existing" },
            },
          },
        };
      }
      if (request.url.endsWith("/admin/v1/policies/security")) {
        return { body: { policy: { enableImpersonation: true } } };
      }
      throw new Error(`unexpected ${request.method} ${request.url}`);
    });
    const result = await runAgentClientBootstrap({
      ...runtimeOptions(fetchImpl),
      envFile,
      runGit: outsideRepo,
      log: () => {},
      readbackAttempts: 1,
      sleep: async () => {},
    });
    expect(result).toEqual({
      clientId: "client-existing",
      appAction: "reused",
      secretAction: "kept",
      policyStatus: "already-enabled",
    });
    expect(readFileSync(envFile, "utf8")).toBe(envContent);
    expect(requests.some((request) => request.method === "PUT")).toBe(false);
  });

  it("treats a stale existing app's GetApplication 404 as missing and creates by name", async () => {
    const dir = tempDir();
    const envFile = join(dir, ".env");
    writeFileSync(
      envFile,
      `${AGENT_CLIENT_ID_ENV}=client-stale\n${AGENT_CLIENT_SECRET_ENV}=env-secret\n`,
    );
    let listCalls = 0;
    const { fetchImpl, requests } = fakeFetch((request) => {
      if (request.url.endsWith("/apps/_search")) {
        listCalls += 1;
        return {
          body: {
            result: [
              {
                id: "app-stale",
                name: AGENT_APP_NAME,
                oidcConfig: { clientId: "client-stale" },
              },
            ],
          },
        };
      }
      if (request.url.endsWith("/UpdateApplication")) return { body: {} };
      if (request.url.endsWith("/GetApplication")) {
        if ((request.body as { applicationId: string }).applicationId === "app-stale") {
          return {
            status: 404,
            body: { code: "QUERY-pCP8P", message: "Errors.App.NotExisting" },
          };
        }
        return { body: readback("app-1") };
      }
      if (request.url.endsWith("/CreateApplication")) {
        return {
          body: {
            applicationId: "app-1",
            oidcConfiguration: { clientId: "client-1", clientSecret: GENERATED_SECRET },
          },
        };
      }
      if (request.url.endsWith("/admin/v1/policies/security")) {
        return { body: { policy: { enableImpersonation: true } } };
      }
      throw new Error(`unexpected ${request.method} ${request.url}`);
    });
    const result = await runAgentClientBootstrap({
      ...runtimeOptions(fetchImpl),
      envFile,
      runGit: outsideRepo,
      log: () => {},
      readbackAttempts: 1,
      sleep: async () => {},
    });
    expect(result).toEqual({
      clientId: "client-1",
      appAction: "created",
      secretAction: "created",
      policyStatus: "already-enabled",
    });
    expect(listCalls).toBe(2);
    expect(requests.some((request) => request.url.endsWith("/CreateApplication"))).toBe(true);
    expect(readFileSync(envFile, "utf8")).toBe(
      `${AGENT_CLIENT_ID_ENV}=client-1\n${AGENT_CLIENT_SECRET_ENV}=${GENERATED_SECRET}\n`,
    );
  });

  it("redacts the PAT and env secret when UpdateApplication fails before a new secret exists", async () => {
    const dir = tempDir();
    const envFile = join(dir, ".env");
    const envContent = `${AGENT_CLIENT_ID_ENV}=client-existing\n${AGENT_CLIENT_SECRET_ENV}=env-secret\n`;
    writeFileSync(envFile, envContent);
    const { fetchImpl } = fakeFetch((request) => {
      if (request.url.endsWith("/apps/_search")) {
        return {
          body: {
            result: [
              {
                id: "app-existing",
                name: AGENT_APP_NAME,
                oidcConfig: { clientId: "client-existing" },
              },
            ],
          },
        };
      }
      if (request.url.endsWith("/UpdateApplication")) {
        return {
          status: 500,
          body: { message: `rejected ${PAT} and env-secret for another reason` },
        };
      }
      throw new Error(`unexpected ${request.method} ${request.url}`);
    });
    let message = "";
    try {
      await runAgentClientBootstrap({
        ...runtimeOptions(fetchImpl),
        envFile,
        runGit: outsideRepo,
        log: () => {},
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("500");
    expect(message).toContain("[REDACTED]");
    expect(message).not.toContain(PAT);
    expect(message).not.toContain("env-secret");
    expect(readFileSync(envFile, "utf8")).toBe(envContent);
  });

  it("redacts a generated secret leaked by a later policy error", async () => {
    const dir = tempDir();
    const envFile = join(dir, ".env");
    writeFileSync(envFile, "FOO=bar\n");
    const { fetchImpl } = fakeFetch((request) => {
      if (request.url.endsWith("/apps/_search")) return { body: { result: [] } };
      if (request.url.endsWith("/CreateApplication")) {
        return {
          body: {
            applicationId: "app-1",
            oidcConfiguration: { clientId: "client-1", clientSecret: GENERATED_SECRET },
          },
        };
      }
      if (request.url.endsWith("/GetApplication")) return { body: readback("app-1") };
      if (request.url.endsWith("/admin/v1/policies/security")) {
        if (request.method === "GET") {
          return { body: { policy: { enableImpersonation: false } } };
        }
        return {
          status: 500,
          body: { message: `policy write failed with ${GENERATED_SECRET} and ${PAT}` },
        };
      }
      throw new Error(`unexpected ${request.method} ${request.url}`);
    });
    let message = "";
    try {
      await runAgentClientBootstrap({
        ...runtimeOptions(fetchImpl),
        envFile,
        runGit: outsideRepo,
        log: () => {},
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("500");
    expect(message).toContain("[REDACTED]");
    expect(message).not.toContain(GENERATED_SECRET);
    expect(message).not.toContain(PAT);
    // The env write precedes the policy step, so the already-created app's secret is kept.
    expect(readFileSync(envFile, "utf8")).toContain(
      `${AGENT_CLIENT_SECRET_ENV}=${GENERATED_SECRET}`,
    );
  });

  it("fails before writing .env when the app readback does not match", async () => {
    const dir = tempDir();
    const envFile = join(dir, ".env");
    writeFileSync(envFile, "FOO=bar\n");
    const { fetchImpl } = fakeFetch((request) => {
      if (request.url.endsWith("/apps/_search")) return { body: { result: [] } };
      if (request.url.endsWith("/CreateApplication")) {
        return {
          body: {
            applicationId: "app-1",
            oidcConfiguration: { clientId: "client-1", clientSecret: GENERATED_SECRET },
          },
        };
      }
      if (request.url.endsWith("/GetApplication")) {
        return {
          body: {
            application: {
              applicationId: "app-1",
              state: "APPLICATION_STATE_ACTIVE",
              oidcConfiguration: { ...DESIRED, applicationType: "OIDC_APP_TYPE_NATIVE" },
            },
          },
        };
      }
      throw new Error(`unexpected ${request.method} ${request.url}`);
    });
    await expect(
      runAgentClientBootstrap({
        ...runtimeOptions(fetchImpl),
        envFile,
        runGit: outsideRepo,
        log: () => {},
      }),
    ).rejects.toThrow(/readback does not match the desired configuration/);
    expect(readFileSync(envFile, "utf8")).toBe("FOO=bar\n");
  });

  it("refuses a tracked ENV_FILE before reading it or calling the IdP", async () => {
    const dir = tempDir();
    const envFile = join(dir, ".env");
    writeFileSync(envFile, "FOO=keep\n");
    let fetchCalled = false;
    const fetchImpl: typeof fetch = async () => {
      fetchCalled = true;
      return new Response("", { status: 500 });
    };
    const runGit: GitRunner = (args) => {
      if (args[0] === "rev-parse") return { status: 0, stdout: `${dir}\n` };
      if (args[0] === "ls-files") return { status: 0, stdout: ".env\n" };
      if (args[0] === "check-ignore") return { status: 0, stdout: "" };
      return { status: 1, stdout: "" };
    };
    await expect(
      runAgentClientBootstrap({
        ...runtimeOptions(fetchImpl),
        envFile,
        runGit,
        log: () => {},
      }),
    ).rejects.toThrow(/Refusing to write a secret to the tracked file/);
    expect(fetchCalled).toBe(false);
    expect(readFileSync(envFile, "utf8")).toBe("FOO=keep\n");
  });
});
