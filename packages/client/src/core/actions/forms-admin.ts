import {
  type FormAdminFieldDto,
  type FormAdminRowDto,
  type FormComputedDto,
  type FormDistributionDto,
  type FormEndingDto,
  type FormExportPresetDto,
  type FormExportPresetListDto,
  type FormExportStatusDto,
  type FormLogicTestDto,
  type FormSettingsDto,
  type FormStepDto,
  type FormSubmissionBulkActionDto,
  type FormSubmissionBulkResultDto,
  type FormSubmissionPageDto,
  type FormSubmissionRowDto,
  formAdminRowSchema,
  formAdminRowsSchema,
  formDistributionSchema,
  formExportPresetListSchema,
  formSubmissionBulkResultSchema,
  formSubmissionPageSchema,
  formsPath,
  formsRouteTable,
  tenantSettingsRouteTable,
  type UploadUsageDto,
} from "@noname/contracts";
import { apiFetchDataParsed, apiFetchText, apiFetchVoid } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";
import { presetKeyFromName } from "../components/forms/export-preset-model";
import {
  type SubmissionListFilter,
  submissionListQuery,
} from "../components/forms/submission-filter";
import { fetchUploadUsage } from "../forms-api";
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

export type FormDistribution = FormDistributionDto;

export type FormExportPreset = FormExportPresetDto;

export type FormExportStatus = FormExportStatusDto;

export type FormExportPresetList = FormExportPresetListDto;

export type FormSubmissionBulkAction = FormSubmissionBulkActionDto;

export type FormSubmissionBulkResult = FormSubmissionBulkResultDto;

/** The tenant's stored bytes against the cap (`forms.upload.usage`), for the retention panel. */
export type UploadUsage = UploadUsageDto;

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
  filter: SubmissionListFilter = {},
): Promise<void> {
  setState(STATE.submissionsLoading, true);
  setState(STATE.submissionsError, null);
  try {
    // One query builder for the whole surface: status, search and the date window are composed in
    // `submission-filter.ts` so the panel cannot send a shape the route refuses (an empty `q`, a reversed range).
    const page = await apiFetchDataParsed(
      `${formsPath(formsRouteTable.submissions, { formId })}${submissionListQuery(filter)}`,
      formSubmissionPageSchema,
    );
    setState(STATE.submissions, page);
  } catch (cause) {
    setState(
      STATE.submissionsError,
      cause instanceof Error ? cause.message : "Failed to load submissions",
    );
    setState(STATE.submissions, {
      items: [],
      nextBefore: null,
      counts: { total: 0, submitted: 0, partial: 0, spam: 0, awaiting_payment: 0, paid: 0 },
      retention: {
        rows: 0,
        archived: 0,
        oldestAt: null,
        nextPurgeAt: null,
        retentionDays: null,
      },
      definitions: {},
    });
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
    const { id, ...definition } = (params ?? {}) as FormDefinitionSaveBody;
    setState(STATE.notice, null);
    try {
      await apiFetchDataParsed(
        formsPath(formsRouteTable.update, { formId: String(id ?? "") }),
        formAdminRowSchema,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          // The panel builds this body from the draft (`saveBody`); the action forwards it untouched. There is no
          // second normaliser between the editor and the wire, so a section cannot be added or dropped in transit.
          body: JSON.stringify(definition),
        },
      );
      setState(STATE.notice, "saved");
      await loadForms(setState);
    } catch (cause) {
      setState(STATE.error, cause instanceof Error ? cause.message : "Save failed");
    }
  }) satisfies CatalogActionHandler,

  publishFormAdmin: (async (params, setState) => {
    const { id: rawId, ...definition } = (params ?? {}) as Partial<FormDefinitionSaveBody>;
    const id = String(rawId ?? "");
    if (!id) return;
    setState(STATE.notice, null);
    try {
      // Save first when the editor supplied a draft: "Publish" must never ship the previous revision silently.
      if (definition.fields) {
        await apiFetchDataParsed(
          formsPath(formsRouteTable.update, { formId: id }),
          formAdminRowSchema,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(definition),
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
    const { formId, status, q, from, to, cursor, limit } = params as {
      formId?: string;
      status?: string;
      q?: string;
      from?: string;
      to?: string;
      cursor?: string;
      limit?: number;
    };
    if (!formId) return;
    await loadSubmissions(setState, formId, {
      ...(status ? { status } : {}),
      ...(q ? { q } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(cursor ? { cursor } : {}),
      ...(limit === undefined ? {} : { limit }),
    });
  }) satisfies CatalogActionHandler,

  /**
   * One bulk call for the selection (RFC-FORM-003 §6), then a reload of the same filtered page the operator was
   * looking at: after "mark spam" the rows must leave the list they were filtered to, and a stale page would show
   * them still sitting there as if nothing happened.
   */
  bulkFormSubmissionsAdmin: (async (params, setState) => {
    const { formId, action, ids, filter } = params as {
      formId?: string;
      action?: FormSubmissionBulkActionDto;
      ids?: string[];
      filter?: { status?: string; q?: string; from?: string; to?: string };
    };
    const id = String(formId ?? "");
    if (!id || !action || !ids || ids.length === 0) return;
    setState(STATE.bulkLoading, true);
    setState(STATE.bulkError, null);
    setState(STATE.bulkResult, null);
    try {
      const result = await apiFetchDataParsed(
        formsPath(formsRouteTable.bulkSubmissions, { formId: id }),
        formSubmissionBulkResultSchema,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, ids }),
        },
      );
      setState(STATE.bulkResult, result);
    } catch (cause) {
      setState(STATE.bulkError, cause instanceof Error ? cause.message : "Bulk action failed");
    } finally {
      setState(STATE.bulkLoading, false);
      await loadSubmissions(setState, id, filter ?? {});
    }
  }) satisfies CatalogActionHandler,

  /** The tenant's storage usage for the retention panel. A refusal (no upload storage) is shown, not hidden. */
  loadFormStorageUsageAdmin: (async (_params, setState) => {
    setState(STATE.usageError, null);
    try {
      setState(STATE.usage, await fetchUploadUsage());
    } catch (cause) {
      setState(STATE.usage, null);
      setState(
        STATE.usageError,
        cause instanceof Error ? cause.message : "Could not read storage usage",
      );
    }
  }) satisfies CatalogActionHandler,

  /**
   * Saves the form's completed-retention window (RFC-FORM-003 §5.2 rule 4, §6).
   *
   * The whole `settings` object is sent, not just the one key: the API replaces the settings map, so a patch would
   * drop every other setting the form declared (the same read-modify-write the editor performs — there is no second
   * merge rule). An empty `days` **removes** the key, which means "inherit the deployment default".
   */
  saveFormRetentionAdmin: (async (params, setState) => {
    const { formId, settings, days, filter } = params as {
      formId?: string;
      settings?: Record<string, unknown>;
      days?: number | null;
      filter?: { status?: string; q?: string; from?: string; to?: string };
    };
    const id = String(formId ?? "");
    if (!id) return;
    setState(STATE.retentionSaved, false);
    setState(STATE.retentionError, null);
    try {
      const next = { ...(settings ?? {}) };
      if (days === null || days === undefined) delete next.retentionDays;
      else next.retentionDays = days;
      await apiFetchDataParsed(
        formsPath(formsRouteTable.update, { formId: id }),
        formAdminRowSchema,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ settings: next }),
        },
      );
      setState(STATE.retentionSaved, true);
      // Reload both: the list row carries the definition (the editor's copy), and the page carries the retention
      // summary the panel displays — a save that leaves the old number on screen reads as if it did nothing.
      await loadForms(setState);
      await loadSubmissions(setState, id, filter ?? {});
    } catch (cause) {
      setState(
        STATE.retentionError,
        cause instanceof Error ? cause.message : "Could not save the retention window",
      );
    }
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
    const { formId, preset } = params as { formId?: string; preset?: string };
    const id = String(formId ?? "");
    if (!id) return;
    try {
      // The preset is resolved **server-side** (columns + filter in one request); the panel only names it. A query
      // built here would be a second definition of what the preset means.
      const query = preset ? `?preset=${encodeURIComponent(preset)}` : "";
      const text = await apiFetchText(`${formsPath(formsRouteTable.csv, { formId: id })}${query}`);
      // The preset travels with the text so the saved file is named like the one the route would serve directly
      // (`form-<id>-<preset>.csv`): two exports of the same form must be distinguishable on disk.
      setState(STATE.csv, { formId: id, text, ...(preset ? { preset } : {}) });
    } catch (cause) {
      setState(STATE.submissionsError, cause instanceof Error ? cause.message : "Export failed");
    }
  }) satisfies CatalogActionHandler,

  /** The distribution descriptor for a published form: three entry points, their snippets, and the QR target. */
  loadFormShareAdmin: (async (params, setState) => {
    const formId = String((params as { formId?: string }).formId ?? "");
    if (!formId) return;
    setState(STATE.shareLoading, true);
    setState(STATE.shareError, null);
    setState(STATE.share, null);
    try {
      const distribution = await apiFetchDataParsed(
        formsPath(formsRouteTable.distribution, { formId }),
        formDistributionSchema,
      );
      setState(STATE.share, distribution);
      // The QR route answers `image/svg+xml`, so it is read as text and rendered as a data URI — no second request
      // per entry point and no `<img src>` that would need the API to be same-origin with the admin.
      const qr = await apiFetchText(
        `${formsPath(formsRouteTable.distributionQr, { formId })}?target=canonical`,
      );
      setState(STATE.qr, qr);
    } catch (cause) {
      setState(
        STATE.shareError,
        cause instanceof Error ? cause.message : "Failed to load the share links",
      );
    } finally {
      setState(STATE.shareLoading, false);
    }
  }) satisfies CatalogActionHandler,

  loadFormExportPresetsAdmin: (async (params, setState) => {
    const formId = String((params as { formId?: string }).formId ?? "");
    if (!formId) return;
    setState(STATE.presetsError, null);
    try {
      const list = await apiFetchDataParsed(
        formsPath(formsRouteTable.exportPresets, { formId }),
        formExportPresetListSchema,
      );
      setState(STATE.presets, list.presets);
    } catch (cause) {
      // A failed load must be visible: an operator who cannot see the list must not believe they are editing it. The
      // save below is an upsert by key, so it cannot delete what this request never returned.
      setState(
        STATE.presetsError,
        cause instanceof Error
          ? `${cause.message} — saved presets may be incomplete; reload before editing them`
          : "Failed to load export presets",
      );
      setState(STATE.presets, []);
    }
  }) satisfies CatalogActionHandler,

  saveFormExportPresetAdmin: (async (params, setState) => {
    const { formId, name, columns, statuses, from, to, lastDays } = params as {
      formId?: string;
      name?: string;
      columns?: "all" | "contact";
      statuses?: string[];
      from?: string;
      to?: string;
      lastDays?: number;
    };
    const id = String(formId ?? "");
    const label = String(name ?? "").trim();
    if (!id || !label) return;
    const key = presetKeyFromName(label);
    const range =
      from || to
        ? { ...(from ? { from } : {}), ...(to ? { to } : {}) }
        : lastDays && Number.isFinite(lastDays)
          ? { lastDays }
          : undefined;
    const preset: FormExportPreset = {
      key,
      name: label,
      columns: columns === "contact" ? "contact" : "all",
      ...(statuses && statuses.length > 0 ? { statuses: statuses as FormExportStatus[] } : {}),
      ...(range ? { range } : {}),
    };
    try {
      // One preset per request, by key: an upsert cannot delete the presets a failed list load never showed.
      const saved = await apiFetchDataParsed(
        formsPath(formsRouteTable.saveExportPreset, { formId: id, key }),
        formExportPresetListSchema,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(preset),
        },
      );
      setState(STATE.presets, saved.presets);
      setState(STATE.presetsError, null);
      setState(STATE.notice, "savedPreset");
    } catch (cause) {
      setState(
        STATE.submissionsError,
        cause instanceof Error ? cause.message : "Save preset failed",
      );
    }
  }) satisfies CatalogActionHandler,

  deleteFormExportPresetAdmin: (async (params, setState) => {
    const { formId, key } = params as { formId?: string; key?: string };
    const id = String(formId ?? "");
    if (!id || !key) return;
    try {
      const saved = await apiFetchDataParsed(
        formsPath(formsRouteTable.deleteExportPreset, { formId: id, key }),
        formExportPresetListSchema,
        { method: "DELETE" },
      );
      setState(STATE.presets, saved.presets);
      setState(STATE.notice, "deletedPreset");
    } catch (cause) {
      setState(
        STATE.submissionsError,
        cause instanceof Error ? cause.message : "Delete preset failed",
      );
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

/** What the panel sends when it saves a draft: the whole definition. */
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
