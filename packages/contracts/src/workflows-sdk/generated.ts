/**
 * GENERATED FILE — do not edit.
 *
 * Regenerate with `pnpm generate:workflow-sdk` (scripts/generate-workflow-sdk.mts).
 *
 * Sources of truth: `workflowRouteTable` in `../workflows` (method, path, request and response descriptors, and
 * which credential may call each route) and `workflowCapabilities()` in
 * `packages/server/src/domains/workflows/capabilities.ts` (the step vocabulary, itself derived from the validator).
 *
 * The drift test `packages/server/src/domains/workflows/sdk-drift.test.ts` fails when this file and those sources
 * disagree, so a route or a step cannot be added without the client learning about it.
 */

import type { z } from "zod";
import { workflowRouteTable } from "../workflows";

/** The manifest version the types below were generated from. */
export const SDK_CAPABILITIES_VERSION = "1";

/** The step vocabulary, in the manifest's order — the order a client should present it in. */
export const SDK_STEP_TYPES = [
  "send",
  "resolve",
  "transform",
  "wait",
  "await",
  "switch",
  "foreach",
  "workflow",
  "export",
  "end",
] as const;
export type SdkWorkflowStepType = (typeof SDK_STEP_TYPES)[number];

/** Each step's traits: whether it parks the run, and whether an explicit `next` is accepted. */
export const SDK_STEP_TRAITS = {
  send: { blocking: false, allowsNext: true },
  resolve: { blocking: false, allowsNext: true },
  transform: { blocking: false, allowsNext: true },
  wait: { blocking: true, allowsNext: true },
  await: { blocking: true, allowsNext: true },
  switch: { blocking: false, allowsNext: false },
  foreach: { blocking: false, allowsNext: false },
  workflow: { blocking: false, allowsNext: true },
  export: { blocking: false, allowsNext: true },
  end: { blocking: false, allowsNext: false },
} as const satisfies Record<SdkWorkflowStepType, { blocking: boolean; allowsNext: boolean }>;

/** The two drivers. `inline` cannot park, so it refuses every blocking step. */
export const SDK_DRIVERS = ["durable", "inline"] as const;
export type SdkWorkflowDriver = (typeof SDK_DRIVERS)[number];

/** Step modifiers (fields every step may carry), by name. */
export const SDK_MODIFIERS = ["retry", "catch"] as const;
export type SdkWorkflowModifier = (typeof SDK_MODIFIERS)[number];

/** Vocabulary the server publishes as *not yet* — a draft using one is rejected at publish. */
export const SDK_NOT_YET_FEATURES = [
  "task",
  "expr",
  "fork",
  "call",
  "schedule-trigger",
  "manual-trigger",
] as const;
export type SdkNotYetFeature = (typeof SDK_NOT_YET_FEATURES)[number];

/** A definition's limits, as the server enforces them. */
export const SDK_LIMITS = {
  maxSteps: 100,
  maxWaitDays: 30,
  maxSwitchCases: 20,
  maxConditionEntries: 20,
  maxVariables: 20,
  maxDescriptionLength: 500,
  maxExpressionLength: 2000,
  maxStepAttempts: 5,
  maxForeachItems: 100,
  maxForeachSteps: 10,
  maxForeachExecutions: 200,
} as const satisfies Record<string, number>;

/**
 * Every operation: its HTTP method, its path, the parameters the path takes, and which credential may
 * call it. A client built from this cannot spell a path the server does not mount.
 */
export const SDK_OPERATIONS = {
  capabilities: {
    method: "GET",
    path: "/api/workflows/capabilities",
    params: [],
    auth: "session",
  },
  validate: {
    method: "POST",
    path: "/api/workflows/validate",
    params: [],
    auth: "session",
  },
  definitions: {
    method: "GET",
    path: "/api/workflows/definitions",
    params: [],
    auth: "session",
  },
  createDefinition: {
    method: "POST",
    path: "/api/workflows/definitions",
    params: [],
    auth: "session",
  },
  definition: {
    method: "GET",
    path: "/api/workflows/definitions/:id",
    params: ["id"],
    auth: "session",
  },
  publishDefinition: {
    method: "POST",
    path: "/api/workflows/definitions/:id/publish",
    params: ["id"],
    auth: "session",
  },
  retireDefinition: {
    method: "POST",
    path: "/api/workflows/definitions/:id/retire",
    params: ["id"],
    auth: "session",
  },
  runs: {
    method: "GET",
    path: "/api/workflows/runs",
    params: [],
    auth: "either",
    tokenScope: "read",
  },
  startRun: {
    method: "POST",
    path: "/api/workflows/runs",
    params: [],
    auth: "either",
    tokenScope: "start",
  },
  run: {
    method: "GET",
    path: "/api/workflows/runs/:id",
    params: ["id"],
    auth: "either",
    tokenScope: "read",
  },
  runEvents: {
    method: "GET",
    path: "/api/workflows/runs/:id/events",
    params: ["id"],
    auth: "either",
    tokenScope: "read",
  },
  resumeRun: {
    method: "POST",
    path: "/api/workflows/runs/:id/resume",
    params: ["id"],
    auth: "either",
    tokenScope: "deliver",
  },
  cancelRun: {
    method: "POST",
    path: "/api/workflows/runs/:id/cancel",
    params: ["id"],
    auth: "either",
    tokenScope: "start",
  },
  deliverEvent: {
    method: "POST",
    path: "/api/workflows/events",
    params: [],
    auth: "either",
    tokenScope: "deliver",
  },
  backlog: {
    method: "GET",
    path: "/api/workflows/backlog",
    params: [],
    auth: "session",
  },
  mintToken: {
    method: "POST",
    path: "/api/workflows/tokens",
    params: [],
    auth: "session",
  },
  tokens: {
    method: "GET",
    path: "/api/workflows/tokens",
    params: [],
    auth: "session",
  },
  revokeToken: {
    method: "DELETE",
    path: "/api/workflows/tokens/:id",
    params: ["id"],
    auth: "session",
  },
} as const;
export type SdkOperation = keyof typeof SDK_OPERATIONS;

/** An operation a workflow token may not call: it needs a human session. */
export type SdkSessionOnlyOperation = {
  [K in SdkOperation]: (typeof SDK_OPERATIONS)[K]["auth"] extends "session" ? K : never;
}[SdkOperation];

/** The response type of each operation, inferred from the schema the server parses its reply with. */
export type SdkResponses = {
  capabilities: z.infer<typeof workflowRouteTable.capabilities.response>;
  validate: z.infer<typeof workflowRouteTable.validate.response>;
  definitions: z.infer<typeof workflowRouteTable.definitions.response>;
  createDefinition: z.infer<typeof workflowRouteTable.createDefinition.response>;
  definition: z.infer<typeof workflowRouteTable.definition.response>;
  publishDefinition: z.infer<typeof workflowRouteTable.publishDefinition.response>;
  retireDefinition: z.infer<typeof workflowRouteTable.retireDefinition.response>;
  runs: z.infer<typeof workflowRouteTable.runs.response>;
  startRun: z.infer<typeof workflowRouteTable.startRun.response>;
  run: z.infer<typeof workflowRouteTable.run.response>;
  runEvents: z.infer<typeof workflowRouteTable.runEvents.response>;
  resumeRun: z.infer<typeof workflowRouteTable.resumeRun.response>;
  cancelRun: z.infer<typeof workflowRouteTable.cancelRun.response>;
  deliverEvent: z.infer<typeof workflowRouteTable.deliverEvent.response>;
  backlog: z.infer<typeof workflowRouteTable.backlog.response>;
  mintToken: z.infer<typeof workflowRouteTable.mintToken.response>;
  tokens: z.infer<typeof workflowRouteTable.tokens.response>;
  revokeToken: z.infer<typeof workflowRouteTable.revokeToken.response>;
};

export type SdkResponse<K extends SdkOperation> = SdkResponses[K];

/** The runtime schema of each response — the client parses the wire it actually received. */
export const SDK_RESPONSE_SCHEMAS = {
  capabilities: workflowRouteTable.capabilities.response,
  validate: workflowRouteTable.validate.response,
  definitions: workflowRouteTable.definitions.response,
  createDefinition: workflowRouteTable.createDefinition.response,
  definition: workflowRouteTable.definition.response,
  publishDefinition: workflowRouteTable.publishDefinition.response,
  retireDefinition: workflowRouteTable.retireDefinition.response,
  runs: workflowRouteTable.runs.response,
  startRun: workflowRouteTable.startRun.response,
  run: workflowRouteTable.run.response,
  runEvents: workflowRouteTable.runEvents.response,
  resumeRun: workflowRouteTable.resumeRun.response,
  cancelRun: workflowRouteTable.cancelRun.response,
  deliverEvent: workflowRouteTable.deliverEvent.response,
  backlog: workflowRouteTable.backlog.response,
  mintToken: workflowRouteTable.mintToken.response,
  tokens: workflowRouteTable.tokens.response,
  revokeToken: workflowRouteTable.revokeToken.response,
} as const satisfies Record<SdkOperation, z.ZodTypeAny>;

/**
 * What each operation accepts. `never` is a route with no such part, so passing one is a type error;
 * `body` and `query` are the contract's *input* types, so a field with a server default stays optional.
 */
export type SdkCallInputMap = {
  capabilities: never;
  validate: { body: z.input<typeof workflowRouteTable.validate.body> };
  definitions: never;
  createDefinition: { body: z.input<typeof workflowRouteTable.createDefinition.body> };
  definition: { params: { id: string } };
  publishDefinition: { params: { id: string } };
  retireDefinition: { params: { id: string } };
  runs: { query?: z.input<typeof workflowRouteTable.runs.query> };
  startRun: { body: z.input<typeof workflowRouteTable.startRun.body> };
  run: { params: { id: string } };
  runEvents: { params: { id: string }; query?: z.input<typeof workflowRouteTable.runEvents.query> };
  resumeRun: { params: { id: string } };
  cancelRun: { params: { id: string } };
  deliverEvent: { body: z.input<typeof workflowRouteTable.deliverEvent.body> };
  backlog: never;
  mintToken: { body: z.input<typeof workflowRouteTable.mintToken.body> };
  tokens: never;
  revokeToken: { params: { id: string } };
};

export type SdkCallInput<K extends SdkOperation> = SdkCallInputMap[K];
