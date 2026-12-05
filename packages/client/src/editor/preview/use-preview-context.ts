import { useCallback, useEffect, useRef, useState } from "react";
import { formatApiError } from "../../lib/api";
import {
  createReviewShare,
  exitPreview,
  loadAudienceKeys,
  loadLocaleOptions,
  loadOpenSnapshots,
  loadPreviewSession,
  loadReviewShareStatus,
  savePreviewAxes,
} from "./preview-api";
import {
  axesFromSession,
  DEFAULT_PREVIEW_AXES,
  latestOpenSnapshot,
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

/**
 * The preview toolbar's state.
 *
 * The **session is the truth**: the selectors are initialized from `GET /api/preview/session` and every
 * change mints the whole context before reloading, so what the toolbar shows and what the server resolves
 * cannot disagree (the "two sources of truth" failure the old URL parameters had). The share link is the
 * other half: created here, approved by the reviewer there, its state read back from the server.
 */
export function usePreviewContext() {
  const [ready, setReady] = useState(false);
  const [active, setActive] = useState(false);
  const [axes, setAxes] = useState<PreviewAxes>(DEFAULT_PREVIEW_AXES);
  const [locales, setLocales] = useState<string[]>([]);
  const [defaultLocale, setDefaultLocale] = useState("");
  const [audienceKeys, setAudienceKeys] = useState<string[]>([]);
  const [audienceLocked, setAudienceLocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [share, setShare] = useState<PreviewShareState | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    void (async () => {
      const [session, localesResult, audiences] = await Promise.allSettled([
        loadPreviewSession(),
        loadLocaleOptions(),
        loadAudienceKeys(),
      ]);
      if (!mounted.current) return;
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
      if (audiences.status === "fulfilled") setAudienceKeys(audiences.value);
      else setAudienceLocked(true);
      setReady(true);
    })();
    return () => {
      mounted.current = false;
    };
  }, []);

  const applyAxes = useCallback(
    async (patch: Partial<PreviewAxes>) => {
      const next = sessionInput({ ...axes, ...patch });
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        await savePreviewAxes(next);
        // The page was resolved with the previous context; only a reload re-resolves it.
        window.location.reload();
      } catch (cause) {
        if (!mounted.current) return;
        setError(formatApiError(cause, "Could not change the preview context"));
        setBusy(false);
      }
    },
    [axes],
  );

  const openPreview = useCallback(() => {
    window.open(previewTargetPath(window.location.href), "_blank", "noopener");
  }, []);

  const leavePreview = useCallback(async () => {
    setBusy(true);
    try {
      await exitPreview();
      window.location.reload();
    } catch (cause) {
      if (!mounted.current) return;
      setError(formatApiError(cause, "Could not exit preview"));
      setBusy(false);
    }
  }, []);

  const createShare = useCallback(async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const snapshots = await loadOpenSnapshots();
      const snapshot = latestOpenSnapshot(snapshots);
      if (!snapshot) {
        setError("Publish to preview first — a review link has to point at a changeset.");
        setBusy(false);
        return;
      }
      const created = await createReviewShare({
        snapshotId: snapshot.id,
        audienceKey: axes.audienceKey,
        locale: axes.locale,
        path: previewTargetPath(window.location.href),
      });
      const url = shareAbsoluteUrl(window.location.origin, created.path);
      const token = shareTokenFromPath(created.path);
      if (!token) throw new Error("The review link did not contain a token");
      const status = await loadReviewShareStatus(token).catch(() => null);
      if (!mounted.current) return;
      setShare({ token, url, status });
      setNotice("Review link created — copy it to the reviewer.");
    } catch (cause) {
      if (!mounted.current) return;
      setError(formatApiError(cause, "Could not create a review link"));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [axes]);

  const refreshShare = useCallback(async () => {
    if (!share) return;
    try {
      const status = await loadReviewShareStatus(share.token);
      if (mounted.current) setShare({ ...share, status });
    } catch (cause) {
      if (mounted.current) setError(formatApiError(cause, "Could not read the review link"));
    }
  }, [share]);

  return {
    ready,
    active,
    axes,
    locales,
    defaultLocale,
    audienceKeys,
    audienceLocked,
    busy,
    error,
    notice,
    share,
    setAxis: applyAxes,
    openPreview,
    leavePreview,
    createShare,
    refreshShare,
  };
}
