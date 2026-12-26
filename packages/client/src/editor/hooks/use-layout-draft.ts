import type { Spec } from "@json-render/core";
import { visualEditorShellLabels } from "@noname/layout-defaults";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchAuthSessionStatus, PERMISSIONS, sessionHasPermission } from "../../auth/team-users";
import { ApiFailureError, formatApiError } from "../../lib/api";
import {
  getLayoutForTemplate,
  parseSpecJson,
  publishLayout,
  saveLayout,
  specToJson,
} from "../layout-entries";
import { cloneSpec } from "../lib/spec-utils";
import type { LayoutDraft } from "../lib/types";
import type { EditorShellLabels } from "../schemas/components";

export function useLayoutDraft(
  templateName: string,
  displaySpec: Spec,
  segment = "default",
  labels: EditorShellLabels | null = null,
) {
  const [draft, setDraft] = useState<LayoutDraft | null>(null);
  const [storedSpec, setStoredSpec] = useState<Spec | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** The failure's structured code, when the server classified it. */
  const [loadErrorCode, setLoadErrorCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [canPublish, setCanPublish] = useState(false);
  const [canEditLayout, setCanEditLayout] = useState(false);
  const [canPreviewAudiences, setCanPreviewAudiences] = useState(false);
  const [canListSnapshots, setCanListSnapshots] = useState(false);
  const [sessionLoading, setSessionLoading] = useState(true);
  const [sessionUnavailable, setSessionUnavailable] = useState(false);
  const [sessionRetryToken, setSessionRetryToken] = useState(0);
  const displaySpecRef = useRef(displaySpec);
  displaySpecRef.current = displaySpec;
  const labelsRef = useRef(labels);
  labelsRef.current = labels;

  // biome-ignore lint/correctness/useExhaustiveDependencies: sessionRetryToken is the retry trigger, not read in the body.
  useEffect(() => {
    let cancelled = false;
    setSessionLoading(true);
    setSessionUnavailable(false);
    void fetchAuthSessionStatus()
      .then((session) => {
        if (cancelled) return;
        setCanPublish(sessionHasPermission(session, PERMISSIONS.LAYOUT_PUBLISH));
        setCanEditLayout(sessionHasPermission(session, PERMISSIONS.LAYOUT_DRAFT_WRITE));
        setCanPreviewAudiences(sessionHasPermission(session, PERMISSIONS.TENANT_MANAGE));
        setCanListSnapshots(sessionHasPermission(session, PERMISSIONS.CONTENT_PUBLISH));
      })
      .catch(() => {
        if (cancelled) return;
        setCanPublish(false);
        setCanEditLayout(false);
        setCanPreviewAudiences(false);
        setCanListSnapshots(false);
        setSessionUnavailable(true);
      })
      .finally(() => {
        if (!cancelled) setSessionLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionRetryToken]);

  const retrySession = useCallback(() => {
    setSessionRetryToken((token) => token + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);

    void (async () => {
      try {
        const row = await getLayoutForTemplate(templateName, segment);
        if (!row) {
          const text = labelsRef.current ?? visualEditorShellLabels;
          throw new Error(text.layoutNotFoundTemplate.replace("{templateName}", templateName));
        }

        const spec = (row.data.spec ?? { root: "", elements: {} }) as unknown as Spec;
        const loaded: LayoutDraft = {
          layoutId: row.id,
          templateName,
          segment,
          contentRef: row.data.contentRef ?? null,
          status: row.status,
          storedSpec: spec,
          updatedAt: row.updatedAt,
        };
        if (!cancelled) {
          setDraft(loaded);
          setStoredSpec(cloneSpec(spec));
          setDirty(false);
        }
      } catch (err) {
        if (!cancelled) {
          const text = labelsRef.current ?? visualEditorShellLabels;
          setLoadError(formatApiError(err, text.loadLayoutFailedMessage));
          setLoadErrorCode(err instanceof ApiFailureError ? err.code : null);
          setDraft(null);
          setStoredSpec(cloneSpec(displaySpecRef.current));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [templateName, segment]);

  const updateStoredSpec = useCallback((next: Spec) => {
    setStoredSpec(next);
    setDirty(true);
  }, []);

  const saveDraft = useCallback(
    async (specOverride?: Spec) => {
      const specToSave = specOverride ?? storedSpec;
      if (!draft || !specToSave) {
        const text = labelsRef.current ?? visualEditorShellLabels;
        throw new Error(text.noLayoutLoadedError);
      }
      const spec = specToSave as unknown as Record<string, unknown>;
      parseSpecJson(specToJson(spec));
      const saved = await saveLayout({
        id: draft.layoutId,
        spec,
        contentRef: draft.contentRef,
        ifMatchUpdatedAt: draft.updatedAt,
      });
      setDirty(false);
      setDraft((d) =>
        d
          ? {
              ...d,
              status: saved.status,
              storedSpec: cloneSpec(specToSave),
              updatedAt: saved.updatedAt,
            }
          : d,
      );
      setStoredSpec(cloneSpec(specToSave));
    },
    [draft, storedSpec],
  );

  const publishDraft = useCallback(
    async (specOverride?: Spec) => {
      const specToSave = specOverride ?? storedSpec;
      if (!draft || !specToSave) {
        const text = labelsRef.current ?? visualEditorShellLabels;
        throw new Error(text.noLayoutLoadedError);
      }
      const spec = specToSave as unknown as Record<string, unknown>;
      parseSpecJson(specToJson(spec));
      await saveLayout({
        id: draft.layoutId,
        spec,
        contentRef: draft.contentRef,
        ifMatchUpdatedAt: draft.updatedAt,
      });
      const published = await publishLayout(draft.layoutId);
      setDirty(false);
      setDraft((d) =>
        d
          ? {
              ...d,
              status: published.status,
              storedSpec: cloneSpec(specToSave),
              updatedAt: published.updatedAt,
            }
          : d,
      );
      setStoredSpec(cloneSpec(specToSave));
    },
    [draft, storedSpec],
  );

  const discardChanges = useCallback(() => {
    if (draft) {
      setStoredSpec(cloneSpec(draft.storedSpec));
      setDirty(false);
    }
  }, [draft]);

  const reloadFromServer = useCallback(async (): Promise<Spec | null> => {
    const row = await getLayoutForTemplate(templateName, segment);
    if (!row) return null;
    const spec = (row.data.spec ?? { root: "", elements: {} }) as unknown as Spec;
    setDraft((current) =>
      current
        ? {
            ...current,
            status: row.status,
            storedSpec: cloneSpec(spec),
            updatedAt: row.updatedAt,
          }
        : current,
    );
    setStoredSpec(cloneSpec(spec));
    setDirty(false);
    return spec;
  }, [templateName, segment]);

  return useMemo(
    () => ({
      draft,
      storedSpec,
      loadError,
      loadErrorCode,
      loading,
      dirty,
      canPublish,
      canEditLayout,
      canPreviewAudiences,
      canListSnapshots,
      sessionLoading,
      sessionUnavailable,
      retrySession,
      updateStoredSpec,
      saveDraft,
      publishDraft,
      discardChanges,
      reloadFromServer,
    }),
    [
      draft,
      storedSpec,
      loadError,
      loadErrorCode,
      loading,
      dirty,
      canPublish,
      canEditLayout,
      canPreviewAudiences,
      canListSnapshots,
      sessionLoading,
      sessionUnavailable,
      retrySession,
      updateStoredSpec,
      saveDraft,
      publishDraft,
      discardChanges,
      reloadFromServer,
    ],
  );
}
