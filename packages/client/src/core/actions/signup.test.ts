import { readFileSync } from "node:fs";
import { coreActionSchemas } from "@noname/catalog";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SignupApiError } from "../../signup/signup-errors";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  requestSignup: vi.fn(),
  verifySignup: vi.fn(),
  fetchSignupStatus: vi.fn(),
  retrySignup: vi.fn(),
  fetchSlugAvailability: vi.fn(),
}));

vi.mock("../../signup/signup-api", () => mocks);

import { signupActions } from "./signup";

const VERIFIED = {
  status: "provisioning" as const,
  slug: "acme",
  statusToken: "status-token",
  loginUrl: "https://acme.example/login",
};

const STATUS = {
  status: "provisioning" as const,
  slug: "acme",
  steps: [
    { name: "directory" as const, status: "done" as const },
    { name: "site_locale" as const, status: "pending" as const },
  ],
  loginUrl: "https://acme.example/login",
  failure: null,
};

function harness() {
  const writes = new Map<string, unknown>();
  return {
    writes,
    setState: (path: string, value: unknown) => {
      writes.set(path, value);
    },
  };
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
});

describe("signup catalog actions", () => {
  it("requests a signup with the chosen default locale and writes the outcome", async () => {
    mocks.requestSignup.mockResolvedValue({ status: "pending_email" });
    const { writes, setState } = harness();

    await signupActions.requestSignup(
      { email: " owner@example.com ", slug: " Acme ", defaultLocale: "fr-CA" },
      setState,
    );

    expect(mocks.requestSignup).toHaveBeenCalledWith({
      email: "owner@example.com",
      slug: "acme",
      defaultLocale: "fr-CA",
    });
    expect(writes.get(ADMIN_STATE.signup.request)).toMatchObject({
      kind: "ok",
      value: { status: "pending_email" },
    });
  });

  it("refuses to call the API without a default locale and reports the invalid-locale code", async () => {
    const { writes, setState } = harness();

    await signupActions.requestSignup(
      { email: "owner@example.com", slug: "acme", defaultLocale: "  " },
      setState,
    );

    expect(mocks.requestSignup).not.toHaveBeenCalled();
    expect(writes.get(ADMIN_STATE.signup.request)).toMatchObject({
      kind: "error",
      error: { code: "SIGNUP_INVALID_LOCALE" },
    });
  });

  it("keeps the typed code, resumable status token and retry-after from an API refusal", async () => {
    mocks.requestSignup.mockRejectedValue(
      new SignupApiError("SIGNUP_RATE_LIMITED", "slow down", {
        retryAfterSeconds: 90,
        statusToken: "resume-me",
      }),
    );
    const { writes, setState } = harness();

    await signupActions.requestSignup(
      { email: "owner@example.com", slug: "acme", defaultLocale: "en-US" },
      setState,
    );

    expect(writes.get(ADMIN_STATE.signup.request)).toMatchObject({
      kind: "error",
      error: {
        code: "SIGNUP_RATE_LIMITED",
        statusToken: "resume-me",
        retryAfterSeconds: 90,
      },
    });
  });

  it("classifies an unexpected transport failure as SIGNUP_REQUEST_FAILED", async () => {
    mocks.requestSignup.mockRejectedValue(new TypeError("network down"));
    const { writes, setState } = harness();

    await signupActions.requestSignup(
      { email: "owner@example.com", slug: "acme", defaultLocale: "en-US" },
      setState,
    );

    expect(writes.get(ADMIN_STATE.signup.request)).toMatchObject({
      kind: "error",
      error: { code: "SIGNUP_REQUEST_FAILED", statusToken: null, retryAfterSeconds: null },
    });
  });

  it("verifies the link, loads status and retries through actions with structured outcomes", async () => {
    mocks.verifySignup.mockResolvedValue(VERIFIED);
    mocks.fetchSignupStatus.mockResolvedValue(STATUS);
    mocks.retrySignup.mockResolvedValue({ ...VERIFIED, status: "ready" });
    const { writes, setState } = harness();

    await signupActions.verifySignup({ token: "token-123" }, setState);
    await signupActions.loadSignupStatus({ statusToken: "status-token" }, setState);
    await signupActions.retrySignup({ statusToken: "status-token" }, setState);

    expect(mocks.verifySignup).toHaveBeenCalledWith("token-123");
    expect(mocks.fetchSignupStatus).toHaveBeenCalledWith("status-token");
    expect(mocks.retrySignup).toHaveBeenCalledWith("status-token");
    expect(writes.get(ADMIN_STATE.signup.verify)).toMatchObject({ kind: "ok", value: VERIFIED });
    expect(writes.get(ADMIN_STATE.signup.status)).toMatchObject({ kind: "ok", value: STATUS });
    expect(writes.get(ADMIN_STATE.signup.retry)).toMatchObject({
      kind: "ok",
      value: { status: "ready" },
    });
  });

  it("carries a resumable status token from a verify refusal into the outcome", async () => {
    mocks.verifySignup.mockRejectedValue(
      new SignupApiError("SIGNUP_PROVISIONING_UNAVAILABLE", "unavailable", {
        statusToken: "resume-token",
      }),
    );
    const { writes, setState } = harness();

    await signupActions.verifySignup({ token: "resumable-token-456" }, setState);

    expect(writes.get(ADMIN_STATE.signup.verify)).toMatchObject({
      kind: "error",
      error: { code: "SIGNUP_PROVISIONING_UNAVAILABLE", statusToken: "resume-token" },
    });
  });

  it("replays a settled verify outcome for the same token without spending it twice", async () => {
    mocks.verifySignup.mockResolvedValue({ ...VERIFIED, statusToken: "dedupe-status" });
    const first = harness();
    const second = harness();

    await signupActions.verifySignup({ token: "dedupe-token-1" }, first.setState);
    await signupActions.verifySignup({ token: "dedupe-token-1" }, second.setState);

    expect(mocks.verifySignup).toHaveBeenCalledTimes(1);
    expect(second.writes.get(ADMIN_STATE.signup.verify)).toMatchObject({
      kind: "ok",
      value: { statusToken: "dedupe-status" },
    });
  });

  it("shares one in-flight verify between concurrent callers (StrictMode/remount)", async () => {
    let resolveVerify: (value: typeof VERIFIED) => void = () => undefined;
    mocks.verifySignup.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveVerify = resolve;
        }),
    );
    const first = harness();
    const second = harness();

    const a = signupActions.verifySignup({ token: "inflight-token-2" }, first.setState);
    const b = signupActions.verifySignup({ token: "inflight-token-2" }, second.setState);
    resolveVerify({ ...VERIFIED, statusToken: "inflight-status" });
    await Promise.all([a, b]);

    expect(mocks.verifySignup).toHaveBeenCalledTimes(1);
    expect(first.writes.get(ADMIN_STATE.signup.verify)).toMatchObject({
      kind: "ok",
      value: { statusToken: "inflight-status" },
    });
    expect(second.writes.get(ADMIN_STATE.signup.verify)).toMatchObject({
      kind: "ok",
      value: { statusToken: "inflight-status" },
    });
  });

  it("writes slug availability with the slug it answered and ignores a superseded probe", async () => {
    let resolveFirst:
      | ((value: {
          slug: string;
          available: boolean;
          reason: "taken" | "reserved" | "invalid" | null;
        }) => void)
      | undefined;
    mocks.fetchSlugAvailability
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({ slug: "abc", available: false, reason: "taken" });
    const { writes, setState } = harness();

    const first = signupActions.checkSignupSlug({ slug: "ab" }, setState);
    await signupActions.checkSignupSlug({ slug: "abc" }, setState);
    resolveFirst?.({ slug: "ab", available: true, reason: null });
    await first;

    expect(writes.get(ADMIN_STATE.signup.slug)).toMatchObject({
      slug: "abc",
      kind: "ok",
      value: { available: false, reason: "taken" },
    });
  });

  it("leaves slug status quiet when availability cannot be checked", async () => {
    mocks.fetchSlugAvailability.mockRejectedValue(new Error("offline"));
    const { writes, setState } = harness();

    await signupActions.checkSignupSlug({ slug: "acme" }, setState);

    expect(writes.get(ADMIN_STATE.signup.slug)).toMatchObject({ slug: "acme", kind: "error" });
  });

  it("is declared in the catalog action vocabulary and wired into the core handler map", async () => {
    const { coreActionHandlers } = await import("./index");
    for (const name of Object.keys(signupActions)) {
      expect(coreActionSchemas, name).toHaveProperty(name);
      expect(coreActionHandlers, name).toHaveProperty(name);
    }
  });

  it("keeps the signup form off the wire layer: no signup-api import, no fetch", () => {
    const source = readFileSync("packages/client/src/signup/SignupForm.tsx", "utf8");
    // The component talks to the catalog actions only. Its only signup imports are the shared error type and
    // the local session-memory helpers; the HTTP functions live behind `core/actions/signup.ts`.
    expect(source).not.toMatch(/signup-api/);
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toMatch(/fetchWithTimeout/);
  });
});
