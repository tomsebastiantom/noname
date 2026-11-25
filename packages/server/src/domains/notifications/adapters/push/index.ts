import { ServiceUnavailableError } from "../../../../shared/domain-error";
import { createFcmPushSender } from "./fcm";
import type { PushPlatformName, PushSenderPort } from "./ports";

/**
 * One transport per platform (RFC-COMMS-002 §7). iOS is not implemented yet, and saying so here is
 * better than a generic failure at send time: `supportsPushPlatform` lets `notify()` skip the device
 * with a recorded reason instead of writing a delivery row that can only fail.
 */
export function supportsPushPlatform(platform: string): platform is PushPlatformName {
  return platform === "android" || platform === "web";
}

const senders: Partial<Record<PushPlatformName, PushSenderPort>> = {};

export function getPushSender(platform: string): PushSenderPort {
  if (!supportsPushPlatform(platform)) {
    throw new ServiceUnavailableError(`No push sender for platform: ${platform}`);
  }
  const cached = senders[platform];
  if (cached) return cached;
  const sender = createFcmPushSender();
  senders[platform] = sender;
  return sender;
}
