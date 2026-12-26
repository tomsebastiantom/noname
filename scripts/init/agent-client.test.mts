/**
 * Unit tests for the ZITADEL agent-client bootstrap helpers (D-048).
 *
 * No live IdP: every test drives the pure helpers or an injected fake API. Run with
 *   pnpm exec vitest run scripts/init/agent-client.test.mts
 * (the root vitest config also collects this file in `pnpm test`).
 */
import { describe, expect, it } from "vitest";
import {
  AGENT_APP_NAME,
  AGENT_CLIENT_ID_ENV,
  AGENT_CLIENT_SECRET_ENV,
  type AgentApplicationSummary,
  type AgentClientApi,
  type AgentClientInitResult,
  type AgentClientPlan,
  agentApplicationConfigMismatches,
  buildSecurityPolicyUpdate,
  createAgentApplicationBody,
  ensureAgentClient,
  ensureImpersonationPolicy,
  existingAgentApplication,
  extractSecurityPolicy,
  formatEnvValue,
  isNoChangesError,
  planAgentClient,
  readAgentApplicationConfiguration,
  readCreatedAgentApplication,
  readEnvValue,
  readGeneratedClientSecret,
  redactSecrets,
  type SecurityPolicy,
  type SecurityPolicyApi,
  type SecurityPolicyUpdate,
  updateAgentApplicationBody,
  upsertEnvContent,
} from "./agent-client-helpers.mts";

const PROJECT_ID = "project-1";
const ENV_WITH_CLIENT = `# local only\nFOO=bar\n${AGENT_CLIENT_ID_ENV}=client-existing\nOTHER=keep\n${AGENT_CLIENT_SECRET_ENV}=env-secret\n`;

interface FakeAgentClientOptions {
  applications?: AgentApplicationSummary[];
  createResult?: Partial<{
    appId: string;
    clientId: string;
    clientSecret: string | undefined;
    nonCompliant: boolean;
    complianceProblems: string[];
  }>;
  generatedSecret?: string;
  getApplicationResponse?: (applicationId: string) => unknown | null;
  listApplicationsResponse?: (call: number) => AgentApplicationSummary[];
  updateMissing?: (applicationId: string) => boolean;
  applicationState?: string;
  reactivateLeavesState?: string;
}

function fakeAgentClient(options: FakeAgentClientOptions = {}) {
  const applications = [...(options.applications ?? [])];
  let currentOidcConfiguration: unknown;
  let currentState = options.applicationState ?? "APPLICATION_STATE_ACTIVE";
  const calls = {
    list: 0,
    create: [] as ReturnType<typeof createAgentApplicationBody>[],
    update: [] as ReturnType<typeof updateAgentApplicationBody>[],
    generate: [] as { appId: string; projectId: string }[],
    get: [] as string[],
    reactivate: [] as { appId: string; projectId: string }[],
  };
  const api: AgentClientApi = {
    async listApplications() {
      calls.list += 1;
      return options.listApplicationsResponse
        ? options.listApplicationsResponse(calls.list)
        : applications;
    },
    async createApplication(body) {
      calls.create.push(body);
      currentOidcConfiguration = body.oidcConfiguration;
      const created = {
        appId: "app-created",
        clientId: "client-created",
        clientSecret: "created-secret",
        nonCompliant: false,
        complianceProblems: [],
        ...options.createResult,
      };
      applications.push({
        id: created.appId,
        name: AGENT_APP_NAME,
        oidcConfig: { clientId: created.clientId },
      });
      return created;
    },
    async updateApplication(body) {
      calls.update.push(body);
      if (options.updateMissing?.(body.applicationId)) return false;
      currentOidcConfiguration = body.oidcConfiguration;
      return true;
    },
    async getApplication(applicationId) {
      calls.get.push(applicationId);
      if (options.getApplicationResponse) {
        return options.getApplicationResponse(applicationId);
      }
      return {
        application: {
          applicationId,
          state: currentState,
          oidcConfiguration: currentOidcConfiguration,
        },
      };
    },
    async reactivateApplication(input) {
      calls.reactivate.push(input);
      currentState = options.reactivateLeavesState ?? "APPLICATION_STATE_ACTIVE";
    },
    async generateClientSecret(input) {
      calls.generate.push(input);
      return options.generatedSecret ?? "generated-secret";
    },
  };
  return { api, calls };
}

function expectSecretNotLogged(result: Pick<AgentClientInitResult, "clientSecret" | "logs">) {
  const logText = result.logs.join("\n");
  expect(result.clientSecret.length).toBeGreaterThan(0);
  expect(logText).not.toContain(result.clientSecret);
  expect(logText).not.toContain("created-secret");
  expect(logText).not.toContain("generated-secret");
  expect(logText).not.toContain("env-secret");
}

describe("planAgentClient — create vs reuse", () => {
  it("creates when the configured project has no agent application", () => {
    expect(planAgentClient({ existing: null })).toEqual({ action: "create" });
  });

  it("reuses the app and keeps the secret when .env names its client id", () => {
    const plan: AgentClientPlan = planAgentClient({
      existing: { appId: "app-1", clientId: "client-existing" },
      envClientId: "client-existing",
      envClientSecret: "env-secret",
    });
    expect(plan).toEqual({ action: "reuse", secret: "keep" });
  });

  it("reuses the app but rotates when .env names another client (D-048 repair)", () => {
    expect(
      planAgentClient({
        existing: { appId: "app-1", clientId: "client-existing" },
        envClientId: "deleted-client",
        envClientSecret: "old-secret",
      }),
    ).toEqual({ action: "reuse", secret: "generate" });
  });

  it("rotates when .env has no secret for the matching client", () => {
    expect(
      planAgentClient({
        existing: { appId: "app-1", clientId: "client-existing" },
        envClientId: "client-existing",
        envClientSecret: "   ",
      }),
    ).toEqual({ action: "reuse", secret: "generate" });
  });

  it("rotates on --rotate even when the env pair already looks healthy", () => {
    expect(
      planAgentClient({
        existing: { appId: "app-1", clientId: "client-existing" },
        envClientId: "client-existing",
        envClientSecret: "env-secret",
        rotate: true,
      }),
    ).toEqual({ action: "reuse", secret: "generate" });
  });
});

describe("agent application payloads", () => {
  it("creates the v4.23.2-accepted web app shape with JWT tokens and role assertions", () => {
    const body = createAgentApplicationBody(PROJECT_ID);
    expect(body).toEqual({
      projectId: PROJECT_ID,
      name: "noname-agent",
      oidcConfiguration: {
        redirectUris: ["http://localhost:5173/agent-client/callback"],
        responseTypes: ["OIDC_RESPONSE_TYPE_CODE"],
        grantTypes: ["OIDC_GRANT_TYPE_AUTHORIZATION_CODE", "OIDC_GRANT_TYPE_TOKEN_EXCHANGE"],
        applicationType: "OIDC_APP_TYPE_WEB",
        authMethodType: "OIDC_AUTH_METHOD_TYPE_BASIC",
        version: "OIDC_VERSION_1_0",
        developmentMode: false,
        accessTokenType: "OIDC_TOKEN_TYPE_JWT",
        accessTokenRoleAssertion: true,
        idTokenRoleAssertion: true,
        postLogoutRedirectUris: [],
        additionalOrigins: [],
      },
    });
    expect(JSON.stringify(body)).not.toContain("OIDC_APPLICATION_TYPE");
    expect(JSON.stringify(body)).not.toContain("secret");
  });

  it("updates the same desired configuration in place", () => {
    const body = updateAgentApplicationBody(PROJECT_ID, "app-1");
    expect(body.applicationId).toBe("app-1");
    expect(body.projectId).toBe(PROJECT_ID);
    expect(body.oidcConfiguration).toEqual(
      createAgentApplicationBody(PROJECT_ID).oidcConfiguration,
    );
  });

  it("reads an existing app from the v1 and v2 response shapes", () => {
    expect(
      existingAgentApplication({
        id: "app-1",
        name: "noname-agent",
        oidcConfig: { clientId: "c-1" },
      }),
    ).toEqual({ appId: "app-1", clientId: "c-1" });
    expect(
      existingAgentApplication({
        id: "app-1",
        name: "noname-agent",
        oidcConfiguration: { clientId: "c-2" },
      }),
    ).toEqual({ appId: "app-1", clientId: "c-2" });
    expect(existingAgentApplication({ id: "app-1", name: "noname-agent" })).toBeNull();
    expect(existingAgentApplication(undefined)).toBeNull();
  });

  it("normalizes both CreateApplication response generations and secrets", () => {
    expect(
      readCreatedAgentApplication({
        appId: "app-1",
        oidcConfig: { clientId: "c-1", clientSecret: "s-1" },
      }),
    ).toMatchObject({ appId: "app-1", clientId: "c-1", clientSecret: "s-1", nonCompliant: false });
    expect(
      readCreatedAgentApplication({
        applicationId: "app-2",
        oidcConfiguration: {
          clientId: "c-2",
          clientSecret: "s-2",
          nonCompliant: true,
          complianceProblems: [{ key: "OIDC.Problem", localizedMessage: "bad config" }],
        },
      }),
    ).toMatchObject({
      appId: "app-2",
      clientId: "c-2",
      clientSecret: "s-2",
      nonCompliant: true,
      complianceProblems: ["OIDC.Problem"],
    });
    expect(readGeneratedClientSecret({ clientSecret: "s-1" })).toBe("s-1");
    expect(readGeneratedClientSecret({ client_secret: "s-2" })).toBe("s-2");
    expect(readGeneratedClientSecret({})).toBeUndefined();
  });

  it("recognizes ZITADEL's NoChangesFound answer in either error shape", () => {
    expect(isNoChangesError({ code: "COMMAND-1m88i" })).toBe(true);
    expect(isNoChangesError({ message: "Errors.NoChangesFound" })).toBe(true);
    expect(isNoChangesError({ details: [{ id: "COMMAND-1m88i" }] })).toBe(true);
    expect(isNoChangesError({ message: "Errors.Internal" })).toBe(false);
    expect(isNoChangesError(null)).toBe(false);
  });
});

describe("application configuration readback", () => {
  const desired = createAgentApplicationBody(PROJECT_ID).oidcConfiguration;

  function readback(configuration: Record<string, unknown>): unknown {
    return {
      application: {
        applicationId: "app-1",
        oidcConfiguration: { clientId: "client-1", ...configuration },
      },
    };
  }

  it("accepts the desired configuration, including omitted protobuf zero enum defaults", () => {
    expect(agentApplicationConfigMismatches(readback({ ...desired }))).toEqual([]);
    const { applicationType: _applicationType, authMethodType: _authMethodType, ...rest } = desired;
    expect(agentApplicationConfigMismatches(readback({ ...rest }))).toEqual([]);
  });

  it("rejects the wrong OIDC application enum instead of trusting the dropped field", () => {
    const mismatches = agentApplicationConfigMismatches(
      readback({ ...desired, applicationType: "OIDC_APPLICATION_TYPE_WEB" }),
    );
    expect(mismatches).toEqual([
      'applicationType expected OIDC_APP_TYPE_WEB, got "OIDC_APPLICATION_TYPE_WEB"',
    ]);
  });

  it("rejects the v4.23.2-rejected token-exchange-only shape and stray browser residue", () => {
    const mismatches = agentApplicationConfigMismatches(
      readback({
        ...desired,
        responseTypes: [],
        grantTypes: ["OIDC_GRANT_TYPE_TOKEN_EXCHANGE"],
        postLogoutRedirectUris: ["http://localhost:5173/"],
        additionalOrigins: ["http://localhost:5173"],
        redirectUris: ["http://localhost:5173/auth/callback", desired.redirectUris[0]],
      }),
    );
    expect(mismatches.some((line) => line.startsWith("grantTypes"))).toBe(true);
    expect(mismatches.some((line) => line.startsWith("responseTypes"))).toBe(true);
    expect(mismatches.some((line) => line.startsWith("postLogoutRedirectUris"))).toBe(true);
    expect(mismatches.some((line) => line.startsWith("additionalOrigins"))).toBe(true);
    expect(mismatches.some((line) => line.startsWith("redirectUris"))).toBe(true);
  });

  it("rejects wrong auth method, audit mode, token type, role assertions or missing OIDC config", () => {
    expect(
      agentApplicationConfigMismatches(
        readback({
          ...desired,
          authMethodType: "OIDC_AUTH_METHOD_TYPE_NONE",
          developmentMode: true,
          accessTokenType: "OIDC_TOKEN_TYPE_BEARER",
          accessTokenRoleAssertion: false,
          idTokenRoleAssertion: false,
        }),
      ),
    ).toEqual([
      'authMethodType expected OIDC_AUTH_METHOD_TYPE_BASIC, got "OIDC_AUTH_METHOD_TYPE_NONE"',
      'accessTokenType expected OIDC_TOKEN_TYPE_JWT, got "OIDC_TOKEN_TYPE_BEARER"',
      "accessTokenRoleAssertion expected true, got false",
      "idTokenRoleAssertion expected true, got false",
      "developmentMode expected false, got true",
    ]);
    expect(agentApplicationConfigMismatches({ application: { applicationId: "app-1" } })).toEqual([
      "OIDC configuration missing from GetApplication response",
    ]);
    expect(readAgentApplicationConfiguration({ application: {} })).toBeNull();
  });
});

describe("upsertEnvContent / readEnvValue", () => {
  it("updates the two agent keys in place and preserves other keys, comments and order", () => {
    const content = `# local only\nFOO=bar\n${AGENT_CLIENT_ID_ENV}=old\nOTHER=keep\n${AGENT_CLIENT_SECRET_ENV}=old-secret\nTAIL=1\n`;
    const next = upsertEnvContent(content, {
      [AGENT_CLIENT_ID_ENV]: "client-new",
      [AGENT_CLIENT_SECRET_ENV]: "new-secret",
    });
    expect(next).toBe(
      `# local only\nFOO=bar\n${AGENT_CLIENT_ID_ENV}=client-new\nOTHER=keep\n${AGENT_CLIENT_SECRET_ENV}=new-secret\nTAIL=1\n`,
    );
    expect(
      next
        .trimEnd()
        .split("\n")
        .filter((line) => line.startsWith(AGENT_CLIENT_ID_ENV)),
    ).toHaveLength(1);
  });

  it("appends missing keys in update order and ends with a newline", () => {
    const next = upsertEnvContent("FOO=bar", {
      [AGENT_CLIENT_ID_ENV]: "client-new",
      [AGENT_CLIENT_SECRET_ENV]: "new-secret",
    });
    expect(next).toBe(
      `FOO=bar\n${AGENT_CLIENT_ID_ENV}=client-new\n${AGENT_CLIENT_SECRET_ENV}=new-secret\n`,
    );
  });

  it("handles an empty or missing env file", () => {
    expect(upsertEnvContent("", { FOO: "bar" })).toBe("FOO=bar\n");
  });

  it("replaces duplicate assignments so no stale value can win", () => {
    const next = upsertEnvContent("FOO=a\nFOO=b\nBAR=keep\n", { FOO: "c" });
    expect(next).toBe("FOO=c\nFOO=c\nBAR=keep\n");
  });

  it("preserves CRLF files", () => {
    const next = upsertEnvContent("FOO=bar\r\nBAR=keep\r\n", { FOO: "next" });
    expect(next).toBe("FOO=next\r\nBAR=keep\r\n");
  });

  it("quotes values dotenv would misread and reads them back exactly", () => {
    const awkward = 'a#b c"d\\e\nf';
    const formatted = formatEnvValue(awkward);
    expect(formatted.startsWith('"')).toBe(true);
    const content = upsertEnvContent("FOO=bar\n", { SECRET: awkward });
    expect(content).toContain(`SECRET=${formatted}\n`);
    expect(readEnvValue(content, "SECRET")).toBe(awkward);
  });

  it("reads unquoted and single/double-quoted env values (last assignment wins)", () => {
    const content =
      'A=plain\nB = spaced # trailing comment\nC="quoted value"\nD=\'single\'\nE=first\nE="second"\n';
    expect(readEnvValue(content, "A")).toBe("plain");
    expect(readEnvValue(content, "B")).toBe("spaced");
    expect(readEnvValue(content, "C")).toBe("quoted value");
    expect(readEnvValue(content, "D")).toBe("single");
    expect(readEnvValue(content, "E")).toBe("second");
    expect(readEnvValue(content, "MISSING")).toBeUndefined();
  });

  it("parses quoted values followed by dotenv-style inline comments", () => {
    const content =
      'A="cid" # keep\nB=\'single\' # keep\nC=plain # keep\nD="a\\"b" # keep\nE="escaped \\n value" # keep\n';
    expect(readEnvValue(content, "A")).toBe("cid");
    expect(readEnvValue(content, "B")).toBe("single");
    expect(readEnvValue(content, "C")).toBe("plain");
    expect(readEnvValue(content, "D")).toBe('a"b');
    expect(readEnvValue(content, "E")).toBe("escaped \n value");
  });

  it("preserves an export prefix, leading whitespace and each line's own ending", () => {
    const content = `  export FOO=old\r\nBAR=keep\r\nBAZ=keep\n`;
    const next = upsertEnvContent(content, { FOO: "new", BAZ: "changed" });
    expect(next).toBe(`  export FOO=new\r\nBAR=keep\r\nBAZ=changed\n`);
  });

  it("preserves inline comments on updated lines and is byte-stable on a rerun", () => {
    const content = 'A=old # keep\nB="old value" # quoted keep\nexport C=old # exported\n';
    const updates = { A: "new", B: "new value", C: "new" };
    const once = upsertEnvContent(content, updates);
    expect(once).toBe('A=new # keep\nB="new value" # quoted keep\nexport C=new # exported\n');
    expect(upsertEnvContent(once, updates)).toBe(once);
  });

  it("adds a final newline only when appending, preserving a no-trailing-newline file otherwise", () => {
    expect(upsertEnvContent("A=old", { A: "new" })).toBe("A=new");
    expect(upsertEnvContent("A=old", { A: "new", B: "added" })).toBe("A=new\nB=added\n");
  });
});

describe("redaction", () => {
  it("removes every exact occurrence of every supplied secret", () => {
    expect(
      redactSecrets("client_secret=client-secret-1 and client-secret-1", ["client-secret-1"]),
    ).toBe("client_secret=[REDACTED] and [REDACTED]");
    expect(redactSecrets("pat-123 then generated-secret", ["pat-123", "generated-secret"])).toBe(
      "[REDACTED] then [REDACTED]",
    );
  });

  it("ignores empty and missing secrets and leaves unrelated text alone", () => {
    expect(redactSecrets("nothing sensitive here", ["", undefined])).toBe("nothing sensitive here");
  });
});

describe("ensureAgentClient — create path", () => {
  it("creates the app, uses the create secret and writes both env keys", async () => {
    const { api, calls } = fakeAgentClient();
    const result = await ensureAgentClient({
      api,
      projectId: PROJECT_ID,
      envContent: "FOO=bar\n",
    });
    expect(calls.list).toBe(1);
    expect(calls.create).toEqual([createAgentApplicationBody(PROJECT_ID)]);
    expect(calls.update).toEqual([]);
    expect(calls.generate).toEqual([]);
    expect(result).toMatchObject({
      clientId: "client-created",
      clientSecret: "created-secret",
      appAction: "created",
      secretAction: "created",
    });
    expect(result.envContent).toBe(
      `FOO=bar\n${AGENT_CLIENT_ID_ENV}=client-created\n${AGENT_CLIENT_SECRET_ENV}=created-secret\n`,
    );
    expectSecretNotLogged(result);
  });

  it("generates a secret when the create response omits it", async () => {
    const { api, calls } = fakeAgentClient({
      createResult: { clientSecret: undefined },
      generatedSecret: "generated-secret",
    });
    const result = await ensureAgentClient({
      api,
      projectId: PROJECT_ID,
      envContent: "",
    });
    expect(calls.generate).toEqual([{ appId: "app-created", projectId: PROJECT_ID }]);
    expect(result.clientSecret).toBe("generated-secret");
    expect(result.secretAction).toBe("created");
    expect(result.envContent).toContain(`${AGENT_CLIENT_SECRET_ENV}=generated-secret\n`);
    expectSecretNotLogged(result);
  });

  it("refuses to create a duplicate when the name exists without a client id", async () => {
    const { api, calls } = fakeAgentClient({
      applications: [{ id: "app-broken", name: AGENT_APP_NAME }],
    });
    await expect(ensureAgentClient({ api, projectId: PROJECT_ID, envContent: "" })).rejects.toThrow(
      /no OIDC client id/,
    );
    expect(calls.create).toEqual([]);
  });

  it("fails when the create readback is wrong and registers the returned secret before throwing", async () => {
    const desired = createAgentApplicationBody(PROJECT_ID).oidcConfiguration;
    const { api, calls } = fakeAgentClient({
      getApplicationResponse: () => ({
        application: {
          applicationId: "app-created",
          oidcConfiguration: { ...desired, applicationType: "OIDC_APP_TYPE_NATIVE" },
        },
      }),
    });
    const seen: string[] = [];
    await expect(
      ensureAgentClient({
        api,
        projectId: PROJECT_ID,
        envContent: "",
        onClientSecret: (secret) => seen.push(secret),
      }),
    ).rejects.toThrow(/readback does not match the desired configuration/);
    expect(seen).toEqual(["created-secret"]);
    expect(calls.get).toEqual(["app-created"]);
    expect(calls.generate).toEqual([]);
  });
});

describe("ensureAgentClient — reuse paths", () => {
  const existingApplication: AgentApplicationSummary[] = [
    { id: "app-existing", name: AGENT_APP_NAME, oidcConfig: { clientId: "client-existing" } },
  ];

  it("reuses the app, updates its config and keeps the env secret on a healthy rerun", async () => {
    const { api, calls } = fakeAgentClient({ applications: existingApplication });
    const result = await ensureAgentClient({
      api,
      projectId: PROJECT_ID,
      envContent: ENV_WITH_CLIENT,
    });
    expect(calls.create).toEqual([]);
    expect(calls.generate).toEqual([]);
    expect(calls.update).toEqual([updateAgentApplicationBody(PROJECT_ID, "app-existing")]);
    expect(result).toMatchObject({
      clientId: "client-existing",
      clientSecret: "env-secret",
      appAction: "reused",
      secretAction: "kept",
      envContent: ENV_WITH_CLIENT,
    });
    expectSecretNotLogged(result);
  });

  it("regenerates the secret and repairs the env when it names a deleted client", async () => {
    const { api, calls } = fakeAgentClient({
      applications: existingApplication,
      generatedSecret: "generated-secret",
    });
    const drifted = `FOO=bar\n${AGENT_CLIENT_ID_ENV}=deleted-client\n${AGENT_CLIENT_SECRET_ENV}=stale-secret\n`;
    const result = await ensureAgentClient({
      api,
      projectId: PROJECT_ID,
      envContent: drifted,
    });
    expect(calls.create).toEqual([]);
    expect(calls.update).toHaveLength(1);
    expect(calls.generate).toEqual([{ appId: "app-existing", projectId: PROJECT_ID }]);
    expect(result).toMatchObject({
      clientId: "client-existing",
      clientSecret: "generated-secret",
      appAction: "reused",
      secretAction: "regenerated",
    });
    expect(result.envContent).toBe(
      `FOO=bar\n${AGENT_CLIENT_ID_ENV}=client-existing\n${AGENT_CLIENT_SECRET_ENV}=generated-secret\n`,
    );
    expect(result.envContent).not.toContain("stale-secret");
    expectSecretNotLogged(result);
  });

  it("regenerates the secret when .env has the client id but no secret", async () => {
    const { api, calls } = fakeAgentClient({
      applications: existingApplication,
      generatedSecret: "generated-secret",
    });
    const result = await ensureAgentClient({
      api,
      projectId: PROJECT_ID,
      envContent: `${AGENT_CLIENT_ID_ENV}=client-existing\n`,
    });
    expect(calls.generate).toHaveLength(1);
    expect(result.secretAction).toBe("regenerated");
    expect(result.envContent).toContain(`${AGENT_CLIENT_SECRET_ENV}=generated-secret\n`);
  });

  it("rotates on --rotate while leaving the rest of .env untouched", async () => {
    const { api, calls } = fakeAgentClient({
      applications: existingApplication,
      generatedSecret: "generated-secret",
    });
    const result = await ensureAgentClient({
      api,
      projectId: PROJECT_ID,
      envContent: ENV_WITH_CLIENT,
      rotate: true,
    });
    expect(calls.generate).toEqual([{ appId: "app-existing", projectId: PROJECT_ID }]);
    expect(result.secretAction).toBe("regenerated");
    expect(result.envContent).toBe(ENV_WITH_CLIENT.replace("env-secret", "generated-secret"));
  });

  it("fails when the update readback still carries browser residue, before generating a secret", async () => {
    const desired = createAgentApplicationBody(PROJECT_ID).oidcConfiguration;
    const { api, calls } = fakeAgentClient({
      applications: existingApplication,
      generatedSecret: "generated-secret",
      getApplicationResponse: () => ({
        application: {
          applicationId: "app-existing",
          state: "APPLICATION_STATE_ACTIVE",
          oidcConfiguration: { ...desired, postLogoutRedirectUris: ["http://localhost:5173/"] },
        },
      }),
    });
    await expect(
      ensureAgentClient({
        api,
        projectId: PROJECT_ID,
        envContent: ENV_WITH_CLIENT,
      }),
    ).rejects.toThrow(/readback does not match the desired configuration.*postLogoutRedirectUris/);
    expect(calls.update).toHaveLength(1);
    expect(calls.get).toEqual(["app-existing"]);
    expect(calls.generate).toEqual([]);
  });

  it("selects the duplicate-named app matching the env client id", async () => {
    const duplicates: AgentApplicationSummary[] = [
      { id: "app-first", name: AGENT_APP_NAME, oidcConfig: { clientId: "client-first" } },
      { id: "app-second", name: AGENT_APP_NAME, oidcConfig: { clientId: "client-second" } },
    ];
    const { api, calls } = fakeAgentClient({ applications: duplicates });
    const result = await ensureAgentClient({
      api,
      projectId: PROJECT_ID,
      envContent: `${AGENT_CLIENT_ID_ENV}=client-second\n${AGENT_CLIENT_SECRET_ENV}=env-secret\n`,
    });
    expect(calls.update).toHaveLength(1);
    expect(calls.update[0]?.applicationId).toBe("app-second");
    expect(calls.update[0]?.projectId).toBe(PROJECT_ID);
    expect(result).toMatchObject({
      clientId: "client-second",
      clientSecret: "env-secret",
      appAction: "reused",
      secretAction: "kept",
    });
  });

  it("refuses to choose between duplicate-named apps when no env client id selects one", async () => {
    const duplicates: AgentApplicationSummary[] = [
      { id: "app-first", name: AGENT_APP_NAME, oidcConfig: { clientId: "client-first" } },
      { id: "app-second", name: AGENT_APP_NAME, oidcConfig: { clientId: "client-second" } },
    ];
    const { api, calls } = fakeAgentClient({ applications: duplicates });
    await expect(
      ensureAgentClient({
        api,
        projectId: PROJECT_ID,
        envContent: `${AGENT_CLIENT_ID_ENV}=client-unknown\n${AGENT_CLIENT_SECRET_ENV}=env-secret\n`,
      }),
    ).rejects.toThrow(/2 applications named "noname-agent".*refusing to choose/);
    expect(calls.update).toEqual([]);
    expect(calls.create).toEqual([]);
  });

  it("reactivates an INACTIVE app and requires it to become ACTIVE", async () => {
    const { api, calls } = fakeAgentClient({
      applications: existingApplication,
      applicationState: "APPLICATION_STATE_INACTIVE",
    });
    const result = await ensureAgentClient({
      api,
      projectId: PROJECT_ID,
      envContent: ENV_WITH_CLIENT,
    });
    expect(calls.reactivate).toEqual([{ appId: "app-existing", projectId: PROJECT_ID }]);
    expect(calls.get).toEqual(["app-existing", "app-existing"]);
    expect(result.logs.join("\n")).toContain('Reactivated OIDC app "noname-agent"');
    expect(result.appAction).toBe("reused");
  });

  it("fails when an INACTIVE app stays inactive after reactivation", async () => {
    const { api, calls } = fakeAgentClient({
      applications: existingApplication,
      applicationState: "APPLICATION_STATE_INACTIVE",
      reactivateLeavesState: "APPLICATION_STATE_INACTIVE",
    });
    await expect(
      ensureAgentClient({ api, projectId: PROJECT_ID, envContent: ENV_WITH_CLIENT }),
    ).rejects.toThrow(/is not active \(state APPLICATION_STATE_INACTIVE\)/);
    expect(calls.reactivate).toHaveLength(1);
    expect(calls.generate).toEqual([]);
  });

  it("fails on a REMOVED app without trying to reactivate it", async () => {
    const { api, calls } = fakeAgentClient({
      applications: existingApplication,
      applicationState: "APPLICATION_STATE_REMOVED",
    });
    await expect(
      ensureAgentClient({ api, projectId: PROJECT_ID, envContent: ENV_WITH_CLIENT }),
    ).rejects.toThrow(/is not active \(state APPLICATION_STATE_REMOVED\)/);
    expect(calls.reactivate).toEqual([]);
  });

  it("treats GetApplication 404 on a stale app as missing and creates by name", async () => {
    const desired = createAgentApplicationBody(PROJECT_ID).oidcConfiguration;
    const stale: AgentApplicationSummary[] = [
      { id: "app-stale", name: AGENT_APP_NAME, oidcConfig: { clientId: "client-stale" } },
    ];
    const { api, calls } = fakeAgentClient({
      applications: stale,
      getApplicationResponse: (applicationId) =>
        applicationId === "app-stale"
          ? null
          : {
              application: {
                applicationId,
                state: "APPLICATION_STATE_ACTIVE",
                oidcConfiguration: { clientId: "client-created", ...desired },
              },
            },
    });
    const result = await ensureAgentClient({
      api,
      projectId: PROJECT_ID,
      readbackAttempts: 1,
      sleep: async () => {},
      envContent: `${AGENT_CLIENT_ID_ENV}=client-stale\n${AGENT_CLIENT_SECRET_ENV}=env-secret\n`,
    });
    expect(calls.update.map((body) => body.applicationId)).toEqual(["app-stale"]);
    expect(calls.create).toHaveLength(1);
    expect(result).toMatchObject({
      clientId: "client-created",
      appAction: "created",
      secretAction: "created",
    });
    expect(result.logs.join("\n")).toContain(
      "GetApplication answered 404 for application app-stale",
    );
  });

  it("falls through a stale app 404 to another existing app found by name", async () => {
    const desired = createAgentApplicationBody(PROJECT_ID).oidcConfiguration;
    const stale: AgentApplicationSummary = {
      id: "app-stale",
      name: AGENT_APP_NAME,
      oidcConfig: { clientId: "client-stale" },
    };
    const live: AgentApplicationSummary = {
      id: "app-live",
      name: AGENT_APP_NAME,
      oidcConfig: { clientId: "client-live" },
    };
    const { api, calls } = fakeAgentClient({
      listApplicationsResponse: (call) => (call === 1 ? [stale] : [stale, live]),
      getApplicationResponse: (applicationId) =>
        applicationId === "app-stale"
          ? null
          : {
              application: {
                applicationId,
                state: "APPLICATION_STATE_ACTIVE",
                oidcConfiguration: { clientId: "client-live", ...desired },
              },
            },
      generatedSecret: "generated-secret",
    });
    const result = await ensureAgentClient({
      api,
      projectId: PROJECT_ID,
      readbackAttempts: 1,
      sleep: async () => {},
      envContent: `${AGENT_CLIENT_ID_ENV}=client-stale\n${AGENT_CLIENT_SECRET_ENV}=env-secret\n`,
    });
    expect(calls.update.map((body) => body.applicationId)).toEqual(["app-stale", "app-live"]);
    expect(calls.create).toEqual([]);
    expect(calls.generate).toEqual([{ appId: "app-live", projectId: PROJECT_ID }]);
    expect(result).toMatchObject({
      clientId: "client-live",
      appAction: "reused",
      secretAction: "regenerated",
    });
  });

  it("retries the same created app id before re-listing when the first readback 404s", async () => {
    const desired = createAgentApplicationBody(PROJECT_ID).oidcConfiguration;
    let getCalls = 0;
    const sleeps: number[] = [];
    const { api, calls } = fakeAgentClient({
      getApplicationResponse: (applicationId) => {
        getCalls += 1;
        return getCalls === 1
          ? null
          : {
              application: {
                applicationId,
                state: "APPLICATION_STATE_ACTIVE",
                oidcConfiguration: { clientId: "client-created", ...desired },
              },
            };
      },
    });
    const result = await ensureAgentClient({
      api,
      projectId: PROJECT_ID,
      readbackAttempts: 3,
      readbackDelayMs: 7,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      envContent: "",
    });
    expect(calls.list).toBe(1);
    expect(calls.create).toHaveLength(1);
    expect(calls.update).toEqual([]);
    expect(calls.get).toEqual(["app-created", "app-created"]);
    expect(sleeps).toEqual([7]);
    expect(result).toMatchObject({
      clientId: "client-created",
      appAction: "created",
      secretAction: "created",
    });
  });

  it("recovers the just-created app from a lagging list without creating a second app", async () => {
    const desired = createAgentApplicationBody(PROJECT_ID).oidcConfiguration;
    const created: AgentApplicationSummary = {
      id: "app-created",
      name: AGENT_APP_NAME,
      oidcConfig: { clientId: "client-created" },
    };
    let listCalls = 0;
    let getCalls = 0;
    const sleeps: number[] = [];
    const { api, calls } = fakeAgentClient({
      listApplicationsResponse: () => {
        listCalls += 1;
        return listCalls >= 3 ? [created] : [];
      },
      getApplicationResponse: (applicationId) => {
        getCalls += 1;
        return getCalls <= 2
          ? null
          : {
              application: {
                applicationId,
                state: "APPLICATION_STATE_ACTIVE",
                oidcConfiguration: { clientId: "client-created", ...desired },
              },
            };
      },
    });
    const result = await ensureAgentClient({
      api,
      projectId: PROJECT_ID,
      readbackAttempts: 2,
      readbackDelayMs: 5,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      envContent: "",
    });
    expect(calls.create).toHaveLength(1);
    expect(calls.update).toEqual([]);
    expect(calls.get).toEqual(["app-created", "app-created", "app-created"]);
    expect(sleeps).toEqual([5, 5]);
    expect(result).toMatchObject({
      clientId: "client-created",
      appAction: "created",
      secretAction: "created",
    });
    expect(result.logs.join("\n")).toContain("Recovered the created OIDC app");
  });

  it("fails after bounded retries and list lag instead of creating a second app", async () => {
    const sleeps: number[] = [];
    const { api, calls } = fakeAgentClient({
      listApplicationsResponse: () => [],
      getApplicationResponse: () => null,
    });
    await expect(
      ensureAgentClient({
        api,
        projectId: PROJECT_ID,
        readbackAttempts: 2,
        readbackDelayMs: 3,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        envContent: "",
      }),
    ).rejects.toThrow(/refusing to create a duplicate/);
    expect(calls.create).toHaveLength(1);
    expect(calls.list).toBe(3);
    expect(sleeps).toEqual([3, 3]);
  });

  it("refuses to adopt a different client id when a create stays unreadable", async () => {
    const live: AgentApplicationSummary = {
      id: "app-live",
      name: AGENT_APP_NAME,
      oidcConfig: { clientId: "client-live" },
    };
    const { api, calls } = fakeAgentClient({
      listApplicationsResponse: (call) => (call === 1 ? [] : [live]),
      getApplicationResponse: () => null,
    });
    await expect(
      ensureAgentClient({
        api,
        projectId: PROJECT_ID,
        readbackAttempts: 2,
        readbackDelayMs: 1,
        sleep: async () => {},
        envContent: "",
      }),
    ).rejects.toThrow(/refusing to create a duplicate/);
    expect(calls.create).toHaveLength(1);
  });

  it("falls through an UpdateApplication 404 on a listed stale app and creates by name", async () => {
    const desired = createAgentApplicationBody(PROJECT_ID).oidcConfiguration;
    const stale: AgentApplicationSummary[] = [
      { id: "app-stale", name: AGENT_APP_NAME, oidcConfig: { clientId: "client-stale" } },
    ];
    const { api, calls } = fakeAgentClient({
      applications: stale,
      updateMissing: (applicationId) => applicationId === "app-stale",
      getApplicationResponse: (applicationId) => ({
        application: {
          applicationId,
          state: "APPLICATION_STATE_ACTIVE",
          oidcConfiguration: { clientId: "client-created", ...desired },
        },
      }),
    });
    const result = await ensureAgentClient({
      api,
      projectId: PROJECT_ID,
      readbackAttempts: 1,
      sleep: async () => {},
      envContent: `${AGENT_CLIENT_ID_ENV}=client-stale\n${AGENT_CLIENT_SECRET_ENV}=env-secret\n`,
    });
    expect(calls.update.map((body) => body.applicationId)).toEqual(["app-stale"]);
    expect(calls.create).toHaveLength(1);
    expect(result).toMatchObject({
      clientId: "client-created",
      appAction: "created",
      secretAction: "created",
    });
    expect(result.logs.join("\n")).toContain(
      "UpdateApplication answered 404 for application app-stale",
    );
  });
});

describe("impersonation policy", () => {
  function fakePolicyApi(initial: SecurityPolicy) {
    let current: SecurityPolicy = { ...initial };
    const sets: SecurityPolicyUpdate[] = [];
    let gets = 0;
    const api: SecurityPolicyApi = {
      async getSecurityPolicy() {
        gets += 1;
        return { policy: current };
      },
      async setSecurityPolicy(policy) {
        sets.push(policy);
        current = { ...current, ...policy };
      },
    };
    return { api, sets, gets: () => gets };
  }

  it("writes nothing when enableImpersonation is already true", async () => {
    const { api, sets, gets } = fakePolicyApi({ enableImpersonation: true });
    const result = await ensureImpersonationPolicy(api);
    expect(result.status).toBe("already-enabled");
    expect(sets).toEqual([]);
    expect(gets()).toBe(1);
  });

  it("enables impersonation and preserves the other v1 policy fields", async () => {
    const { api, sets, gets } = fakePolicyApi({
      enableImpersonation: false,
      enableIframeEmbedding: true,
      allowedOrigins: ["https://console.example"],
    });
    const result = await ensureImpersonationPolicy(api);
    expect(result.status).toBe("enabled");
    expect(sets).toEqual([
      {
        enableIframeEmbedding: true,
        allowedOrigins: ["https://console.example"],
        enableImpersonation: true,
      },
    ]);
    expect(gets()).toBe(2);
  });

  it("treats an absent policy as all defaults and turns impersonation on", () => {
    expect(buildSecurityPolicyUpdate(extractSecurityPolicy({}))).toEqual({
      enableIframeEmbedding: false,
      allowedOrigins: [],
      enableImpersonation: true,
    });
    expect(
      extractSecurityPolicy({ policy: { enableImpersonation: true, allowedOrigins: [1, "x"] } }),
    ).toEqual({
      enableIframeEmbedding: undefined,
      allowedOrigins: ["x"],
      enableImpersonation: true,
    });
  });

  it("fails loudly when the PUT does not actually enable impersonation", async () => {
    let reads = 0;
    const api: SecurityPolicyApi = {
      async getSecurityPolicy() {
        reads += 1;
        return { policy: { enableImpersonation: false } };
      },
      async setSecurityPolicy() {
        // Simulates ZITADEL answering 200/"No changes" for a wrong or ignored field.
      },
    };
    await expect(ensureImpersonationPolicy(api)).rejects.toThrow(/did not take effect/);
    expect(reads).toBe(2);
  });

  it("fails when the PUT resets enableIframeEmbedding instead of preserving it", async () => {
    let reads = 0;
    const api: SecurityPolicyApi = {
      async getSecurityPolicy() {
        reads += 1;
        return reads === 1
          ? { policy: { enableImpersonation: false, enableIframeEmbedding: true } }
          : { policy: { enableImpersonation: true, enableIframeEmbedding: false } };
      },
      async setSecurityPolicy() {},
    };
    await expect(ensureImpersonationPolicy(api)).rejects.toThrow(
      /did not preserve enableIframeEmbedding/,
    );
  });

  it("fails when the PUT drops allowedOrigins instead of preserving them", async () => {
    let reads = 0;
    const api: SecurityPolicyApi = {
      async getSecurityPolicy() {
        reads += 1;
        return reads === 1
          ? { policy: { enableImpersonation: false, allowedOrigins: ["https://console.example"] } }
          : { policy: { enableImpersonation: true, allowedOrigins: [] } };
      },
      async setSecurityPolicy() {},
    };
    await expect(ensureImpersonationPolicy(api)).rejects.toThrow(/did not preserve allowedOrigins/);
  });
});
