import { randomUUID } from "node:crypto";
import Redis from "ioredis";
import { noteSwallowed } from "../../platform/swallowed";
import { ServiceUnavailableError } from "../errors/domain-error";
import { recordRuntimeBackoff, recordRuntimeLimiterDecision } from "./metrics";
import { getRedisConnection } from "./redis";
import {
  defaultRuntimePolicy,
  type EnterpriseRuntimeOverride,
  enterpriseRuntimeOverridesFromEnv,
  type ResolvedRuntimeLimits,
  type ResolvedRuntimePolicy,
  type RuntimePolicySource,
  resolveRuntimeLimits,
} from "./runtime-policy";

/**
 * Shared Redis runtime limiter (AR-F1).
 *
 * The policy source is `runtime-policy.ts`; this module owns the distributed state on the queue
 * Redis (`REDIS_URL`, never the evictable cache instance). One Lua script per acquire makes the
 * token buckets and concurrency leases all-or-nothing across API/worker replicas:
 *
 * - Every request checks the **org tier** (bucket + lease set) and, when agent/channel/provider is
 *   present, a **scope tier** keyed by those dimensions. The effective concurrency is the
 *   intersection of the two lease sets; the effective rate is bounded by both buckets.
 * - Buckets are Redis hashes `{tokens, ts}` refilled lazily from the caller-supplied clock.
 * - Leases are sorted sets scored by expiry; `ZREMRANGEBYSCORE` prunes members left by a crashed
 *   worker without a sweeper. Release is a `ZREM` of the lease id and is idempotent. Renew refreshes
 *   the score.
 * - All keys for one org are hash-tagged `{orgId}` so a Redis Cluster deployment keeps them in one
 *   slot.
 * - A Redis failure denies (`unavailable`) with a bounded retry delay: fail closed, no process-local
 *   fallback and no spin loop.
 */

export const RUNTIME_LIMITER_PREFIX = "noname:rt";

/** The subset of ioredis this module needs; tests inject a fake or a real client adapter. */
export interface LimiterRedis {
  eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>;
}

export interface LimiterRedisClient extends LimiterRedis {
  close(): Promise<void>;
  del(keys: string[]): Promise<number>;
}

/**
 * Dedicated command client for the limiter, on the shared queue Redis.
 *
 * `getRedisConnection()` returns the BullMQ options, whose `maxRetriesPerRequest: null` would queue
 * commands forever during an outage — exactly what a limiter must not do. The limiter therefore
 * overrides the retry/timeout settings: one retry, bounded command/connect timeouts. The offline
 * queue stays on (its default) so the first command after a cold start waits for the handshake
 * rather than rejecting every request while the client is still connecting; `maxRetriesPerRequest`
 * still turns a real outage into a bounded rejection. A request during an outage fails closed.
 */
export function createRedisLimiterClient(): LimiterRedisClient {
  const base = getRedisConnection();
  const client = new Redis({
    ...base,
    maxRetriesPerRequest: 1,
    commandTimeout: 5000,
    connectTimeout: 5000,
  });
  // ioredis emits an `error` event on every failed reconnect; without a listener Node reports an
  // unhandled error. The actual command rejection still reaches the caller and is counted there.
  client.on("error", (cause) => noteSwallowed("runtime-limiter.redis", cause));
  return {
    eval: (script, numKeys, ...args) => client.eval(script, numKeys, ...args) as Promise<unknown>,
    del: (keys) => (keys.length > 0 ? client.del(...keys) : Promise.resolve(0)),
    async close() {
      const graceful = client.quit().catch(() => "ignored");
      await Promise.race([graceful, new Promise((resolve) => setTimeout(resolve, 1_000))]);
      try {
        client.disconnect();
      } catch (cause) {
        noteSwallowed("runtime-limiter.close", cause);
      }
    },
  };
}

function tierSuffixes(input: {
  agentType?: string | null;
  channel?: string | null;
  provider?: string | null;
}): string[] {
  const suffixes = ["org"];
  const agent = input.agentType?.trim();
  const channel = input.channel?.trim();
  const provider = input.provider?.trim();
  if (agent || channel || provider) {
    suffixes.push(
      `agent:${encodeSegment(agent || "*")}:channel:${encodeSegment(channel || "*")}:provider:${encodeSegment(provider || "*")}`,
    );
  }
  return suffixes;
}

/**
 * The exact Redis keys one limiter scope uses. Exported for tests and the load harness cleanup;
 * it is the same construction `planTiers` uses, so a cleanup cannot drift from the limiter.
 */
export function runtimeLimiterKeys(input: {
  prefix?: string;
  orgId: string;
  agentType?: string | null;
  channel?: string | null;
  provider?: string | null;
}): string[] {
  const prefix = input.prefix ?? RUNTIME_LIMITER_PREFIX;
  const tag = orgTag(input.orgId);
  return tierSuffixes(input).flatMap((suffix) => [
    `${prefix}:${tag}:rate:${suffix}`,
    `${prefix}:${tag}:lease:${suffix}`,
  ]);
}

const ACQUIRE_SCRIPT = `
local now = tonumber(ARGV[1])
local ttlMs = tonumber(ARGV[2])
local leaseId = ARGV[3]
local commit = tonumber(ARGV[4])
local bucketCount = tonumber(ARGV[5])
local idx = 6
local buckets = {}
for i = 1, bucketCount do
  local rate = tonumber(ARGV[idx])
  local burst = tonumber(ARGV[idx + 1])
  idx = idx + 2
  buckets[i] = { key = KEYS[i], rate = rate, burst = burst }
end
local leaseCount = tonumber(ARGV[idx])
idx = idx + 1
local leaseLimits = {}
for i = 1, leaseCount do
  leaseLimits[i] = tonumber(ARGV[idx])
  idx = idx + 1
end

local rateFail = false
local rateWait = 0
for i, b in ipairs(buckets) do
  local data = redis.call('HMGET', b.key, 'tokens', 'ts')
  local tokens = tonumber(data[1])
  local ts = tonumber(data[2])
  if tokens == nil or ts == nil then
    tokens = b.burst
    ts = now
  end
  local elapsed = now - ts
  if elapsed < 0 then elapsed = 0 end
  tokens = math.min(b.burst, tokens + elapsed * b.rate)
  if tokens < 1 then
    rateFail = true
    local wait = 60000
    if b.rate > 0 then wait = math.ceil((1 - tokens) / b.rate) end
    if wait > rateWait then rateWait = wait end
  end
  b.tokens = tokens
end

local leaseFail = false
local leaseWait = 0
for i = 1, leaseCount do
  local key = KEYS[bucketCount + i]
  redis.call('ZREMRANGEBYSCORE', key, '-inf', now)
  local count = redis.call('ZCARD', key)
  if count >= leaseLimits[i] then
    leaseFail = true
    local earliest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
    local wait = 1000
    if earliest[2] then wait = tonumber(earliest[2]) - now end
    if wait < 1 then wait = 1 end
    if wait > leaseWait then leaseWait = wait end
  end
end

if rateFail or leaseFail then
  local code = 1
  if rateFail and leaseFail then code = 3 elseif leaseFail then code = 2 end
  local wait = rateWait
  if leaseWait > wait then wait = leaseWait end
  return {0, wait, code}
end

if commit == 0 then return {1, 0, 0} end

for i, b in ipairs(buckets) do
  redis.call('HSET', b.key, 'tokens', b.tokens - 1, 'ts', now)
  local bucketTtl = math.ceil(b.burst / b.rate) + 60000
  if bucketTtl < 1000 then bucketTtl = 1000 end
  redis.call('PEXPIRE', b.key, bucketTtl)
end
local expiry = now + ttlMs
for i = 1, leaseCount do
  local key = KEYS[bucketCount + i]
  redis.call('ZADD', key, expiry, leaseId)
  redis.call('PEXPIRE', key, ttlMs * 2 + 60000)
end
return {1, 0, 0}
`;

const RELEASE_SCRIPT = `
local removed = 0
for i = 1, #KEYS do
  removed = removed + redis.call('ZREM', KEYS[i], ARGV[1])
end
return removed
`;

const RENEW_SCRIPT = `
local now = tonumber(ARGV[1])
local ttlMs = tonumber(ARGV[2])
local leaseId = ARGV[3]
local expiry = now + ttlMs
local renewed = 0
for i = 1, #KEYS do
  if redis.call('ZSCORE', KEYS[i], leaseId) then
    redis.call('ZADD', KEYS[i], expiry, leaseId)
    redis.call('PEXPIRE', KEYS[i], ttlMs * 2 + 60000)
    renewed = renewed + 1
  end
end
return renewed
`;

type Reply = [number, number, number];

function parseReply(raw: unknown): Reply {
  if (!Array.isArray(raw) || raw.length < 3) {
    throw new ServiceUnavailableError("Runtime limiter returned an unexpected reply");
  }
  const ok = Number(raw[0]);
  const wait = Number(raw[1]);
  const code = Number(raw[2]);
  if (![0, 1].includes(ok) || !Number.isFinite(wait) || !Number.isFinite(code)) {
    throw new ServiceUnavailableError("Runtime limiter returned an invalid reply");
  }
  return [ok, wait, code];
}

function denialReason(code: number): "rate" | "concurrency" | "rate+concurrency" {
  if (code === 3) return "rate+concurrency";
  if (code === 2) return "concurrency";
  return "rate";
}

export interface RuntimeLease {
  id: string;
  release(): Promise<void>;
  /** Refresh the expiry; returns false when the lease already expired/was reclaimed. */
  renew(): Promise<boolean>;
}

export type RuntimeAcquireResult =
  | {
      ok: true;
      lease: RuntimeLease;
      limits: ResolvedRuntimeLimits;
      policy: ResolvedRuntimePolicy;
    }
  | {
      ok: false;
      reason: "rate" | "concurrency" | "rate+concurrency" | "unavailable";
      retryAfterMs: number;
    };

export type RuntimeRateCheck =
  | { ok: true }
  | {
      ok: false;
      reason: "rate" | "unavailable";
      retryAfterMs: number;
    };

export interface RuntimeScopeInput {
  orgId: string;
  agentType?: string | null;
  channel?: string | null;
  provider?: string | null;
  /** Metric label: `agent_worker`, `workflow_resume`, `mcp`, `agent_enqueue`, ... */
  scope: string;
}

export interface RuntimeLimiterDeps {
  /** The tenant settings read path (cached `tenantSettings.get`); absent uses defaults only. */
  settings?: { get(orgId: string): Promise<RuntimePolicySource | null> };
  redis: LimiterRedis;
  clock?: () => number;
  enterprise?: Record<string, EnterpriseRuntimeOverride>;
  defaults?: ResolvedRuntimePolicy;
  /** Lease TTL when a caller does not name one. Callers name a scope-appropriate value. */
  leaseTtlMs?: number;
  /** Delay returned for a Redis outage; callers back off at least this long. */
  outageBackoffMs?: number;
  prefix?: string;
}

export interface TenantRuntimeLimiter {
  resolveLimits(input: {
    orgId: string;
    agentType?: string | null;
    channel?: string | null;
  }): Promise<ResolvedRuntimeLimits>;
  acquire(
    input: RuntimeScopeInput & {
      ttlMs?: number;
      limits?: ResolvedRuntimeLimits;
    },
  ): Promise<RuntimeAcquireResult>;
  /** Read-only token availability check for pre-enqueue admission; never consumes a token. */
  checkRate(
    input: RuntimeScopeInput & { limits?: ResolvedRuntimeLimits },
  ): Promise<RuntimeRateCheck>;
}

function encodeSegment(value: string): string {
  return encodeURIComponent(value);
}

function orgTag(orgId: string): string {
  return `{${encodeSegment(orgId)}}`;
}

interface TierPlan {
  bucketKeys: string[];
  bucketRates: number[];
  bucketBursts: number[];
  leaseKeys: string[];
  leaseLimits: number[];
}

function planTiers(input: {
  prefix: string;
  orgId: string;
  agentType?: string | null;
  channel?: string | null;
  provider?: string | null;
  limits: ResolvedRuntimeLimits;
}): TierPlan {
  const tag = orgTag(input.orgId);
  const prefix = input.prefix;
  const plan: TierPlan = {
    bucketKeys: [],
    bucketRates: [],
    bucketBursts: [],
    leaseKeys: [],
    leaseLimits: [],
  };
  const suffixes = tierSuffixes(input);
  const policies = [input.limits.org, input.limits.scope];
  for (let index = 0; index < suffixes.length; index += 1) {
    const suffix = suffixes[index] as string;
    const policy = policies[index] as ResolvedRuntimePolicy;
    plan.bucketKeys.push(`${prefix}:${tag}:rate:${suffix}`);
    plan.bucketRates.push(policy.runsPerMinute / 60_000);
    plan.bucketBursts.push(Math.max(1, policy.burst));
    plan.leaseKeys.push(`${prefix}:${tag}:lease:${suffix}`);
    plan.leaseLimits.push(Math.max(1, policy.maxConcurrentRuns));
  }
  return plan;
}

/**
 * Build the policy-aware tenant runtime limiter around a Redis client.
 */
export function createTenantRuntimeLimiter(deps: RuntimeLimiterDeps): TenantRuntimeLimiter {
  const clock = deps.clock ?? (() => Date.now());
  const enterprise = deps.enterprise ?? enterpriseRuntimeOverridesFromEnv();
  const defaults = deps.defaults ?? defaultRuntimePolicy();
  const leaseTtlMs = deps.leaseTtlMs ?? 60_000;
  const outageBackoffMs = deps.outageBackoffMs ?? 5_000;
  const prefix = deps.prefix ?? RUNTIME_LIMITER_PREFIX;

  async function resolveLimits(input: {
    orgId: string;
    agentType?: string | null;
    channel?: string | null;
  }): Promise<ResolvedRuntimeLimits> {
    const settings = deps.settings ? await deps.settings.get(input.orgId) : null;
    return resolveRuntimeLimits({
      settings,
      agentType: input.agentType,
      channel: input.channel,
      enterprise: enterprise[input.orgId] ?? null,
      defaults,
    });
  }

  function unavailable(scope: string, retryAfterMs = outageBackoffMs): RuntimeAcquireResult {
    recordRuntimeLimiterDecision({ scope, decision: "denied", reason: "unavailable" });
    return { ok: false, reason: "unavailable", retryAfterMs };
  }

  function makeLease(leaseKeys: string[], id: string, ttlMs: number): RuntimeLease {
    return {
      id,
      async release() {
        if (leaseKeys.length === 0) return;
        try {
          await deps.redis.eval(RELEASE_SCRIPT, leaseKeys.length, ...leaseKeys, id);
        } catch (cause) {
          // The TTL is the backstop; a failed release must not turn a completed run into a retry.
          noteSwallowed("runtime-limiter.release", cause);
        }
      },
      async renew() {
        if (leaseKeys.length === 0) return true;
        try {
          const reply = await deps.redis.eval(
            RENEW_SCRIPT,
            leaseKeys.length,
            ...leaseKeys,
            clock(),
            ttlMs,
            id,
          );
          return Number(reply) === leaseKeys.length;
        } catch (cause) {
          noteSwallowed("runtime-limiter.renew", cause);
          return false;
        }
      },
    };
  }

  return {
    resolveLimits,

    async acquire(input) {
      let limits: ResolvedRuntimeLimits;
      try {
        limits = input.limits ?? (await resolveLimits(input));
      } catch (cause) {
        noteSwallowed("runtime-limiter.policy", cause);
        return unavailable(input.scope);
      }
      try {
        const plan = planTiers({
          prefix,
          orgId: input.orgId,
          agentType: input.agentType,
          channel: input.channel,
          provider: input.provider,
          limits,
        });
        const leaseId = randomUUID();
        const ttlMs = Math.max(1_000, input.ttlMs ?? leaseTtlMs);
        const now = clock();
        const keys = [...plan.bucketKeys, ...plan.leaseKeys];
        const args: Array<string | number> = [now, ttlMs, leaseId, 1, plan.bucketKeys.length];
        for (let i = 0; i < plan.bucketKeys.length; i += 1) {
          args.push(plan.bucketRates[i] ?? 0, plan.bucketBursts[i] ?? 1);
        }
        args.push(plan.leaseKeys.length, ...plan.leaseLimits);
        const reply = parseReply(
          await deps.redis.eval(ACQUIRE_SCRIPT, keys.length, ...keys, ...args),
        );
        if (reply[0] !== 1) {
          const reason = denialReason(reply[2]);
          recordRuntimeLimiterDecision({ scope: input.scope, decision: "denied", reason });
          return {
            ok: false,
            reason,
            retryAfterMs: Math.max(1, Math.ceil(reply[1])),
          };
        }
        recordRuntimeLimiterDecision({ scope: input.scope, decision: "allowed", reason: "ok" });
        return {
          ok: true,
          lease: makeLease(plan.leaseKeys, leaseId, ttlMs),
          limits,
          policy: limits.scope,
        };
      } catch (cause) {
        noteSwallowed("runtime-limiter.acquire", cause);
        return unavailable(input.scope);
      }
    },

    async checkRate(input) {
      let limits: ResolvedRuntimeLimits;
      try {
        limits = input.limits ?? (await resolveLimits(input));
      } catch (cause) {
        noteSwallowed("runtime-limiter.policy", cause);
        recordRuntimeLimiterDecision({
          scope: input.scope,
          decision: "denied",
          reason: "unavailable",
        });
        return { ok: false, reason: "unavailable", retryAfterMs: outageBackoffMs };
      }
      try {
        const plan = planTiers({
          prefix,
          orgId: input.orgId,
          agentType: input.agentType,
          channel: input.channel,
          provider: input.provider,
          limits,
        });
        const args: Array<string | number> = [
          clock(),
          leaseTtlMs,
          "check",
          0,
          plan.bucketKeys.length,
        ];
        for (let i = 0; i < plan.bucketKeys.length; i += 1) {
          args.push(plan.bucketRates[i] ?? 0, plan.bucketBursts[i] ?? 1);
        }
        // A rate check never touches leases: the org/scope concurrency limits are for acquire.
        args.push(0);
        const reply = parseReply(
          await deps.redis.eval(
            ACQUIRE_SCRIPT,
            plan.bucketKeys.length,
            ...plan.bucketKeys,
            ...args,
          ),
        );
        if (reply[0] !== 1) {
          recordRuntimeLimiterDecision({
            scope: input.scope,
            decision: "denied",
            reason: "rate",
          });
          return { ok: false, reason: "rate", retryAfterMs: Math.max(1, Math.ceil(reply[1])) };
        }
        recordRuntimeLimiterDecision({ scope: input.scope, decision: "allowed", reason: "ok" });
        return { ok: true };
      } catch (cause) {
        noteSwallowed("runtime-limiter.check", cause);
        recordRuntimeLimiterDecision({
          scope: input.scope,
          decision: "denied",
          reason: "unavailable",
        });
        return { ok: false, reason: "unavailable", retryAfterMs: outageBackoffMs };
      }
    },
  };
}

/** Count a backoff/delay decision (worker requeue, sweep release, MCP 429). */
export function noteRuntimeBackoff(scope: string, reason: string): void {
  recordRuntimeBackoff(scope, reason);
}
