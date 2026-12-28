import {
  type ReplayPrivacyPolicy,
  type ReplayZeroSamplingReason,
  resolveReplayPrivacyPolicy,
} from "@noname/browser-sdk";
import { isLocalDevHost } from "../lib/dev-host";

/**
 * The deployment's replay sampling choice (F8): the client currently records all sampled
 * sessions on local dev hosts and none elsewhere. One function feeds both the SDK init and the
 * admin's read-only policy card so the two cannot drift.
 */
export interface DeploymentReplayChoice {
  sampleRate: number;
  zeroSamplingReason?: ReplayZeroSamplingReason;
}

export function deploymentReplayChoice(): DeploymentReplayChoice {
  if (isLocalDevHost()) return { sampleRate: 1 };
  return { sampleRate: 0, zeroSamplingReason: "local-dev-host-only" };
}

export function deploymentReplayOptions(): { sampleRate: number } {
  return { sampleRate: deploymentReplayChoice().sampleRate };
}

/**
 * The effective replay privacy policy for this deployment: the sample rate above resolved
 * through the SDK's own defaults (masking classes/inputs). This is a host read, never a fetch.
 */
export function getDeploymentReplayPolicy(): ReplayPrivacyPolicy {
  const choice = deploymentReplayChoice();
  return resolveReplayPrivacyPolicy(
    { sampleRate: choice.sampleRate },
    undefined,
    choice.zeroSamplingReason,
  );
}
