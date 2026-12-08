import { apiErrorSchema, apiSuccessSchema } from "../envelope";
import {
  SDK_OPERATIONS,
  SDK_RESPONSE_SCHEMAS,
  type SdkCallInput,
  type SdkOperation,
  type SdkResponse,
} from "./generated";

/**
 * The generated surface, re-exported: constants, operation types and the manifest-derived vocabulary. A consumer
 * imports everything workflow-API from this one entry point.
 */
export * from "./generated";

/**
 * The typed workflow client (A3 §2).
 *
 * **Generated, not transcribed.** Everything type-bearing in this module comes from `./generated`, which is
 * generated from `workflowRouteTable` and the capability manifest (`scripts/generate-workflow-sdk.mts`): operation
 * names, methods, paths, path parameters, bodies, queries, which credential each route accepts, and the response
 * type of each call (inferred from the same zod schema the server parses its reply with). This file is only the
 * *transport*: build a URL, attach the credential, parse the envelope, throw a coded error. It knows no route name
 * of its own, so a route added to the table appears here on regeneration and nowhere needs editing.
 *
 * The design follows the SDKs the RFC names as precedent — Temporal's client, Step Functions' `StartExecution`
 * with an IAM-scoped principal, GitHub's `workflow_dispatch` token — on the point that matters: **the caller holds a
 * credential narrowed to one action**, and the client's job is to make the narrowed call convenient and to make an
 * over-broad one impossible by type.
 *
 * Two credential kinds, matching the server's two (see `domains/workflows/http/caller.ts`):
 *
 * - `{ kind: "token", token }` — a scoped workflow token (`nnwf_…`): no session, no `x-org-id`, one workflow;
 * - `{ kind: "session", token, orgId }` — a signed-in user's access token, for the authoring and token-management
 *   operations the table marks `auth: "session"`.
 */

/**
 * A refusal from the API, with the discriminator a caller branches on (CON-04).
 *
 * `issues` is carried when the refusal has them (a workflow document that failed the publish gate, a coded 422) —
 * the server sends the issue list beside the envelope, and a client that discarded it would force the caller to
 * re-derive the same detail. Typed `unknown[]` because the envelope does not describe a domain's issue shape; the
 * workflow one is `WorkflowValidationIssueDto[]` from `../workflows`.
 */
export class WorkflowApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The envelope's `code` — including `WORKFLOW_TOKEN_*` for credential refusals. */
    readonly code: string,
    readonly issues?: unknown[],
  ) {
    super(message);
    this.name = "WorkflowApiError";
  }
}

/**
 * A **programming** error in the client, not a refusal from the API: no transport was supplied, or a path parameter
 * was missing. It is a separate type so a caller's `catch (e) { if (e instanceof WorkflowApiError) … }` retry logic
 * does not mistake its own bug for a server refusal it should retry.
 */
export class WorkflowSdkUsageError extends Error {
  constructor(
    message: string,
    readonly code: "CLIENT_WITHOUT_FETCH" | "MISSING_PATH_PARAM",
  ) {
    super(message);
    this.name = "WorkflowSdkUsageError";
  }
}

/**
 * The slice of `fetch` this client uses, declared structurally.
 *
 * The contracts package compiles with the ES lib only (no DOM, no Node globals): it is imported by the server, the
 * edge worker and the browser bundle, and a package that assumes one runtime's globals is a package that breaks in
 * the others. Declaring two members is the difference between "works in all three" and "needs a `lib` change that
 * hides it".
 */
export type WorkflowSdkFetchResult = {
  ok: boolean;
  status: number;
  text(): Promise<string>;
};

/** The caller's `fetch` (or the runtime's global one). Pass one that enforces a deadline. */
export type WorkflowSdkFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
  },
) => Promise<WorkflowSdkFetchResult>;

export type WorkflowCredential =
  | { kind: "token"; token: string }
  | {
      kind: "session";
      token: string;
      /** The tenant the session acts for (`x-org-id`). */
      orgId?: string;
    };

export interface WorkflowClientOptions {
  /** Origin of the API, e.g. `https://acme.example` — no `/api` suffix, no trailing slash required. */
  baseUrl: string;
  credential: WorkflowCredential;
  /**
   * The transport. Defaults to the runtime's global `fetch`; pass the repository's `fetchWithTimeout` (or any
   * deadline-enforcing wrapper) in a worker so a stalled API cannot pin the caller forever.
   */
  fetch?: WorkflowSdkFetch;
}

/** The client: one method per operation, all of them generated from the table. */
export type WorkflowClient = {
  readonly [K in SdkOperation]: (input?: SdkCallInput<K>) => Promise<SdkResponse<K>>;
} & {
  /** The generic form, for a caller that picks the operation at runtime. */
  call<K extends SdkOperation>(operation: K, input?: SdkCallInput<K>): Promise<SdkResponse<K>>;
  /** The operations this client may call, from the generated table. */
  readonly operations: typeof SDK_OPERATIONS;
};

/** Fill a path's `:name` segments, encoding each — the one place a URL is built for this API. */
function resolvePath(template: string, params: Record<string, string>): string {
  return template.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (_match, name: string) => {
    const value = params[name];
    if (value === undefined) {
      throw new WorkflowSdkUsageError(
        `missing path parameter "${name}" for ${template}`,
        "MISSING_PATH_PARAM",
      );
    }
    return encodeURIComponent(value);
  });
}

/**
 * A query string from the operation's query input.
 *
 * Built by hand rather than with `URLSearchParams`, which is a runtime global this package does not compile
 * against (see `WorkflowSdkFetchResult`), and which would percent-encode differently from `encodeURIComponent` on
 * the one thing that matters here: an event name and a correlation key are plain identifiers.
 */
function queryString(query: Record<string, unknown>): string {
  const pairs: string[] = [];
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    pairs.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`);
  }
  return pairs.length > 0 ? `?${pairs.join("&")}` : "";
}

/**
 * Build a client.
 *
 * A `token` credential needs no tenant header: the server takes the tenant from the credential, and sending an
 * `x-org-id` alongside it is the one way a caller could pretend to a tenant it does not hold (the server refuses a
 * disagreement, but the client should not create one).
 */
export function createWorkflowClient(options: WorkflowClientOptions): WorkflowClient {
  const base = options.baseUrl.replace(/\/+$/, "");
  const doFetch = options.fetch ?? (globalThis as { fetch?: WorkflowSdkFetch }).fetch;
  if (!doFetch) {
    throw new WorkflowSdkUsageError(
      "createWorkflowClient needs a fetch: this runtime has no global fetch, so pass `fetch` in the options",
      "CLIENT_WITHOUT_FETCH",
    );
  }
  // Narrowed once: the closure below must not re-check a global on every call.
  const transport: WorkflowSdkFetch = doFetch;

  async function call<K extends SdkOperation>(
    operation: K,
    input?: SdkCallInput<K>,
  ): Promise<SdkResponse<K>> {
    const descriptor = SDK_OPERATIONS[operation];
    // Fail before the round trip: a workflow token cannot publish or mint, and the table already knows it. A 403
    // from production is a worse place to learn this than a thrown error in a test.
    if (options.credential.kind === "token" && descriptor.auth === "session") {
      throw new WorkflowApiError(
        `"${String(operation)}" needs a human session: a workflow token cannot call it`,
        403,
        "FORBIDDEN",
      );
    }
    const parts = (input ?? {}) as {
      params?: Record<string, string>;
      body?: unknown;
      query?: Record<string, unknown>;
    };

    const headers: Record<string, string> = {
      authorization: `Bearer ${options.credential.token}`,
      accept: "application/json",
    };
    if (options.credential.kind === "session" && options.credential.orgId) {
      headers["x-org-id"] = options.credential.orgId;
    }
    const hasBody = parts.body !== undefined;
    if (hasBody) headers["content-type"] = "application/json";

    const response = await transport(
      `${base}${resolvePath(descriptor.path, parts.params ?? {})}${queryString(parts.query ?? {})}`,
      {
        method: descriptor.method,
        headers,
        ...(hasBody ? { body: JSON.stringify(parts.body) } : {}),
      },
    );

    const text = await response.text();
    // A body that will not parse is a protocol failure the client reports, not a value it swallows: the previous
    // `catch { return null }` made a truncated or proxied response look like an empty one (`EMPTY_BODY`), spending the
    // caller's retry budget on the wrong diagnosis. `silent-catch.test.ts` scans this package for exactly that.
    const parsedBody: unknown = text ? parseJsonBody(text) : null;

    if (!response.ok) {
      const error = apiErrorSchema.safeParse(parsedBody);
      // The issue list sits beside the envelope (a publish-gate refusal), so it is read from the raw body rather
      // than from `apiErrorSchema`, which does not describe a domain's issues.
      const issues = issuesOf(parsedBody);
      throw new WorkflowApiError(
        error.success ? error.data.error : `Workflow API responded ${response.status}`,
        response.status,
        error.success ? error.data.code : "UNKNOWN",
        issues,
      );
    }

    // An empty 204 has no payload to parse; every route in this table answers a body except that case.
    if (parsedBody === null) {
      throw new WorkflowApiError(
        `Workflow API returned an empty body for ${String(operation)}`,
        response.status,
        "EMPTY_BODY",
      );
    }
    const envelope = apiSuccessSchema.safeParse(parsedBody);
    if (!envelope.success) {
      throw new WorkflowApiError(
        `Workflow API returned a non-envelope body for ${String(operation)}`,
        response.status,
        "BAD_ENVELOPE",
      );
    }
    // Parse the payload the client received against the same schema the server used to produce it.
    const payload = SDK_RESPONSE_SCHEMAS[operation].safeParse(envelope.data.data);
    if (!payload.success) {
      throw new WorkflowApiError(
        `Workflow API answered ${String(operation)} with a shape its contract does not describe`,
        response.status,
        "CONTRACT_VIOLATION",
      );
    }
    return payload.data as SdkResponse<K>;
  }

  // One binding per operation, built from the generated table: a new route needs no edit here.
  const bound = Object.fromEntries(
    (Object.keys(SDK_OPERATIONS) as SdkOperation[]).map((operation) => [
      operation,
      (input?: unknown) => call(operation, input as never),
    ]),
  ) as Record<SdkOperation, (input?: unknown) => Promise<unknown>>;

  return {
    ...bound,
    call,
    operations: SDK_OPERATIONS,
  } as unknown as WorkflowClient;
}

/**
 * Parse a JSON body, reporting the failure as a typed protocol error.
 *
 * The `catch` rethrows a `WorkflowApiError` — a body that does not parse is a real failure with a code, so there is
 * nothing to swallow and nothing for the caller to guess. (The previous version returned `null`, which turned a
 * broken response into `EMPTY_BODY` and made the client's diagnosis wrong.)
 */
function parseJsonBody(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (cause) {
    throw new WorkflowApiError(
      `Workflow API returned a body that is not JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
      0,
      "BAD_ENVELOPE",
    );
  }
}

/** The domain detail a refusal may carry beside the envelope (`{ error, code, issues }`). */
function issuesOf(body: unknown): unknown[] | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const issues = (body as { issues?: unknown }).issues;
  return Array.isArray(issues) ? issues : undefined;
}

/**
 * Whether a credential may call an operation, from the generated table.
 *
 * The check a caller wants before wiring an integration: a workflow token cannot publish a definition or mint
 * another token, and finding that out at runtime is a 403 in production.
 */
export function canCallWithWorkflowToken(operation: SdkOperation): boolean {
  return SDK_OPERATIONS[operation].auth === "either";
}
