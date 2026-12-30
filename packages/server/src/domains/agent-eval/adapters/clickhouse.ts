import type { ClickHouseClient } from "@clickhouse/client";
import { createClient } from "@clickhouse/client";
import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import { clickHouseTracer } from "../../../platform/tracing/clickhouse";
import { agentEvalError } from "../errors";
import {
  type AgentEvalResultRow,
  type AgentEvalResultStorage,
  fromClickHouseResultRow,
  toClickHouseResultRow,
} from "../results";
import type { AgentEvalCaseResult } from "../types";
import { normalizeEvalOrgId, normalizeEvalUuid } from "../validation";

export const AGENT_EVAL_RESULTS_TABLE = "agent_eval_results";
export const DEFAULT_AGENT_EVAL_READ_LIMIT = 1_000;
export const MAX_AGENT_EVAL_READ_LIMIT = 5_000;

function getClickHouseCredentials(): { username: string; password: string } {
  const username = process.env.CLICKHOUSE_USER;
  const password = process.env.CLICKHOUSE_PASSWORD;
  if (process.env.NODE_ENV === "production") {
    if (!username || !password) {
      throw new ServiceUnavailableError(
        "CLICKHOUSE_USER and CLICKHOUSE_PASSWORD are required in production",
      );
    }
    return { username, password };
  }
  return {
    username: username || "noname",
    password: password || "noname_dev",
  };
}

function createEvalClickHouseClient(): ClickHouseClient {
  const url = process.env.CLICKHOUSE_URL || "http://localhost:8123";
  const { username, password } = getClickHouseCredentials();
  return createClient({
    url,
    username,
    password,
    database: process.env.CLICKHOUSE_DB || "app",
    request_timeout: 10_000,
    tracer: clickHouseTracer(),
  });
}

/**
 * One shared client per process, following the trace/analytics adapters. The
 * eval adapter never issues DDL: `packages/server/clickhouse/migrate.ts` applies
 * `0004_agent_eval_results.sql` before the API rolls. The small client/env
 * factory is duplicated from the trace adapter on purpose (no cross-domain
 * adapter import); the two stay in sync on env defaults and the production
 * credential check.
 */
const state: { client: ClickHouseClient | null } = { client: null };

function resolveClient(injected: ClickHouseClient | undefined): ClickHouseClient {
  if (injected) return injected;
  if (state.client) return state.client;
  const created = createEvalClickHouseClient();
  state.client = created;
  return created;
}

function resolveLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_AGENT_EVAL_READ_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_AGENT_EVAL_READ_LIMIT) {
    throw agentEvalError(
      "AGENT_EVAL_INVALID_LIMIT",
      `limit must be an integer in 1..${MAX_AGENT_EVAL_READ_LIMIT}`,
    );
  }
  return limit;
}

function normalizedTextOrThrow(value: string, field: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128) {
    throw agentEvalError("AGENT_EVAL_INVALID_QUERY", `${field} must be 1..128 characters`, {
      field,
    });
  }
  return trimmed;
}

export function createClickHouseAgentEvalResultStorage(
  options: { client?: ClickHouseClient } = {},
): AgentEvalResultStorage {
  const client = resolveClient(options.client);

  async function readRows(
    query: string,
    queryParams: Record<string, string | number>,
  ): Promise<AgentEvalCaseResult[]> {
    const result = await client.query({ query, format: "JSONEachRow", query_params: queryParams });
    const rows = await result.json<Record<string, unknown>>();
    return rows.map(fromClickHouseResultRow);
  }

  return {
    async append(results) {
      if (results.length === 0) return;
      await client.insert({
        table: AGENT_EVAL_RESULTS_TABLE,
        // The row interface stays exact; expand to a plain record only at the client boundary.
        values: results.map((result) => ({ ...toClickHouseResultRow(result) })),
        format: "JSONEachRow",
      });
    },

    async listRunResults(orgId, runId, options = {}) {
      const org = normalizeEvalOrgId(orgId);
      const run = normalizeEvalUuid(runId, "runId");
      const limit = resolveLimit(options.limit);
      return readRows(
        `SELECT * FROM ${AGENT_EVAL_RESULTS_TABLE}
         WHERE org_id = {orgId:String} AND run_id = {runId:UUID}
         ORDER BY started_at ASC, case_id ASC
         LIMIT {limit:UInt32}`,
        { orgId: org, runId: run, limit },
      );
    },

    async listCaseResults(orgId, suiteId, suiteVersion, caseId, options = {}) {
      const org = normalizeEvalOrgId(orgId);
      const suite = normalizedTextOrThrow(suiteId, "suiteId");
      const version = normalizedTextOrThrow(suiteVersion, "suiteVersion");
      const caseName = normalizedTextOrThrow(caseId, "caseId");
      const limit = resolveLimit(options.limit);
      return readRows(
        `SELECT * FROM ${AGENT_EVAL_RESULTS_TABLE}
         WHERE org_id = {orgId:String} AND suite_id = {suiteId:String}
           AND suite_version = {suiteVersion:String} AND case_id = {caseId:String}
         ORDER BY started_at ASC, run_id ASC
         LIMIT {limit:UInt32}`,
        { orgId: org, suiteId: suite, suiteVersion: version, caseId: caseName, limit },
      );
    },
  };
}

export type AgentEvalResultRowWriter = (result: AgentEvalCaseResult) => AgentEvalResultRow;
