// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deploymentReplayChoice,
  deploymentReplayOptions,
  getDeploymentReplayPolicy,
} from "./browser-replay-policy";

/**
 * F8 is the deployment's current fact, not a bug this card fixes: replay samples all eligible
 * sessions on a local dev host and none on a real host. The admin read must return exactly the
 * values init uses, with the SDK's masking defaults resolved from the same source.
 */
describe("deployment replay privacy policy (F8)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function host(hostname: string) {
    vi.stubGlobal("window", { location: { hostname } });
  }

  it("samples every eligible session on a local dev host", () => {
    host("localhost");

    expect(deploymentReplayOptions()).toEqual({ sampleRate: 1 });
    expect(deploymentReplayChoice()).toEqual({ sampleRate: 1 });
    expect(getDeploymentReplayPolicy()).toMatchObject({
      enabled: true,
      sampleRate: 1,
      zeroSamplingReason: null,
      maskAllInputs: true,
      alwaysMaskedInputTypes: ["password"],
      maxDurationMs: 600_000,
      maskTextClass: "noname-mask",
      blockClass: "noname-block",
      ignoreClass: "noname-ignore",
      privacy: {
        respectDoNotTrack: true,
        respectGlobalPrivacyControl: true,
        excludeBots: true,
      },
    });
    expect(getDeploymentReplayPolicy().maskedInputTypes).toEqual(
      expect.arrayContaining(["text", "password", "hidden", "file"]),
    );
  });

  it("samples zero sessions on a non-local host so the card cannot claim recording", () => {
    host("shop.example.com");

    expect(deploymentReplayOptions()).toEqual({ sampleRate: 0 });
    expect(deploymentReplayChoice()).toEqual({
      sampleRate: 0,
      zeroSamplingReason: "local-dev-host-only",
    });
    expect(getDeploymentReplayPolicy()).toMatchObject({
      enabled: true,
      sampleRate: 0,
      zeroSamplingReason: "local-dev-host-only",
    });
  });

  it("treats 127.0.0.1 and nested localhost names as local", () => {
    host("127.0.0.1");
    expect(deploymentReplayOptions().sampleRate).toBe(1);
    host("yoga.localhost");
    expect(deploymentReplayOptions().sampleRate).toBe(1);
  });
});
