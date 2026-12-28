import { describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const POLICY = {
  sampleRate: 0,
  maskAllInputs: true,
  alwaysMaskedInputTypes: ["password"],
  maxDurationMs: 600_000,
  maskTextClass: "noname-mask",
  blockClass: "noname-block",
  ignoreClass: "noname-ignore",
};

vi.mock("../../platform/browser-replay-policy", () => ({
  getDeploymentReplayPolicy: () => POLICY,
}));

import { replayActions } from "./replay";

describe("loadReplayPrivacy action (UX-REPLAY-02)", () => {
  it("writes the deployment policy read into replay state", async () => {
    const writes = new Map<string, unknown>();

    await replayActions.loadReplayPrivacy({}, (path, value) => writes.set(path, value));

    expect(writes.get(ADMIN_STATE.replay.privacy)).toEqual(POLICY);
  });
});
