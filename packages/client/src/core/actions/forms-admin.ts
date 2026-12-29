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
  type FormSubmissionBulkActionDto,
  type FormSubmissionBulkResultDto,
  type FormSubmissionPageDto,
  type FormSubmissionRowDto,
  formAdminPageSchema,
  formAdminRowSchema,
  formDistributionSchema,
  formExportPresetListSchema,
  formSubmissionBulkResultSchema,
  formSubmissionPageSchema,
  formsPath,
  formsRouteTable,
  tenantSettingsRouteTable,
  type UploadUsageDto,
} from "@noname/contracts";
import {
  aiGenerationRouteTable,
  type FormGenerationContextDto,
  type FormPatchDto,
  type GeneratedFormDefinitionDto,
} from "@noname/contracts/ai";
import { ApiFailureError, apiFetchDataParsed, apiFetchText, formatApiError } from "../../lib/api";
import { buildPageUrl } from "../../lib/pagination";
import { ADMIN_STATE } from "../admin-state";
import { presetKeyFromName } from "../components/forms/export-preset-model";
import {
  type SubmissionListFilter,
  submissionListQuery,
} from "../components/forms/submission-filter";
import { fetchUploadUsage } from "../forms-api";
import { ActionPager, applyPagerQuery, pageCursors } from "./action-pager";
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

/** The AI authoring view's state, part of the panel's registry (`ADMIN_STATE.forms.ai`). */
const AI = STATE.ai;

/**
 * The code for "a write arrived without saying which form it writes".
 *
 * A form id is not optional metadata: it is the row the write addresses. Returning quietly on a missing one is how a
 * Publish click became a no-op nobody could see (walk-b DEF-WB-3), so the refusal is a named, visible error in the
 * panel's own alert — the same surface (and the same role) a server refusal uses, and one an operator can quote.
 */
export const FORM_ID_MISSING = "FORM_ID_MISSING";

/**
 * Refuses a save/publish with no form id, loudly.
 *
 * This is a client defect, not a server one: the panel had the id and did not send it. There is nothing to retry with,
 * so the honest answer is an error the operator sees rather than a request to `/api/forms/` that can only 404 (save)
 * or a click that does nothing at all (publish).
 */
function refuseMissingFormId(
  setState: (path: string, value: unknown) => void,
  operation: "save" | "publish",
): void {
  setState(STATE.notice, null);
  setState(
    STATE.error,
    `${FORM_ID_MISSING}: ${operation} needs the form's id and the editor sent none — reopen the form and try again.`,
  );
}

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

/**
 * The digest of a **stored** draft, read through the ordinary get route.
 *
 * Used twice, for the same reason: a regeneration is applied to a document that a collaborator, another
 * tab or the same operator can save between the generation and the apply. The generation records the
 * digest of the stored row (`baseline`); the apply re-reads it and refuses on a mismatch, because saving
 * our applied document over that row would **revert** the other change — field edits and the operator's
 * distribution `settings` (L14 D10) alike.
 *
 * `null` when the row cannot be read: the caller must not treat that as "unchanged" (fail closed).
 */
async function storedDraftDigest(formId: string): Promise<string | null> {
  try {
    const row = await apiFetchDataParsed(
      formsPath(formsRouteTable.get, { formId }),
      formAdminRowSchema,
    );
    return await formPatchDigest(row.definition);
  } catch {
    return null;
  }
}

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

type FormsListQuery = Record<string, never>;

/** The submissions pager query: the applied filters + page size, never a cursor. */
type SubmissionsQuery = { formId: string } & Omit<SubmissionListFilter, "cursor">;

type SubmissionExtras = Pick<FormSubmissionPage, "counts" | "retention" | "definitions">;

/** Domain extras stay beside the shared `{items,nextCursor}` page rather than driving navigation. */
let submissionExtras: (SubmissionExtras & { formId: string }) | null = null;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function submissionsQueryFromParams(
  params: Record<string, unknown> | undefined,
  formId: string,
): SubmissionsQuery {
  const { status, q, from, to, tag, limit } = (params ?? {}) as {
    status?: string;
    q?: string;
    from?: string;
    to?: string;
    tag?: string;
    limit?: number;
  };
  return {
    formId,
    ...(status ? { status } : {}),
    ...(q ? { q } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(tag ? { tag } : {}),
    ...(limit !== undefined ? { limit } : {}),
  };
}

function submissionsQueryFromFilter(
  formId: string,
  filter: SubmissionListFilter | undefined,
): SubmissionsQuery {
  const { cursor: _cursor, ...query } = filter ?? {};
  return { formId, ...query };
}

/**
 * The forms list pager. `CursorPager` owns the cursor history, generation/abort guard and
 * preserve-on-failure state; the mirror only writes the state the component displays.
 */
const formsPager = new ActionPager<FormAdminRow, FormsListQuery>(
  async ({ cursor, limit, signal }) => {
    const page = await apiFetchDataParsed(
      buildPageUrl(
        formsRouteTable.list.path,
        {
          ...(limit !== undefined ? { limit } : {}),
          ...(cursor !== null ? { cursor } : {}),
        },
        {},
      ),
      formAdminPageSchema,
      signal ? { signal } : {},
    );
    return { items: page.items, nextCursor: page.nextCursor };
  },
  (state, setState) => {
    setState(STATE.list, [...state.items]);
    setState(STATE.listNextCursor, state.nextCursor);
    setState(STATE.listCursors, pageCursors(state));
    setState(STATE.loading, state.loading);
    setState(STATE.listError, state.error ? messageOf(state.error) : null);
  },
);

/**
 * The submissions pager. A form/filter/sort/limit change is a new query and resets to page one;
 * a failed Next/Previous/reload keeps the rows and cursor history the operator is looking at.
 */
const submissionsPager = new ActionPager<FormSubmissionRow, SubmissionsQuery>(
  async ({ query, cursor, limit, signal }) => {
    const { formId, limit: queryLimit, ...filter } = query;
    // One query builder for the whole surface: status, search and the date window are composed in
    // `submission-filter.ts` so the panel cannot send a shape the route refuses (an empty `q`, a reversed range).
    const page = await apiFetchDataParsed(
      `${formsPath(formsRouteTable.submissions, { formId })}${submissionListQuery({
        ...filter,
        ...(limit !== undefined
          ? { limit }
          : queryLimit !== undefined
            ? { limit: queryLimit }
            : {}),
        ...(cursor !== null ? { cursor } : {}),
      })}`,
      formSubmissionPageSchema,
      signal ? { signal } : {},
    );
    submissionExtras = {
      formId,
      counts: page.counts,
      retention: page.retention,
      definitions: page.definitions,
    };
    return { items: page.items, nextCursor: page.nextCursor };
  },
  (state, setState) => {
    const extras = submissionExtras?.formId === state.query.formId ? submissionExtras : null;
    setState(
      STATE.submissions,
      extras
        ? {
            items: [...state.items],
            nextCursor: state.nextCursor,
            counts: extras.counts,
            retention: extras.retention,
            definitions: extras.definitions,
          }
        : null,
    );
    setState(STATE.submissionsCursors, pageCursors(state));
    setState(STATE.submissionsLoading, state.loading);
    setState(STATE.submissionsError, state.error ? messageOf(state.error) : null);
  },
);

/** Reload the current forms page; a failure keeps the current rows/history and exposes the error. */
async function reloadForms(setState: (path: string, value: unknown) => void): Promise<void> {
  const current = formsPager.current;
  if (current) {
    formsPager.attach(setState, current.getState().query);
    await current.reload();
    return;
  }
  const pager = formsPager.attach(setState, {});
  await applyPagerQuery(pager, {}, "restart");
}

/** Reload the current submissions page, or load its first page when no pager is attached yet. */
async function reloadSubmissions(
  setState: (path: string, value: unknown) => void,
  query?: SubmissionsQuery,
): Promise<void> {
  const current = submissionsPager.current;
  if (current) {
    submissionsPager.attach(setState, current.getState().query);
    await current.reload();
    return;
  }
  if (!query) return;
  const pager = submissionsPager.attach(setState, query);
  await applyPagerQuery(pager, query, "restart");
}

/** Test-only reset of the module-scoped pagers between action tests. */
export function resetFormsAdminPagersForTests(): void {
  formsPager.reset();
  submissionsPager.reset();
  submissionExtras = null;
}

/** Locales enabled for this tenant, so the editor can offer a translation input per language. */
async function loadLocales(setState: (path: string, value: unknown) => void): Promise<void> {
  try {
    const settings = await apiFetchDataParsed(
      tenantSettingsRouteTable.tenantSettings.path,
      tenantSettingsRouteTable.tenantSettings.response,
    );
    setState(STATE.locales, settings.locales);
    setState(STATE.defaultLocale, settings.defaultLocale || settings.locales[0] || "en");
  } catch {
    setState(STATE.locales, []);
    setState(STATE.defaultLocale, "en");
  }
}

export const formsAdminActions = {
  loadFormsAdmin: (async (params, setState) => {
    void params;
    const pager = formsPager.attach(setState, {});
    await Promise.all([applyPagerQuery(pager, {}, "restart"), loadLocales(setState)]);
  }) satisfies CatalogActionHandler,

  nextFormsPage: (async (_params, setState) => {
    const pager = formsPager.current;
    if (!pager) return;
    formsPager.attach(setState, pager.getState().query);
    await pager.next();
  }) satisfies CatalogActionHandler,

  previousFormsPage: (async (_params, setState) => {
    const pager = formsPager.current;
    if (!pager) return;
    formsPager.attach(setState, pager.getState().query);
    await pager.previous();
  }) satisfies CatalogActionHandler,

  /**
   * `POST /api/ai/generate-form` — the prompt, and the current draft when regenerating (RFC-FORM-004 A1).
   *
   * The response is parsed by the contract (`generatedFormSchema`) before it reaches state, so the panel
   * can never render a proposal that was not the wire's shape (CON-01). The request carries only the
   * closed context (RFC §4): the description, the tenant's locales, the enabled vertical and an optional
   * field-type allowlist — never tenant data, and never a checkout claim (the server owns that, L14 D12).
   *
   * A regeneration also records the digest of the **stored** draft (`baseline`) before the model is
   * called. That snapshot is what the apply-time re-read compares against: it is the only value that can
   * distinguish "the operator edited their own draft" (legitimate, and already covered by `baseHash`)
   * from "someone else saved this form" (which applying would revert). A failed baseline read is not
   * fatal here — the operator still gets a proposal — and the apply path then falls back to a stricter
   * comparison (see `applyGeneratedPatchAdmin`).
   */
  generateFormDraftAdmin: (async (params, setState) => {
    const { prompt, context, base, formId } = (params ?? {}) as {
      prompt?: string;
      context?: FormGenerationContextDto;
      base?: FormDefinitionDto;
      formId?: string;
    };
    const text = String(prompt ?? "").trim();
    if (!text) return;
    setState(STATE.notice, null);
    setState(AI.error, null);
    setState(AI.proposal, null);
    setState(AI.baseline, null);
    setState(AI.loading, true);
    try {
      const baseline = base && formId ? await storedDraftDigest(formId) : null;
      setState(AI.baseline, baseline);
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
      setState(AI.proposal, proposal);
    } catch (cause) {
      setState(AI.error, aiErrorFrom(cause));
    } finally {
      setState(AI.loading, false);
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
    setState(AI.error, null);
    // A double click here is two drafts, not an idempotent retry: the write is guarded and the panel's
    // button is disabled on the same flag.
    setState(AI.loading, true);
    try {
      const created = await apiFetchDataParsed(formsRouteTable.create.path, formAdminRowSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(definition),
      });
      setState(AI.applied, created);
      setState(AI.proposal, null);
      setState(AI.baseline, null);
      setState(STATE.notice, "generatedDraft");
      await reloadForms(setState);
    } catch (cause) {
      setState(AI.error, aiErrorFrom(cause));
    } finally {
      setState(AI.loading, false);
    }
  }) satisfies CatalogActionHandler,

  /**
   * Applies a **regeneration** to the draft it was derived from, then saves that draft.
   *
   * Two independent guards, because there are two different ways an apply can destroy work:
   *
   * 1. **The operator's own draft moved** since the regeneration was proposed — compared against
   *    `patch.baseHash` (the digest the server diffed against). Refused with `FORM_PATCH_STALE` (409).
   *    This is also the UI's `stale` state; the write boundary must not depend on a disabled button.
   * 2. **The stored form moved** since the generation started (another tab, a collaborator) — the
   *    generation recorded the stored row's digest as `baseline`, and this handler re-reads
   *    `GET /api/forms/:id` and refuses on a mismatch. Without this, the `PUT` would write our whole
   *    draft over that row and **revert** the other change — field edits and the operator's distribution
   *    `settings` (L14 D10) alike. The re-read narrows the window to (re-read → PUT); closing it fully
   *    needs the server-side binding in Handoff A.
   *
   * If the baseline is missing (the generation-time read failed), the stored row is compared with the
   * draft the patch was derived from: equal means nothing changed, different means it cannot be proven
   * that nothing changed — and that fails closed. When the re-read itself fails, nothing is written.
   */
  applyGeneratedPatchAdmin: (async (params, setState) => {
    const { formId, base, patch, baseline } = (params ?? {}) as {
      formId?: string;
      base?: FormDefinitionDto;
      patch?: FormPatchDto;
      baseline?: string | null;
    };
    if (!patch) return;
    setState(STATE.notice, null);
    setState(AI.error, null);
    // The apply is a write: two clicks must not become two requests (two drafts on a definition, two
    // identical saves on a patch). The panel disables its button on the same flag; this is the guard.
    setState(AI.loading, true);
    try {
      if (!formId || !base) {
        // A patch without the draft it applies to is stale by definition: there is nothing it could be
        // applied to, so the same refusal the digest check raises is the honest answer.
        setState(AI.error, {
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
          setState(AI.error, {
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
          AI.error,
          cause instanceof FormPatchApplicationError
            ? { code: cause.code, message: cause.message, status: 422 }
            : aiErrorFrom(cause),
        );
        return;
      }

      // Guard 2: the stored row, re-read after the guards above and immediately before the write.
      const storedNow = await storedDraftDigest(formId);
      if (storedNow === null) {
        setState(AI.error, {
          code: "CLIENT_ERROR",
          status: 0,
          message:
            "The saved form could not be re-read, so it is not safe to write this proposal over it — try again.",
        } satisfies FormAiError);
        return;
      }
      const expected = typeof baseline === "string" ? baseline : await formPatchDigest(base);
      if (storedNow !== expected) {
        setState(AI.error, {
          code: "FORM_PATCH_STALE",
          status: 409,
          message:
            "This form was saved elsewhere after the proposal was generated, so applying it would revert those changes — regenerate it.",
        } satisfies FormAiError);
        return;
      }

      const updated = await apiFetchDataParsed(
        formsPath(formsRouteTable.update, { formId }),
        formAdminRowSchema,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          // The server re-checks this digest at write time, so the read/write gap is the only window left.
          body: JSON.stringify({ ...applied, baseHash: storedNow }),
        },
      );
      setState(AI.applied, updated);
      setState(AI.proposal, null);
      setState(AI.baseline, null);
      setState(STATE.notice, "appliedProposal");
      await reloadForms(setState);
    } catch (cause) {
      // A 409 is the server-side stale refusal (the update route compares `baseHash` at write time).
      setState(AI.error, aiErrorFrom(cause));
    } finally {
      setState(AI.loading, false);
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
      await reloadForms(setState);
    } catch (cause) {
      setState(STATE.error, cause instanceof Error ? cause.message : "Create failed");
    }
  }) satisfies CatalogActionHandler,

  saveFormAdmin: (async (params, setState) => {
    const { id: rawId, ...definition } = (params ?? {}) as Partial<FormDefinitionSaveBody>;
    const id = String(rawId ?? "");
    if (!id) {
      refuseMissingFormId(setState, "save");
      return;
    }
    setState(STATE.notice, null);
    try {
      await apiFetchDataParsed(
        formsPath(formsRouteTable.update, { formId: id }),
        formAdminRowSchema,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          // The panel builds this body from the draft (`saveBody`, id included); the action forwards it untouched.
          // There is no second normaliser between the editor and the wire, so a section cannot be added or dropped in
          // transit. The id is the one the path uses: it arrived in the same body.
          body: JSON.stringify(definition),
        },
      );
      setState(STATE.notice, "saved");
      await reloadForms(setState);
    } catch (cause) {
      setState(STATE.error, cause instanceof Error ? cause.message : "Save failed");
    }
  }) satisfies CatalogActionHandler,

  publishFormAdmin: (async (params, setState) => {
    const { id: rawId, ...definition } = (params ?? {}) as Partial<FormDefinitionSaveBody>;
    const id = String(rawId ?? "");
    // A publish with no form is not "nothing to do": it is the click the operator just made, and it must say why it
    // refused instead of returning as if it had published (walk-b DEF-WB-3).
    if (!id) {
      refuseMissingFormId(setState, "publish");
      return;
    }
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
      await reloadForms(setState);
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
      await reloadForms(setState);
    } catch (cause) {
      setState(STATE.error, cause instanceof Error ? cause.message : "Archive failed");
    }
  }) satisfies CatalogActionHandler,

  loadFormSubmissionsAdmin: (async (params, setState) => {
    const { formId } = (params ?? {}) as { formId?: string };
    if (!formId) return;
    const query = submissionsQueryFromParams(params as Record<string, unknown>, formId);
    const pager = submissionsPager.attach(setState, query);
    await applyPagerQuery(pager, query, "restart");
  }) satisfies CatalogActionHandler,

  nextFormSubmissionsPage: (async (_params, setState) => {
    const pager = submissionsPager.current;
    if (!pager) return;
    submissionsPager.attach(setState, pager.getState().query);
    await pager.next();
  }) satisfies CatalogActionHandler,

  previousFormSubmissionsPage: (async (_params, setState) => {
    const pager = submissionsPager.current;
    if (!pager) return;
    submissionsPager.attach(setState, pager.getState().query);
    await pager.previous();
  }) satisfies CatalogActionHandler,

  /**
   * One bulk call for the selection (RFC-FORM-003 §6), then a reload of the same filtered page the operator was
   * looking at: after "mark spam" the rows must leave the list they were filtered to, and a stale page would show
   * them still sitting there as if nothing happened.
   */
  bulkFormSubmissionsAdmin: (async (params, setState) => {
    const { formId, action, ids, tags, force, filter } = params as {
      formId?: string;
      action?: FormSubmissionBulkActionDto;
      ids?: string[];
      tags?: string[];
      force?: boolean;
      filter?: {
        status?: string;
        q?: string;
        from?: string;
        to?: string;
        tag?: string;
        cursor?: string;
        limit?: number;
      };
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
          // Only the fields the action uses: `tags` on a spam call is a 400 by contract, and a body that always
          // carries them would make the contract's refusal fire on a perfectly good delete.
          body: JSON.stringify({
            action,
            ids,
            ...(tags && tags.length > 0 ? { tags } : {}),
            ...(force === true ? { force: true } : {}),
          }),
        },
      );
      setState(STATE.bulkResult, result);
    } catch (cause) {
      setState(STATE.bulkError, cause instanceof Error ? cause.message : "Bulk action failed");
    } finally {
      setState(STATE.bulkLoading, false);
      await reloadSubmissions(setState, submissionsQueryFromFilter(id, filter));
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
   * **One key, on the settings `PATCH`** (the shape L17's residual asked for). The form is re-read first for two
   * reasons: the `baseHash` must be the digest of the *stored* row (the panel's copy can be minutes old), and a
   * concurrent save must be refused rather than reverted. An empty `days` sends `null`, which removes the key and
   * means "inherit the deployment default" (RFC 7396: an explicit null deletes).
   */
  saveFormRetentionAdmin: (async (params, setState) => {
    const { formId, days, filter } = params as {
      formId?: string;
      days?: number | null;
      filter?: {
        status?: string;
        q?: string;
        from?: string;
        to?: string;
        tag?: string;
        cursor?: string;
        limit?: number;
      };
    };
    const id = String(formId ?? "");
    if (!id) return;
    setState(STATE.retentionLoading, true);
    setState(STATE.retentionSaved, false);
    setState(STATE.retentionError, null);
    try {
      const current = await apiFetchDataParsed(
        formsPath(formsRouteTable.get, { formId: id }),
        formAdminRowSchema,
      );
      const stored =
        typeof current.definition.settings?.retentionDays === "number"
          ? current.definition.settings.retentionDays
          : null;
      const next = days === null || days === undefined ? null : days;
      if (stored === next) {
        // Nothing to change — and sending the patch anyway is not a no-op on this wire: `{ retentionDays: null }` is
        // RFC 7396's delete, so an untouched Save cleared a stored window and left `settings: {}` (walk-b DEF-WB-1).
        // The panel disables the button for this state and refuses the click; this is the same guard at the write
        // boundary, where a stale panel cannot reopen the hole. The reload shows the stored value instead of claiming a
        // save that did not happen.
        await reloadForms(setState);
        await reloadSubmissions(setState, submissionsQueryFromFilter(id, filter));
        return;
      }
      await apiFetchDataParsed(
        formsPath(formsRouteTable.patchSettings, { formId: id }),
        formAdminRowSchema,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            retentionDays: next,
            baseHash: await formPatchDigest(current.definition),
          }),
        },
      );
      setState(STATE.retentionSaved, true);
      // Reload both: the list row carries the definition (the editor's copy), and the page carries the retention
      // summary the panel displays — a save that leaves the old number on screen reads as if it did nothing.
      await reloadForms(setState);
      await reloadSubmissions(setState, submissionsQueryFromFilter(id, filter));
    } catch (cause) {
      setState(
        STATE.retentionError,
        cause instanceof Error ? cause.message : "Could not save the retention window",
      );
    } finally {
      setState(STATE.retentionLoading, false);
    }
  }) satisfies CatalogActionHandler,

  /**
   * Sets or clears the form's password gate (RFC-FORM-003 §5.3).
   *
   * The plaintext travels once, over an authenticated admin request, and the server hashes it before storage — no
   * client code path ever reads a hash back. `password: null` removes the gate. The stored row is re-read for the
   * `baseHash`, exactly like the retention save, so a definition saved in another tab is refused (409) instead of
   * reverted. The response is the form row, and the editor re-renders from it: `settings.passwordProtected` is the
   * only fact the client gets.
   */
  saveFormPasswordAdmin: (async (params, setState) => {
    const { formId, password } = params as { formId?: string; password?: string | null };
    const id = String(formId ?? "");
    if (!id) return;
    setState(STATE.passwordLoading, true);
    setState(STATE.passwordSaved, false);
    setState(STATE.passwordError, null);
    try {
      const current = await apiFetchDataParsed(
        formsPath(formsRouteTable.get, { formId: id }),
        formAdminRowSchema,
      );
      await apiFetchDataParsed(
        formsPath(formsRouteTable.patchSettings, { formId: id }),
        formAdminRowSchema,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            password: password === undefined || password === null ? null : password,
            baseHash: await formPatchDigest(current.definition),
          }),
        },
      );
      setState(STATE.passwordSaved, true);
      await reloadForms(setState);
    } catch (cause) {
      setState(
        STATE.passwordError,
        cause instanceof Error ? cause.message : "Could not save the password",
      );
    } finally {
      setState(STATE.passwordLoading, false);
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
