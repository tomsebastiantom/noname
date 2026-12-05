import {
  type FormAdminFieldDto,
  type FormAdminRowDto,
  type FormComputedDto,
  type FormEndingDto,
  type FormLogicTestDto,
  type FormSettingsDto,
  type FormStepDto,
  type FormSubmissionPageDto,
  type FormSubmissionRowDto,
  formAdminRowSchema,
  formAdminRowsSchema,
  formSubmissionPageSchema,
  formsPath,
  formsRouteTable,
  tenantSettingsRouteTable,
} from "@noname/contracts";
import { apiFetchDataParsed, apiFetchText, apiFetchVoid } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler } from "./types";

/**
 * Forms admin actions — the panel's only way to the API (no `fetch` in a catalog component).
 *
 * Every mutation re-loads the list, because the list is what the operator reasons about: status, revision, and
 * whether the published contract matches the draft.
 */
const STATE = ADMIN_STATE.forms;

export type FormAdminRow = FormAdminRowDto;

export type FormAdminField = FormAdminFieldDto;

export type FormSubmissionRow = FormSubmissionRowDto;

export type FormSubmissionPage = FormSubmissionPageDto;

async function loadForms(setState: (path: string, value: unknown) => void): Promise<void> {
  setState(STATE.loading, true);
  setState(STATE.error, null);
  try {
    const rows = await apiFetchDataParsed(formsRouteTable.list.path, formAdminRowsSchema);
    setState(STATE.list, rows);
  } catch (cause) {
    setState(STATE.error, cause instanceof Error ? cause.message : "Failed to load forms");
    setState(STATE.list, []);
  } finally {
    setState(STATE.loading, false);
  }
}

async function loadSubmissions(
  setState: (path: string, value: unknown) => void,
  formId: string,
  status?: string,
): Promise<void> {
  setState(STATE.submissionsLoading, true);
  setState(STATE.submissionsError, null);
  try {
    const query = status ? `?status=${encodeURIComponent(status)}` : "";
    const page = await apiFetchDataParsed(
      `${formsPath(formsRouteTable.submissions, { formId })}${query}`,
      formSubmissionPageSchema,
    );
    setState(STATE.submissions, page);
  } catch (cause) {
    setState(
      STATE.submissionsError,
      cause instanceof Error ? cause.message : "Failed to load submissions",
    );
    setState(STATE.submissions, { items: [], nextBefore: null, definitions: {} });
  } finally {
    setState(STATE.submissionsLoading, false);
  }
}

/** Locales enabled for this tenant, so the editor can offer a translation input per language. */
async function loadLocales(setState: (path: string, value: unknown) => void): Promise<void> {
  try {
    const settings = await apiFetchDataParsed(
      tenantSettingsRouteTable.tenantSettings.path,
      tenantSettingsRouteTable.tenantSettings.response,
    );
    setState(STATE.locales, settings.locales);
  } catch {
    setState(STATE.locales, []);
  }
}

export const formsAdminActions = {
  loadFormsAdmin: (async (_params, setState) => {
    await Promise.all([loadForms(setState), loadLocales(setState)]);
  }) satisfies CatalogActionHandler,

  createFormAdmin: (async (params, setState) => {
    const title = String((params as { title?: string }).title ?? "").trim();
    if (!title) return;
    setState(STATE.notice, null);
    try {
      await apiFetchDataParsed(formsRouteTable.create.path, formAdminRowSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, fields: defaultFieldsFor(title) }),
      });
      await loadForms(setState);
    } catch (cause) {
      setState(STATE.error, cause instanceof Error ? cause.message : "Create failed");
    }
  }) satisfies CatalogActionHandler,

  saveFormAdmin: (async (params, setState) => {
    const body = params as FormDefinitionSaveBody;
    setState(STATE.notice, null);
    try {
      await apiFetchDataParsed(
        formsPath(formsRouteTable.update, { formId: body.id }),
        formAdminRowSchema,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(definitionBody(body)),
        },
      );
      setState(STATE.notice, "saved");
      await loadForms(setState);
    } catch (cause) {
      setState(STATE.error, cause instanceof Error ? cause.message : "Save failed");
    }
  }) satisfies CatalogActionHandler,

  publishFormAdmin: (async (params, setState) => {
    const body = (params ?? {}) as Partial<FormDefinitionSaveBody>;
    const id = String(body.id ?? "");
    if (!id) return;
    setState(STATE.notice, null);
    try {
      // Save first when the editor supplied a draft: "Publish" must never ship the previous revision silently.
      if (body.fields) {
        await apiFetchDataParsed(
          formsPath(formsRouteTable.update, { formId: id }),
          formAdminRowSchema,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(definitionBody({ ...body, id })),
          },
        );
      }
      await apiFetchDataParsed(
        formsPath(formsRouteTable.publish, { formId: id }),
        formAdminRowSchema,
        {
          method: "POST",
        },
      );
      setState(STATE.notice, "published");
      await loadForms(setState);
    } catch (cause) {
      // The publish gate is a server rule: report its message verbatim (identifying field, consent, logic, fixtures).
      setState(STATE.error, cause instanceof Error ? cause.message : "Publish failed");
    }
  }) satisfies CatalogActionHandler,

  archiveFormAdmin: (async (params, setState) => {
    const id = String((params as { id?: string }).id ?? "");
    if (!id) return;
    setState(STATE.notice, null);
    try {
      await apiFetchDataParsed(
        formsPath(formsRouteTable.archive, { formId: id }),
        formAdminRowSchema,
        {
          method: "POST",
        },
      );
      setState(STATE.notice, "archived");
      await loadForms(setState);
    } catch (cause) {
      setState(STATE.error, cause instanceof Error ? cause.message : "Archive failed");
    }
  }) satisfies CatalogActionHandler,

  loadFormSubmissionsAdmin: (async (params, setState) => {
    const { formId, status } = params as { formId?: string; status?: string };
    if (!formId) return;
    await loadSubmissions(setState, formId, status);
  }) satisfies CatalogActionHandler,

  deleteFormSubmissionAdmin: (async (params, setState) => {
    const { formId, submissionId } = params as { formId?: string; submissionId?: string };
    if (!formId || !submissionId) return;
    try {
      await apiFetchVoid(formsPath(formsRouteTable.deleteSubmission, { submissionId }), {
        method: "DELETE",
      });
      setState(STATE.notice, "deleted");
      await loadSubmissions(setState, formId);
    } catch (cause) {
      setState(STATE.submissionsError, cause instanceof Error ? cause.message : "Delete failed");
    }
  }) satisfies CatalogActionHandler,

  exportFormSubmissionsAdmin: (async (params, setState) => {
    const formId = String((params as { formId?: string }).formId ?? "");
    if (!formId) return;
    try {
      const text = await apiFetchText(formsPath(formsRouteTable.csv, { formId }));
      setState(STATE.csv, { formId, text });
    } catch (cause) {
      setState(STATE.submissionsError, cause instanceof Error ? cause.message : "Export failed");
    }
  }) satisfies CatalogActionHandler,
};

/**
 * A new form starts with the fields that make it publishable: one identifying field and a consent block.
 * The operator can change them; the point is that the default already passes the gate.
 */
function defaultFieldsFor(title: string): FormAdminField[] {
  const purpose =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .slice(0, 40) || "marketing";
  return [
    { key: "name", type: "text", label: "Name" },
    { key: "email", type: "email", label: "Email", required: true },
    {
      key: "consent",
      type: "consent",
      label: "I agree to be contacted by email.",
      consent: { purpose, version: "v1" },
    },
  ];
}

/** What the editor sends when it saves a draft. Every section travels: an omitted one is a deleted one. */
interface FormDefinitionSaveBody {
  id: string;
  title?: string;
  description?: string | null;
  fields?: FormAdminField[];
  settings?: FormSettingsDto;
  steps?: FormStepDto[];
  endings?: FormEndingDto[];
  computed?: FormComputedDto[];
  logicTests?: FormLogicTestDto[];
}

/** The PUT body for one definition. */
function definitionBody(body: FormDefinitionSaveBody): Record<string, unknown> {
  return {
    title: body.title,
    description: body.description ?? null,
    fields: body.fields,
    settings: body.settings ?? {},
    steps: body.steps ?? [],
    endings: body.endings ?? [],
    computed: body.computed ?? [],
    logicTests: body.logicTests ?? [],
  };
}
