import { useActions } from "@json-render/react";
import type { AdminComponentProps } from "@noname/catalog";
import { storeSlugFromHost } from "@noname/shared";
import { useEffect, useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
import { invalidateSessionSnapshot } from "../../../auth/session-snapshot";
import { fetchOwnAvatar } from "../../../auth/team-users";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import type { ComponentCtx } from "../../../core/components/types";
import { adminNavLinks, useAdminManifest } from "../../../platform/admin-manifest";
import { AdminWriteScope, AdminWriteStateNotice } from "../shared/AdminWriteScope";
import {
  AccountAvatarControls,
  AccountAvatarPreview,
  type AccountAvatarState,
} from "./AccountAvatar";

type AccountAdminProps = AdminComponentProps<"AccountAdminForm">;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * "Who am I, and what can I do?" (ADMIN-ACCESS §5.3; L59).
 *
 * Self-service: every signed-in person may open it (`ADMIN_ROUTE_PERMISSIONS.account` is an explicit `{}`). It reads
 * identity from L57's `/session` DTO — never from `sessionStorage` — and derives "what you can open" from the shared
 * route table and the nav labels the spec carries, so it cannot become a second authority. Only the self write
 * controls sit inside `AdminWriteScope`; identity and abilities stay readable when the session check fails. Two-factor
 * authentication management is a sibling `AccountSecurityForm` in the same spec, so the old separate
 * "Account security" page is no longer a second destination.
 */
/**
 * The self-avatar read in three states (H1 round 2): `unknown` must not render the "Upload photo" control as if the
 * person had no photo. A refresh failure keeps the last known answer and flags it unavailable.
 */
type OwnAvatarState = {
  userId: string | null;
  status: AccountAvatarState;
  avatarUrl: string | null;
  version: string | null;
  unavailable: boolean;
};

function emptyAvatarState(userId: string | null): OwnAvatarState {
  return { userId, status: "unknown", avatarUrl: null, version: null, unavailable: false };
}

function avatarStateFrom(
  userId: string,
  avatar: { avatarUrl: string | null; version: string | null },
): OwnAvatarState {
  return avatar.avatarUrl
    ? {
        userId,
        status: "value",
        avatarUrl: avatar.avatarUrl,
        version: avatar.version,
        unavailable: false,
      }
    : { userId, status: "none", avatarUrl: null, version: null, unavailable: false };
}

export function AccountAdminForm({ props }: ComponentCtx<AccountAdminProps>) {
  const labels = props;
  const { execute } = useActions();
  const access = useAdminRouteState("account");
  const session = access.session;
  const adminManifest = useAdminManifest();

  const [displayName, setDisplayName] = useState("");
  const [savedDisplayName, setSavedDisplayName] = useState<string | null>(null);
  const [pending, setPending] = useState<"profile" | "password" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Seeded once per identity; a visibility revalidation must not overwrite an unsaved edit. */
  const [syncedUserId, setSyncedUserId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  /**
   * The avatar pointer is its own resource (H1): `/session` no longer carries it, so the page reads it once per signed-in
   * identity and again after an upload/removal. `unknown` (not `none`) while the first read has not answered.
   */
  const [ownAvatar, setOwnAvatar] = useState<OwnAvatarState>(emptyAvatarState(null));

  useEffect(() => {
    if (!session?.userId) {
      setOwnAvatar(emptyAvatarState(null));
      return;
    }
    const userId = session.userId;
    setOwnAvatar((previous) => (previous.userId === userId ? previous : emptyAvatarState(userId)));
    let cancelled = false;
    void (async () => {
      try {
        const avatar = await fetchOwnAvatar();
        if (!cancelled) setOwnAvatar(avatarStateFrom(userId, avatar));
      } catch {
        if (!cancelled) {
          // Keep the last known answer; only the flag changes. A first failure stays `unknown`.
          setOwnAvatar((previous) => ({ ...previous, unavailable: true }));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // Keyed on the session object, not just the id: the shared hook replaces it after a visibility revalidation or a
    // retry, and that is the moment an avatar changed elsewhere should be re-read.
  }, [session]);

  async function refreshOwnAvatar(): Promise<void> {
    const userId = session?.userId;
    if (!userId) return;
    try {
      setOwnAvatar(avatarStateFrom(userId, await fetchOwnAvatar()));
    } catch {
      setOwnAvatar((previous) => ({ ...previous, unavailable: true }));
    }
  }

  /** The write already answered; show it at once, then re-read in case another change landed. */
  function handleAvatarChanged(next: { avatarUrl: string; version: string } | null): void {
    const userId = session?.userId;
    if (!userId) return;
    setOwnAvatar(
      next
        ? {
            userId,
            status: "value",
            avatarUrl: next.avatarUrl,
            version: next.version,
            unavailable: false,
          }
        : { userId, status: "none", avatarUrl: null, version: null, unavailable: false },
    );
    void refreshOwnAvatar();
  }

  useEffect(() => {
    if (!session) return;
    if (session.userId === syncedUserId) return;
    setDisplayName(session.displayName ?? "");
    setSavedDisplayName(null);
    setDirty(false);
    setSyncedUserId(session.userId);
  }, [session, syncedUserId]);

  if (access.state === "loading") {
    return <p className="text-muted-foreground">{labels.loadingLabel}</p>;
  }

  if (!session) {
    // "Could not verify" is its own answer, not an endless load: show the retry notice and nothing that pretends the
    // page is still arriving.
    return (
      <div className="flex max-w-3xl flex-col gap-6">
        <AdminWriteStateNotice state={access.state} onRetry={access.retry} />
      </div>
    );
  }

  const shownName = savedDisplayName ?? session.displayName ?? labels.displayNameMissingLabel;
  const shownEmail = session.email ?? labels.emailMissingLabel;
  const store = storeSlugFromHost(globalThis.location.hostname) ?? labels.storeUnknownLabel;
  // The manifest already filtered routes by this caller's surface + permissions. "What you can
  // open" is that same nav, so it cannot drift back into a static admin area list.
  const openAreas = adminManifest.manifest
    ? adminNavLinks(adminManifest.manifest).map((item) => ({ id: item.id, label: item.label }))
    : [];

  /**
   * The caller's own write changed their identity (name, avatar): the shared `/session` snapshot is now stale, so it is
   * invalidated explicitly and then read again. Without the invalidation a retry could join a read that started before
   * the write, and the page would keep showing the old name/avatar as if the save had failed.
   */
  function refreshIdentity() {
    invalidateSessionSnapshot();
    access.retry();
  }

  async function handleSaveProfile() {
    setPending("profile");
    setError(null);
    setNotice(null);
    try {
      await execute({ action: "updateOwnProfile", params: { displayName: displayName.trim() } });
      setSavedDisplayName(displayName.trim());
      setNotice(labels.displayNameSavedMessage);
      setDirty(false);
      // Identity, role and abilities all come from `/session`; a fresh read is what makes the header and initials
      // reflect the save (the effect above only reseeds the input when the user changes, so this cannot erase the edit).
      refreshIdentity();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(null);
    }
  }

  async function handlePasswordReset() {
    if (!session?.email) return;
    setPending("password");
    setError(null);
    setNotice(null);
    try {
      await execute({ action: "requestPasswordReset", params: { email: session.email } });
      setNotice(labels.passwordResetSentMessage);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <Card>
        <CardContent className="flex flex-col gap-5 pt-6">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            {labels.identitySectionTitle}
          </h2>
          <div className="flex items-center gap-4">
            <AccountAvatarPreview
              avatarUrl={ownAvatar.status === "value" ? ownAvatar.avatarUrl : null}
              displayName={session.displayName}
              email={session.email}
            />
            <div className="min-w-0">
              <p className="truncate text-lg font-semibold">{shownName}</p>
              <p className="truncate text-sm text-muted-foreground">{shownEmail}</p>
            </div>
            <Badge className="ml-auto">{session.teamRole ?? labels.roleFallbackLabel}</Badge>
          </div>

          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="font-medium">{labels.emailLabel}</dt>
              <dd className="text-muted-foreground">{shownEmail}</dd>
            </div>
            <div>
              <dt className="font-medium">{labels.storeLabel}</dt>
              <dd className="text-muted-foreground">{store}</dd>
            </div>
            <div>
              <dt className="font-medium">{labels.roleLabel}</dt>
              <dd className="text-muted-foreground">
                {session.teamRole ?? labels.roleFallbackLabel}
              </dd>
            </div>
            <div>
              <dt className="font-medium">{labels.mfaSectionTitle}</dt>
              <dd>
                <Badge variant={session.mfaEnrolled === true ? "default" : "outline"}>
                  {session.mfaEnrolled === true
                    ? labels.mfaEnabledLabel
                    : session.mfaEnrolled === false
                      ? labels.mfaOffLabel
                      : labels.mfaUnknownLabel}
                </Badge>
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{labels.abilitiesSectionTitle}</CardTitle>
          <CardDescription>{labels.abilitiesHint}</CardDescription>
        </CardHeader>
        <CardContent>
          {openAreas.length === 0 ? (
            <p className="text-sm text-muted-foreground">{labels.abilitiesEmptyLabel}</p>
          ) : (
            <ul data-account-abilities className="flex flex-wrap gap-2">
              {openAreas.map((area) => (
                <li key={area.id}>
                  <Badge variant="outline">{area.label}</Badge>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-sm text-muted-foreground">{labels.requestAccessLabel}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{labels.notificationPreferencesSectionTitle}</CardTitle>
          <CardDescription>{labels.notificationPreferencesDescription}</CardDescription>
        </CardHeader>
        <CardContent>
          <a
            href="/account/communication-preferences"
            className="text-sm font-medium underline-offset-4 hover:underline"
          >
            {labels.notificationPreferencesLinkLabel}
          </a>
        </CardContent>
      </Card>

      <AdminWriteScope state={access.state} onRetry={access.retry}>
        <div className="flex flex-col gap-6">
          {session.teamRole ? (
            <Card>
              <CardHeader>
                <CardTitle>{labels.avatarSectionTitle}</CardTitle>
              </CardHeader>
              <CardContent>
                <AccountAvatarControls
                  avatarState={ownAvatar.status}
                  unavailable={ownAvatar.unavailable}
                  teamRole={session.teamRole}
                  avatarVisibility={session.avatarVisibility}
                  labels={labels}
                  // The self avatar resource is the pointer's authority; the write result is shown at once and a
                  // re-read settles the preview (and the initials fallback after a delete).
                  onChanged={handleAvatarChanged}
                  onRetry={() => void refreshOwnAvatar()}
                />
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle>{labels.profileSectionTitle}</CardTitle>
            </CardHeader>
            <CardContent>
              <form
                className="flex flex-col gap-3 sm:flex-row sm:items-end"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleSaveProfile();
                }}
              >
                <div className="flex flex-1 flex-col gap-1.5">
                  <Label htmlFor="account-display-name">{labels.displayNameLabel}</Label>
                  <Input
                    id="account-display-name"
                    value={displayName}
                    placeholder={labels.displayNamePlaceholder}
                    autoComplete="name"
                    onChange={(event) => {
                      setDisplayName(event.target.value);
                      setDirty(true);
                    }}
                  />
                </div>
                <Button
                  type="submit"
                  disabled={pending !== null || !dirty || displayName.trim().length === 0}
                >
                  {pending === "profile" ? labels.savingLabel : labels.saveDisplayNameLabel}
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{labels.passwordSectionTitle}</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <Button
                type="button"
                variant="outline"
                disabled={pending !== null || !session.email}
                onClick={() => void handlePasswordReset()}
              >
                {pending === "password"
                  ? labels.passwordResetSendingLabel
                  : labels.passwordResetLabel}
              </Button>
              {!session.email ? (
                <p className="text-sm text-muted-foreground">
                  {labels.passwordResetUnavailableLabel}
                </p>
              ) : null}
            </CardContent>
          </Card>
        </div>
      </AdminWriteScope>

      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {notice ? (
        <Alert>
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
