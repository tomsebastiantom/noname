import { randomUUID } from "node:crypto";
import {
  type FormComputedValue,
  type FormDefinition,
  type FormEnding,
  type FormExportPreset,
  type FormFieldError,
  type FormLogicTestCase,
  type FormStep,
  validateExportPresets,
  validateFormDefinition,
  validatePublishableForm,
} from "@noname/documents";
import type { DocumentDTO } from "../../kernel/documents/ports";
import {
  ConflictError,
  DomainError,
  NotFoundError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import { formDefinitionDigest } from "../../kernel/forms-digest";
import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  pageCursorFingerprint,
  pageFromRows,
} from "../../kernel/http/pagination";
import { noteSwallowed } from "../../platform/swallowed";
import { slugify } from "../../platform/utils/slugify";
import { hashFormPassword } from "./password";
import type { FormCheckoutPort } from "./payments";
import {
  type CreateFormInput,
  FORM_DOCUMENT_TYPE,
  FORM_VERSION_DOCUMENT_TYPE,
  type FormDTO,
  type FormListCursorPosition,
  type FormListPageRequest,
  type FormSnapshot,
  type FormsStorage,
  type FormsService,
  type PublishedForm,
  type PublishFormResult,
} from "./ports";

/** The admin forms list's cursor binding; HTTP and service share these declarations. */
export const FORM_LIST_CURSOR_KIND = "forms.list";
export const FORM_LIST_SORT = "updatedAt:desc,id:desc";

/** Canonical binding of the list query (no user filters; archived forms are always excluded). */
export function formListFingerprint(): string {
  return pageCursorFingerprint({
    filters: { includeArchived: false },
    sort: FORM_LIST_SORT,
  });
}

let processFormListCursorCodec: CursorCodec | null = null;

/** The deployment codec for the form-list cursor; memoised so encode and decode use the same key set. */
export function formListCursorCodec(): CursorCodec {
  if (!processFormListCursorCodec) processFormListCursorCodec = cursorCodecFromEnv();
  return processFormListCursorCodec;
}

const LIST_CURSOR_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;
const LIST_CURSOR_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validate the decoded `[updatedAtLiteral, id]` position owned by the forms list. */
export function assertFormListCursorPosition(
  raw: readonly unknown[],
): FormListCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    !LIST_CURSOR_TIMESTAMP_RE.test(raw[0]) ||
    typeof raw[1] !== "string" ||
    !LIST_CURSOR_UUID_RE.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

const EMPTY_DEFINITION: FormDefinition = { title: "", fields: [] };

/** The stored credential's type, named once for the two helpers below. */
type FormPasswordSecret = NonNullable<NonNullable<FormDefinition["settings"]>["password"]>;

function listOf<T>(value: unknown): T[] | undefined {
  return Array.isArray(value) ? (value as T[]) : undefined;
}

/**
 * Reads a form's definition out of a document row.
 *
 * The logic sections are read here too, not only in the submit path: the renderer needs `steps`/`endings`/`computed`
 * from the *current* document, and a submission must resolve them from its frozen version — one reader for both.
 */
function definitionOf(row: DocumentDTO): FormDefinition {
  const data = row.data;
  const fields = Array.isArray(data.fields) ? (data.fields as FormDefinition["fields"]) : [];
  return {
    title: typeof data.title === "string" ? data.title : "",
    description: typeof data.description === "string" ? data.description : null,
    fields,
    presentation: data.presentation,
    settings: isRecord(data.settings) ? (data.settings as FormDefinition["settings"]) : undefined,
    steps: listOf<FormStep>(data.steps),
    endings: listOf<FormEnding>(data.endings),
    computed: listOf<FormComputedValue>(data.computed),
    logicTests: listOf<FormLogicTestCase>(data.logicTests),
  };
}

function revisionOf(row: DocumentDTO): number {
  const revision = row.data.revision;
  return typeof revision === "number" && Number.isInteger(revision) && revision >= 0 ? revision : 0;
}

function toDTO(row: DocumentDTO): FormDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    slug: typeof row.data.slug === "string" ? row.data.slug : "",
    status: row.status,
    revision: revisionOf(row),
    definition: redactDefinition(definitionOf(row)),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * The definition as a **reader** may see it.
 *
 * One rule, applied at every boundary where a definition leaves the server (the admin DTO, the public render, a
 * resumed partial): the password gate's stored value is a scrypt hash, and a hash in an admin payload is a credential
 * an attacker can grind offline. Reads get `passwordProtected: true` instead, which is the only fact a surface needs.
 *
 * The projection is also the digest's input (`formDefinitionDigest(redactDefinition(…))`), so a client holding a
 * redacted row computes the same `baseHash` the server compares — otherwise a protected form's save would always be
 * "stale".
 */
export function redactDefinition(definition: FormDefinition): FormDefinition {
  const settings = definition.settings;
  if (!settings || settings.password === undefined) return definition;
  const { password: _password, ...rest } = settings;
  return { ...definition, settings: { ...rest, passwordProtected: true } };
}

/**
 * Put the **stored** credential back onto a settings object built from a client payload.
 *
 * A whole-definition save (`PUT /api/forms/:id`) comes from the editor, which never received the hash and may echo
 * the read projection back. Writing that payload as-is would silently remove the gate — so the stored secret wins,
 * and both the secret and the projection are stripped from whatever the client sent first. Changing the password is
 * `PATCH /api/forms/:id/settings`'s job (the one route that accepts a plaintext to hash), so an editor save can
 * neither set a gate nor open one.
 */
function withStoredPassword(
  settings: FormDefinition["settings"],
  stored: FormPasswordSecret | undefined,
): FormDefinition["settings"] {
  if (!settings) return settings;
  const { password: _supplied, passwordProtected: _projection, ...rest } = settings;
  return stored === undefined ? rest : { ...rest, password: stored };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The form's saved export presets, read from the document row beside the definition.
 *
 * A row written before presets existed has none, so an absent (or non-array) value is an empty list — not an error.
 * Each entry is validated by the **same** rulebook as the write path (`validateExportPresets`): one definition of what
 * a preset means, so a drifted row cannot reach the export as something the admin would have refused. A row that fails
 * is dropped and counted through `noteSwallowed` — visible, not fatal: one bad preset must not 500 the submissions
 * page.
 */
function presetsOf(row: DocumentDTO): FormExportPreset[] {
  const raw = row.data.exportPresets;
  if (!Array.isArray(raw)) return [];
  const presets: FormExportPreset[] = [];
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.key !== "string") continue;
    const validation = validateExportPresets([entry]);
    if (!validation.valid) {
      noteSwallowed("forms.service#exportPresets", validation.errors);
      continue;
    }
    presets.push(entry as unknown as FormExportPreset);
  }
  return presets;
}

function throwValidation(errors: FormFieldError[]): never {
  const detail = errors.map((error) =>
    error.field ? `${error.field}: ${error.message}` : error.message,
  );
  throw new ValidationError("form", detail.join("; "));
}

function required<T>(value: T | null, formId: string): T {
  if (value === null) throw new NotFoundError("Form", formId);
  return value;
}

export function createFormsService(deps: {
  storage: FormsStorage;
  /** Shared opaque-cursor codec; absent, the lazy env-configured codec is resolved when a cursor is emitted. */
  cursorCodec?: CursorCodec;
  /**
   * The checkout provider, when this composition has one. The publish gate asks it before a paid form goes live
   * (RFC-FORM-003 §3.3): a paid form that cannot take money is a broken promise the operator discovers from a
   * customer. Absent means no paid form can be published here.
   */
  checkout?: Pick<FormCheckoutPort, "available">;
  /**
   * Whether a captcha verifier is configured for this deployment. A form that turns a captcha on and publishes
   * where nothing can verify it rejects every visitor — the same broken promise as a paid form without a provider,
   * so it is gated the same way (RFC-FORM-003 §4).
   */
  captchaAvailable?: () => boolean;
}): FormsService {
  const { storage } = deps;
  const resolveCursorCodec = () => deps.cursorCodec ?? formListCursorCodec();

  async function loadForm(orgId: string, formId: string): Promise<DocumentDTO | null> {
    const row = await storage.findDocumentById(orgId, formId);
    if (!row || row.orgId !== orgId || row.type !== FORM_DOCUMENT_TYPE) return null;
    return row;
  }

  async function listFormRows(orgId: string): Promise<DocumentDTO[]> {
    return storage.listDocuments(orgId, { type: FORM_DOCUMENT_TYPE });
  }

  async function assertSlugAvailable(
    orgId: string,
    slug: string,
    exceptId?: string,
  ): Promise<void> {
    const rows = await listFormRows(orgId);
    const clash = rows.find(
      (row) => row.id !== exceptId && typeof row.data.slug === "string" && row.data.slug === slug,
    );
    if (clash) throw new ConflictError(`a form with slug '${slug}' already exists`, { slug });
  }

  function buildData(
    input: CreateFormInput,
    slug: string,
    revision: number,
    exportPresets?: FormExportPreset[],
  ): Record<string, unknown> {
    return {
      title: input.title.trim(),
      description: input.description ?? null,
      slug,
      fields: input.fields,
      presentation: input.presentation ?? null,
      settings: input.settings ?? {},
      // The logic half travels with the contract: a step, an ending or a computed value is part of what a respondent
      // was shown, so a stored draft must carry it and a frozen version must keep it.
      ...(input.steps !== undefined ? { steps: input.steps } : {}),
      ...(input.endings !== undefined ? { endings: input.endings } : {}),
      ...(input.computed !== undefined ? { computed: input.computed } : {}),
      ...(input.logicTests !== undefined ? { logicTests: input.logicTests } : {}),
      // Operations config: carried through a definition write so saving the form does not silently delete the
      // operator's saved exports (it is not part of `FormDefinition`, so `buildData` is where it would be lost).
      ...(exportPresets === undefined ? {} : { exportPresets }),
      revision,
    };
  }

  return {
    async list(orgId, pageRequest: FormListPageRequest) {
      const position =
        pageRequest.position === null
          ? null
          : assertFormListCursorPosition(pageRequest.position);
      const rows = await storage.listFormRows(orgId, {
        limit: pageRequest.limit,
        position,
      });
      // The store returns at most `limit + 1`; only ask for cursor keys when a continuation actually exists.
      const page =
        rows.length <= pageRequest.limit
          ? { items: rows, nextCursor: null }
          : pageFromRows(
              rows,
              pageRequest.limit,
              (row) => [row.cursorUpdatedAt, row.id] as const,
              {
                codec: resolveCursorCodec(),
                kind: FORM_LIST_CURSOR_KIND,
                fingerprint: formListFingerprint(),
              },
            );
      // Drop the internal exact sort key before any DTO leaves the domain.
      return {
        items: page.items.map(({ cursorUpdatedAt: _cursor, ...row }) => toDTO(row)),
        nextCursor: page.nextCursor,
      };
    },

    countPublished(orgId) {
      return storage.countDocuments(orgId, { type: FORM_DOCUMENT_TYPE, status: "published" });
    },

    async get(orgId, formId) {
      const row = await loadForm(orgId, formId);
      return row ? toDTO(row) : null;
    },

    async create(orgId, input) {
      const definition: FormDefinition = {
        title: input.title,
        description: input.description ?? null,
        fields: input.fields,
        presentation: input.presentation,
        settings: input.settings,
        steps: input.steps,
        endings: input.endings,
        computed: input.computed,
        logicTests: input.logicTests,
      };
      const validation = validateFormDefinition(definition);
      if (!validation.valid) throwValidation(validation.errors);

      const slug = (input.slug?.trim() || slugify(input.title)).toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(slug)) {
        throw new ValidationError("slug", "slug must be lowercase letters, digits and hyphens");
      }
      await assertSlugAvailable(orgId, slug);

      const row = await storage.createDocument({
        orgId,
        type: FORM_DOCUMENT_TYPE,
        key: randomUUID(),
        data: buildData(input, slug, 0),
        status: "draft",
      });
      return toDTO(row);
    },

    async update(orgId, formId, patch, expectedBaseHash) {
      const row = required(await loadForm(orgId, formId), formId);
      const current = definitionOf(row);
      // A save that names the draft it was derived from must not overwrite a concurrent one. The client
      // sends the digest of the row it read immediately before writing; the comparison is against the
      // stored row at write time, so the lost-update window is the read/write gap only (D-014).
      //
      // The digest is taken over the **redacted** definition because that is what the client read: the password
      // hash never reaches the browser, so hashing the raw row would make every save of a protected form "stale".
      if (
        expectedBaseHash &&
        formDefinitionDigest(redactDefinition(current)) !== expectedBaseHash
      ) {
        throw new DomainError(
          "This form was saved elsewhere after this draft was read, so saving it would revert those changes — reload it.",
          "FORM_PATCH_STALE",
          409,
        );
      }
      const next: CreateFormInput = {
        title: patch.title ?? current.title,
        description: patch.description !== undefined ? patch.description : current.description,
        fields: patch.fields ?? current.fields,
        presentation: patch.presentation !== undefined ? patch.presentation : current.presentation,
        // The gate's credential is not part of the document a save writes: it is re-attached from storage, so an
        // editor round-trip can neither drop it nor replace it with the read projection (see `withStoredPassword`).
        settings: withStoredPassword(
          patch.settings !== undefined ? patch.settings : current.settings,
          current.settings?.password,
        ),
        steps: patch.steps !== undefined ? patch.steps : current.steps,
        endings: patch.endings !== undefined ? patch.endings : current.endings,
        computed: patch.computed !== undefined ? patch.computed : current.computed,
        logicTests: patch.logicTests !== undefined ? patch.logicTests : current.logicTests,
        slug: patch.slug ?? (typeof row.data.slug === "string" ? row.data.slug : undefined),
      };

      // Validate the definition as it will be stored — including the logic half, so a draft cannot hold a condition
      // that publish will refuse (forward reference, unknown field, failing fixture).
      const validation = validateFormDefinition({
        title: next.title,
        description: next.description,
        fields: next.fields,
        settings: next.settings,
        steps: next.steps,
        endings: next.endings,
        computed: next.computed,
        logicTests: next.logicTests,
      });
      if (!validation.valid) throwValidation(validation.errors);

      const slug = (next.slug?.trim() || slugify(next.title)).toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(slug)) {
        throw new ValidationError("slug", "slug must be lowercase letters, digits and hyphens");
      }
      // A slug is the form's shared URL; renaming the form keeps the existing slug unless one is passed explicitly.
      await assertSlugAvailable(orgId, slug, formId);

      const updated = await storage.updateDocument(
        orgId,
        formId,
        buildData(next, slug, revisionOf(row), presetsOf(row)),
      );
      return toDTO(updated);
    },

    /**
     * Merge a settings patch (RFC-FORM-003 §5.3, §6).
     *
     * RFC 7396's JSON Merge Patch rule, one level deep: a supplied key is written, an explicit `null` removes it, an
     * absent key is untouched. That is the whole point — the retention panel (and the password control) now save the
     * one setting they own instead of sending the map back, so a stale copy cannot revert a setting another tab saved
     * (the residual L17 recorded as D13 and could only work around).
     *
     * `password` is the gate's only write and takes the **plaintext**, hashed here; `passwordProtected` is a read
     * projection and is ignored. Everything is then validated by the same authoring gate a whole save uses, so a
     * merged value the editor would refuse is refused here too, naming the key.
     */
    async patchSettings(orgId, formId, patch, expectedBaseHash) {
      const row = required(await loadForm(orgId, formId), formId);
      const current = definitionOf(row);
      if (
        expectedBaseHash &&
        formDefinitionDigest(redactDefinition(current)) !== expectedBaseHash
      ) {
        throw new DomainError(
          "This form changed after the settings were read, so saving them would revert that change — reload it.",
          "FORM_PATCH_STALE",
          409,
        );
      }

      const merged: Record<string, unknown> = { ...(current.settings ?? {}) };
      for (const [key, value] of Object.entries(patch)) {
        // A read projection is not a setting: accepting it would let a client assert the gate's state.
        if (key === "passwordProtected") continue;
        if (key === "password") {
          if (value === null || value === undefined) {
            delete merged.password;
          } else if (typeof value === "string") {
            // The one place a plaintext password exists on this server: hashed immediately, never stored or echoed.
            merged.password = hashFormPassword(value);
          } else {
            throwValidation([
              {
                field: "settings.password",
                code: "invalid_password",
                message: "password must be a string, or null to remove the gate",
              },
            ]);
          }
          continue;
        }
        if (value === null) delete merged[key];
        else merged[key] = value;
      }

      const settings = merged as FormDefinition["settings"];
      const next: FormDefinition = { ...current, settings };
      const validation = validateFormDefinition(next);
      if (!validation.valid) throwValidation(validation.errors);

      const slug = typeof row.data.slug === "string" ? row.data.slug : slugify(current.title);
      const updated = await storage.updateDocument(
        orgId,
        formId,
        buildData({ ...next, slug }, slug, revisionOf(row), presetsOf(row)),
      );
      return toDTO(updated);
    },

    async publish(orgId, formId): Promise<PublishFormResult> {
      const row = required(await loadForm(orgId, formId), formId);
      const definition = definitionOf(row);
      const validation = validateFormDefinition(definition);
      if (!validation.valid) throwValidation(validation.errors);
      const publishable = validatePublishableForm(definition);
      if (!publishable.valid) throwValidation(publishable.errors);

      // The RFC's publish gate, extended (§3.3): a form with a payment field only goes live where the tenant can
      // actually take money. Checked after the definition is valid so the operator sees authoring errors first.
      if (definition.fields.some((field) => field.type === "payment")) {
        const available = deps.checkout ? await deps.checkout.available(orgId) : false;
        if (!available) {
          throwValidation([
            {
              field: "fields",
              code: "payment_provider_required",
              message:
                "a form that takes payment needs a configured checkout provider — connect one before publishing",
            },
          ]);
        }
      }

      // The same gate for the captcha toggle: publishing a form that rejects every visitor because nothing can
      // verify the token is not a configuration warning, it is an outage.
      if (definition.settings?.captcha && !(deps.captchaAvailable?.() ?? false)) {
        throwValidation([
          {
            field: "settings.captcha",
            code: "captcha_verifier_required",
            message:
              "a form that requires a captcha needs a verifier configured in this deployment — turn the captcha off or configure one before publishing",
          },
        ]);
      }

      const revision = revisionOf(row) + 1;
      const snapshot: Record<string, unknown> = {
        title: definition.title,
        description: definition.description ?? null,
        fields: definition.fields,
        settings: definition.settings ?? {},
        // Frozen with the contract: a submission is validated against this version's steps, endings and arithmetic,
        // so a later edit cannot reinterpret an answer (RFC-FORM-001 §5.2, RFC-FORM-002 §5).
        ...(definition.steps !== undefined ? { steps: definition.steps } : {}),
        ...(definition.endings !== undefined ? { endings: definition.endings } : {}),
        ...(definition.computed !== undefined ? { computed: definition.computed } : {}),
        ...(definition.logicTests !== undefined ? { logicTests: definition.logicTests } : {}),
        frozenAt: new Date().toISOString(),
      };
      // Snapshot first: a submission pinned to this revision must never resolve to nothing.
      const existing = await storage.findDocument(
        orgId,
        FORM_VERSION_DOCUMENT_TYPE,
        formId,
        `r${revision}`,
      );
      if (!existing) {
        await storage.createDocument({
          orgId,
          type: FORM_VERSION_DOCUMENT_TYPE,
          key: formId,
          segment: `r${revision}`,
          data: snapshot,
          status: "published",
        });
      }

      await storage.updateDocument(orgId, formId, {
        ...row.data,
        revision,
      });
      const published = await storage.publishDocument(orgId, formId);
      return { form: toDTO(published), revision };
    },

    async archive(orgId, formId) {
      required(await loadForm(orgId, formId), formId);
      const archived = await storage.archiveDocument(orgId, formId);
      return toDTO(archived);
    },

    /**
     * The published form by id or slug, **with the contract that is actually live**: the frozen snapshot of its
     * published revision.
     *
     * This deliberately does not return the current document row's `fields`. Editing a published form leaves the row
     * `published` with newer fields than the frozen revision; serving those would show a respondent one contract and
     * validate the submission against another (the drift RFC-FORM-001 §5.2 exists to prevent). `form.definition`
     * still carries the live draft for the admin; `definition` here is what a visitor gets.
     */
    async resolvePublished(orgId, idOrSlug): Promise<PublishedForm | null> {
      const rows = await listFormRows(orgId);
      const published = rows.filter((row) => row.status === "published");
      const match =
        published.find((row) => row.id === idOrSlug) ??
        published.find((row) => row.data.slug === idOrSlug);
      if (!match) return null;
      const revision = revisionOf(match);
      const snapshot = revision >= 1 ? await loadVersion(orgId, match.id, revision) : null;
      if (!snapshot) {
        // A published row with no frozen revision cannot be served honestly: the visitor's answers could not be
        // validated against the same contract they saw. Refuse rather than serve the draft.
        throw new DomainError(
          `form ${match.id} is published at revision ${revision} but that revision has no frozen contract — publish it again`,
          "FORM_VERSION_UNRESOLVED",
          409,
          { formId: match.id, revision },
        );
      }
      return { form: toDTO(match), definition: redactDefinition(snapshot.definition) };
    },

    async resolveVersion(orgId, formId, revision): Promise<FormSnapshot | null> {
      return loadVersion(orgId, formId, revision);
    },

    /**
     * The row by id or slug **whatever its status**. The public render needs the status to answer §5.3's three
     * cases (closed page / conflict / the live form); `resolvePublished` only answers the third.
     */
    async getBySlugOrId(orgId, idOrSlug) {
      const rows = await listFormRows(orgId);
      const match =
        rows.find((row) => row.id === idOrSlug) ?? rows.find((row) => row.data.slug === idOrSlug);
      return match ? toDTO(match) : null;
    },

    async readExportPresets(orgId, formId) {
      const row = required(await loadForm(orgId, formId), formId);
      return presetsOf(row);
    },

    async saveExportPreset(orgId, formId, preset) {
      const row = required(await loadForm(orgId, formId), formId);
      // Merge by key: the operator's copy of the list can be stale (a failed load, another tab), so a save must never
      // be a full replacement — that is how one save deletes presets nobody saw. Order is preserved; a new key appends.
      const existing = presetsOf(row);
      const next = existing.some((entry) => entry.key === preset.key)
        ? existing.map((entry) => (entry.key === preset.key ? preset : entry))
        : [...existing, preset];
      return writeExportPresets(orgId, formId, row, next);
    },

    async deleteExportPreset(orgId, formId, key) {
      const row = required(await loadForm(orgId, formId), formId);
      const next = presetsOf(row).filter((entry) => entry.key !== key);
      return writeExportPresets(orgId, formId, row, next);
    },
  };

  /**
   * Validates a preset list against the storage gate and writes it.
   *
   * The rulebook is `validateExportPresets` (documents) — the same one the admin's draft and the read path use — so the
   * cap, the key shape and the contact/partial rule cannot differ between "what the panel sends" and "what is stored".
   */
  async function writeExportPresets(
    orgId: string,
    formId: string,
    row: DocumentDTO,
    presets: FormExportPreset[],
  ): Promise<FormExportPreset[]> {
    const validation = validateExportPresets(presets);
    if (!validation.valid) throwValidation(validation.errors);
    const updated = await storage.updateDocument(orgId, formId, {
      ...row.data,
      exportPresets: presets,
    });
    return presetsOf(updated);
  }

  /** Reads a frozen revision row and turns it into a definition (the snapshot has no `presentation` by design). */
  async function loadVersion(
    orgId: string,
    formId: string,
    revision: number,
  ): Promise<FormSnapshot | null> {
    const row = await storage.findDocument(
      orgId,
      FORM_VERSION_DOCUMENT_TYPE,
      formId,
      `r${revision}`,
    );
    if (!row) return null;
    return {
      formId,
      revision,
      definition: definitionOf(row),
      frozenAt: typeof row.data.frozenAt === "string" ? new Date(row.data.frozenAt) : row.createdAt,
    };
  }
}

export { EMPTY_DEFINITION };
