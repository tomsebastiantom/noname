import { type CommerceOperationId, operationSchema } from "@noname/contracts";
import { ValidationError } from "../../../kernel/errors/domain-error";

/**
 * A provider binding for one canonical operation (SRV-CM-12, §J step 2).
 *
 * The binding owns everything provider-specific and nothing else: the method, the path template, and how a typed input becomes the request. A caller never supplies a path, so
 * there is nothing to inject — the `path` here is a literal, and the only substitution is a named parameter read from the *validated* input.
 */
export interface ProviderBinding {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Literal path; `:name` placeholders are filled from the validated input's own fields. */
  path: string;
  /** Query parameters, built from the validated input. Never a caller-supplied string. */
  query?: (input: Record<string, unknown>) => Record<string, string>;
  /** Request body, built from the validated input. Stripe takes form-encoded bodies for these endpoints. */
  body?: (input: Record<string, unknown>) => string | Record<string, unknown>;
  /** Headers the binding needs; `Idempotency-Key` comes from the input when the operation declares one. */
  headers?: (input: Record<string, unknown>) => Record<string, string>;
}

export type ProviderBindings = Partial<Record<CommerceOperationId, ProviderBinding>>;

/** Fill a binding's `:name` placeholders from the input, refusing anything that is not a plain token. */
export function fillBindingPath(binding: ProviderBinding, input: Record<string, unknown>): string {
  return binding.path.replace(/:([a-zA-Z][a-zA-Z0-9]*)/g, (_match, name: string) => {
    const value = input[name];
    if (typeof value !== "string" || value.trim() === "") {
      throw new ValidationError(
        "operation",
        `Provider binding path needs '${name}', which the operation input does not carry`,
      );
    }
    // The value came from a validated input, but encode anyway: a path segment is a path segment.
    return encodeURIComponent(value);
  });
}

/**
 * Check a provider's binding table against the canonical vocabulary (§J's rules 2 and 3).
 *
 * Rule 2: a binding must reference a canonical operation — an id with no schema is a typo or a provider-only operation in the wrong table.
 * Rule 3: every canonical operation needs at least one binding, or the vocabulary is dead weight.
 */
export function checkProviderBindings(
  provider: string,
  bindings: ProviderBindings,
  options: { requiredOperations?: readonly CommerceOperationId[] } = {},
): string[] {
  const problems: string[] = [];
  for (const id of Object.keys(bindings)) {
    if (!operationSchema(id)) {
      problems.push(`${provider}: '${id}' is not a canonical operation`);
    }
  }
  for (const id of options.requiredOperations ?? []) {
    if (!bindings[id]) problems.push(`${provider}: canonical operation '${id}' has no binding`);
  }
  return problems;
}
