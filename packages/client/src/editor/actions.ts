import type { Spec } from "@json-render/core";
import type { ContentTypeSchema } from "@noname/documents";
import { visualEditorShellLabels } from "@noname/layout-defaults";
import { contentAssetActions } from "../core/actions/content-assets";
import type { CatalogActionHandler } from "../core/actions/types";
import {
  getContentEntry,
  getContentType,
  loadEntryFields,
  publishContentEntry,
  saveContentEntry,
} from "../documents/content-entries";
import {
  getLayoutForTemplate,
  parseSpecJson,
  publishLayout,
  saveLayout,
  specToJson,
} from "../documents/layout-entries";
import { mintRichTextCollabTicket } from "./collab/collab-api";
import { richTextCollabTicketStatePath } from "./collab/rich-text-collab-state";

export const editorActionHandlers = {
  ...contentAssetActions,

  requestRichTextCollabTicket: (async (params, setState) => {
    const { contentDocumentId, fieldKey, locale, requestId } = (params ?? {}) as {
      contentDocumentId?: string;
      fieldKey?: string;
      locale?: string;
      requestId?: string;
    };
    if (!contentDocumentId || !fieldKey || !locale || !requestId) return;
    setState(
      richTextCollabTicketStatePath(requestId),
      await mintRichTextCollabTicket({ contentDocumentId, fieldKey, locale }),
    );
  }) satisfies CatalogActionHandler,

  loadEditorLayout: (async (params) => {
    const { templateName, segment = "default" } = (params ?? {}) as {
      templateName?: string;
      segment?: string;
    };
    if (!templateName) throw new Error(visualEditorShellLabels.editorTemplateNameRequiredError);
    const row = await getLayoutForTemplate(templateName, segment);
    if (!row) {
      throw new Error(
        visualEditorShellLabels.editorLayoutNotFoundTemplate.replace(
          "{templateName}",
          templateName,
        ),
      );
    }
    void row;
  }) satisfies CatalogActionHandler,

  saveEditorLayout: (async (params) => {
    const { id, specJson, contentRef } = (params ?? {}) as {
      id?: string;
      specJson?: string;
      contentRef?: string | null;
    };
    if (!id || !specJson) {
      throw new Error(visualEditorShellLabels.editorIdSpecJsonRequiredError);
    }
    const spec = parseSpecJson(specJson);
    await saveLayout({ id, spec, contentRef });
  }) satisfies CatalogActionHandler,

  publishEditorLayout: (async (params) => {
    const { id } = (params ?? {}) as { id?: string };
    if (!id) throw new Error(visualEditorShellLabels.editorIdRequiredError);
    await publishLayout(id);
  }) satisfies CatalogActionHandler,

  loadEditorContent: (async (params) => {
    const { contentRef, locale } = (params ?? {}) as {
      contentRef?: string;
      locale?: string;
    };
    if (!contentRef) throw new Error(visualEditorShellLabels.editorContentRefRequiredError);
    const match = /^([^:]+):(.+)$/.exec(contentRef);
    if (!match?.[1] || !match[2])
      throw new Error(visualEditorShellLabels.editorInvalidContentRefError);
    const contentType = match[1];
    const entryId = match[2];
    const typeDef = await getContentType(contentType);
    if (!typeDef) {
      throw new Error(
        visualEditorShellLabels.editorContentTypeNotFoundTemplate.replace(
          "{contentType}",
          contentType,
        ),
      );
    }
    await loadEntryFields(contentType, entryId, locale);
  }) satisfies CatalogActionHandler,

  saveEditorContent: (async (params) => {
    const { contentType, id, schema, values, locale } = (params ?? {}) as {
      contentType?: string;
      id?: string;
      schema?: ContentTypeSchema;
      values?: Record<string, string>;
      locale?: string;
    };
    if (!contentType || !id || !schema || !values) {
      throw new Error(visualEditorShellLabels.editorContentSaveFieldsRequiredError);
    }
    await saveContentEntry({ contentType, id, schema, values, locale });
  }) satisfies CatalogActionHandler,

  publishEditorContent: (async (params) => {
    const { contentType, id } = (params ?? {}) as { contentType?: string; id?: string };
    if (!contentType || !id) {
      throw new Error(visualEditorShellLabels.editorContentPublishFieldsRequiredError);
    }
    // The visual editor does not hold the row revision; read it right before the explicit publish.
    const entry = await getContentEntry(contentType, id);
    await publishContentEntry(contentType, id, {
      all: true,
      expectedRevision: entry.revision,
    });
  }) satisfies CatalogActionHandler,
} satisfies Record<string, CatalogActionHandler>;

/** Parse layout spec JSON for action handlers and hooks. */
export function layoutSpecFromJson(specJson: string): Spec {
  return parseSpecJson(specJson) as unknown as Spec;
}

export function layoutSpecToJson(spec: Spec): string {
  return specToJson(spec as unknown as Record<string, unknown>);
}
