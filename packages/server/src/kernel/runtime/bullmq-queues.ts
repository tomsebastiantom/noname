/** BullMQ queue names — `{…}` hashtags required for Dragonfly (see docker-compose dragonfly command). */
export const BULLMQ_QUEUES = {
  ANALYTICS: "{analytics-events}",
  AGENT: "{agent-tasks}",
  CATALOG: "{catalog-builds}",
  EMAIL_OUTBOUND: "{email-outbound}",
  /** RFC-COMMS-001 §5.1 — transactional/service and marketing never share a queue. */
  COMMS_TX: "{comms-tx}",
  COMMS_BULK: "{comms-bulk}",
  /** RFC-COMMS-004: a broadcast too large to finish in one request. */
  COMMS_BROADCAST: "{comms-broadcast}",
  WEBHOOK_OUTBOUND: "{webhook-outbound}",
  EXTENSION_DELIVERY: "{extension-delivery}",
  PROVIDER_EVENTS: "{provider-events}",
  EVAL: "{eval-runs}",
  /** Scheduled platform work: one repeatable job per definition (see domains/schedules). */
  SCHEDULES: "{platform-schedules}",
  /** Tenant provisioning steps — retried, so a failed step is not a stalled tenant. */
  PROVISIONING: "{tenant-provisioning}",
  /** Durable notification-template repair runs (D-034 residual b): batched cursor + resume. */
  NOTIFICATION_TEMPLATE_REPAIR: "{notification-template-repair}",
  /** LLM model catalogue refresh (D-044): coalesced per provider, retried, read back by attempt. */
  LLM_REFRESH: "{llm-model-refresh}",
  /** Workflow event delivery (SRV-EX-12): the route answers 202 and the worker resolves waiting runs, with retries. */
  WORKFLOWS: "{workflow-advance}",
} as const;
