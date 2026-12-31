import {
  type CommsInboxItem,
  loadCommsInbox,
  loadNotificationPreferences,
  markCommsInboxRead,
  type NotificationPreferences,
  saveNotificationPreferences,
} from "../../auth/notifications-settings";
import { hasSessionHint } from "../../auth/session";
import {
  ACCOUNT_INBOX_STATE,
  ACCOUNT_NOTIFICATION_PREFS_STATE,
  type AccountNotificationPrefsState,
} from "../login-state";
import {
  ActionPager,
  applyPagerQuery,
  nextPagerPage,
  pageCursors,
  pageState,
  previousPagerPage,
  reloadOrFirst,
} from "./action-pager";
import type { CatalogActionHandler } from "./types";

type AccountInboxQuery = { unreadOnly?: boolean; limit?: number };

function inboxQuery(params: unknown): AccountInboxQuery {
  const { unreadOnly, limit } = (params ?? {}) as { unreadOnly?: unknown; limit?: unknown };
  return {
    ...(unreadOnly === true ? { unreadOnly: true } : {}),
    ...(typeof limit === "number" ? { limit } : {}),
  };
}

/** The signed-in account inbox pager; the admin inbox has its own in `integrations.ts`. */
const accountInboxPager = new ActionPager<CommsInboxItem, AccountInboxQuery>(
  async ({ query, cursor, limit, signal }) => {
    const page = await loadCommsInbox({
      ...query,
      ...(limit !== undefined ? { limit } : {}),
      ...(cursor !== null ? { cursor } : {}),
      ...(signal ? { signal } : {}),
    });
    return { items: page.items, nextCursor: page.nextCursor };
  },
  (state, setState) => {
    setState(ACCOUNT_INBOX_STATE.loaded, pageState(state));
    setState(ACCOUNT_INBOX_STATE.cursors, pageCursors(state));
    setState(ACCOUNT_INBOX_STATE.loading, state.loading);
    setState(
      ACCOUNT_INBOX_STATE.error,
      state.error
        ? state.error instanceof Error
          ? state.error.message
          : String(state.error)
        : null,
    );
  },
);

/** Test-only reset of the module-scoped pager between action tests. */
export function resetAccountInboxPagerForTests(): void {
  accountInboxPager.reset();
}

export const notificationActions = {
  loadNotificationPreferences: (async (_params, setState) => {
    setState(ACCOUNT_NOTIFICATION_PREFS_STATE.loading, true);
    setState(ACCOUNT_NOTIFICATION_PREFS_STATE.error, null);
    if (!hasSessionHint()) {
      setState(ACCOUNT_NOTIFICATION_PREFS_STATE.loaded, null);
      setState(ACCOUNT_NOTIFICATION_PREFS_STATE.loading, false);
      return;
    }
    try {
      const prefs = await loadNotificationPreferences();
      const loaded: AccountNotificationPrefsState = { ...prefs, loadedAt: Date.now() };
      setState(ACCOUNT_NOTIFICATION_PREFS_STATE.loaded, loaded);
    } catch (err) {
      setState(
        ACCOUNT_NOTIFICATION_PREFS_STATE.error,
        err instanceof Error ? err.message : String(err),
      );
      setState(ACCOUNT_NOTIFICATION_PREFS_STATE.loaded, null);
    } finally {
      setState(ACCOUNT_NOTIFICATION_PREFS_STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,

  loadAccountInbox: (async (params, setState) => {
    if (!hasSessionHint()) {
      accountInboxPager.reset();
      setState(ACCOUNT_INBOX_STATE.loaded, null);
      setState(ACCOUNT_INBOX_STATE.cursors, [null]);
      setState(ACCOUNT_INBOX_STATE.loading, false);
      setState(ACCOUNT_INBOX_STATE.error, null);
      return;
    }
    const query = inboxQuery(params);
    const pager = accountInboxPager.attach(setState, query);
    await applyPagerQuery(pager, query);
  }) satisfies CatalogActionHandler,

  nextAccountInboxPage: (async (_params, setState) => {
    await nextPagerPage(accountInboxPager, setState);
  }) satisfies CatalogActionHandler,

  previousAccountInboxPage: (async (_params, setState) => {
    await previousPagerPage(accountInboxPager, setState);
  }) satisfies CatalogActionHandler,

  reloadAccountInbox: (async (params, setState) => {
    if (!hasSessionHint()) return;
    await reloadOrFirst(accountInboxPager, setState, inboxQuery(params));
  }) satisfies CatalogActionHandler,

  markAccountInboxRead: (async (params, setState) => {
    const input = (params ?? {}) as {
      itemId?: unknown;
      unreadOnly?: boolean;
      limit?: number;
    };
    const itemId = typeof input.itemId === "string" ? input.itemId : "";
    if (!itemId || !hasSessionHint()) return;
    await markCommsInboxRead(itemId);
    await reloadOrFirst(accountInboxPager, setState, inboxQuery(input));
  }) satisfies CatalogActionHandler,

  saveNotificationPreferences: (async (params, setState) => {
    setState(ACCOUNT_NOTIFICATION_PREFS_STATE.saving, true);
    setState(ACCOUNT_NOTIFICATION_PREFS_STATE.error, null);
    try {
      const { channels, categories, triggers, timezone } = params as {
        channels: NotificationPreferences["channels"];
        categories: NotificationPreferences["categories"];
        triggers?: NotificationPreferences["triggers"];
        timezone?: string | null;
      };
      // Forward the whole preference payload; dropping `triggers` or `timezone` here silently
      // discarded what the form collected (the trigger gate and quiet-hours zone).
      const prefs = await saveNotificationPreferences({
        channels,
        categories,
        ...(triggers ? { triggers } : {}),
        ...(timezone !== undefined ? { timezone } : {}),
      });
      setState(ACCOUNT_NOTIFICATION_PREFS_STATE.loaded, { ...prefs, loadedAt: Date.now() });
    } catch (err) {
      setState(
        ACCOUNT_NOTIFICATION_PREFS_STATE.error,
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    } finally {
      setState(ACCOUNT_NOTIFICATION_PREFS_STATE.saving, false);
    }
  }) satisfies CatalogActionHandler,
};
