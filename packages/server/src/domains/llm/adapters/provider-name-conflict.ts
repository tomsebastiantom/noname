import { uniqueViolationConstraint } from "../../../kernel/errors/postgres-errors";
import { llmError } from "../errors";

/** Provider-name unique indexes (legacy case-sensitive plus the L116 case-insensitive pair). */
const PROVIDER_NAME_UNIQUE_CONSTRAINTS = new Set([
  "llm_providers_platform_name_unique",
  "llm_providers_org_name_unique",
  "llm_providers_platform_name_ci_unique",
  "llm_providers_org_name_ci_unique",
]);

/**
 * A unique violation on a provider-name index is the provider-name conflict, not a storage fault.
 * The service pre-checks names, but concurrent creates/renames (or a concurrent seeder) can pass
 * that check; the database unique index is the source of truth. Other unique violations propagate
 * unchanged.
 */
export function throwProviderNameConflict(cause: unknown): never {
  const constraint = uniqueViolationConstraint(cause);
  if (constraint !== null && PROVIDER_NAME_UNIQUE_CONSTRAINTS.has(constraint)) {
    throw llmError("LLM_PROVIDER_CONFLICT", "A provider with this name already exists", {
      field: "name",
    });
  }
  throw cause;
}
