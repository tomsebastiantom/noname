import { type ReplayPrivacyPolicy, resolveReplayPrivacyPolicy } from "@noname/browser-sdk";
import { isLocalDevHost } from "../lib/dev-host";

/**
 * The deployment's replay sampling choice (F8): the client currently records all sampled
 * sessions on local dev hosts and none elsewhere. One function feeds both the SDK init and the
 * admin's read-only policy card so the two cannot drift.
 */
export function deploymentReplayOptions(): { sampleRate: number } {
  return { sampleRate: isLocalDevHost() ? 1 : 0 };
}

/**
 * The effective replay privacy policy for this deployment: the sample rate above resolved
 * through the SDK's own defaults (masking classes/inputs). This is a host read, never a fetch.
 */
export function getDeploymentReplayPolicy(): ReplayPrivacyPolicy {
  return resolveReplayPrivacyPolicy(deploymentReplayOptions());
}
