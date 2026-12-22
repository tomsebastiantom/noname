import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FetchLike } from "../../kernel/auth/zitadel-token";
import type { ZitadelAgentRow } from "./ports";
import { createZitadelAgentProvisioner } from "./zitadel-provisioning";

/**
 * The finding this closes: provisioning bound the repo root, the backend key path, the agent key
 * directory and the network at module scope, so it had no test. These run against a temp directory
 * with an injected fetch and issuer — only possible because the module is a factory now.
 */

const { tokenSpy } = vi.hoisted(() => ({
  tokenSpy: vi.fn(async () => ({ accessToken: "mgmt-token" })),
}));

vi.mock("../../kernel/auth/zitadel-token", () => ({ serviceAccountToken: tokenSpy }));

type Call = { url: string; method: string; body: string | null };

const KEY = { type: "serviceaccount" as const, keyId: "k1", key: "private-key", userId: "u1" };
const DAY_MS = 24 * 60 * 60 * 1000;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

let dir: string;
let backendKeyPath: string;
let agentKeyDir: string;
let calls: Call[];
let fetchImpl: FetchLike;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "zitadel-agent-"));
  backendKeyPath = join(dir, "backend.json");
  agentKeyDir = join(dir, "agents");
  mkdirSync(agentKeyDir, { recursive: true });
  writeFileSync(backendKeyPath, JSON.stringify({ ...KEY, keyId: "backend", userId: "backend" }));

  calls = [];
  fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : null,
    });
    if (url.endsWith("/management/v1/users/machine")) return json({ userId: "u1" });
    if (url.endsWith("/management/v1/users/u1/keys")) {
      return json({ keyDetails: Buffer.from(JSON.stringify(KEY)).toString("base64") });
    }
    return json({});
  });
  tokenSpy.mockClear();
});

afterEach(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  } catch (error) {
    // Windows can hold a temp directory handle past the retry budget; the assertions are done.
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    console.warn(`zitadel provisioning temp dir was not removed after EPERM: ${dir}`);
  }
});

function provisioner(overrides: { now?: () => number; maxKeyAgeDays?: number } = {}) {
  return createZitadelAgentProvisioner({
    backendKeyPath,
    agentKeyDir,
    issuer: () => "http://zitadel.test",
    fetchImpl,
    maxKeyAgeDays: 30,
    ...overrides,
  });
}

function agentRow(overrides: Partial<ZitadelAgentRow> = {}): ZitadelAgentRow {
  return { id: "agent-1", slug: "demo", zitadelAgentUserId: null, ...overrides };
}

describe("createZitadelAgentProvisioner", () => {
  it("provisions a machine user, persists the key and returns the user id", async () => {
    const result = await provisioner().ensureAgentActor(agentRow());

    expect(result.key.key).toBe("private-key");
    expect(result.zitadelUserId).toBe("u1");
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "POST /management/v1/users/machine",
      "POST /management/v1/users/u1/keys",
      "POST /admin/v1/members",
    ]);
    expect(JSON.parse(readFileSync(join(agentKeyDir, "agent-1.json"), "utf8")).key).toBe(
      "private-key",
    );
    expect(tokenSpy).toHaveBeenCalledWith(
      expect.objectContaining({ issuer: "http://zitadel.test" }),
      fetchImpl,
    );
  });

  it("reuses a key that is younger than the rotation age without any network call", async () => {
    writeFileSync(join(agentKeyDir, "agent-1.json"), JSON.stringify(KEY));

    const result = await provisioner().ensureAgentActor(agentRow({ zitadelAgentUserId: "u1" }));

    expect(result).toEqual({ key: KEY, zitadelUserId: "u1" });
    expect(calls).toHaveLength(0);
  });

  it("rotates a key past the age limit and deletes the old one in ZITADEL", async () => {
    writeFileSync(join(agentKeyDir, "agent-1.json"), JSON.stringify(KEY));

    fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? "GET", body: null });
      if (url.endsWith("/users/u1/keys") && init?.method === "POST") {
        return json({
          keyDetails: Buffer.from(JSON.stringify({ ...KEY, keyId: "k2", key: "rotated" })).toString(
            "base64",
          ),
        });
      }
      return json({});
    });

    const result = await provisioner({ now: () => Date.now() + 40 * DAY_MS }).ensureAgentActor(
      agentRow({ zitadelAgentUserId: "u1" }),
    );

    expect(result.key.key).toBe("rotated");
    expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/keys/k1"))).toBe(true);
  });

  it("deprovisions the machine user and removes the local key", async () => {
    writeFileSync(join(agentKeyDir, "agent-1.json"), JSON.stringify(KEY));

    await provisioner().deprovisionAgentActor({ id: "agent-1", zitadelAgentUserId: "u1" });

    expect(calls).toEqual([
      { url: "http://zitadel.test/management/v1/users/u1", method: "DELETE", body: null },
    ]);
    expect(() => readFileSync(join(agentKeyDir, "agent-1.json"), "utf8")).toThrow();
  });

  it("keeps two provisioners isolated by their injected key directory", async () => {
    const otherDir = join(dir, "agents-2");
    const second = createZitadelAgentProvisioner({
      backendKeyPath,
      agentKeyDir: otherDir,
      issuer: () => "http://zitadel.test",
      fetchImpl,
    });

    await provisioner().ensureAgentActor(agentRow());
    await second.ensureAgentActor(agentRow({ id: "agent-2", slug: "other" }));

    expect(readFileSync(join(agentKeyDir, "agent-1.json"), "utf8")).toContain("private-key");
    expect(() => readFileSync(join(agentKeyDir, "agent-2.json"), "utf8")).toThrow();
    expect(readFileSync(join(otherDir, "agent-2.json"), "utf8")).toContain("private-key");
  });

  it("fails loudly when the backend key file is missing", async () => {
    const broken = createZitadelAgentProvisioner({
      backendKeyPath: join(dir, "missing.json"),
      agentKeyDir,
      issuer: () => "http://zitadel.test",
      fetchImpl,
    });

    await expect(broken.ensureAgentActor(agentRow())).rejects.toThrow();
  });

  it("fails with a typed error when ZITADEL returns no key details", async () => {
    fetchImpl = vi.fn(async (input: string) =>
      String(input).endsWith("/management/v1/users/machine") ? json({ userId: "u1" }) : json({}),
    );

    await expect(provisioner().ensureAgentActor(agentRow())).rejects.toThrow(/returned no key/);
  });
});
