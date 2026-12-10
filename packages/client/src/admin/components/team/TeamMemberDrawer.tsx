import type { AdminComponentProps } from "@noname/catalog";
import { useState } from "react";
import type { AdminAccessState } from "../../../auth/admin-access";
import {
  type AuthSessionStatus,
  type StaffRole,
  type TeamUser,
  teamMemberWriteRefusal,
} from "../../../auth/team-users";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Label } from "../../../components/ui/label";
import type { CoreActionName } from "../../../core/actions";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { initialsFromIdentity, initialsTone } from "../account/initials";
import { AdminWriteScope } from "../shared/AdminWriteScope";

type UsersAdminProps = AdminComponentProps<"UsersAdminForm">;

export interface TeamMemberDrawerProps extends ComponentCtx<UsersAdminProps> {
  user: TeamUser;
  users: readonly TeamUser[];
  session: AuthSessionStatus | null;
  writeState: AdminAccessState;
  onRetry: () => void;
  onClose: () => void;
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
 * role, deactivate/reactivate, remove from store, reset MFA, send a password reset, edit the display name — each
 * inside `AdminWriteScope`, each disabling with the server's reason when the server would refuse (last active admin,
 * access manager targeting an admin). There is no delete: owner decision 2026-12-08 defers it, and the drawer says so.
 * Server refusals are shown verbatim (409 already deactivated, 400 cap/last-admin); the server stays the authority.
 */
export function TeamMemberDrawer({
  props,
  user,
  users,
  session,
  writeState,
  onRetry,
  onClose,
  roleOptions,
}: TeamMemberDrawerProps) {
  const labels = props;
  const { submit, pending, error, success, reset } = useCatalogSubmit();
  const [displayName, setDisplayName] = useState(user.displayName);

  const isSelf = session?.userId === user.userId;
  const roleRefusal = teamMemberWriteRefusal({
    actor: session,
    users,
    target: user,
    action: "change_role",
    // Any role but admin removes the person from the active-admin count; "editor" is the worst case.
    nextRole: "editor",
  });
  const deactivateRefusal = teamMemberWriteRefusal({
    actor: session,
    users,
    target: user,
    action: "deactivate",
  });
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

  async function run(
    action: CoreActionName,
    successMessage: string,
    params: Record<string, unknown> = {},
  ): Promise<void> {
    reset();
    await submit({
      action,
      params: { userId: user.userId, ...params },
      successMessage,
    });
  }

  function refusalNote(reason: string | null) {
    if (!reason) return null;
    return <p className="text-xs text-muted-foreground">{reason}</p>;
  }

  const displayError = mergeCatalogError(error, null);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={labels.memberDetailTitle}
        className="h-full w-full max-w-md overflow-y-auto bg-background p-6 shadow-xl"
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
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {labels.closeLabel}
          </Button>
        </div>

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
                <Badge variant={user.mfaEnrolled ? "default" : "outline"}>
                  {user.mfaEnrolled ? labels.mfaEnabledLabel : labels.mfaOffLabel}
                </Badge>
              </dd>
            </div>
          </dl>
        </section>

        <section className="mt-6">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            {labels.accessSectionTitle}
          </h3>
          <AdminWriteScope state={writeState} onRetry={onRetry}>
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
          </AdminWriteScope>

          <div className="mt-4">
            <p className="text-sm font-medium">{labels.objectAccessLabel}</p>
            <p className="text-sm text-muted-foreground">{labels.objectAccessHint}</p>
            <a className="text-sm text-primary hover:underline" href={props.scopeHref}>
              {labels.openContentAccessLabel}
            </a>
          </div>
        </section>

        <section className="mt-6">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            {labels.actionsSectionTitle}
          </h3>
          <AdminWriteScope state={writeState} onRetry={onRetry}>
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
                {user.state === "USER_STATE_ACTIVE" ? (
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
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={pending}
                    onClick={() => void run("reactivateTeamUser", labels.actionReactivatedMessage)}
                  >
                    {labels.reactivateLabel}
                  </Button>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  disabled={removeRefusal !== null || pending}
                  onClick={() => void run("removeTeamUserFromStore", labels.actionRemovedMessage)}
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
          </AdminWriteScope>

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
      </div>
    </div>
  );
}
