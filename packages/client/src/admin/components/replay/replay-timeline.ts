/** Labels the player needs for its event timeline; kept flat so the spec stays the single copy source. */
export interface ReplayTimelineLabels {
  timelineNavigationLabel: string;
  timelineClickLabel: string;
  timelineInputLabel: string;
  timelineCustomLabel: string;
}

export interface ReplayTimelineMarker {
  id: string;
  offsetMs: number;
  label: string;
}

type TimelineEvent = {
  type?: number;
  timestamp?: number;
  data?: {
    source?: number;
    type?: number;
    href?: string;
    tag?: string;
  };
};

const META_EVENT = 4;
const INCREMENTAL_EVENT = 3;
const CUSTOM_EVENT = 5;
const MOUSE_INTERACTION_SOURCE = 2;
const INPUT_SOURCE = 5;
const CLICK = 2;
const DOUBLE_CLICK = 4;
const MAX_MARKERS = 200;

function safePath(href: string): string {
  try {
    const url = new URL(href, "http://replay.local");
    return url.pathname || "/";
  } catch {
    return href.slice(0, 120);
  }
}

/**
 * Turn the rrweb event list into the small set of moments an operator can actually navigate to: navigations, clicks,
 * inputs and custom markers. High-volume events (mouse moves, mutations, scroll) stay out of the list; the raw count
 * remains diagnostics. Offsets are relative to the first recorded event and are what `rrweb-player.goto` consumes.
 */
export function buildReplayTimeline(
  events: unknown[],
  labels: ReplayTimelineLabels,
): ReplayTimelineMarker[] {
  const typed = events as TimelineEvent[];
  const timestamps = typed
    .map((event) => event.timestamp)
    .filter(
      (timestamp): timestamp is number =>
        typeof timestamp === "number" && Number.isFinite(timestamp),
    );
  if (timestamps.length === 0) {
    return [];
  }
  const startedAt = Math.min(...timestamps);
  const markers: ReplayTimelineMarker[] = [];
  let lastNavigationPath: string | null = null;

  for (let index = 0; index < typed.length && markers.length < MAX_MARKERS; index += 1) {
    const event = typed[index];
    if (!event || typeof event.timestamp !== "number" || !Number.isFinite(event.timestamp))
      continue;
    let label: string | null = null;
    if (event.type === META_EVENT) {
      const path =
        typeof event.data?.href === "string" && event.data.href ? safePath(event.data.href) : null;
      // The recorder writes a Meta+FullSnapshot pair at every chunk checkout; a repeated pathname is the same page,
      // not a navigation, so it must not fill the timeline with duplicate "Navigation" markers.
      if (path === null) {
        if (lastNavigationPath !== null) continue;
        label = labels.timelineNavigationLabel;
      } else {
        if (path === lastNavigationPath) continue;
        lastNavigationPath = path;
        label = `${labels.timelineNavigationLabel} · ${path}`;
      }
    } else if (
      event.type === INCREMENTAL_EVENT &&
      event.data?.source === MOUSE_INTERACTION_SOURCE &&
      (event.data.type === CLICK || event.data.type === DOUBLE_CLICK)
    ) {
      label = labels.timelineClickLabel;
    } else if (event.type === INCREMENTAL_EVENT && event.data?.source === INPUT_SOURCE) {
      label = labels.timelineInputLabel;
    } else if (event.type === CUSTOM_EVENT) {
      const tag =
        typeof event.data?.tag === "string" && event.data.tag ? ` · ${event.data.tag}` : "";
      label = `${labels.timelineCustomLabel}${tag}`;
    }
    if (!label) continue;
    markers.push({
      id: `timeline-${index}`,
      offsetMs: Math.max(0, event.timestamp - startedAt),
      label,
    });
  }

  return markers;
}
