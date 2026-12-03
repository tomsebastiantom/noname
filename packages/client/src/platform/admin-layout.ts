import type { Spec } from "@json-render/core";
import { hasChrome, isTransparent } from "@noname/catalog/capabilities";

type ShellProps = Record<string, unknown>;

/** Read AdminShell props from a shell layout spec. */
export function adminShellPropsFromSpec(spec: Spec): ShellProps | null {
  const rootEl = spec.elements[spec.root];
  if (!rootEl) return null;
  // The shell declares itself chrome (CAT-07); the name is not the contract.
  if (!hasChrome(typeof rootEl.type === "string" ? rootEl.type : null)) return null;
  return rootEl.props as ShellProps;
}

/** Panel layouts must not include AdminShell — chrome lives in the shell layout. */
/**
 * Validate that a wire payload is a json-render spec before anyone treats it as one.
 *
 * The contract types `layout` as an untyped record (its shape belongs to json-render), so this is the
 * boundary where it becomes a `Spec` — or is rejected.
 */
export function assertAdminPanelSpec(spec: unknown): Spec {
  if (!spec || typeof spec !== "object") {
    throw new Error("Admin panel layout is not an object");
  }
  const candidate = spec as Partial<Spec>;
  if (
    typeof candidate.root !== "string" ||
    !candidate.elements ||
    typeof candidate.elements !== "object"
  ) {
    throw new Error("Admin panel layout is not a spec (missing root or elements)");
  }
  const rootEl = candidate.elements[candidate.root];
  if (hasChrome(typeof rootEl?.type === "string" ? rootEl.type : null)) {
    throw new Error(
      "Admin panel layout must be panel-only (no AdminShell). Publish chrome in a shell layout.",
    );
  }
  return candidate as Spec;
}

/**
 * Panel page copy: **the panel's layout document owns it, the shell renders it** (CLI-10, decided 2026-12-02).
 *
 * The alternative — each panel rendering its own header — was rejected on live evidence: the admin shows exactly one page heading today
 * (`/admin/settings/users` → "Team members"), the panel components do not carry a header of their own, and moving it into every panel would mean editing every admin
 * layout document to keep the screens looking the same. So the spec keeps ownership and the shell keeps the single renderer; what this row removes is the *implicitness*:
 * the contract is now tested (`admin-layout.test.ts`) instead of being a behaviour nobody had written down.
 *
 * First titled, non-transparent element in document order wins. Transparent wrappers (Stack, panel blocks) are skipped because they wrap content without owning copy.
 */
export function panelChromeFromSpec(
  spec: Spec,
): { title: string; description?: string | null } | null {
  function visit(key: string): { title: string; description?: string | null } | null {
    const el = spec.elements[key];
    if (!el) return null;
    if (isTransparent(typeof el.type === "string" ? el.type : null)) {
      for (const child of el.children ?? []) {
        const found = visit(child);
        if (found) return found;
      }
      return null;
    }
    const props = (el.props ?? {}) as { title?: string; description?: string | null };
    if (props.title) {
      return { title: props.title, description: props.description ?? null };
    }
    return null;
  }
  return visit(spec.root);
}

/** Shell nav from shell layout; main header copy from the active panel spec. */
export function mergeAdminShellWithPanelChrome(
  shellProps: ShellProps,
  panelSpec: Spec | null,
): ShellProps {
  if (!panelSpec) return shellProps;
  const chrome = panelChromeFromSpec(panelSpec);
  if (!chrome) return shellProps;
  return {
    ...shellProps,
    title: chrome.title,
    ...(chrome.description === undefined ? {} : { description: chrome.description }),
  };
}
