import { specValueEqual } from "@noname/collab/spec-equal";
import type { ContentTypeSchema } from "@noname/documents";
import { visualEditorShellLabels } from "@noname/layout-defaults";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatApiError } from "../../lib/api";
import {
  CONTENT_DEFAULT_LOCALE,
  getContentEntry,
  getContentType,
  loadEntryFields,
  publishContentEntry,
  saveContentEntry,
} from "../content-entries";
import { parseContentRef } from "../content-ref";
import type { EditorShellLabels } from "../schemas/components";

export function useContentDraft(
  pageContentRef: string | null,
  locale = CONTENT_DEFAULT_LOCALE,
  labels: EditorShellLabels | null = null,
) {
  const parsed = useMemo(
    () => (pageContentRef ? parseContentRef(pageContentRef) : null),
    [pageContentRef],
  );
  const [schema, setSchema] = useState<ContentTypeSchema | null>(null);
  const [baseline, setBaseline] = useState<Record<string, string>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [revision, setRevision] = useState<number | null>(null);
  const [loading, setLoading] = useState(Boolean(parsed));
  const [loadError, setLoadError] = useState<string | null>(null);
  const labelsRef = useRef(labels);
  labelsRef.current = labels;

  useEffect(() => {
    if (!parsed) {
      setSchema(null);
      setBaseline({});
      setValues({});
      setRevision(null);
      setLoading(false);
      setLoadError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadError(null);

    void (async () => {
      try {
        const typeDef = await getContentType(parsed.contentType);
        if (!typeDef) {
          const text = labelsRef.current ?? visualEditorShellLabels;
          throw new Error(
            text.contentTypeNotFoundTemplate.replace("{contentType}", parsed.contentType),
          );
        }
        const [fields, entry] = await Promise.all([
          loadEntryFields(parsed.contentType, parsed.entryId, locale),
          getContentEntry(parsed.contentType, parsed.entryId),
        ]);
        if (cancelled) return;
        setSchema(typeDef.schema);
        setBaseline(fields);
        setValues(fields);
        setRevision(entry.revision);
      } catch (err) {
        if (!cancelled) {
          const text = labelsRef.current ?? visualEditorShellLabels;
          setLoadError(formatApiError(err, text.loadPageContentFailedMessage));
          setSchema(null);
          setBaseline({});
          setValues({});
          setRevision(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [parsed, locale]);

  const dirty = useMemo(() => {
    if (!parsed) return false;
    return !specValueEqual(values, baseline);
  }, [parsed, values, baseline]);

  const updateField = useCallback((key: string, value: string) => {
    setValues((prev) => ({ ...prev, [key]: value }));
  }, []);

  const saveContent = useCallback(async () => {
    if (!parsed || !schema) return;
    const saved = await saveContentEntry({
      contentType: parsed.contentType,
      id: parsed.entryId,
      schema,
      values,
      locale,
    });
    setRevision(saved.revision);
    setBaseline({ ...values });
  }, [parsed, schema, values, locale]);

  const publishContent = useCallback(async () => {
    if (!parsed || revision === null) return;
    const result = await publishContentEntry(parsed.contentType, parsed.entryId, {
      all: true,
      expectedRevision: revision,
    });
    setRevision(result.entry.revision);
  }, [parsed, revision]);

  const discardContent = useCallback(() => {
    setValues({ ...baseline });
  }, [baseline]);

  const restoreValues = useCallback((next: Record<string, string>) => {
    setValues({ ...next });
  }, []);

  return {
    parsed,
    schema,
    values,
    loading,
    loadError,
    dirty,
    updateField,
    saveContent,
    publishContent,
    discardContent,
    restoreValues,
  };
}
