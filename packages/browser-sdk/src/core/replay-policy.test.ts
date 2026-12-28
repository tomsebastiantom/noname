import { describe, expect, it } from "vitest";
import {
  REPLAY_ALWAYS_MASKED_INPUTS,
  REPLAY_BLOCK_CLASS,
  REPLAY_DEFAULTS,
  REPLAY_IGNORE_CLASS,
  REPLAY_MASK_INPUT_OPTIONS,
  REPLAY_MASK_TEXT_CLASS,
  resolveReplayMaskInputOptions,
  resolveReplayPrivacyPolicy,
} from "./replay-policy";

/**
 * Source-pinning for the replay privacy defaults the admin reports. The card must describe the
 * SDK that actually runs, so `init()` and the recorder read these values instead of carrying
 * their own literals; the assertions below fail if a copy is reintroduced.
 */
describe("replay privacy policy source of truth", () => {
  it("resolves the SDK defaults when the host passes no replay options", () => {
    const policy = resolveReplayPrivacyPolicy();

    expect(policy).toMatchObject({
      enabled: true,
      sampleRate: 0.05,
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
    expect(policy.maskedInputTypes).toEqual(Object.keys(REPLAY_MASK_INPUT_OPTIONS));
    expect(REPLAY_DEFAULTS).toEqual({
      enabled: true,
      sampleRate: 0.05,
      maskAllInputs: true,
      maxDurationMs: 600_000,
    });
  });

  it("keeps the deployment overrides while input masking defaults to on", () => {
    const policy = resolveReplayPrivacyPolicy({ sampleRate: 1 });

    expect(policy.sampleRate).toBe(1);
    expect(policy.maskAllInputs).toBe(true);
    expect(policy.alwaysMaskedInputTypes).toEqual(Object.keys(REPLAY_ALWAYS_MASKED_INPUTS));
    expect(policy.zeroSamplingReason).toBeNull();
    expect(policy.maskInputOptions).toEqual(REPLAY_MASK_INPUT_OPTIONS);
    expect(policy.maskedInputTypes).toEqual(
      expect.arrayContaining(["text", "password", "hidden", "file"]),
    );
    expect(policy.maskedInputTypes).not.toContain("checkbox");
    expect(policy.maskedInputTypes).not.toContain("radio");
    expect(policy.privacy).toEqual({
      respectDoNotTrack: true,
      respectGlobalPrivacyControl: true,
      excludeBots: true,
    });
  });

  it("allows maskAllInputs to be disabled without removing password masking", () => {
    const policy = resolveReplayPrivacyPolicy({ maskAllInputs: false });

    expect(policy.maskAllInputs).toBe(false);
    expect(policy.alwaysMaskedInputTypes).toEqual(["password"]);
    expect(policy.maskInputOptions).toEqual({ password: true });
    expect(policy.maskedInputTypes).toEqual(["password"]);
    expect(resolveReplayMaskInputOptions(false)).toEqual({ password: true });
  });

  it("resolves enabled, privacy signals and the zero-sampling reason from the same inputs as init", () => {
    const disabled = resolveReplayPrivacyPolicy({ enabled: false, sampleRate: 0 });
    expect(disabled.enabled).toBe(false);
    expect(disabled.zeroSamplingReason).toBe("replay-disabled");

    const disabledHighRate = resolveReplayPrivacyPolicy({ enabled: false, sampleRate: 1 });
    expect(disabledHighRate.enabled).toBe(false);
    expect(disabledHighRate.zeroSamplingReason).toBeNull();

    const localZero = resolveReplayPrivacyPolicy(
      { sampleRate: 0 },
      undefined,
      "local-dev-host-only",
    );
    expect(localZero.zeroSamplingReason).toBe("local-dev-host-only");

    const configuredZero = resolveReplayPrivacyPolicy({ sampleRate: 0 });
    expect(configuredZero.zeroSamplingReason).toBe("deployment-zero-sample-rate");

    const sampled = resolveReplayPrivacyPolicy({ sampleRate: 0.25 });
    expect(sampled.zeroSamplingReason).toBeNull();

    const privacyOff = resolveReplayPrivacyPolicy(
      { sampleRate: 1 },
      { respectDNT: false, respectGPC: false },
    );
    expect(privacyOff.privacy).toEqual({
      respectDoNotTrack: false,
      respectGlobalPrivacyControl: false,
      excludeBots: true,
    });
  });

  it("names the masking hooks the recorder and the admin both report", () => {
    expect(REPLAY_MASK_TEXT_CLASS).toBe("noname-mask");
    expect(REPLAY_BLOCK_CLASS).toBe("noname-block");
    expect(REPLAY_IGNORE_CLASS).toBe("noname-ignore");
  });
});
