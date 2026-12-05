/**
 * Where a rich-text field may open a collaboration room (2026-12-04).
 *
 * Kept in its own module, not in `use-rich-text-collab.ts`: that hook imports yjs, y-websocket, y-indexeddb and the TipTap extensions, so a pure predicate living
 * there dragged the whole collaborative stack into a unit test and made one file change for three unrelated reasons (socket lifecycle, extension config, scope).
 *
 * The rule: **opt-in by the surface.** The visual editor asks for collaboration; an admin form does not.
 */
export function shouldEnableCollab(input: {
  /** The surface opted in. Absent or false means a solo editor: no ticket mint, no socket. */
  collab?: boolean;
  contentDocumentId?: string | null;
  fieldKey?: string;
}): boolean {
  // `trim()` matters: a blank id or field name is not an address, and a truthiness check on the raw strings would open a room for `"  "`.
  return (
    input.collab === true && Boolean(input.contentDocumentId?.trim() && input.fieldKey?.trim())
  );
}

/**
 * Whether a source file *mentions* the opt-in at all, which is what the scope guard checks.
 *
 * Comments are stripped first: prose that explains the rule must not count as a use of it, or the guard would flag its own documentation.
 */
export function mentionsCollabOptIn(source: string): boolean {
  const withoutComments = source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1 ");
  return /\bcollab\b/.test(withoutComments);
}
