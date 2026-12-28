import { describe, expect, it } from "vitest";
import {
  REPLAY_ALWAYS_MASKED_INPUTS,
  REPLAY_BLOCK_CLASS,
  REPLAY_DEFAULTS,
  REPLAY_IGNORE_CLASS,
  REPLAY_MASK_TEXT_CLASS,
  resolveReplayPrivacyPolicy,
} from "./replay-policy";

/**
 * Source-pinning for the replay privacy defaults the admin reports. The card must describe the
 * SDK that actually runs, so `init()` and the recorder read these values instead of carrying
 * their own literals; the assertions below fail if a copy is reintroduced.
 */
describe("replay privacy policy source of truth", () => {
  it("resolves the SDK defaults when the host passes no replay options", () => {
    expect(resolveReplayPrivacyPolicy()).toEqual({
      sampleRate: 0.05,
      maskAllInputs: true,
      alwaysMaskedInputTypes: ["password"],
      maxDurationMs: 600_000,
      maskTextClass: "noname-mask",
      blockClass: "noname-block",
      ignoreClass: "noname-ignore",
    });
    expect(REPLAY_DEFAULTS).toEqual({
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
  });

  it("allows maskAllInputs to be disabled without removing password masking", () => {
    const policy = resolveReplayPrivacyPolicy({ maskAllInputs: false });

    expect(policy.maskAllInputs).toBe(false);
    expect(policy.alwaysMaskedInputTypes).toEqual(["password"]);
  });

  it("names the masking hooks the recorder and the admin both report", () => {
    expect(REPLAY_MASK_TEXT_CLASS).toBe("noname-mask");
    expect(REPLAY_BLOCK_CLASS).toBe("noname-block");
    expect(REPLAY_IGNORE_CLASS).toBe("noname-ignore");
  });
});
