import { ServiceUnavailableError } from "../../../../kernel/errors/domain-error";
import { createAdapterRegistry } from "../provider-registry";
import { createApnsPushSender } from "./apns";
import { createFcmPushSender } from "./fcm";
import type { PushPlatformName, PushSenderPort } from "./ports";

/**
 * One transport per platform (RFC-COMMS-002 §7): APNs for iOS, FCM for Android and web. A platform with no
 * transport is rejected here so `notify()` can skip the device with a recorded reason instead of writing a
 * delivery that can only fail.
 */
export function supportsPushPlatform(platform: string): platform is PushPlatformName {
  return platform === "ios" || platform === "android" || platform === "web";
}

const pushFactories: Readonly<Partial<Record<PushPlatformName, () => PushSenderPort>>> = {
  ios: createApnsPushSender,
  android: createFcmPushSender,
  web: createFcmPushSender,
};

const resolvePushSender = createAdapterRegistry("push", pushFactories);

export function getPushSender(platform: string): PushSenderPort {
  if (!supportsPushPlatform(platform)) {
    throw new ServiceUnavailableError(`No push sender for platform: ${platform}`);
  }
  return resolvePushSender(platform);
}
