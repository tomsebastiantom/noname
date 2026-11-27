import { apiFetchData, apiFetchText, apiFetchVoid } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler } from "./types";

/**
 * Forms admin actions — the panel's only way to the API (no `fetch` in a catalog component).
 *
 * Every mutation re-loads the list, because the list is what the operator reasons about: status, revision, and
 * whether the published contract matches the draft.
 */
const STATE = ADMIN_STATE.forms;

export interface FormAdminRow {
  id: string;
  slug: string;
  status: "draft" | "published" | "archived";
  revision: number;
  definition: {
    title: string;
    description?: string | null;
    fields: FormAdminField[];
    settings?: Record<string, unknown>;
  };
  updatedAt: string;
}

export interface FormAdminField {
  key: string;
  type: string;
  /** A plain string, or a locale map (`{ "en": "Email", "fr": "Courriel" }`). */
  label: string | Record<string, string>;
  required?: boolean;
  helper?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
  constraints?: Record<string, unknown>;
  consent?: { purpose: string; version: string; policyHref?: string };
}

export interface FormSubmissionRow {
  id: string;
  formId: string;
  formVersion: number;
  status: string;
  createdAt: string;
  data: Record<string, unknown>;
  consentVersion: string | null;
  clientKey: string | null;
}

export interface FormSubmissionPage {
  items: FormSubmissionRow[];
  nextBefore: string | null;
  /** Field labels per form revision, keyed `${formId}:${formVersion}` - the contract each row was checked against. */
  definitions: Record<
    string,
    { title: string; fields: { key: string; label: string; type: string }[] }
  >;
}

async function loadForms(setState: (path: string, value: unknown) => void): Promise<void> {
  setState(STATE.loading, true);
  setState(STATE.error, null);
  try {
    const rows = await apiFetchData<FormAdminRow[]>("/api/forms");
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
    const page = await apiFetchData<FormSubmissionPage>(
      `/api/forms/${encodeURIComponent(formId)}/submissions${query}`,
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
    const settings = await apiFetchData<{ locales?: string[] }>(
      "/api/documents/tenant_settings/default",
    );
    setState(STATE.locales, settings?.locales ?? []);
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
      await apiFetchData("/api/forms", {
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
    const body = params as {
      id: string;
      title: string;
      description: string | null;
      fields: FormAdminField[];
      settings: Record<string, unknown>;
    };
    setState(STATE.notice, null);
    try {
      await apiFetchData(`/api/forms/${encodeURIComponent(body.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: body.title,
          description: body.description,
          fields: body.fields,
          settings: body.settings,
        }),
      });
      setState(STATE.notice, "saved");
      await loadForms(setState);
    } catch (cause) {
      setState(STATE.error, cause instanceof Error ? cause.message : "Save failed");
    }
  }) satisfies CatalogActionHandler,

  publishFormAdmin: (async (params, setState) => {
    const body = (params ?? {}) as {
      id?: string;
      title?: string;
      description?: string | null;
      fields?: FormAdminField[];
      settings?: Record<string, unknown>;
    };
    const id = String(body.id ?? "");
    if (!id) return;
    setState(STATE.notice, null);
    try {
      // Save first when the editor supplied a draft: "Publish" must never ship the previous revision silently.
      if (body.fields) {
        await apiFetchData(`/api/forms/${encodeURIComponent(id)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: body.title,
            description: body.description ?? null,
            fields: body.fields,
            settings: body.settings ?? {},
          }),
        });
      }
      await apiFetchData(`/api/forms/${encodeURIComponent(id)}/publish`, { method: "POST" });
      setState(STATE.notice, "published");
      await loadForms(setState);
    } catch (cause) {
      // The publish gate is a server rule: report its message verbatim (identifying field, consent, …).
      setState(STATE.error, cause instanceof Error ? cause.message : "Publish failed");
    }
  }) satisfies CatalogActionHandler,

  archiveFormAdmin: (async (params, setState) => {
    const id = String((params as { id?: string }).id ?? "");
    if (!id) return;
    setState(STATE.notice, null);
    try {
      await apiFetchData(`/api/forms/${encodeURIComponent(id)}/archive`, { method: "POST" });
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
      await apiFetchVoid(`/api/forms/submissions/${encodeURIComponent(submissionId)}`, {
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
      const text = await apiFetchText(`/api/forms/${encodeURIComponent(formId)}/submissions.csv`);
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
