import { noteSwallowed } from "../../platform/swallowed";
/**
 * Quiet hours (RFC-COMMS-003 §6).
 *
 * A message that would arrive at 03:00 is a message that gets reported as spam. Non-transactional
 * sends are deferred to the next send window in the recipient's own timezone; transactional mail
 * ignores the window, because a receipt at midnight is expected and a receipt at 08:00 is late.
 */

export interface SendWindow {
  /** Inclusive local hour, 0–23. */
  startHour: number;
  /** Exclusive local hour, 1–24. */
  endHour: number;
}

export const DEFAULT_SEND_WINDOW: SendWindow = { startHour: 8, endHour: 20 };

/** The hour (0–23) at `date` in `timeZone`, or null when the zone is not a valid IANA name. */
export function localHourIn(timeZone: string, date: Date): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      hour12: false,
    }).formatToParts(date);
    const hour = parts.find((part) => part.type === "hour")?.value;
    if (!hour) return null;
    return Number(hour) % 24;
  } catch (cause) {
    noteSwallowed("notifications.quiet-hours", cause);
    return null;
  }
}

function inWindow(hour: number, window: SendWindow): boolean {
  return hour >= window.startHour && hour < window.endHour;
}

/**
 * The instant the message should actually be sent.
 *
 * Hour-by-hour advance rather than date arithmetic: it stays correct across a DST transition, at the
 * cost of at most 23 comparisons. The minute is zeroed, so a deferred send lands at :00 — the
 * scanner runs once a minute anyway.
 */
export function applyQuietHours(input: {
  requestedAt: Date;
  timezone: string | null;
  transactional: boolean;
  window?: SendWindow;
}): Date {
  const window = input.window ?? DEFAULT_SEND_WINDOW;
  if (input.transactional || !input.timezone) return input.requestedAt;

  const hour = localHourIn(input.timezone, input.requestedAt);
  if (hour === null) return input.requestedAt;
  if (inWindow(hour, window)) return input.requestedAt;

  const candidate = new Date(input.requestedAt);
  for (let step = 0; step < 24; step += 1) {
    candidate.setUTCHours(candidate.getUTCHours() + 1, 0, 0, 0);
    const nextHour = localHourIn(input.timezone, candidate);
    if (nextHour !== null && inWindow(nextHour, window)) return candidate;
  }
  // A window that contains no hour (e.g. start === end) cannot be satisfied; send as requested
  // rather than silently dropping the message.
  return input.requestedAt;
}
