import { hasNavigationMenuFieldFormat, validateNavigationMenuTree } from "@noname/contracts";
import type { ContentFieldSchema, ContentTypeSchema } from "../../../kernel/documents/ports";
import { InvalidNavigationError } from "../../../kernel/errors/domain-error";

/**
 * The shared navigation content-field capability (RFC — Admin navigation menus as content,
 * 2026-12-28).
 *
 * An ordinary content type opts in with a json field carrying
 * `constraints: { format: "navigationMenu" }`. The capability runs after the normal content-type
 * schema/locale validator in `prepareContentWrite`, so a malformed menu tree is a typed
 * `INVALID_NAVIGATION` error while every other content rule keeps its existing answer.
 *
 * A localizable marked field stores a locale map; each locale's tree is validated independently
 * (admin menus declare the nodes field non-localizable).
 */

export function isNavigationMenuField(
  field: Pick<ContentFieldSchema, "type" | "constraints">,
): boolean {
  return field.type === "json" && hasNavigationMenuFieldFormat(field.constraints);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate every marked navigation field in the stored data representation and return the
 * normalized data. Unmarked json fields are left exactly as authored.
 */
export function validateNavigationMenuFields(
  schema: ContentTypeSchema,
  data: Record<string, unknown>,
): Record<string, unknown> {
  let next = data;
  for (const field of schema.fields) {
    if (!isNavigationMenuField(field)) continue;
    const value = data[field.key];
    if (value === undefined) continue;

    if (field.isLocalizable) {
      if (!isRecord(value)) {
        throw new InvalidNavigationError(field.key, [
          "localizable navigation field must be stored as a locale map",
        ]);
      }
      const normalized: Record<string, unknown> = {};
      for (const [locale, localeValue] of Object.entries(value)) {
        const result = validateNavigationMenuTree(localeValue);
        if (!result.valid) {
          throw new InvalidNavigationError(
            field.key,
            result.errors.map((error) => `locale '${locale}': ${error}`),
          );
        }
        normalized[locale] = result.value;
      }
      next = next === data ? { ...data } : next;
      next[field.key] = normalized;
      continue;
    }

    const result = validateNavigationMenuTree(value);
    if (!result.valid) throw new InvalidNavigationError(field.key, result.errors);
    next = next === data ? { ...data } : next;
    next[field.key] = result.value;
  }
  return next;
}
