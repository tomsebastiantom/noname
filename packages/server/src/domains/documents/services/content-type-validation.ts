import { hasNavigationMenuFieldFormat } from "@noname/contracts";
import type { ContentTypeSchema } from "../../../kernel/documents/ports";
import { ValidationError } from "../../../kernel/errors/domain-error";
import { RESERVED_CONTENT_TYPE_NAMES } from "../validation/document-type-rules";

export function validateContentTypeName(name: string): void {
  if (!name || !/^[a-z0-9_]+$/.test(name)) {
    throw new ValidationError(
      "name",
      "content type name must be lowercase alphanumeric/underscore",
    );
  }
  // A tenant content type that shadows a platform document type would make every write of that type land in a field
  // schema nothing reads (`redirect` is the first: its map is validated by the documents rule set, not by a tenant
  // schema). The collision is refused where the name is created, not discovered at the first write.
  if (RESERVED_CONTENT_TYPE_NAMES.includes(name)) {
    throw new ValidationError(
      "name",
      `'${name}' is a platform document type and cannot be a tenant content type`,
    );
  }
}

export function validateSchema(schema: ContentTypeSchema): void {
  if (!schema || !Array.isArray(schema.fields)) {
    throw new ValidationError("schema", "schema must have a 'fields' array");
  }
  for (const f of schema.fields) {
    if (!f.key || !f.type) {
      throw new ValidationError("schema", "each field needs a key and a type");
    }
    if (f.type === "reference" && !f.references?.trim()) {
      throw new ValidationError(
        "schema",
        `reference field '${f.key}' must declare references (target content type)`,
      );
    }
    if (hasNavigationMenuFieldFormat(f.constraints) && f.type !== "json") {
      throw new ValidationError(
        "schema",
        `field '${f.key}' is type '${f.type}'; the navigationMenu format is only valid on json fields`,
      );
    }
  }
}
