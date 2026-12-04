import { randomUUID } from "node:crypto";
import {
  type FormDefinition,
  type FormFieldError,
  validateFormDefinition,
  validatePublishableForm,
} from "@noname/documents";
import type { DocumentDTO, DocumentRowStore } from "../../kernel/documents/ports";
import { ConflictError, NotFoundError, ValidationError } from "../../kernel/errors/domain-error";
import { slugify } from "../../platform/utils/slugify";
import {
  type CreateFormInput,
  FORM_DOCUMENT_TYPE,
  FORM_VERSION_DOCUMENT_TYPE,
  type FormDTO,
  type FormSnapshot,
  type FormsService,
  type PublishedForm,
  type PublishFormResult,
} from "./ports";

const EMPTY_DEFINITION: FormDefinition = { title: "", fields: [] };

function definitionOf(row: DocumentDTO): FormDefinition {
  const data = row.data;
  const fields = Array.isArray(data.fields) ? (data.fields as FormDefinition["fields"]) : [];
  return {
    title: typeof data.title === "string" ? data.title : "",
    description: typeof data.description === "string" ? data.description : null,
    fields,
    presentation: data.presentation,
    settings: isRecord(data.settings) ? (data.settings as FormDefinition["settings"]) : undefined,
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
    definition: definitionOf(row),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

export function createFormsService(deps: { storage: DocumentRowStore }): FormsService {
  const { storage } = deps;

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
  ): Record<string, unknown> {
    return {
      title: input.title.trim(),
      description: input.description ?? null,
      slug,
      fields: input.fields,
      presentation: input.presentation ?? null,
      settings: input.settings ?? {},
      revision,
    };
  }

  return {
    async list(orgId) {
      const rows = await listFormRows(orgId);
      return rows
        .filter((row) => row.status !== "archived")
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
        .map(toDTO);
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

    async update(orgId, formId, patch) {
      const row = required(await loadForm(orgId, formId), formId);
      const current = definitionOf(row);
      const next: CreateFormInput = {
        title: patch.title ?? current.title,
        description: patch.description !== undefined ? patch.description : current.description,
        fields: patch.fields ?? current.fields,
        presentation: patch.presentation !== undefined ? patch.presentation : current.presentation,
        settings: patch.settings !== undefined ? patch.settings : current.settings,
        slug: patch.slug ?? (typeof row.data.slug === "string" ? row.data.slug : undefined),
      };

      const validation = validateFormDefinition({
        title: next.title,
        description: next.description,
        fields: next.fields,
        settings: next.settings,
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
        buildData(next, slug, revisionOf(row)),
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

      const revision = revisionOf(row) + 1;
      const snapshot: Record<string, unknown> = {
        title: definition.title,
        description: definition.description ?? null,
        fields: definition.fields,
        settings: definition.settings ?? {},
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

    async resolvePublished(orgId, idOrSlug): Promise<PublishedForm | null> {
      const rows = await listFormRows(orgId);
      const published = rows.filter((row) => row.status === "published");
      const match =
        published.find((row) => row.id === idOrSlug) ??
        published.find((row) => row.data.slug === idOrSlug);
      if (!match) return null;
      return { form: toDTO(match), definition: definitionOf(match) };
    },

    async resolveVersion(orgId, formId, revision): Promise<FormSnapshot | null> {
      const row = await storage.findDocument(
        orgId,
        FORM_VERSION_DOCUMENT_TYPE,
        formId,
        `r${revision}`,
      );
      if (!row) return null;
      const data = row.data;
      return {
        formId,
        revision,
        definition: {
          title: typeof data.title === "string" ? data.title : "",
          description: typeof data.description === "string" ? data.description : null,
          fields: Array.isArray(data.fields) ? (data.fields as FormDefinition["fields"]) : [],
          settings: isRecord(data.settings)
            ? (data.settings as FormDefinition["settings"])
            : undefined,
        },
        frozenAt: typeof data.frozenAt === "string" ? new Date(data.frozenAt) : row.createdAt,
      };
    },
  };
}

export { EMPTY_DEFINITION };
