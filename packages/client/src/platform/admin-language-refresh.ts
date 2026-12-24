/**
 * In-document refresh signal for admin-UI language changes (M3).
 *
 * The admin shell, manifest and panel specs are cached for the SPA lifetime. Saving a preference or
 * the platform fallback must refresh the caller's labels immediately, so the save action drops the
 * manifest/panel/session caches and emits this event; `use-app-page-loader` drops its shell/content
 * caches and reloads the current page. The page loader is the only owner of the shell cache, so an
 * event (like the existing login event) is the seam rather than reaching into its refs.
 */
export const ADMIN_LANGUAGE_CHANGED_EVENT = "noname:admin-language-changed";

export function notifyAdminLanguageChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(ADMIN_LANGUAGE_CHANGED_EVENT));
}

export function subscribeAdminLanguageChanged(listener: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener(ADMIN_LANGUAGE_CHANGED_EVENT, listener);
  return () => window.removeEventListener(ADMIN_LANGUAGE_CHANGED_EVENT, listener);
}
