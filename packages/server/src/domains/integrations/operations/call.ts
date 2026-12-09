import {
  COMMERCE_OPERATION_IDS,
  type CommerceOperationId,
  operationSchema,
} from "@noname/contracts";
import {
  ContractError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "../../../kernel/errors/domain-error";
import { stripeBindings } from "./stripe";
import {
  checkProviderBindings,
  fillBindingPath,
  type ProviderBinding,
  type ProviderBindings,
} from "./types";

/**
 * The provider binding registry (SRV-CM-12, §J step 3): which provider can serve which canonical operation, and how to turn a validated input into a request.
 *
 * One table, checked at import time against the canonical vocabulary: a binding for an unknown operation or a canonical operation with no binding fails the module load rather than
 * surfacing as a 500 at call time.
 */
const REGISTRY: Record<string, ProviderBindings> = {
  stripe: stripeBindings,
};

for (const [provider, bindings] of Object.entries(REGISTRY)) {
  const problems = checkProviderBindings(provider, bindings, {
    requiredOperations: COMMERCE_OPERATION_IDS,
  });
  if (problems.length > 0) throw new ContractError("integration bindings", problems);
}

/** The providers that can serve an operation, in registry order. */
export function providersForOperation(operationId: string): string[] {
  return Object.entries(REGISTRY)
    .filter(([, bindings]) => Object.hasOwn(bindings, operationId))
    .map(([provider]) => provider);
}

export function bindingFor(provider: string, operationId: string): ProviderBinding | undefined {
  return REGISTRY[provider.trim().toLowerCase()]?.[operationId as CommerceOperationId];
}

/** What a call needs from the transport: the connection list and the proxy. Narrow on purpose. */
export interface CallOperationOAuthPort {
  isConfigured(): boolean;
  listIntegrations(): Promise<Array<{ integrationId: string; connected?: boolean }>>;
  proxy(input: {
    orgId: string;
    integrationId: string;
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    endpoint: string;
    data?: unknown;
    params?: Record<string, string>;
    headers?: Record<string, string>;
  }): Promise<unknown>;
}

export interface CallOperationDeps {
  oauth: CallOperationOAuthPort | null;
  /** Which providers the tenant has enabled, from tenant settings. */
  enabledProviders(orgId: string): Promise<ReadonlySet<string>>;
}

/**
 * Call a canonical operation against the tenant's connection (SRV-CM-12).
 *
 * The caller passes an operation id and a typed input and nothing else: no provider, no path, no query. Every failure mode is a *coded* domain error rather than a generic one, so
 * an integration misconfiguration is diagnosable from the response alone:
 *   - unknown operation               → not found (the id is not in the canonical set)
 *   - invalid input                   → validation, naming the field
 *   - no enabled provider serves it    → forbidden-by-configuration (unavailable)
 *   - enabled but not connected        → the same coded error as "not configured"
 */
export async function callOperation(
  deps: CallOperationDeps,
  orgId: string,
  operationId: string,
  input: unknown,
): Promise<unknown> {
  const schema = operationSchema(operationId);
  if (!schema) throw new NotFoundError("Operation", operationId);

  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ValidationError(first?.path.join(".") || "input", first?.message ?? "invalid input");
  }

  const enabled = await deps.enabledProviders(orgId);
  const provider = providersForOperation(operationId).find((name) => enabled.has(name));
  if (!provider) {
    throw new ServiceUnavailableError(
      `No enabled integration serves '${operationId}' for this tenant`,
    );
  }

  if (!deps.oauth?.isConfigured()) {
    throw new ServiceUnavailableError("OAuth connections are not configured on this deployment");
  }

  const connections = await deps.oauth.listIntegrations();
  // An entry that exists but is not connected is the same outcome for the caller: the provider is not usable.
  const connection = connections.find(
    (entry) => entry.integrationId === provider && entry.connected !== false,
  );
  if (!connection) {
    throw new ServiceUnavailableError(
      `Integration '${provider}' is enabled but has no connection configured`,
    );
  }

  const binding = bindingFor(provider, operationId);
  if (!binding) throw new NotFoundError("Operation", operationId);

  const values = parsed.data as Record<string, unknown>;
  const endpoint = fillBindingPath(binding, values);
  const data = binding.body?.(values);
  const declaredHeaders = binding.headers?.(values);
  // A binding that pre-encodes its body as a form string must also declare the type: the proxy forwards a string body
  // verbatim, and without the header the provider parses it as JSON (Stripe answered 400 "check your POST content type").
  const headers =
    typeof data === "string" &&
    !Object.keys(declaredHeaders ?? {}).some((key) => key.toLowerCase() === "content-type")
      ? { ...declaredHeaders, "Content-Type": "application/x-www-form-urlencoded" }
      : declaredHeaders;
  return deps.oauth.proxy({
    orgId,
    integrationId: connection.integrationId,
    method: binding.method,
    endpoint,
    data,
    params: binding.query?.(values),
    headers,
  });
}
