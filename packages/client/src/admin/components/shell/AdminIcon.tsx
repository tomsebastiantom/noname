import type { ReactNode } from "react";

/**
 * The admin shell's one inline icon set.
 *
 * Route icons are data: the seeded admin route carries a lowercase icon name and the manifest
 * projection passes it into the sidebar. Unknown names (older seeds, extension routes) fall back to
 * the neutral panel glyph so every nav item remains visible in the collapsed rail.
 */
const ICON_GLYPHS: Readonly<Record<string, ReactNode>> = {
  home: (
    <>
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V21h14V9.5" />
      <path d="M9 21v-6h6v6" />
    </>
  ),
  route: (
    <>
      <circle cx="6" cy="5" r="2" />
      <circle cx="18" cy="19" r="2" />
      <path d="M8 5h4a3 3 0 0 1 3 3v2H9a3 3 0 0 0-3 3v3h8" />
    </>
  ),
  content: (
    <>
      <path d="M6 3h9l4 4v14H6z" />
      <path d="M15 3v4h4M9 12h7M9 16h7" />
    </>
  ),
  form: (
    <>
      <path d="M5 4h14v17H5z" />
      <path d="M8 8h8M8 12h8M8 16h4" />
    </>
  ),
  workflow: (
    <>
      <rect x="3" y="4" width="7" height="5" rx="1" />
      <rect x="14" y="15" width="7" height="5" rx="1" />
      <path d="M6.5 9v4.5A3.5 3.5 0 0 0 10 17h4" />
    </>
  ),
  layout: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18M9 9v11" />
    </>
  ),
  order: (
    <>
      <path d="M5 8h14l1 13H4z" />
      <path d="M8 8a4 4 0 0 1 8 0" />
    </>
  ),
  auth: (
    <>
      <rect x="5" y="10" width="14" height="11" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" />
    </>
  ),
  domain: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
    </>
  ),
  language: (
    <>
      <path d="M4 5h9M8.5 3v2M6 5c.5 4 2.2 6.5 5 8M11 5c-.5 4-2.2 6.5-5 8" />
      <path d="M14 20l4-10 4 10M15.5 16h5" />
    </>
  ),
  integration: (
    <>
      <path d="M9 4v5H4M15 20v-5h5M4 9h5v5H4zM15 15h5v5h-5z" />
    </>
  ),
  ai: (
    <>
      <path d="m12 3 1.7 4.6L18 9.3l-4.3 1.7L12 15.6l-1.7-4.6L6 9.3l4.3-1.7z" />
      <path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" />
    </>
  ),
  access: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 20a6 6 0 0 1 12 0M17 6v5M14.5 8.5h5" />
    </>
  ),
  agent: (
    <>
      <rect x="5" y="7" width="14" height="12" rx="3" />
      <path d="M12 3v4M9 12h.01M15 12h.01M9 16h6" />
    </>
  ),
  audience: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 19a6 6 0 0 1 12 0M16 7a3 3 0 0 1 0 6M17 14a5 5 0 0 1 4 5" />
    </>
  ),
  analytics: (
    <>
      <path d="M4 20V4M4 20h16" />
      <path d="M8 16v-4M12 16V8M16 16v-7" />
    </>
  ),
  error: (
    <>
      <path d="M12 3 2.5 20h19z" />
      <path d="M12 9v5M12 17h.01" />
    </>
  ),
  flag: (
    <>
      <path d="M5 21V4M5 4h12l-2 4 2 4H5" />
    </>
  ),
  replay: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m10 8 6 4-6 4z" />
    </>
  ),
  trace: (
    <>
      <path d="M3 12h4l2-7 4 14 2-7h6" />
    </>
  ),
  account: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </>
  ),
  platform: (
    <>
      <path d="m12 3 9 5-9 5-9-5z" />
      <path d="m3 12 9 5 9-5M3 16l9 5 9-5" />
    </>
  ),
  panels: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M4 8h4v10H4zM10 8h10" />
    </>
  ),
  menu: <path d="M4 6h16M4 12h16M4 18h16" />,
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m16.5 16.5 4 4" />
    </>
  ),
  bell: (
    <>
      <path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 8H4c0-1 2-2 2-8Z" />
      <path d="M10 21h4" />
    </>
  ),
  "chevron-down": <path d="m6 9 6 6 6-6" />,
  "chevron-right": <path d="m9 6 6 6-6 6" />,
  "chevrons-left": <path d="m13 6-6 6 6 6M19 6l-6 6 6 6" />,
  "chevrons-right": <path d="m11 6 6 6-6 6M5 6l6 6-6 6" />,
  x: <path d="m6 6 12 12M18 6 6 18" />,
  check: <path d="m5 12 4 4 10-9" />,
  logout: (
    <>
      <path d="M10 4H4v16h6M14 8l4 4-4 4M8 12h10" />
    </>
  ),
  external: (
    <>
      <path d="M14 4h6v6M20 4 10 14M12 5H5v14h14v-7" />
    </>
  ),
};

export function AdminIcon({
  name,
  className = "h-4 w-4",
}: Readonly<{ name?: string | null; className?: string }>) {
  const glyph = ICON_GLYPHS[name ?? ""] ?? ICON_GLYPHS.panels;
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {glyph}
    </svg>
  );
}
