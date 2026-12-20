import {
  type AgentPolicies,
  type AgentPolicy,
  type AgentRuntimePolicy,
  agentRuntimeOverridesSchema,
} from "@noname/contracts";
import { z } from "zod";
import { ValidationError } from "../errors/domain-error";

/**
 * AR-F1 tenant runtime policy resolver.
 *
 * One source: the tenant settings document (`tenant_settings`), read through the existing cached
 * `tenantSettings.get(orgId)` path. The budget fields (`agentBudget` / `agentPolicies.runCeiling`,
 * `monthlyBudget`, `actionsPerRun`) remain the spend limit enforced by the A1 budget envelope and
 * the existing agent guards; this resolver only answers the rate, concurrency and model/provider
 * ceiling, which the shared Redis limiter and the worker gate enforce.
 *
 * Resolution order is field by field, later wins:
 *   1. shipped defaults, optionally set by deployment env (`AGENT_RUNTIME_*`);
 *   2. tenant org block `agentRuntimePolicy`;
 *   3. tenant per-agent override `agentPolicies[<catalogue type>]`;
 *   4. tenant per-channel override `agentRuntimePolicy.channels[<channel>]`;
 *   5. enterprise/operator override (`AGENT_RUNTIME_ENTERPRISE_OVERRIDES[orgId]`), whose
 *      org, agent and channel blocks are applied last. It is deployment configuration, not a
 *      tenant-editable store, so an enterprise contract can pin or raise limits without a second
 *      quota store.
 */

export const DEFAULT_MAX_CONCURRENT_RUNS = 4;
export const DEFAULT_RUNS_PER_MINUTE = 6;

export interface ResolvedRuntimePolicy {
  maxConcurrentRuns: number;
  runsPerMinute: number;
  burst: number;
  /** `null` means the deployment allowlist is the only model ceiling. */
  allowedModels: readonly string[] | null;
  /** `null` means no extra provider ceiling. */
  allowedProviders: readonly string[] | null;
}

/** The tenant-settings slice this resolver reads. */
export interface RuntimePolicySource {
  agentPolicies?: AgentPolicies | null;
  agentRuntimePolicy?: AgentRuntimePolicy | null;
}

/** An operator/enterprise override for one org: the same shape plus per-agent overrides. */
export interface EnterpriseRuntimeOverride {
  maxConcurrentRuns?: number;
  runsPerMinute?: number;
  burst?: number;
  allowedModels?: string[];
  allowedProviders?: string[];
  channels?: Record<string, AgentRuntimeOverridesLike>;
  agents?: Record<string, AgentRuntimeOverridesLike>;
}

type AgentRuntimeOverridesLike = Pick<
  AgentPolicy,
  "maxConcurrentRuns" | "runsPerMinute" | "burst" | "allowedModels" | "allowedProviders"
>;

function positiveEnvInt(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(
      name,
      `agent runtime limits must be positive integers (got "${value}")`,
    );
  }
  return parsed;
}

/** Shipped defaults, overridable by deployment env (the enterprise-wide default layer). */
export function defaultRuntimePolicy(env: NodeJS.ProcessEnv = process.env): ResolvedRuntimePolicy {
  const maxConcurrentRuns = positiveEnvInt(
    env.AGENT_RUNTIME_MAX_CONCURRENT_RUNS,
    DEFAULT_MAX_CONCURRENT_RUNS,
    "AGENT_RUNTIME_MAX_CONCURRENT_RUNS",
  );
  const runsPerMinute = positiveEnvInt(
    env.AGENT_RUNTIME_RUNS_PER_MINUTE,
    DEFAULT_RUNS_PER_MINUTE,
    "AGENT_RUNTIME_RUNS_PER_MINUTE",
  );
  const burst = positiveEnvInt(env.AGENT_RUNTIME_BURST, runsPerMinute, "AGENT_RUNTIME_BURST");
  return {
    maxConcurrentRuns,
    runsPerMinute,
    burst,
    allowedModels: null,
    allowedProviders: null,
  };
}

const enterpriseOverrideSchema = agentRuntimeOverridesSchema.extend({
  channels: z.record(z.string().trim().min(1), agentRuntimeOverridesSchema).optional(),
  agents: z.record(z.string().trim().min(1), agentRuntimeOverridesSchema).optional(),
});
const enterpriseMapSchema = z.record(z.string().trim().min(1), enterpriseOverrideSchema);

/**
 * Parse the operator's per-org enterprise overrides from env.
 *
 * Malformed configuration throws at composition time instead of silently dropping the override:
 * a policy that looks configured in ops but is not enforced is worse than a boot failure.
 */
export function enterpriseRuntimeOverridesFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, EnterpriseRuntimeOverride> {
  const raw = env.AGENT_RUNTIME_ENTERPRISE_OVERRIDES?.trim();
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ValidationError(
      "AGENT_RUNTIME_ENTERPRISE_OVERRIDES",
      "must be a JSON object of per-org runtime overrides",
    );
  }
  const result = enterpriseMapSchema.safeParse(parsed);
  if (!result.success) {
    throw new ValidationError(
      "AGENT_RUNTIME_ENTERPRISE_OVERRIDES",
      "does not match the runtime policy shape (positive integers, non-empty model/provider lists)",
    );
  }
  return result.data as Record<string, EnterpriseRuntimeOverride>;
}

function applyOverrides(
  base: ResolvedRuntimePolicy,
  layer: AgentRuntimeOverridesLike | null | undefined,
): ResolvedRuntimePolicy {
  if (!layer) return base;
  return {
    maxConcurrentRuns: layer.maxConcurrentRuns ?? base.maxConcurrentRuns,
    runsPerMinute: layer.runsPerMinute ?? base.runsPerMinute,
    burst:
      layer.burst ??
      // A layer that changes only the rate keeps an inherited burst only when it explicitly named
      // one; otherwise a burst equal to the new rate is the honest default.
      (layer.runsPerMinute !== undefined ? layer.runsPerMinute : base.burst),
    allowedModels:
      layer.allowedModels !== undefined ? [...layer.allowedModels] : base.allowedModels,
    allowedProviders:
      layer.allowedProviders !== undefined ? [...layer.allowedProviders] : base.allowedProviders,
  };
}

export interface ResolveRuntimePolicyInput {
  settings: RuntimePolicySource | null | undefined;
  agentType?: string | null;
  channel?: string | null;
  enterprise?: EnterpriseRuntimeOverride | null;
  defaults?: ResolvedRuntimePolicy;
}

/** Resolve one scope's effective runtime policy (org + optional agent/channel + enterprise). */
export function resolveRuntimePolicy(input: ResolveRuntimePolicyInput): ResolvedRuntimePolicy {
  const defaults = input.defaults ?? defaultRuntimePolicy();
  const settings = input.settings;
  const agentType = input.agentType?.trim() || undefined;
  const channel = input.channel?.trim() || undefined;
  let resolved = applyOverrides(defaults, input.settings?.agentRuntimePolicy ?? null);
  if (agentType) resolved = applyOverrides(resolved, settings?.agentPolicies?.[agentType]);
  if (channel) {
    resolved = applyOverrides(resolved, settings?.agentRuntimePolicy?.channels?.[channel] ?? null);
  }
  const enterprise = input.enterprise;
  if (enterprise) {
    resolved = applyOverrides(resolved, enterprise);
    if (agentType) resolved = applyOverrides(resolved, enterprise.agents?.[agentType]);
    if (channel) resolved = applyOverrides(resolved, enterprise.channels?.[channel]);
  }
  return resolved;
}

export interface ResolvedRuntimeLimits {
  /** Org-wide tier: every acquire consumes this bucket and lease list. */
  org: ResolvedRuntimePolicy;
  /** Scope tier for the request's agent/channel (the org tier when neither is present). */
  scope: ResolvedRuntimePolicy;
}

/**
 * Resolve both tiers from one settings read and one resolution, so the limiter keys and limits
 * come from the same policy snapshot ("resolve once"). The org tier never receives agent/channel
 * overrides; the scope tier does.
 */
export function resolveRuntimeLimits(input: ResolveRuntimePolicyInput): ResolvedRuntimeLimits {
  const org = resolveRuntimePolicy({
    settings: input.settings,
    enterprise: input.enterprise,
    defaults: input.defaults,
  });
  const scope = input.agentType || input.channel ? resolveRuntimePolicy(input) : org;
  return { org, scope };
}

function normalizedSet(values: readonly string[]): Set<string> {
  return new Set(values.map((value) => value.trim().toLowerCase()).filter(Boolean));
}

/**
 * Allowed model entries may be written bare (`gpt-4o-mini`) or provider-qualified
 * (`openai/gpt-4o-mini`); bare entries use the gateway's own default provider (`openai`), so a
 * tenant's list matches the configured `provider/model` spec instead of never matching it.
 */
function normalizedModelSet(values: readonly string[]): Set<string> {
  return new Set(values.map((value) => normalizeModelSpec(value)).filter(Boolean));
}

/** Normalize both a configured candidate and an allowed list entry to `provider/model`. */
function normalizeModelSpec(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return "";
  return trimmed.includes("/") ? trimmed : `openai/${trimmed}`;
}

/** Parse `provider/model` the same way the model gateway does (bare model = openai). */
export function providerOfModelSpec(spec: string): string {
  const trimmed = spec.trim();
  const slash = trimmed.indexOf("/");
  return (slash === -1 ? "openai" : trimmed.slice(0, slash)).trim().toLowerCase();
}

/** Whether the tenant policy permits this configured model/provider. `false` fails closed in the worker gate. */
export function isModelAllowedByPolicy(
  policy: Pick<ResolvedRuntimePolicy, "allowedModels" | "allowedProviders">,
  modelSpec: string,
): boolean {
  const spec = normalizeModelSpec(modelSpec);
  const provider = providerOfModelSpec(modelSpec);
  if (policy.allowedProviders && !normalizedSet(policy.allowedProviders).has(provider)) {
    return false;
  }
  if (policy.allowedModels && !normalizedModelSet(policy.allowedModels).has(spec)) {
    return false;
  }
  return true;
}
