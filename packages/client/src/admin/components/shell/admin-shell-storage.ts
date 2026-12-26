const SIDEBAR_COLLAPSED_KEY = "noname:admin-shell:sidebar-collapsed";
const SIDEBAR_CLOSED_SECTIONS_KEY = "noname:admin-shell:closed-sections";

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The desktop rail preference; a dump of localStorage must fall back to expanded, never throw. */
export function readSidebarCollapsed(): boolean {
  try {
    return storage()?.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
  } catch {
    return false;
  }
}

export function writeSidebarCollapsed(collapsed: boolean): void {
  try {
    storage()?.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? "true" : "false");
  } catch {
    // Storage is a preference cache; a quota/denied error must not break navigation.
  }
}

/** Section keys whose items are collapsed in the expanded sidebar. The first section is unlabeled. */
export function readClosedSections(): Set<string> {
  let raw: string | null = null;
  try {
    raw = storage()?.getItem(SIDEBAR_CLOSED_SECTIONS_KEY) ?? null;
  } catch {
    return new Set();
  }
  if (!raw) return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((value): value is string => typeof value === "string"));
  } catch {
    return new Set();
  }
}

export function writeClosedSections(keys: ReadonlySet<string>): void {
  try {
    storage()?.setItem(SIDEBAR_CLOSED_SECTIONS_KEY, JSON.stringify([...keys].sort()));
  } catch {
    // Preference cache only; navigation still works without persistence.
  }
}
