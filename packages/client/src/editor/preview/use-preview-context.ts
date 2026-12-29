import { useCallback, useEffect, useRef, useState } from "react";
import { formatApiError } from "../../lib/api";
import { appLocationHref, getAppLocation } from "../../platform/app-navigation";
import type { EditorShellLabels } from "../schemas/components";
import {
  createReviewShare,
  exitPreview,
  loadAudienceKeys,
  loadLocaleOptions,
  loadOpenSnapshots,
  loadPreviewSession,
  loadReviewShareStatus,
  revokeReviewShare,
  savePreviewAxes,
} from "./preview-api";
import {
  axesFromSession,
  DEFAULT_PREVIEW_AXES,
  editorUrlWithoutPreviewParams,
  type PreviewAxes,
  previewTargetPath,
  sessionInput,
  shareAbsoluteUrl,
  shareTokenFromPath,
} from "./preview-context";

export type PreviewShareState = {
  token: string;
  url: string;
  status: Awaited<ReturnType<typeof loadReviewShareStatus>> | null;
};

export type PreviewPermissions = {
  /** Reading audience definitions requires `tenant:manage`. */
  canPreviewAudiences: boolean;
  /** Listing changesets and sharing them for review requires `content:publish`. */
  canListSnapshots: boolean;
  /** False while the session check is pending or failed: do not present it as permission denial. */
  sessionAvailable?: boolean;
};

/**
 * The preview toolbar's state.
 *
 * The **session is the truth**: the selectors are initialized from `GET /api/preview/session` and every
 * change mints the whole context before navigating, so what the toolbar shows and what the server resolves
 * cannot disagree. Navigating after a mint is deliberate: the `?previewAudience=`/`?locale=` parameters
 * still outrank the session per axis, so they are stripped from the URL first — otherwise "I just selected
 * this" would be overridden by a stale query string, and "exit" would leave the audience active.
 *
 * The share link is the other half: created here against an explicit changeset, approved by the reviewer
 * there, and revocable from here.
 */
export function usePreviewContext(labels: EditorShellLabels, permissions: PreviewPermissions) {
  const sessionAvailable = permissions.sessionAvailable ?? true;
  const [ready, setReady] = useState(false);
  const [active, setActive] = useState(false);
  const [axes, setAxes] = useState<PreviewAxes>(DEFAULT_PREVIEW_AXES);
  const [locales, setLocales] = useState<string[]>([]);
  const [defaultLocale, setDefaultLocale] = useState("");
  const [audienceKeys, setAudienceKeys] = useState<string[]>([]);
  const [audienceLocked, setAudienceLocked] = useState(false);
  const [snapshots, setSnapshots] = useState<Awaited<ReturnType<typeof loadOpenSnapshots>>>([]);
  const [snapshotsLocked, setSnapshotsLocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [share, setShare] = useState<PreviewShareState | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setReady(false);
    setAudienceLocked(false);
    setSnapshotsLocked(false);
    const canAudience = sessionAvailable && permissions.canPreviewAudiences;
    const canSnapshots = sessionAvailable && permissions.canListSnapshots;
    void (async () => {
      const [session, localesResult, audiences, changesets] = await Promise.allSettled([
        loadPreviewSession(),
        loadLocaleOptions(),
        canAudience ? loadAudienceKeys() : Promise.resolve<string[]>([]),
        canSnapshots
          ? loadOpenSnapshots()
          : Promise.resolve<Awaited<ReturnType<typeof loadOpenSnapshots>>>([]),
      ]);
      if (cancelled) return;
      if (session.status === "fulfilled") {
        setAxes(axesFromSession(session.value));
        setActive(session.value.active);
      }
      if (localesResult.status === "fulfilled") {
        setLocales(localesResult.value.locales);
        setDefaultLocale(localesResult.value.defaultLocale);
      }
      // A caller who cannot list audiences cannot preview one either: the menu would be a control that
      // always answers 403. Say so instead of rendering an empty select that looks broken.
      if (!canAudience) {
        setAudienceKeys([]);
        setAudienceLocked(true);
      } else if (audiences.status === "fulfilled") {
        setAudienceKeys(audiences.value);
      } else {
        setAudienceLocked(true);
      }
      // A caller without `content:publish` cannot list changesets, and therefore cannot share one. The
      // toolbar locks the selector and the share action rather than asking the server for a 403.
      if (!canSnapshots) {
        setSnapshots([]);
        setSnapshotsLocked(true);
      } else if (changesets.status === "fulfilled") {
        setSnapshots(changesets.value);
      } else {
        setSnapshotsLocked(true);
      }
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionAvailable, permissions.canPreviewAudiences, permissions.canListSnapshots]);

  /** Mint the whole context, then navigate to the clean URL so no query parameter outranks it. */
  const applyAxes = useCallback(
    async (patch: Partial<PreviewAxes>) => {
      const next = sessionInput({ ...axes, ...patch });
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        await savePreviewAxes(next);
        window.location.replace(editorUrlWithoutPreviewParams(appLocationHref(getAppLocation())));
      } catch (cause) {
        if (!mounted.current) return;
        setError(formatApiError(cause, labels.previewChangeContextError));
        setBusy(false);
      }
    },
    [axes, labels],
  );

  const openPreview = useCallback(() => {
    window.open(previewTargetPath(appLocationHref(getAppLocation())), "_blank", "noopener");
  }, []);

  const leavePreview = useCallback(async () => {
    setBusy(true);
    try {
      await exitPreview();
      // Strip the override parameters as well: the cookie is gone, but a `?previewAudience=` left in the
      // URL is an explicit request that still previews the audience.
      window.location.replace(editorUrlWithoutPreviewParams(appLocationHref(getAppLocation())));
    } catch (cause) {
      if (!mounted.current) return;
      setError(formatApiError(cause, labels.previewExitError));
      setBusy(false);
    }
  }, [labels]);

  const createShare = useCallback(async () => {
    setError(null);
    setNotice(null);
    if (!axes.snapshotId) {
      setError(labels.previewShareNeedsChangesetMessage);
      return;
    }
    setBusy(true);
    try {
      const created = await createReviewShare({
        snapshotId: axes.snapshotId,
        audienceKey: axes.audienceKey,
        locale: axes.locale,
        path: previewTargetPath(appLocationHref(getAppLocation())),
      });
      const url = shareAbsoluteUrl(window.location.origin, created.path);
      const token = shareTokenFromPath(created.path);
      if (!token) throw new Error(labels.previewShareTokenMissingError);
      const status = await loadReviewShareStatus(token).catch(() => null);
      if (!mounted.current) return;
      setShare({ token, url, status });
      setNotice(labels.previewShareCreatedNotice);
    } catch (cause) {
      if (!mounted.current) return;
      setError(formatApiError(cause, labels.previewCreateShareError));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [axes, labels]);

  const refreshShare = useCallback(async () => {
    if (!share) return;
    try {
      const status = await loadReviewShareStatus(share.token);
      if (mounted.current) setShare({ ...share, status });
    } catch (cause) {
      if (mounted.current) setError(formatApiError(cause, labels.previewReadShareError));
    }
  }, [share, labels]);

  const revokeShare = useCallback(async () => {
    if (!share) return;
    setBusy(true);
    setError(null);
    try {
      const status = await revokeReviewShare(share.token);
      if (mounted.current) {
        setShare({ ...share, status });
        setNotice(labels.previewShareRevokedNotice);
      }
    } catch (cause) {
      if (mounted.current) setError(formatApiError(cause, labels.previewRevokeShareError));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [share, labels]);

  return {
    ready,
    active,
    axes,
    locales,
    defaultLocale,
    audienceKeys,
    audienceLocked,
    snapshots,
    snapshotsLocked,
    busy,
    error,
    notice,
    share,
    setAxis: applyAxes,
    openPreview,
    leavePreview,
    createShare,
    refreshShare,
    revokeShare,
  };
}
