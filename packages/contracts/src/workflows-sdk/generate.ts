import type { WorkflowCapabilitiesDto } from "../workflows";
import { workflowRouteTable } from "../workflows";

/**
 * The workflow SDK's generator (A3 §2) — a **pure function from the sources to the module text**.
 *
 * Two inputs, both already authoritative, and deliberately no third one:
 *
 * 1. `workflowRouteTable` (`@noname/contracts/workflows`) — every operation: method, path, request descriptors,
 *    response descriptor, and which credential may call it. The server parses its responses with the same entries,
 *    so "the SDK and the server agree" is a consequence of both reading one table rather than a promise.
 * 2. `workflowCapabilities()` (`domains/workflows/capabilities.ts`) — the published step vocabulary, passed in
 *    because this package cannot import the server. The manifest is itself generated from the validator's own zod
 *    schemas, so the chain is: validator → manifest → SDK types, with no hand-written copy anywhere.
 *
 * Why the generated module is generated and not hand-written: a typed client is a projection of the API, and a
 * projection that is maintained by hand is a second source of truth that lags by one release. The regression this
 * prevents is concrete — this repository already had a hand-derived path map spell a different base path than the
 * server mounted, which 404'd every call and was found by a human, not a test.
 *
 * The generator is pure (no fs, no clock, no path) so the drift test can call it and compare: `pnpm
 * generate:workflow-sdk` writes the file, and `domains/workflows/sdk-drift.test.ts` regenerates it in memory and
 * fails when the committed file and the sources disagree.
 */

export interface WorkflowSdkGenerationInput {
  manifest: WorkflowCapabilitiesDto;
  routeTable?: typeof workflowRouteTable;
}

const HEADER = `/**
 * GENERATED FILE — do not edit.
 *
 * Regenerate with \`pnpm generate:workflow-sdk\` (scripts/generate-workflow-sdk.mts).
 *
 * Sources of truth: \`workflowRouteTable\` in \`../workflows\` (method, path, request and response descriptors, and
 * which credential may call each route) and \`workflowCapabilities()\` in
 * \`packages/server/src/domains/workflows/capabilities.ts\` (the step vocabulary, itself derived from the validator).
 *
 * The drift test \`packages/server/src/domains/workflows/sdk-drift.test.ts\` fails when this file and those sources
 * disagree, so a route or a step cannot be added without the client learning about it.
 */
`;

function quote(value: string): string {
  return JSON.stringify(value);
}

/** Path parameters are the `:name` segments — derived, so there is no `params` list to keep in sync. */
function pathParams(path: string): string[] {
  return [...path.matchAll(/:([A-Za-z_][A-Za-z0-9_]*)/g)].map((match) => match[1] as string);
}

function tuple(values: readonly string[]): string {
  return `[${values.map(quote).join(", ")}]`;
}

/**
 * A tuple literal with one entry per line — for the two lists whose single-line form exceeds the repository's line
 * width once the declaration prefix is counted (so the formatter keeps them this way).
 */
function multilineTuple(values: readonly string[], indent = ""): string {
  if (values.length === 0) return "[]";
  return `[\n${values.map((value) => `${indent}  ${quote(value)},`).join("\n")}\n${indent}]`;
}

/**
 * The generated module text.
 *
 * Formatting is deterministic (LF, two-space indent, the repository's biome width) so two runs of the generator
 * produce byte-identical output; the drift test additionally compares with whitespace normalised, so a formatter
 * pass cannot be mistaken for a divergence.
 */
export function buildWorkflowSdkSource(input: WorkflowSdkGenerationInput): string {
  const table = input.routeTable ?? workflowRouteTable;
  const manifest = input.manifest;
  const steps = manifest.steps;
  const drivers = manifest.drivers;
  const modifiers = manifest.modifiers;
  const limits = Object.entries(manifest.limits);
  const operations = Object.entries(table) as Array<
    [string, { method: string; path: string; auth: "session" | "either"; tokenScope?: string }]
  >;

  const stepTypes = steps.map((step) => step.type);
  const lines: string[] = [];

  lines.push(HEADER);
  lines.push('import type { z } from "zod";');
  lines.push('import { workflowRouteTable } from "../workflows";');
  lines.push("");
  lines.push("/** The manifest version the types below were generated from. */");
  lines.push(`export const SDK_CAPABILITIES_VERSION = ${quote(manifest.version)};`);
  lines.push("");
  lines.push(
    "/** The step vocabulary, in the manifest's order — the order a client should present it in. */",
  );
  lines.push(`export const SDK_STEP_TYPES = ${multilineTuple(stepTypes)} as const;`);
  lines.push("export type SdkWorkflowStepType = (typeof SDK_STEP_TYPES)[number];");
  lines.push("");
  lines.push(
    "/** Each step's traits: whether it parks the run, and whether an explicit `next` is accepted. */",
  );
  lines.push("export const SDK_STEP_TRAITS = {");
  for (const step of steps) {
    lines.push(
      `  ${step.type}: { blocking: ${step.blocking}, allowsNext: ${step.allowsNext ?? true} },`,
    );
  }
  lines.push(
    "} as const satisfies Record<SdkWorkflowStepType, { blocking: boolean; allowsNext: boolean }>;",
  );
  lines.push("");
  lines.push("/** The two drivers. `inline` cannot park, so it refuses every blocking step. */");
  lines.push(`export const SDK_DRIVERS = ${tuple(drivers.map((driver) => driver.id))} as const;`);
  lines.push("export type SdkWorkflowDriver = (typeof SDK_DRIVERS)[number];");
  lines.push("");
  lines.push("/** Step modifiers (fields every step may carry), by name. */");
  lines.push(
    `export const SDK_MODIFIERS = ${tuple(modifiers.map((modifier) => modifier.name))} as const;`,
  );
  lines.push("export type SdkWorkflowModifier = (typeof SDK_MODIFIERS)[number];");
  lines.push("");
  lines.push(
    "/** Vocabulary the server publishes as *not yet* — a draft using one is rejected at publish. */",
  );
  lines.push(
    `export const SDK_NOT_YET_FEATURES = ${multilineTuple(manifest.notYet.map((entry) => entry.feature))} as const;`,
  );
  lines.push("export type SdkNotYetFeature = (typeof SDK_NOT_YET_FEATURES)[number];");
  lines.push("");
  lines.push("/** A definition's limits, as the server enforces them. */");
  lines.push("export const SDK_LIMITS = {");
  for (const [name, value] of limits) lines.push(`  ${name}: ${value},`);
  lines.push("} as const satisfies Record<string, number>;");
  lines.push("");
  lines.push("/**");
  lines.push(
    " * Every operation: its HTTP method, its path, the parameters the path takes, and which credential may",
  );
  lines.push(" * call it. A client built from this cannot spell a path the server does not mount.");
  lines.push(" */");
  lines.push("export const SDK_OPERATIONS = {");
  for (const [operation, route] of operations) {
    const params = pathParams(route.path);
    lines.push(`  ${operation}: {`);
    lines.push(`    method: ${quote(route.method)},`);
    lines.push(`    path: ${quote(route.path)},`);
    lines.push(`    params: ${tuple(params)},`);
    lines.push(`    auth: ${quote(route.auth)},`);
    if (route.tokenScope) lines.push(`    tokenScope: ${quote(route.tokenScope)},`);
    lines.push("  },");
  }
  lines.push("} as const;");
  lines.push("export type SdkOperation = keyof typeof SDK_OPERATIONS;");
  lines.push("");
  lines.push("/** An operation a workflow token may not call: it needs a human session. */");
  lines.push("export type SdkSessionOnlyOperation = {");
  lines.push(
    '  [K in SdkOperation]: (typeof SDK_OPERATIONS)[K]["auth"] extends "session" ? K : never;',
  );
  lines.push("}[SdkOperation];");
  lines.push("");
  lines.push(
    "/** The response type of each operation, inferred from the schema the server parses its reply with. */",
  );
  lines.push("export type SdkResponses = {");
  for (const [operation] of operations) {
    lines.push(`  ${operation}: z.infer<typeof workflowRouteTable.${operation}.response>;`);
  }
  lines.push("};");
  lines.push("");
  lines.push("export type SdkResponse<K extends SdkOperation> = SdkResponses[K];");
  lines.push("");
  lines.push(
    "/** The runtime schema of each response — the client parses the wire it actually received. */",
  );
  lines.push("export const SDK_RESPONSE_SCHEMAS = {");
  for (const [operation] of operations) {
    lines.push(`  ${operation}: workflowRouteTable.${operation}.response,`);
  }
  lines.push("} as const satisfies Record<SdkOperation, z.ZodTypeAny>;");
  lines.push("");
  lines.push("/**");
  lines.push(
    " * What each operation accepts. `never` is a route with no such part, so passing one is a type error;",
  );
  lines.push(
    " * `body` and `query` are the contract's *input* types, so a field with a server default stays optional.",
  );
  lines.push(" */");
  lines.push("export type SdkCallInputMap = {");
  for (const [operation, route] of operations) {
    const params = pathParams(route.path);
    const parts: string[] = [];
    if (params.length > 0) {
      parts.push(`params: { ${params.map((name) => `${name}: string`).join("; ")} }`);
    }
    const entry = table[operation as keyof typeof table] as {
      body?: unknown;
      query?: unknown;
    };
    if (entry.body) {
      parts.push(`body: z.input<typeof workflowRouteTable.${operation}.body>`);
    }
    if (entry.query) {
      parts.push(`query?: z.input<typeof workflowRouteTable.${operation}.query>`);
    }
    if (parts.length === 0) {
      lines.push(`  ${operation}: never;`);
      continue;
    }
    const single = `  ${operation}: { ${parts.join("; ")} };`;
    if (single.length <= 100) {
      lines.push(single);
      continue;
    }
    lines.push(`  ${operation}: {`);
    for (const part of parts) lines.push(`    ${part};`);
    lines.push("  };");
  }
  lines.push("};");
  lines.push("");
  lines.push("export type SdkCallInput<K extends SdkOperation> = SdkCallInputMap[K];");
  lines.push("");

  return `${lines.join("\n")}`;
}

/**
 * The comparison form: whitespace-insensitive, so a formatter pass is not a divergence but a changed route, step or
 * type name always is.
 */
export function normalizeWorkflowSdkSource(source: string): string {
  return source.replace(/\r\n/g, "\n").replace(/\s+/g, " ").trim();
}
