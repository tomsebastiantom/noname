import { fetchWithSessionRecovery } from "@noname/auth/session-recovery";
import { useEffect, useRef, useState } from "react";
import { apiHeaders } from "../../../auth/session";
import { clientSessionRecoveryOptions } from "../../../auth/session-refresh";
import type { AuthSessionStatus } from "../../../auth/team-users";
import { removeOwnAvatar, uploadOwnAvatar } from "../../../auth/team-users";
import { Button } from "../../../components/ui/button";
import { initialsFromIdentity, initialsTone } from "./initials";

/**
 * The account page's profile picture (L60, RFC section 8).
 *
 * Two halves, deliberately: a **preview** that every signed-in person sees (uploaded image or the deterministic initials
 * fallback) and a **control** that only staff see. Upload is staff-only on the server; a customer's session has no
 * `teamRole`, so the control is not rendered at all rather than rendered disabled.
 *
 * The preview does not put the avatar URL in an `<img src>`. The read route authenticates with the session header, and a
 * browser image request carries no `Authorization` (the `.localhost` cookie rescue does not exist on a real domain), so
 * an `<img src>` would 401 and silently fall back to initials while the page said "updated". Instead the bytes are
 * fetched with `apiHeaders()` and rendered from an object URL that is revoked when the URL changes or the page unmounts.
 * A failed fetch (or a decode error) is a recorded fallback to initials, not a lie about the upload.
 *
 * After an upload or a removal the page re-reads `GET /me/avatar` (`onChanged`): the preview then fetches the new
 * versioned URL, so a replaced image cannot linger under the same address. The pointer itself comes from that resource,
 * not from `/session` (H1), so a media read cannot fail the session the rest of the page needs.
 */
export interface AccountAvatarLabels {
  uploadAvatarLabel: string;
  replaceAvatarLabel: string;
  removeAvatarLabel: string;
  avatarUploadingLabel: string;
  avatarRemovingLabel: string;
  avatarHint: string;
  avatarHintTeam: string;
  avatarHintPublic: string;
  avatarUpdatedMessage: string;
  avatarRemovedMessage: string;
  avatarTooLargeLabel: string;
  avatarUnsupportedTypeLabel: string;
  avatarUnavailableLabel: string;
  avatarRetryLabel: string;
}

/**
 * The three answers the self-avatar read can give (H1 round 2).
 *
 * `unknown` is not `none`: a failed `/me/avatar` read must not render "Upload photo" as if the person had no photo.
 * The page keeps the last known `value`/`none` on a refresh failure and flags it unavailable; only a first read that
 * actually answered "none" offers the upload control.
 */
export type AccountAvatarState = "unknown" | "none" | "value";

/** The same limits the server enforces; checked here only to fail fast with a friendlier sentence. */
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp"];

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function AccountAvatarPreview({
  avatarUrl,
  displayName,
  email,
}: Readonly<{
  avatarUrl: string | null;
  displayName: string | null;
  email: string | null;
}>) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  const seed = email ?? displayName ?? "";

  useEffect(() => {
    // A new URL is a new answer: forget the previous failure and object URL before fetching.
    setBroken(false);
    setObjectUrl(null);
    if (!avatarUrl) return;

    let cancelled = false;
    let created: string | null = null;
    void (async () => {
      try {
        const response = await fetchWithSessionRecovery(
          avatarUrl,
          { headers: apiHeaders() },
          clientSessionRecoveryOptions(),
        );
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        if (cancelled) return;
        created = URL.createObjectURL(blob);
        setObjectUrl(created);
      } catch {
        if (!cancelled) setBroken(true);
      }
    })();

    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [avatarUrl]);

  if (avatarUrl && objectUrl && !broken) {
    return (
      <img
        data-avatar
        key={avatarUrl}
        src={objectUrl}
        alt=""
        aria-hidden="true"
        className="h-14 w-14 shrink-0 rounded-full object-cover"
        onError={() => setBroken(true)}
      />
    );
  }

  return (
    <div
      data-initials
      aria-hidden="true"
      className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-full text-lg font-semibold ${initialsTone(seed)}`}
    >
      {initialsFromIdentity({ displayName, email })}
    </div>
  );
}

export function AccountAvatarControls({
  avatarState,
  unavailable,
  teamRole,
  avatarVisibility,
  labels,
  onChanged,
  onRetry,
}: Readonly<{
  avatarState: AccountAvatarState;
  unavailable: boolean;
  teamRole: AuthSessionStatus["teamRole"];
  avatarVisibility: AuthSessionStatus["avatarVisibility"];
  labels: AccountAvatarLabels;
  onChanged: (next: { avatarUrl: string; version: string } | null) => void;
  onRetry: () => void;
}>) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<"upload" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // A customer has no staff role: no control, and no "disabled" affordance implying they could earn it here.
  if (!teamRole) return null;

  async function handleFile(file: File) {
    setError(null);
    setNotice(null);
    if (file.size > MAX_AVATAR_BYTES) {
      setError(labels.avatarTooLargeLabel);
      return;
    }
    if (file.type && !ACCEPTED_TYPES.includes(file.type)) {
      setError(labels.avatarUnsupportedTypeLabel);
      return;
    }
    setPending("upload");
    try {
      const result = await uploadOwnAvatar(file);
      setNotice(labels.avatarUpdatedMessage);
      // The write already answered with the new stable route: show it immediately, then let the page re-read.
      onChanged({ avatarUrl: result.avatarUrl, version: result.version });
    } catch (err) {
      // The server's typed refusal (415/413/429) is the truth; show it verbatim.
      setError(errorMessage(err));
    } finally {
      setPending(null);
    }
  }

  async function handleRemove() {
    setPending("remove");
    setError(null);
    setNotice(null);
    try {
      await removeOwnAvatar();
      setNotice(labels.avatarRemovedMessage);
      onChanged(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(null);
    }
  }

  const visibilityHint =
    avatarVisibility === "public" ? labels.avatarHintPublic : labels.avatarHintTeam;

  return (
    <div className="flex flex-col gap-3">
      {unavailable ? (
        <p data-avatar-unavailable className="text-sm text-muted-foreground">
          {labels.avatarUnavailableLabel}
        </p>
      ) : null}

      {avatarState === "unknown" ? (
        // No answer yet (or the first read failed): never render "Upload photo" as if the person had none.
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" onClick={onRetry}>
            {labels.avatarRetryLabel}
          </Button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={pending !== null}
              onClick={() => fileRef.current?.click()}
            >
              {pending === "upload"
                ? labels.avatarUploadingLabel
                : avatarState === "value"
                  ? labels.replaceAvatarLabel
                  : labels.uploadAvatarLabel}
            </Button>
            {avatarState === "value" ? (
              <Button
                type="button"
                variant="ghost"
                disabled={pending !== null}
                onClick={() => void handleRemove()}
              >
                {pending === "remove" ? labels.avatarRemovingLabel : labels.removeAvatarLabel}
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">{labels.avatarHint}</p>
          <p data-avatar-visibility-hint className="text-xs text-muted-foreground">
            {visibilityHint}
          </p>

          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            data-avatar-file-input
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void handleFile(file);
              // Allow choosing the same file again after a refusal.
              event.target.value = "";
            }}
          />
        </>
      )}

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {notice ? <p className="text-sm text-muted-foreground">{notice}</p> : null}
    </div>
  );
}
