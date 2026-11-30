/**
 * Privacy signals, one per mechanism.
 *
 * They were one function (`navigator.doNotTrack === "1" || globalPrivacyControl`), so `privacy.respectGPC` had no effect
 * in either direction and a caller could not honour one signal without the other (BSDK-02). A legal signal is a separate
 * input, so it gets a separate reader.
 */
export function isBot(): boolean {
  if (typeof navigator === "undefined") return true;

  if (navigator.webdriver && !(window as any).Cypress && !(window as any).playwright) {
    return true;
  }

  const ua = navigator.userAgent;
  return /Googlebot|AdsBot|bingbot|Baiduspider|YandexBot|HeadlessChrome/i.test(ua);
}

/** `DNT: 1` — the legacy header value, surfaced as a navigator property. */
export function dntRequested(): boolean {
  if (typeof navigator === "undefined") return false;
  return navigator.doNotTrack === "1" || (navigator as any).doNotTrack === "1";
}

/** Global Privacy Control — a legally binding opt-out in several jurisdictions. */
export function gpcRequested(): boolean {
  if (typeof navigator === "undefined") return false;
  return (navigator as any).globalPrivacyControl === true;
}

/** Whether the caller's privacy configuration forbids tracking for this visitor. */
export function trackingForbidden(privacy?: {
  respectDNT?: boolean;
  respectGPC?: boolean;
}): boolean {
  // Both default to *respecting* the signal: an opt-out is the safe default for telemetry.
  if (privacy?.respectDNT !== false && dntRequested()) return true;
  if (privacy?.respectGPC !== false && gpcRequested()) return true;
  return false;
}
