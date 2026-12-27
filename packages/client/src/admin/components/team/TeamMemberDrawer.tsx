import type { AdminComponentProps } from "@noname/catalog";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AdminAccessState } from "../../../auth/admin-access";
import {
  type AuthSessionStatus,
  fetchTeamUserAccess,
  type StaffRole,
  type TeamMemberWriteRefusal,
  type TeamUser,
  type TeamUserAccessEntry,
  teamMemberWriteRefusal,
} from "../../../auth/team-users";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Label } from "../../../components/ui/label";
import { useCursorPager } from "../../../components/use-cursor-pager";
import type { CoreActionName } from "../../../core/actions";
import { unconfirmedReconcileOf } from "../../../core/actions/team";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { initialsFromIdentity, initialsTone } from "../account/initials";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { PagerButtons } from "../shared/PagerButtons";

type UsersAdminProps = AdminComponentProps<"UsersAdminForm">;

export interface TeamMemberDrawerProps extends ComponentCtx<UsersAdminProps> {
  user: TeamUser;
  users: readonly TeamUser[] | null;
  session: AuthSessionStatus | null;
  writeState: AdminAccessState;
  onRetry: () => void;
  onClose: () => void;
  /** A page-level outcome for an action that closes the drawer (remove from store). */
  onActionSuccess?: (message: string) => void;
  roleOptions: readonly StaffRole[];
}

/** ZITADEL state → the words an operator sees, without inventing a second vocabulary. */
export function humanizeUserState(state: string): string {
  return state.replace(/^USER_STATE_/, "").toLowerCase() || "active";
}

/**
 * One person's detail (ADMIN-ACCESS §5.5; L59), opened from a row.
 *
 * Read side: identity, state, MFA, role, and a link to the Content-access data that owns teams/folders. Write side:
 * role, deactivate/reactivate, remove from store, reset MFA, send a password reset, edit the display name. One
 * `AdminWriteScope` wraps the body (one honest notice, one retry), the close control stays outside its fieldset so a
 * failed session read cannot trap the operator in the drawer, and every user-visible sentence comes from props.
 *
 * Lifecycle controls are state-specific: only ACTIVE can be deactivated and only INACTIVE reactivated; an invite that
 * was never accepted, a lockout or a suspension shows its state and no transition (the server refuses those with a
 * typed 409). Server refusals are shown verbatim; the server stays the authority. There is no delete (owner decision
 * 2026-12-08 defers it), and the drawer says so.
 */
export function TeamMemberDrawer({
  props,
  user,
  users,
  session,
  writeState,
  onRetry,
  onClose,
  onActionSuccess,
  roleOptions,
}: TeamMemberDrawerProps) {
  const labels = props;
  const catalog = useCatalogSubmit();
  const { pending, error, success, reset } = catalog;
  const [displayName, setDisplayName] = useState(user.displayName);
  const accessPager = useCursorPager<TeamUserAccessEntry, { userId: string }>({
    query: useMemo(() => ({ userId: user.userId }), [user.userId]),
    fetchPage: async ({ query, cursor, limit, signal }) =>
      fetchTeamUserAccess(query.userId, {
        ...(limit !== undefined ? { limit } : {}),
        cursor,
        signal,
      }),
  });
  const access = accessPager.state;
  const [accessLoadStarted, setAccessLoadStarted] = useState(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeButtonRef.current?.focus();
  }, []);

  useEffect(() => {
    if (access.loading) setAccessLoadStarted(true);
  }, [access.loading]);

  const isSelf = session?.userId === user.userId;
  const canDeactivate = user.state === "USER_STATE_ACTIVE";
  const canReactivate = user.state === "USER_STATE_INACTIVE";
  const canUnlock = user.state === "USER_STATE_LOCKED";
  const roleRefusal = teamMemberWriteRefusal({
    actor: session,
    users,
    target: user,
    action: "change_role",
    // Any role but admin removes the person from the active-admin count; "editor" is the worst case.
    nextRole: "editor",
  });
  const deactivateRefusal = canDeactivate
    ? teamMemberWriteRefusal({
        actor: session,
        users,
        target: user,
        action: "deactivate",
      })
    : null;
  const unlockRefusal = canUnlock
    ? teamMemberWriteRefusal({
        actor: session,
        users,
        target: user,
        action: "unlock",
      })
    : null;
  const removeRefusal = teamMemberWriteRefusal({
    actor: session,
    users,
    target: user,
    action: "remove_role",
  });
  const resetMfaRefusal = teamMemberWriteRefusal({
    actor: session,
    users,
    target: user,
    action: "reset_mfa",
  });
  const passwordResetRefusal = teamMemberWriteRefusal({
    actor: session,
    users,
    target: user,
    action: "password_reset",
  });
  const profileRefusal = teamMemberWriteRefusal({
    actor: session,
    users,
    target: user,
    action: "profile",
  });

  /**
   * Run one drawer action, translating an unknown outcome into the spec's own sentence (BUG-ADMIN-1).
   *
   * A 4xx refusal arrives as an ordinary error and is shown verbatim — that copy is the server's, and translating
   * it would invent a second vocabulary. An `UnconfirmedTeamMutationError` means the roster was re-read but the
   * answer never arrived: the word "confirm" belongs here, not an upstream status, and it must not read as success.
   */
  async function run(
    action: CoreActionName,
    successMessage: string,
    params: Record<string, unknown> = {},
    options: { notifyPage?: boolean } = {},
  ): Promise<void> {
    reset();
    await catalog.run(
      async () => {
        try {
          await catalog.executeAction(action, { userId: user.userId, ...params });
        } catch (err) {
          const reconcile = unconfirmedReconcileOf(err);
          if (reconcile === null) throw err;
          throw new Error(
            reconcile === "refreshed"
              ? labels.actionUnconfirmedRefreshedMessage
              : labels.actionUnconfirmedReloadMessage,
            { cause: err },
          );
        }
      },
      {
        successMessage,
        onSuccess: options.notifyPage ? () => onActionSuccess?.(successMessage) : undefined,
      },
    );
  }

  function refusalNote(refusal: TeamMemberWriteRefusal | null) {
    if (!refusal) return null;
    const text = refusal === "last_admin" ? labels.lastAdminReason : labels.protectedAdminReason;
    return <p className="text-xs text-muted-foreground">{text}</p>;
  }

  const displayError = mergeCatalogError(error, null);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={labels.memberDetailTitle}
        className="h-full w-full max-w-md overflow-y-auto bg-background p-6 shadow-xl"
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          onClose();
        }}
      >
        <div className="flex items-start gap-3">
          <div
            data-initials
            aria-hidden="true"
            className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${initialsTone(user.email)}`}
          >
            {initialsFromIdentity({ displayName: user.displayName, email: user.email })}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="truncate text-lg font-semibold">{user.displayName}</p>
              {isSelf ? <Badge>{labels.youBadgeLabel}</Badge> : null}
            </div>
            <p className="truncate text-sm text-muted-foreground">{user.email}</p>
          </div>
          <Button ref={closeButtonRef} type="button" variant="outline" size="sm" onClick={onClose}>
            {labels.closeLabel}
          </Button>
        </div>

        {/* One write scope for the drawer body: one notice, one retry. The close control above stays usable. */}
        <AdminWriteScope state={writeState} onRetry={onRetry}>
          <section className="mt-6">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              {labels.identitySectionTitle}
            </h3>
            <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="font-medium">{labels.stateLabel}</dt>
                <dd className="text-muted-foreground">{humanizeUserState(user.state)}</dd>
              </div>
              <div>
                <dt className="font-medium">{labels.mfaDetailLabel}</dt>
                <dd>
                  <Badge variant={user.mfaEnrolled === true ? "default" : "outline"}>
                    {user.mfaEnrolled === true
                      ? labels.mfaEnabledLabel
                      : user.mfaEnrolled === false
                        ? labels.mfaOffLabel
                        : labels.mfaUnknownLabel}
                  </Badge>
                </dd>
              </div>
            </dl>
          </section>

          <section className="mt-6">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              {labels.accessSectionTitle}
            </h3>
            <div className="mt-3 flex flex-col gap-1.5">
              <Label htmlFor="team-member-role">{labels.roleLabel}</Label>
              <select
                id="team-member-role"
                className="rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={user.role}
                disabled={roleRefusal !== null || pending}
                onChange={(event) => {
                  void run("updateTeamUserRole", labels.roleUpdatedMessage, {
                    role: event.target.value as StaffRole,
                  });
                }}
              >
                {/* The current role stays visible even when this actor may not hand it out. */}
                {!roleOptions.includes(user.role) ? (
                  <option value={user.role}>{user.role}</option>
                ) : null}
                {roleOptions.map((role) => (
                  <option key={role} value={role}>
                    {role}
                  </option>
                ))}
              </select>
              {refusalNote(roleRefusal)}
            </div>

            <div className="mt-4">
              <p className="text-sm font-medium">{labels.objectAccessLabel}</p>
              <p className="text-sm text-muted-foreground">{labels.objectAccessHint}</p>
              {access.error ? (
                <p className="text-sm text-muted-foreground">{labels.accessUnavailableLabel}</p>
              ) : access.loading || !accessLoadStarted ? (
                <p className="text-sm text-muted-foreground">{labels.accessLoadingLabel}</p>
              ) : access.items.length === 0 ? (
                <p className="text-sm text-muted-foreground">{labels.accessEmptyLabel}</p>
              ) : (
                <div className="mt-1 flex flex-col gap-2 text-sm">
                  {access.items.some((entry) => entry.kind === "team") ? (
                    <div>
                      <p className="font-medium">{labels.accessTeamsLabel}</p>
                      <p className="text-muted-foreground">
                        {access.items
                          .filter((entry) => entry.kind === "team")
                          .map((team) => team.label)
                          .join(", ")}
                      </p>
                    </div>
                  ) : null}
                  {access.items.some((entry) => entry.kind === "collection") ? (
                    <div>
                      <p className="font-medium">{labels.accessCollectionsLabel}</p>
                      <p className="text-muted-foreground">
                        {access.items
                          .filter((entry) => entry.kind === "collection")
                          .map((collection) => collection.label)
                          .join(", ")}
                      </p>
                    </div>
                  ) : null}
                  {access.items.some((entry) => entry.kind === "document") ? (
                    <div>
                      <p className="font-medium">{labels.accessDocumentsLabel}</p>
                      <p className="text-muted-foreground">
                        {access.items
                          .filter((entry) => entry.kind === "document")
                          .map((document) => document.label)
                          .join(", ")}
                      </p>
                    </div>
                  ) : null}
                  {access.nextCursor !== null || access.previousCursors.length > 0 ? (
                    <PagerButtons
                      previousLabel={labels.previousLabel}
                      nextLabel={labels.nextLabel}
                      previousDisabled={access.loading || access.previousCursors.length === 0}
                      nextDisabled={access.loading || access.nextCursor === null}
                      onPrevious={() => void accessPager.pager.previous()}
                      onNext={() => void accessPager.pager.next()}
                    />
                  ) : null}
                </div>
              )}
              <a className="text-sm text-primary hover:underline" href={props.scopeHref}>
                {labels.openContentAccessLabel}
              </a>
            </div>
          </section>

          <section className="mt-6">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              {labels.actionsSectionTitle}
            </h3>
            <div className="mt-3 flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="team-member-display-name">{labels.displayNameLabel}</Label>
                <div className="flex gap-2">
                  <input
                    id="team-member-display-name"
                    className="min-w-0 flex-1 rounded-md border border-input bg-background px-3 py-2 text-sm"
                    value={displayName}
                    disabled={profileRefusal !== null || pending}
                    onChange={(event) => setDisplayName(event.target.value)}
                  />
                  <Button
                    type="button"
                    disabled={
                      profileRefusal !== null ||
                      pending ||
                      displayName.trim().length === 0 ||
                      displayName.trim() === user.displayName
                    }
                    onClick={() =>
                      void run("updateTeamUserProfile", labels.displayNameSavedMessage, {
                        displayName: displayName.trim(),
                      })
                    }
                  >
                    {pending ? labels.savingLabel : labels.saveDisplayNameLabel}
                  </Button>
                </div>
                {refusalNote(profileRefusal)}
              </div>

              <div className="flex flex-col gap-1.5">
                {canDeactivate ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={deactivateRefusal !== null || pending}
                      onClick={() =>
                        void run("deactivateTeamUser", labels.actionDeactivatedMessage)
                      }
                    >
                      {labels.deactivateLabel}
                    </Button>
                    {refusalNote(deactivateRefusal)}
                  </>
                ) : canReactivate ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={pending}
                    onClick={() => void run("reactivateTeamUser", labels.actionReactivatedMessage)}
                  >
                    {labels.reactivateLabel}
                  </Button>
                ) : canUnlock ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={unlockRefusal !== null || pending}
                      onClick={() => void run("unlockTeamUser", labels.actionUnlockedMessage)}
                    >
                      {labels.unlockLabel}
                    </Button>
                    {refusalNote(unlockRefusal)}
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {labels.stateActionUnavailableNotice}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  disabled={removeRefusal !== null || pending}
                  onClick={() =>
                    void run(
                      "removeTeamUserFromStore",
                      labels.actionRemovedMessage,
                      {},
                      {
                        notifyPage: true,
                      },
                    )
                  }
                >
                  {labels.removeFromStoreLabel}
                </Button>
                {refusalNote(removeRefusal)}
              </div>

              <div className="flex flex-col gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  disabled={resetMfaRefusal !== null || pending}
                  onClick={() => void run("resetTeamUserMfa", labels.actionMfaResetMessage)}
                >
                  {labels.resetMfaLabel}
                </Button>
                {refusalNote(resetMfaRefusal)}
              </div>

              <div className="flex flex-col gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  disabled={passwordResetRefusal !== null || pending}
                  onClick={() =>
                    void run("sendTeamUserPasswordReset", labels.actionPasswordResetMessage)
                  }
                >
                  {labels.sendPasswordResetLabel}
                </Button>
                {refusalNote(passwordResetRefusal)}
              </div>
            </div>

            <p className="mt-4 text-sm text-muted-foreground">{labels.deletionDeferredNotice}</p>
          </section>

          {displayError ? (
            <Alert variant="destructive" className="mt-4">
              <AlertDescription>{displayError}</AlertDescription>
            </Alert>
          ) : null}
          {success ? (
            <Alert className="mt-4">
              <AlertDescription>{success}</AlertDescription>
            </Alert>
          ) : null}
        </AdminWriteScope>
      </div>
    </div>
  );
}
