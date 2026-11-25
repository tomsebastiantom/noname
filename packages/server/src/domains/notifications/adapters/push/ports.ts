/** Push transport port (RFC-COMMS-002 §7). One implementation per platform. */

export type PushPlatformName = "ios" | "android" | "web";

export interface PushMessage {
  token: string;
  title: string;
  body: string;
  /** Deep link path, validated to start with "/" before it reaches here. */
  deepLink?: string;
  data?: Record<string, string>;
}

export interface PushSendResult {
  provider: string;
  messageId: string;
  /** The device is gone: prune the token and suppress it instead of retrying. */
  unregistered: boolean;
}

export interface PushSenderPort {
  send(message: PushMessage): Promise<PushSendResult>;
}

export const PUSH_MAX_BODY_CHARS = 240;
export const PUSH_MAX_TITLE_CHARS = 120;

/** Push payloads are small; a long email body must not become a truncated, unreadable notification. */
export function truncatePushText(value: string, max: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

/** Deep links are paths the app resolves against its own base; never absolute URLs. */
export function isSafeDeepLink(deepLink: string): boolean {
  return deepLink.startsWith("/") && !deepLink.startsWith("//");
}
