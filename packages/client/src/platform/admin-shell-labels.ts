/**
 * Admin-UI shell label overlay (M3).
 *
 * The server resolves the base shell labels + the effective label pack (user preference → platform
 * fallback → base source) and carries them in `manifest.shell`. The shell layout keeps the dynamic
 * configuration (`navItems`, `nav`, `settings`, `activeNav`, …); only flat label props the base
 * shell already declares as strings are overlaid, so an older server/fixture without `shell` keeps
 * the base labels and a manifest can never introduce an unknown shell prop. `activeNav`/`navigation`
 * are computed from the manifest afterwards and always win.
 */
type ShellProps = Record<string, unknown>;

export function overlayAdminShellLabels(
  baseProps: ShellProps,
  shell: Readonly<Record<string, string>> | undefined | null,
): ShellProps {
  if (!shell) return baseProps;
  let next: ShellProps | null = null;
  for (const [key, value] of Object.entries(shell)) {
    if (typeof baseProps[key] !== "string") continue;
    next ??= { ...baseProps };
    next[key] = value;
  }
  return next ?? baseProps;
}
