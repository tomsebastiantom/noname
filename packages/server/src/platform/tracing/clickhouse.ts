import { trace, type Tracer } from "@opentelemetry/api";

/**
 * The ClickHouse client has a built-in tracer (structurally the OTel Tracer API) that emits
 * `clickhouse.query` / `clickhouse.insert` / `clickhouse.command` spans with db.system.name,
 * db.namespace, operation, table, query_id and outcome attributes — deliberately no SQL text.
 * Passing this tracer at client construction is the only hook needed.
 */
export function clickHouseTracer(): Tracer {
  return trace.getTracer("noname-server.clickhouse");
}
