const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether `value` is a canonical UUID string.
 *
 * `llm_providers.id`, `llm_credentials.id`/`provider_id`, `llm_models.id`/`provider_id`, the policy
 * `default_credential_id` columns and `llm_usage.credential_id`/`provider_id` are Postgres `uuid`
 * columns. A non-UUID id is not a row (a lookup answers "not found" → typed 404) and a non-UUID
 * usage filter is a client error (400), never SQLSTATE 22P02 → 500. The in-memory test store
 * accepts arbitrary ids, so this guard lives at the Postgres adapter boundary (path/policy ids) and
 * at the HTTP usage-filter edge — not in the domain service, which stays store-agnostic.
 */
export function isUuidText(value: string): boolean {
  return UUID_TEXT.test(value);
}
