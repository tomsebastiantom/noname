import {
  type FormAdminFieldDto,
  type FormAdminRowDto,
  type FormComputedDto,
  type FormDefinitionDto,
  type FormDistributionDto,
  type FormEndingDto,
  type FormExportPresetDto,
  type FormExportPresetListDto,
  type FormExportStatusDto,
  type FormLogicTestDto,
  type FormSettingsDto,
  type FormStepDto,
  type FormSubmissionPageDto,
  type FormSubmissionRowDto,
  formAdminRowSchema,
  formAdminRowsSchema,
  formDistributionSchema,
  formExportPresetListSchema,
  formSubmissionPageSchema,
  formsPath,
  formsRouteTable,
  tenantSettingsRouteTable,
} from "@noname/contracts";
import {
  aiGenerationRouteTable,
  type FormGenerationContextDto,
  type FormPatchDto,
  type GeneratedFormDefinitionDto,
} from "@noname/contracts/ai";
import {
  ApiFailureError,
  apiFetchDataParsed,
  apiFetchText,
  apiFetchVoid,
  formatApiError,
} from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";
import { presetKeyFromName } from "../components/forms/export-preset-model";
import {
  applyFormPatchOperations,
  FormPatchApplicationError,
  formPatchDigest,
} from "./forms-ai-model";
import type { CatalogActionHandler } from "./types";

/**
 * Forms admin actions — the panel's only way to the API (no `fetch` in a catalog component).
 *
 * Every mutation re-loads the list, because the list is what the operator reasons about: status, revision, and
 * whether the published contract matches the draft.
 */
const STATE = ADMIN_STATE.forms;

/**
 * The AI authoring surface's $state (RFC-FORM-004 A3).
 *
 * Declared here rather than in `admin-state.ts` because the writers are this module: a path string that
 * lives next to every `setState` that uses it cannot drift, and the panel imports the same constants.
 */
export const FORMS_AI_STATE = {
  /** The parsed `generatedFormSchema` the panel renders; null while none was requested. */
  proposal: "/admin/forms/ai/proposal",
  /** A named failure (`code`, `message`, `status`) — never a bare string, because the surface shows the code. */
  error: "/admin/forms/ai/error",
  loading: "/admin/forms/ai/loading",
  /** The row the apply call wrote, so the panel can open it in the editor; consumed and cleared. */
  applied: "/admin/forms/ai/applied",
} as const;

/**
 * A failure with its server code intact.
 *
 * The AI routes answer `FORM_PROMPT_REJECTED`, `FORM_GENERATION_INVALID` (422) and
 * `AI_PROVIDER_UNAVAILABLE` (503); the patch path answers `FORM_PATCH_STALE` (409) and
 * `FORM_PATCH_INVALID` (422). The operator needs the code, not a paraphrase: "unavailable" has a
 * designed fallback (templates) and "rejected" does not.
 */
export interface FormAiError {
  code: string;
  message: string;
  status: number;
}

function aiErrorFrom(cause: unknown): FormAiError {
  if (cause instanceof ApiFailureError) {
    return { code: cause.code, message: formatApiError(cause), status: cause.status };
  }
  return {
    code: "CLIENT_ERROR",
    message: formatApiError(cause),
    status: 0,
  };
}

export type FormAdminRow = FormAdminRowDto;

export type FormAdminField = FormAdminFieldDto;

export type FormSubmissionRow = FormSubmissionRowDto;

export type FormSubmissionPage = FormSubmissionPageDto;

export type FormDistribution = FormDistributionDto;

export type FormExportPreset = FormExportPresetDto;

export type FormExportStatus = FormExportStatusDto;

export type FormExportPresetList = FormExportPresetListDto;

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
    setState(STATE.submissions, {
      items: [],
      nextBefore: null,
      counts: { total: 0, submitted: 0, partial: 0, spam: 0, awaiting_payment: 0, paid: 0 },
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

  /**
   * `POST /api/ai/generate-form` — the prompt, and the current draft when regenerating (RFC-FORM-004 A1).
   *
   * The response is parsed by the contract (`generatedFormSchema`) before it reaches state, so the panel
   * can never render a proposal that was not the wire's shape (CON-01). The request carries only the
   * closed context (RFC §4): the description, the tenant's locales, the enabled vertical and an optional
   * field-type allowlist — never tenant data, and never a checkout claim (the server owns that, L14 D12).
   */
  generateFormDraftAdmin: (async (params, setState) => {
    const { prompt, context, base } = (params ?? {}) as {
      prompt?: string;
      context?: FormGenerationContextDto;
      base?: FormDefinitionDto;
    };
    const text = String(prompt ?? "").trim();
    if (!text) return;
    setState(STATE.notice, null);
    setState(FORMS_AI_STATE.error, null);
    setState(FORMS_AI_STATE.proposal, null);
    setState(FORMS_AI_STATE.loading, true);
    try {
      const proposal = await apiFetchDataParsed(
        aiGenerationRouteTable.generateForm.path,
        aiGenerationRouteTable.generateForm.response,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: text,
            ...(base ? { base } : {}),
            ...(context ? { context } : {}),
          }),
        },
      );
      setState(FORMS_AI_STATE.proposal, proposal);
    } catch (cause) {
      setState(FORMS_AI_STATE.error, aiErrorFrom(cause));
    } finally {
      setState(FORMS_AI_STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,

  /**
   * Applies a definition proposal (or a starter template) as a **draft** through the ordinary
   * `POST /api/forms` (L14 D2: the proposal never has a write path of its own, and this route runs the
   * normal validation and publish gate).
   *
   * The body is forwarded as the parsed definition: it is already `GeneratedFormDefinitionDto` (no
   * `settings`, `presentation` or `logicTests` — what a model may not author), so the created draft keeps
   * the operator's distribution defaults rather than inheriting a model's opinion of them.
   */
  applyGeneratedFormAdmin: (async (params, setState) => {
    const definition = (params as { definition?: GeneratedFormDefinitionDto }).definition;
    if (!definition) return;
    setState(STATE.notice, null);
    setState(FORMS_AI_STATE.error, null);
    try {
      const created = await apiFetchDataParsed(formsRouteTable.create.path, formAdminRowSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(definition),
      });
      setState(FORMS_AI_STATE.applied, created);
      setState(FORMS_AI_STATE.proposal, null);
      setState(STATE.notice, "generatedDraft");
      await loadForms(setState);
    } catch (cause) {
      setState(FORMS_AI_STATE.error, aiErrorFrom(cause));
    }
  }) satisfies CatalogActionHandler,

  /**
   * Applies a **regeneration** to the draft it was derived from, then saves that draft.
   *
   * The guard is the point (RFC §3 "never overwrite edits silently"; L14 D15): the patch carries the
   * sha256 of the draft the server diffed against, and this handler recomputes the digest of the draft
   * the operator is holding *now*. A mismatch refuses before any request, with the same code the server
   * would use (`FORM_PATCH_STALE`, 409) — the UI disables Apply in that state, but the write boundary
   * must not depend on a disabled button. When the digest matches, the operations are applied to the
   * current draft (the candidate the server validated) and saved through the ordinary update route, so
   * the result still passes `validateFormDefinition` server-side.
   */
  applyGeneratedPatchAdmin: (async (params, setState) => {
    const { formId, base, patch } = (params ?? {}) as {
      formId?: string;
      base?: FormDefinitionDto;
      patch?: FormPatchDto;
    };
    if (!patch) return;
    setState(STATE.notice, null);
    setState(FORMS_AI_STATE.error, null);
    if (!formId || !base) {
      // A patch without the draft it applies to is stale by definition: there is nothing it could be
      // applied to, so the same refusal the digest check raises is the honest answer.
      setState(FORMS_AI_STATE.error, {
        code: "FORM_PATCH_STALE",
        status: 409,
        message:
          "This proposal was generated against a draft that is no longer open — regenerate it from the form you are editing.",
      } satisfies FormAiError);
      return;
    }
    let applied: FormDefinitionDto;
    try {
      if ((await formPatchDigest(base)) !== patch.baseHash) {
        setState(FORMS_AI_STATE.error, {
          code: "FORM_PATCH_STALE",
          status: 409,
          message:
            "This draft changed after the proposal was generated, so applying it would overwrite your edits — regenerate it.",
        } satisfies FormAiError);
        return;
      }
      applied = applyFormPatchOperations(base, patch);
    } catch (cause) {
      setState(
        FORMS_AI_STATE.error,
        cause instanceof FormPatchApplicationError
          ? { code: cause.code, message: cause.message, status: 422 }
          : aiErrorFrom(cause),
      );
      return;
    }
    try {
      const updated = await apiFetchDataParsed(
        formsPath(formsRouteTable.update, { formId }),
        formAdminRowSchema,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(applied),
        },
      );
      setState(FORMS_AI_STATE.applied, updated);
      setState(FORMS_AI_STATE.proposal, null);
      setState(STATE.notice, "appliedProposal");
      await loadForms(setState);
    } catch (cause) {
      // A 409 here is the future server-side stale refusal (the forms route does not accept `baseHash`
      // yet — see the lane handoff); it is surfaced with its code like any other named failure.
      setState(FORMS_AI_STATE.error, aiErrorFrom(cause));
    }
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
