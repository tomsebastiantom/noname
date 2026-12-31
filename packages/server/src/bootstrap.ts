import { labelOf } from "@noname/documents";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { createAgentCapabilityWiring } from "./composition/agent-capabilities";
import { createAgentExecutorsForServer } from "./composition/agent-executors";
import { createAgentHooks } from "./composition/agent-hooks";
import { createWorkflowAgentStep } from "./composition/agent-step";
import { createBootAuthMail } from "./composition/auth-mail";
import { createAnalyticsSpanStore } from "./composition/clickhouse-span-store";
import { warmBootCaches } from "./composition/boot-warm";
import { mountCapabilityTransports } from "./composition/capability-transports";
import { composeCommerceContribution, createCommerceStaticManifest } from "./composition/commerce";
import { mountExternalConnections } from "./composition/external-connections";
import { mountObservabilityErrorHandling } from "./composition/observability-errors";
import { mountObservabilityReadRoutes } from "./composition/observability-read";
import { createFormContactPort } from "./composition/form-contact";
import { createLlmComposition } from "./composition/llm";
import { mountPreviewRoutes } from "./composition/preview";
import { createCapabilityHandlerRunTree } from "./composition/run-tree";
import { createRuntimeComposition } from "./composition/runtime";
import { createRuntimeLimits } from "./composition/runtime-limits";
import { createSecretStore } from "./composition/secrets";
import { mountSignupSurface } from "./composition/signup";
import { createCurrentSlugResolver, createSiteDomainRouteDeps } from "./composition/site-domain";
import { createTraceStoreForServer } from "./composition/trace-store";
import { deleteZitadelOrg } from "./composition/zitadel-org";
import type { DomainEventName } from "./domain-events";
import { createAgentDocumentDeps, createAgentDomain } from "./domains/agent";
import { createPostgresAgentTaskStorage } from "./domains/agent/adapters/postgres";
import { createAgentRegistryStorage } from "./domains/agent/adapters/registry-postgres";
import { createZitadelAgentProvisioner } from "./domains/agent/zitadel-provisioning";
import { createAIGenerationRoutes, createAIPipelineDomain } from "./domains/ai-generation";
import { createAIGenerationStorage } from "./domains/ai-generation/adapters/postgres";
import { createAnalyticsDomain } from "./domains/analytics";
import {
  createClickHouseAnalyticsStorage,
  startClickHouseEnsure,
} from "./domains/analytics/adapters/clickhouse";
import { getAnalyticsQueue } from "./domains/analytics/queue";
import { createReplayBlobStorage } from "./domains/analytics/replay-storage";
import { vaultSigningConfigFromEnv } from "./domains/attestation";
import { createPostgresAudienceMemberRowSource } from "./domains/audiences/read-audience-member-rows";
import { lateBoundAuthAuditSink } from "./domains/auth/audit-sink";
import { createAuthDomain, createAuthorization } from "./domains/auth/composition";
import { createAuthLockDatabase } from "./domains/auth/lock-pool";
import { capabilityEntries, createCapabilityRegistry } from "./domains/capabilities";
import { createCollabDomain } from "./domains/collab";
import { createCollabAutomergeChunkStore } from "./domains/collab/collab-automerge-chunk-store";
import { createPostgresOrderRowSource } from "./domains/commerce/read-order-rows";
import { createContentTeamScope } from "./domains/documents";
import { createPostgresContentAdminSearchStore } from "./domains/documents/adapters/content-admin";
import { listTenantSettingsSlugs } from "./domains/documents/adapters/content-scope";
import { createPostgresDocumentStorage } from "./domains/documents/adapters/postgres";
import { createAssetStorage } from "./domains/documents/assets/binary";
import { createEdgeSlugCacheFromEnv } from "./domains/edge/slug-cache";
import { createLateBoundAuditWriter } from "./domains/evidence/audit-writer";
import { verifyAuditChains } from "./domains/evidence/chain-verify";
import type { EvidenceService } from "./domains/evidence/ports";
import { filterVisibleAudit } from "./domains/evidence/visibility";
import {
  createIntegrationFormCheckout,
  registerFormActivityTypes,
  registerFormCapabilities,
  registerFormSettlementSubscriber,
} from "./domains/forms";
import { createPostgresFormUploadTicketRepository } from "./domains/forms/adapters/postgres-uploads";
import {
  createR2FormUploadStorage,
  unconfiguredFormUploadStorage,
} from "./domains/forms/adapters/r2-uploads";
import { digestVariables } from "./domains/notifications";
import { createNotificationsStore } from "./domains/notifications/adapters/postgres-store";
import { createPostgresDeliveryRowSource } from "./domains/notifications/read-delivery-rows";
import { createPreviewTrace } from "./domains/preview";
import { createPostgresPreviewStore } from "./domains/preview/adapters/postgres";
import { createReleaseDomain } from "./domains/release";
import {
  createPostgresChannelStore,
  createPostgresEnvironmentStore,
  createPostgresPointerStore,
  createPostgresReleaseStore,
} from "./domains/release/adapters/postgres";
import { createGateVerdictService } from "./domains/release/verdict";
import { createExportExpiryHandler, createReportsDomain } from "./domains/reports";
import { createPostgresReportExportRepository } from "./domains/reports/adapters/postgres";
import { createReportsObjectStorage } from "./domains/reports/storage";
import type { ScheduleHandler } from "./domains/schedules/definitions";
import { createSecretsDomain } from "./domains/secrets";
import { createTenantDomain } from "./domains/tenant";
import { createCatalogBuildStore } from "./domains/tenant/adapters/build-store";
import { createExtensionInstallStore } from "./domains/tenant/adapters/postgres-installs";
import { createCatalogBundleStorage } from "./domains/tenant/adapters/r2";
import { createExtensionInstallService } from "./domains/tenant/extension-install-service";
import { registerExtensionInstallRoutes } from "./domains/tenant/http/routes/extension-installs";
import { createPackSigner, packSigningConfigFromEnv } from "./domains/tenant/pack-signing";
import { createSiteDomainService, type SiteDomainService } from "./domains/tenant/site-domain";
import { createTenantDirectoryPostgresStore } from "./domains/tenant-registry/adapters/postgres";
import { enqueueProvisioning } from "./domains/tenant-registry/provisioning/queue";
import {
  createDocumentWorkflowTokenStore,
  createEvidenceWorkflowDocumentAudit,
  createEvidenceWorkflowTokenAudit,
  createWorkflowsDomain,
  createWorkflowTokenService,
  WORKFLOW_SWEEP_LIMIT,
} from "./domains/workflows";
import { createWorkflowExportHandler } from "./domains/workflows/export-handler";
import { workflowGenerationContext } from "./domains/workflows/generation-context";
import { createWorkflowNotifyPort } from "./domains/workflows/notify-port";
import type { ExportHandler } from "./domains/workflows/ports";
import { createDatabase } from "./drizzle";
import { setAgentGrantResolver } from "./kernel/auth/agent-grant-resolver";
import { setAgentIdentityResolver } from "./kernel/auth/agent-registry-resolver";
import { ServiceUnavailableError } from "./kernel/errors/domain-error";
import { installHttpTracing } from "./kernel/http/http-tracing";
import { eventBus } from "./kernel/runtime/event-bus";
import { registerShutdownTask } from "./kernel/runtime/lifecycle";
import { observeHttpRequest } from "./kernel/runtime/metrics";
import { r2ConfigFromEnv } from "./kernel/runtime/r2";
import { redisCounter } from "./kernel/runtime/redis-counter";
import { zitadelIssuer } from "./kernel/runtime/zitadel-issuer";
import { assertEnvContract } from "./platform/env-contract";
import { createLateBoundHandler } from "./platform/late-bound";
import { assertProductionSecrets } from "./platform/production-secrets";
import { noteSwallowed } from "./platform/swallowed";
import { mountAdminOverviewRoute } from "./routes/admin-overview";
import { mountAttestationRoutes } from "./routes/attestation";
import { mountAudienceRoutes } from "./routes/audiences";
import { mountAnalyticsRoutes } from "./routes/analytics";
import { startBackgroundWork } from "./routes/background";
import { mountDocumentRoutes } from "./routes/documents";
import { mountEdgeRoutes } from "./routes/edge";
import { mountEvalRoutes } from "./routes/eval";
import { mountEvidenceRoutes } from "./routes/evidence";
import { mountFlagRoutes } from "./routes/flags";
import { createFlagSummaryReader } from "./domains/flags/agent-summaries";
import type { FlagSummaryReader } from "./domains/agent/flag-summary-port";
import { mountFormRoutes } from "./routes/forms";
import { createDatabaseProbe, mountHealthRoutes } from "./routes/health";
import { mountIntegrationRoutes } from "./routes/integrations";
import { mountLlmRoutes } from "./routes/llm";
import {
  registerQueueDepthCollector,
  startAggregateTransitionDefinitionRelay,
} from "./routes/metrics-collectors";
import { mountNotificationRoutes } from "./routes/notifications";
import { mountPlatformAdminRoutes } from "./routes/platform-admin";
import { createPlatformCredentials, mountPlatformAuditRoutes } from "./routes/platform-audit";
import { mountPlatformTenantRoutes } from "./routes/platform-tenants";
import { mountPublicStorefront } from "./routes/public-storefront";
import { createSchedules } from "./routes/schedules";
import { createTenantDirectory } from "./routes/tenant-directory";
import { createProvisioningDefaults, createTenantProvisioning } from "./routes/tenant-provisioning";
import { createTenantPurge } from "./routes/tenant-purge";
import { createTransitionHook } from "./routes/transition-hook";
import { mountWebhookRoutes } from "./routes/webhooks";

/**
 * Builds the full domain graph (services, routes, and — unless `RUN_WORKERS=false` — background
 * BullMQ workers) and the Hono app that exposes it.
 *
 * This is shared between `index.ts` (binds HTTP, is the API replica) and `worker.ts` (never
 * binds HTTP, is the worker replica) because HTTP routes and background workers both come out of
 * the same domain factories — e.g. `createAgentDomain` returns both `routes` and `worker` in one
 * call. Splitting that apart per-domain would be a much larger refactor; gating worker startup
 * via `RUN_WORKERS` (see `shared/worker-runtime.ts`) gets the actual goal — HTTP and job-processing
 * scaling independently, on separate DB connection pools — without it.
 */
export async function createApp(): Promise<Hono> {
  // One read of the bucket configuration; adapters receive it, they never read the env themselves.
  const r2 = r2ConfigFromEnv();
  // Both fail closed before the pool exists or a port is bound; env-contract.ts states each value's consequence.
  assertEnvContract();
  assertProductionSecrets();

  const app = new Hono();

  // Must come before any `app.route(...)` below — Hono matches middleware/handlers in registration order.
  installHttpTracing(app);

  /**
   * Request metrics. Labelled by the matched **route pattern** (`c.req.routePath`), never the raw URL:
   * `/api/runtime/cart/<uuid>/addToCart` would otherwise create an unbounded label set and take the
   * scrape down with it. Unmatched requests collapse to a placeholder for the same reason.
   */
  app.use("*", async (c, next) => {
    const startedAt = performance.now();
    await next();
    const route = c.req.matchedRoutes.at(-1)?.path ?? "unmatched";
    observeHttpRequest({
      method: c.req.method,
      route,
      status: c.res.status,
      durationSeconds: (performance.now() - startedAt) / 1000,
    });
  });

  /** Readiness/metrics state: the probe is assigned once the pool exists, below. Until then the replica is correctly reported unready. */
  const startedAt = Date.now();
  const databaseProbe = createDatabaseProbe();

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new ServiceUnavailableError(
      "DATABASE_URL is required (Postgres). Start Postgres via `podman compose up postgres` (Docker also works).",
    );
  }
  const db = createDatabase(databaseUrl);
  // Lifecycle idempotency transactions hold a connection across IdP calls; keep them off the main request pool.
  const authLockDb = createAuthLockDatabase(databaseUrl, createDatabase);
  databaseProbe.current = async () => {
    try {
      await db.execute(sql`select 1`);
      return true;
    } catch (error) {
      console.error("[readiness] database probe failed", error);
      return false;
    }
  };
  // Prime the state so `/metrics` is meaningful before the first readiness probe arrives, and so a
  // broken pool is visible in the logs at boot rather than only when a probe first fails.
  if (!(await databaseProbe.current())) {
    console.warn(
      "[readiness] startup database probe failed; /ready will report unready until it recovers",
    );
  }
  const observabilityErrors = mountObservabilityErrorHandling(app, db);
  mountHealthRoutes(app, { probe: databaseProbe, startedAt });
  const storage = createPostgresDocumentStorage(db);
  // A3: the scoped workflow token. The documents row (no migration) is the revocation authority; the HMAC envelope
  // only makes the id unforgeable, and every verify is followed by a row read (fail-closed when the store is absent).
  const workflowTokens = createWorkflowTokenService({
    store: createDocumentWorkflowTokenStore(storage),
  });
  const workflowTokenAudit = createEvidenceWorkflowTokenAudit((input) => {
    // Mint/revoke are identity-adjacent acts; the evidence chain owns the attribution, like capability writes.
    if (!evidenceAudit) return Promise.resolve(undefined);
    return evidenceAudit.audit(input);
  });
  // A5a: publish and retire are lifecycle acts on a version. Same evidence-chain seam, its own subject.
  const workflowDefinitionAudit = createEvidenceWorkflowDocumentAudit((input) => {
    if (!evidenceAudit) return Promise.resolve(undefined);
    return evidenceAudit.audit(input);
  });

  // Wired after the auth domain is built (it depends on documents); a publish that arrives before then
  // used to be dropped silently. The late-bound handler throws instead.
  const authProviderPublished =
    createLateBoundHandler<[string, string, string]>("auth provider publish");

  const authorization = createAuthorization();

  // The raw store, before the documents domain: its write hook moves an auth-provider secret out of the content row (SRV-ID-04), and the store depends only on the vault config.
  const { store: secretStore, writable: secretStoreWritable } = createSecretStore();

  let siteDomains: SiteDomainService | undefined;
  const previewStore = createPostgresPreviewStore(db);
  // The evidence domain mounts after auth/documents; audit directions are late-bound like `siteDomain` below.
  let evidenceAudit: EvidenceService | undefined;
  const previewAudit = {
    listAudit: async (orgId: string, subjectType: string, subjectId: string) =>
      evidenceAudit ? evidenceAudit.listAudit(orgId, subjectType, subjectId) : [],
  };
  const previewTrace = createPreviewTrace({
    documents: storage,
    commentStore: previewStore,
    audit: previewAudit,
  });
  let promoteAudit:
    | ((input: {
        orgId: string;
        action: string;
        actorType: "user";
        actorId: string;
        subjectType: string;
        subjectId: string;
        metadata?: Record<string, unknown>;
      }) => Promise<unknown>)
    | undefined;
  const docs = mountDocumentRoutes(app, {
    storage,
    contentAdminSearch: createPostgresContentAdminSearchStore(db),
    assetBinary: createAssetStorage(r2),
    authorization,
    // Only a store that can take a secret is wired as a writer; the env fallback cannot, and wiring it would fail every auth-provider write.
    secretStore: secretStoreWritable ? secretStore : undefined,
    // Late-bound: the site-domain service needs the settings service this mount creates (G1).
    siteDomain: createSiteDomainRouteDeps(() => siteDomains),
    // The review guard: promotion is refused unless the trace has no blocker (or the one ack flag accepts it).
    preview: {
      trace: (orgId, snapshotId) => previewTrace.trace(orgId, snapshotId),
      audit: async (input) => {
        if (!promoteAudit)
          throw new ServiceUnavailableError(
            "promote audit is used before the evidence domain is mounted",
          );
        await promoteAudit(input);
      },
    },
    onContentPublished: async (orgId, type, id) => {
      await authProviderPublished.run(orgId, type, id);
    },
  });

  const secrets = createSecretsDomain({
    store: secretStore,
    tenantSettings: docs.service.tenantSettings,
  });

  const notificationsStore = createNotificationsStore(db);
  const notifications = mountNotificationRoutes(app, {
    db,
    store: notificationsStore,
    secrets: secrets.service,
    content: docs.service.content,
    tenantSettings: docs.service.tenantSettings,
    // Late-bound: audiences is created below, and this closure only runs on a broadcast request.
    listAudienceMembers: (orgId, audienceKey, limit) =>
      audiences.service.listActiveMemberUserIds(orgId, audienceKey, new Date(), limit),
    workerErrorSink: observabilityErrors.service,
  });

  const formContact = createFormContactPort(notifications.storage);
  // RFC D5–D8: one auth-owned set-password mechanism shared by onboarding, signup owner, Team invite, Forgot.
  const authMail = createBootAuthMail(notifications.service);
  const auth = createAuthDomain({
    secretStore,
    teams: createContentTeamScope(db),
    authorization,
    avatarRateCounter: redisCounter,
    auditWriter: createLateBoundAuditWriter(() => evidenceAudit),
    audit: lateBoundAuthAuditSink(() => evidenceAudit),
    db,
    lockDb: authLockDb,
    tenantSettings: docs.service.tenantSettings,
    assets: docs.service.assets,
    content: docs.service.content,
    storage,
    notifications: notifications.service,
    setPasswordLinks: authMail,
    // RFC-COMMS-001: creating a user also creates their contact, so the record exists before the
    // first message rather than being conjured by it.
    contacts: notifications.storage,
  });
  authProviderPublished.set(auth.onAuthProviderPublished);

  const { audiences, commerceAudienceActivityProjector } = mountAudienceRoutes(app, db, {
    readEnabledLocales: async (orgId) => (await docs.service.siteLocales.read(orgId)).locales,
  });

  const flags = mountFlagRoutes(app, db);
  const flagSummaryReader: FlagSummaryReader = createFlagSummaryReader(flags.storage);

  // ClickHouse is a sink: boot must succeed without it, and the schema ensure retries in the background.
  void startClickHouseEnsure();
  const replayStorage = createReplayBlobStorage(r2);
  const spanStore = createAnalyticsSpanStore(registerShutdownTask);
  const analytics = await createAnalyticsDomain({
    storage: createClickHouseAnalyticsStorage(),
    replayStorage,
    queue: getAnalyticsQueue(),
    getAudiencePerformance: (filters) => audiences.service.getExperiencePerformance(filters),
    spanStore,
    workerErrorSink: observabilityErrors.service,
  });
  mountAnalyticsRoutes(app, { analytics, observabilityErrors });
  app.route("/api/observability", observabilityErrors.routes);
  mountObservabilityReadRoutes(app, replayStorage);

  const commerceStatic = createCommerceStaticManifest();
  const { evidence, commerceOrderProjector, auditSubjectPermissions } = mountEvidenceRoutes(app, {
    db,
    evidencePermissions: commerceStatic.evidencePermissions,
  });
  evidenceAudit = evidence.service;
  promoteAudit = (input) => evidence.service.audit(input);
  // The workflow cutover from D-012 extraction: one store, the version pin map, the document computer and the retire path.
  const runtimeComposition = createRuntimeComposition({
    db,
    tenantSettings: docs.service.tenantSettings,
    commerce: commerceStatic,
    documentAudit: workflowDefinitionAudit,
    onTransitionComplete: createTransitionHook({
      commerceOrderProjector,
      commerceAudienceActivityProjector,
      audiences,
      analytics,
      notifications,
    }),
  });
  const runtime = runtimeComposition.runtime;
  startAggregateTransitionDefinitionRelay({ relay: runtime.relay, registerShutdownTask });

  registerQueueDepthCollector();

  const isExtensionInstalled = async (orgId: string, extension: string): Promise<boolean> => {
    try {
      const manifest = await tenant.service.getManifest(orgId);
      return manifest.extensions?.includes(extension) ?? false;
    } catch (cause) {
      noteSwallowed("bootstrap.extension-installed", cause);
      return false;
    }
  };

  const integrations = mountIntegrationRoutes(app, {
    subscribe: eventBus.subscribe,
    isExtensionInstalled,
    secrets: secrets.service,
    tenantSettings: docs.service.tenantSettings,
    providerEventRuntime: runtime.engine,
    commerce: commerceStatic,
    db,
    workerErrorSink: observabilityErrors.service,
  });

  const commerce = composeCommerceContribution(commerceStatic, {
    runtime: runtime.engine,
    integrations: integrations.service,
    catalog: docs.service.content,
    evidence: evidence.service,
  });
  const capabilities = createCapabilityRegistry(capabilityEntries(commerce.capabilities));
  const llmComposition = createLlmComposition({
    db,
    audit: evidence.service.audit,
    workerErrorSink: observabilityErrors.service,
  });
  const handlerRunTree = createCapabilityHandlerRunTree({
    db,
    registry: capabilities,
    llm: llmComposition.llm,
  });
  const capabilityWiring = createAgentCapabilityWiring(db, evidence.service, isExtensionInstalled);
  const externalConnections = mountExternalConnections(app, {
    db,
    registry: capabilities,
    isExtensionInstalled,
    evidence: evidence.service,
  });

  // The checkout port: the integration layer's `checkout.create` operation (the same Stripe binding commerce uses), so
  // there is one provider path. `available` is the publish gate's probe — the tenant's connected Stripe binding.
  const formCheckout = createIntegrationFormCheckout({
    call: integrations.service.call,
    hasCheckoutIntegration: async (orgId) => {
      return integrations.service.hasOAuthConnection(orgId, "stripe");
    },
    origin: () => process.env.PUBLIC_APP_URL ?? "http://localhost:5173",
  });

  const webhooks = mountWebhookRoutes(
    app,
    { db, secrets: secrets.service, workerErrorSink: observabilityErrors.service },
    eventBus.subscribe,
  );

  const publicReadiness = mountPublicStorefront(app, { db, storage, documents: docs });

  const collab = createCollabDomain({
    storage,
    layout: docs.service.layout,
    content: docs.service.content,
    authorization,
    chunkStore: createCollabAutomergeChunkStore(db),
  });
  app.route("/api/collab", collab.routes);

  /**
   * Persist open collab rooms on shutdown. Edits live in this process's CRDT document and are written on a
   * 5 s debounce, so without this every deploy drops up to five seconds of live typing or layout editing —
   * work that exists nowhere else once the process exits.
   *
   * Registered for both room managers rather than gated on `workersEnabled()`: rooms exist only on
   * replicas serving websockets, so whichever process holds them must flush them.
   */
  registerShutdownTask("collab-flush", async () => {
    await Promise.allSettled([collab.rooms.flushAllRooms(), collab.richtextRooms.flushAllRooms()]);
  });

  app.route("/api/runtime", runtime.routes);

  const aiPipeline = createAIPipelineDomain({
    storage: createAIGenerationStorage(db),
    resolveProvider: llmComposition.generationProviderResolver,
    // The generator may propose a payment field only when this tenant can take money (the request's claim is not trusted).
    capabilities: {
      checkoutAvailable: async (orgId: string) => {
        return integrations.service.hasOAuthConnection(orgId, "stripe");
      },
    },
  });
  app.route(
    "/api/ai",
    createAIGenerationRoutes(aiPipeline.service, {
      workflow: workflowGenerationContext(),
    }),
  );

  // One storage instance serves the agent domain and the executor's approval gate (SRV-EX-08).
  const agentTaskStorage = createPostgresAgentTaskStorage(db);
  const traceStore = createTraceStoreForServer();
  const runtimeLimits = createRuntimeLimits(llmComposition.llm);
  registerShutdownTask("runtime-limits", () => runtimeLimits.close());

  // The tenant extension aggregate is also part of the layout generator's surface vocabulary, so create it
  // before the agent executor that reads it.
  const extensionInstalls = createExtensionInstallService(createExtensionInstallStore(db), {
    // Every enable/disable lands in the tamper-evident audit chain, with the actor and the new revision.
    onChanged: async (change) => {
      await evidence.service.audit({
        orgId: change.orgId,
        action: change.enabled ? "extension.enabled" : "extension.disabled",
        actorType: change.actor ? "user" : "system",
        actorId: change.actor ?? undefined,
        subjectType: "extension",
        subjectId: change.name,
        metadata: { revision: change.revision },
        idempotencyKey: `extension:${change.orgId}:${change.name}:${change.revision}`,
      });
    },
  });

  const agentExecutor = createAgentExecutorsForServer({
    db,
    taskStorage: agentTaskStorage,
    llm: llmComposition.agentLlm,
    ...(traceStore ? { trace: traceStore } : {}),
    toolDeps: {
      authorization,
      documents: storage,
      analytics: analytics.service,
      integrations: integrations.service,
      aiPipeline: aiPipeline.service,
      layout: docs.service.layout,
      content: docs.service.content,
      runtime: runtime.engine,
      layoutCollabRooms: collab.rooms,
      enabledExtensions: (orgId) => extensionInstalls.enabledNames(orgId),
      // F4/L36: the shared read tools' ports. `datasets` is a thunk because reports (and the registry the console
      // reads) is composed below, after forms; the tools resolve it per run, so they read the same registry the
      // reports route does rather than a second one.
      reads: {
        orders: createPostgresOrderRowSource(db),
        deliveries: createPostgresDeliveryRowSource(db),
        datasets: () => reports.registry,
        flags: flagSummaryReader,
        activityTypes: audiences.service.activityTypes,
      },
      // AR-B2: the first-slice agent tools execute through the shared internal capability seam
      // (stored run_refs actor/run, shared authority read, idempotency and audit).
      capabilities: capabilityWiring.agent,
    },
  });

  const agentRegistryStorage = createAgentRegistryStorage(db);
  const agent = createAgentDomain({
    registryStorage: agentRegistryStorage,
    // Tenant settings provide the per-agent action ceiling (actionsPerRun) and default locale;
    // token/rate/concurrency/model limits live in the `llm` domain.
    tenantSettings: docs.service.tenantSettings,
    evidence: { audit: (input) => evidence.service.audit(input) },
    taskStorage: agentTaskStorage,
    authorization,
    // The composition root owns ZITADEL provisioning: paths, fetch, issuer and rotation age are
    // resolved here, once, instead of at module import (audit: provisioning bound env/fs at module scope).
    provisioner: createZitadelAgentProvisioner({ issuer: zitadelIssuer }),
    executor: agentExecutor,
    // LLM RFC: the run path's selection/admission seam (the `llm` domain is the limit authority).
    llm: llmComposition.agentLlm,
    layoutCollabRooms: collab.rooms,
    // F1: apply writes through the same domains the human routes use; the document check is the shared auth rule.
    ...createAgentDocumentDeps(docs.service),
    runtime: runtime.engine,
    audiences: audiences.service,
    documentAccess: storage,
    runTree: handlerRunTree,
    runtimeLimits: runtimeLimits.limiter,
    workerErrorSink: observabilityErrors.service,
    ...(traceStore ? { traces: traceStore } : {}),
    ...createAgentHooks({
      notify: notifications.service.notify,
      listTeamUsers: (orgId) => auth.identity.listTeamUsers(orgId),
      findRegisteredAgent: (orgId, id) => agentRegistryStorage.findById(orgId, id),
    }),
  });
  const agentStep = createWorkflowAgentStep({
    db,
    taskService: agent.taskService,
    taskStorage: agentTaskStorage,
    drafts: agent.drafts,
  });
  app.route("/api/agents", agent.routes);
  setAgentIdentityResolver((orgId, zitadelAgentUserId) =>
    agent.storage.findByZitadelAgentUserId(orgId, zitadelAgentUserId),
  );
  setAgentGrantResolver((orgId, jti) => agent.storage.findTokenGrant(orgId, jti));
  mountEdgeRoutes(app, {
    layout: docs.service.layout,
    content: docs.service.content,
    tenantSettings: docs.service.tenantSettings,
    routes: docs.service.routes,
    audiences: audiences.service,
    flags: flags.service,
    analytics: analytics.service,
    publicReadiness,
    extensionInstalls,
  });

  // Preview sessions (PREVIEW-IMPLEMENTATION-PLAN P1–P2). Mounted under `/api` so the development proxy
  // forwards them exactly as it forwards every other API call; production serves both from one origin.
  mountPreviewRoutes(app, storage, previewStore, previewAudit, agent.authorizePageDraftPreview);

  const verdictService = createGateVerdictService(evidence.service);
  /**
   * Purge one tenant: rows, IdP org, and one platform audit row.
   *
   * Extracted because two callers need identical behaviour — the operator route and the retention schedule. A copy
   * per caller is how "the button deleted the org but the timer did not" happens.
   */
  /**
   * Purge a tenant through the resumable saga (SRV-ID-07).
   *
   * The order and the aggregate runtime live in `runPurgeSaga`; this only supplies the effects. Each step is idempotent, so a retry resumes:
   * documents delete in batches recording their last id, "the IdP org is already gone" counts as success (the case that used to wedge a
   * purge that died after the irreversible step), and the audit entry is written before the directory row disappears.
   */
  const purgeTenant = createTenantPurge({
    db,
    getEntry: (orgId) => tenantDirectory.service.get(orgId),
    evidence: evidence.service,
    deleteIdpOrg: deleteZitadelOrg,
  });

  /** Read the recorded purge progress, or null when none started. */

  const tenantDirectoryStore = createTenantDirectoryPostgresStore(db, {
    listTenantSlugs: () => listTenantSettingsSlugs(db),
  });
  // LLM HTTP: org routes resolve store slugs; platform per-org routes check orgs in the tenant directory.
  const orgSlugResolver = docs.service.tenantSettings;
  mountLlmRoutes(app, llmComposition.llm, evidence.service, tenantDirectoryStore, orgSlugResolver);
  siteDomains = createSiteDomainService({
    settings: docs.service.tenantSettings,
    audit: evidence.service,
    cache: createEdgeSlugCacheFromEnv(),
    directory: tenantDirectoryStore,
  });
  const { directory: tenantDirectory } = createTenantDirectory({
    db,
    store: tenantDirectoryStore,
    domain: siteDomains,
    locales: docs.service.siteLocales,
    evidence: evidence.service,
    verdict: (input) => verdictService.lookup(input),
    acknowledge: (input) => verdictService.acknowledge(input),
    rollback: (input) => releaseDomain.pointer.rollback(input.orgId, input.actorId),
    purge: (input) => purgeTenant(input.orgId, input.actorId),
  });
  const attestation = mountAttestationRoutes(app, {
    db,
    signingConfig: vaultSigningConfigFromEnv(),
  });
  // Warm the boot caches (edge JWKS + the ZITADEL management token) off the request path; never fatal — see
  // `composition/boot-warm.ts` for why each one is worth a request and what degrades when it fails.
  warmBootCaches();
  const releaseDomain = createReleaseDomain({
    // Every store is built here, once (audit S8).
    storage: createPostgresReleaseStore(db),
    channelStore: createPostgresChannelStore(db),
    environmentStore: createPostgresEnvironmentStore(db),
    pointerStore: createPostgresPointerStore(db),
    evidence: evidence.service,
    // A release that becomes `ready` gets its build attestation first; see domains/release/service.ts.
    attest: (release) =>
      attestation.service.recordBuild({
        orgId: release.orgId,
        releaseId: release.id,
        platformVersion: release.platformVersion,
        checksVersion: release.checksVersion,
        artifacts: release.artifacts,
        createdBy: release.createdBy,
      }),
    // Promotions and ring moves record who approved what, with the verdict that applied at the time.
    approve: async ({ releaseOrgId, releaseId, checksVersion, tenantOrgId, actorId, target }) => {
      const verdict = await verdictService.lookup({
        orgId: tenantOrgId ?? releaseOrgId,
        checksVersion,
      });
      await attestation.service.recordApproval({
        orgId: releaseOrgId,
        releaseId,
        ...(tenantOrgId ? { tenantOrgId } : {}),
        verdict: {
          status: verdict.status,
          ...(verdict.runId ? { runId: verdict.runId } : {}),
          ...(verdict.checksVersion ? { checksVersion: verdict.checksVersion } : {}),
          ...(verdict.reason ? { reason: verdict.reason } : {}),
        },
        actorId,
        target,
      });
    },
    selectability: (orgId) => tenantDirectory.service.selectability(orgId),
    verdict: (input) => verdictService.lookup(input),
  });
  const packSigning = packSigningConfigFromEnv();
  const tenant = createTenantDomain({
    storage: createCatalogBundleStorage(r2 ?? undefined),
    buildStore: createCatalogBuildStore(),
    extensionInstalls,
    signPack: packSigning ? createPackSigner(packSigning) : undefined,
    tenantSettings: docs.service.tenantSettings,
    siteDomain: siteDomains,
    clientBundle: (orgId) => releaseDomain.pointer.clientBundle(orgId),
    readiness: publicReadiness,
    workerErrorSink: observabilityErrors.service,
  });
  app.route("/api/tenants", tenant.routes);
  const extensionRoutes = new Hono();
  registerExtensionInstallRoutes(extensionRoutes as never, { installs: extensionInstalls });
  app.route("/api/catalog/extensions", extensionRoutes);
  const platformCredentials = createPlatformCredentials(evidence.service);
  const tenantProvisioning = createTenantProvisioning({
    db,
    enqueue: enqueueProvisioning,
    evidence: evidence.service,
    platformCredentials,
    ...createProvisioningDefaults(docs, db),
    directoryStore: tenantDirectoryStore,
    siteLocales: docs.service.siteLocales,
    // Renames update settings/directory, not the provisioning record's slug: resolve the live host at
    // invite time (site-domain read is settings-authoritative).
    currentSlug: createCurrentSlugResolver(() => siteDomains),
    setPasswordLinks: authMail,
    workerErrorSink: observabilityErrors.service,
  });
  // G3/L32 — self-serve signup: the public acquisition path drives the *same* provisioning pipeline above.
  mountSignupSurface(app, {
    db,
    provisioning: tenantProvisioning.service,
    enqueue: enqueueProvisioning,
    notifications: notifications.service,
    setPasswordLinks: authMail,
    findBySlug: (slug) => tenantDirectoryStore.findBySlug(slug),
  });
  // POST first: creation lives on the same prefix as the inventory, different verbs.
  // ---- Forms (RFC-FORM-001) -------------------------------------------------
  // A form is a `documents` row (type "form") with a frozen `form_version` snapshot per publish; a submission is a
  // `form_submissions` row. Built here (before the schedules) so the retention sweep can purge expired submissions;
  // the public capabilities and the fan-out are registered after the other domains exist.
  // The forms services are built here because five other blocks read them; the mount lives in routes/forms.ts.
  const {
    formsService,
    formSubmissionsRepository,
    formSubmissions,
    formUploads,
    formPayments,
    formConsent,
  } = mountFormRoutes(app, {
    db,
    storage,
    counter: redisCounter,
    outbound: {
      subscribe: eventBus.subscribe,
      notify: (orgId, input) => notifications.service.notify(orgId, input),
      webhooks: webhooks.service,
      audiences: audiences.service,
    },
    emit: (event, payload) => {
      void eventBus.publish(event as DomainEventName, payload);
    },
    capture: {
      uploadTickets: createPostgresFormUploadTicketRepository(db),
      uploadStorage: r2 ? createR2FormUploadStorage(r2) : unconfiguredFormUploadStorage(),
      assetDocuments: docs.service.assets,
      checkout: formCheckout,
      contact: formContact,
      notifier: { notify: (orgId, input) => notifications.service.notify(orgId, input) },
      captchaAvailable: Boolean(process.env.TURNSTILE_SECRET || process.env.RECAPTCHA_SECRET),
    },
    // The bulk ops' per-submission audit rows (RFC-FORM-003 §6). Optional in the domain: absent, the response
    // reports `audited: 0` rather than claiming a trail it does not have.
    audit: async (input) => {
      await evidence.service.audit(input);
    },
  });

  // The one place a paid form learns the money arrived: the commerce settlement event, not a poll.
  registerFormSettlementSubscriber({
    subscribe: eventBus.subscribe,
    payments: formPayments,
    onError: (error) => console.error("[forms] settlement failed", error),
  });

  // ---- Reports (RFC-REPORTS-001) ---------------------------------------------
  // The export object: row + stored file + signed link. One dataset for now (forms submissions), read
  // through the forms repository so reports never owns another domain's SQL.
  const reports = createReportsDomain({
    repository: createPostgresReportExportRepository(db),
    storage: createReportsObjectStorage({ r2 }),
    submissions: {
      form: async (orgId, formId) => {
        const form = await formsService.get(orgId, formId);
        return form
          ? {
              fields: form.definition.fields.map((field) => ({
                key: field.key,
                label: labelOf(field),
              })),
            }
          : null;
      },
      rows: (orgId, formId, limit) => formSubmissionsRepository.exportRows(orgId, formId, limit),
    },
    // The three read ports RFC-REPORTS-001 §5 registers. Without these the datasets are registered but answer 503
    // (a visible composition fault): C1 is only real once they are wired (L2 wiring point 1).
    orders: createPostgresOrderRowSource(db),
    audienceMembers: createPostgresAudienceMemberRowSource(db),
    deliveries: createPostgresDeliveryRowSource(db),
    // RFC §10: a withdrawal's when-and-why goes to the tenant audit stream. The port is `Promise<unknown>`, so the
    // documented one-line sink compiles (L2 wiring point 4).
    audit: async (input) => {
      await evidence.service.audit(input);
    },
  });
  app.route("/api/reports", reports.routes);
  // The release control plane's HTTP surface: create/list/prune/rollout, the pointer and channel reads, and the
  // gate decision. It was never mounted, so every route in `releaseRouteTable` answered 404 and the gate added by
  // E1 was unreachable over HTTP (D-006). Platform permissions gate every handler; tenant-owned targets are 409.
  app.route("/api/releases", releaseDomain.routes);

  // The seam requires `WORKFLOW_EXPORT` from the permissions recorded on the run, and the reports service still requires the
  // dataset's own permission — a workflow cannot export data its actor could not read (SRV-DO-05).
  const reportsExportHandler: ExportHandler = createWorkflowExportHandler({
    createExport: (orgId, createdBy, input, actorPermissions) =>
      reports.service.createExport(orgId, createdBy, input, actorPermissions),
    downloadLink: async (orgId, exportId, actorPermissions) => {
      const link = await reports.service.downloadLink(orgId, exportId, actorPermissions);
      return { url: link.url, expiresAt: link.expiresAt.toISOString() };
    },
    publicAppUrl: process.env.PUBLIC_APP_URL,
  });

  // C2: a gate-skipped send withdraws the export link it carried (REPORTS-001 §8 rule 3); its only call site.
  const reportsExportExpiry = createExportExpiryHandler(reports.service);

  // WORKFLOW P0+P1: the published contract (capabilities + validate) and the run record. The two
  // effects a step may have are injected here — the runner never imports comms or audiences.
  const workflows = createWorkflowsDomain({
    // The same store the document computer writes through: one row set, one pool, two readers.
    store: runtimeComposition.workflowStore,
    // A retire now answers what it strands: the aggregate versions a document serves and how many live carts are pinned to
    // each (review P1-5 — archiving a document that live instances still need is otherwise a silent outage).
    stateMachineInstances: runtimeComposition.stateMachineInstances,
    ports: {
      notify: createWorkflowNotifyPort(notifications.service.notify),
      audienceMemberships: async (orgId, userId) => {
        const memberships = await audiences.service.getActiveMemberships(orgId, userId);
        return memberships.map((membership) => membership.audienceKey);
      },
    },
    // The reports seam (RFC-REPORTS-001 §8): the handler is created above this point, so the port is the handler itself.
    export: reportsExportHandler,
    // C2: a gate-skipped send withdraws the file it carried; the callback subscriber resolves `await` on a delivery.
    exportExpiry: reportsExportExpiry,
    subscribe: eventBus.subscribe,
    tokens: workflowTokens,
    tokenAudit: workflowTokenAudit,
    documentAudit: workflowDefinitionAudit,
    runTree: handlerRunTree,
    agentStep,
    traces: traceStore,
    runtime: runtimeLimits.limiter,
    workerErrorSink: observabilityErrors.service,
  });
  app.route("/api/workflows", workflows.routes);

  /**
   * Retention sweep: everything soft-deleted longer than RETENTION_DAYS.
   *
   * State-based on purpose — it asks "what is overdue?" rather than scheduling one timer per tenant, so a missed tick
   * or a week of downtime changes nothing. Dry-run reports and touches nothing.
   */
  const retentionHandler: ScheduleHandler = async ({ dryRun }) => {
    const days = Number(process.env.RETENTION_DAYS ?? "30");
    const cutoff = new Date(Date.now() - days * 86_400_000);
    const deleted = await tenantDirectory.service.list({ status: "deleted" });

    let items = 0;
    for (const tenant of deleted) {
      if (tenant.updatedAt >= cutoff) continue;
      items += 1;
      if (dryRun) continue;
      // Per-tenant so one bad row does not abort the sweep; the purge is idempotent and audited individually.
      await purgeTenant(tenant.orgId, "schedule:tenant-retention-purge").catch((cause) => {
        console.error(`[schedules] purge failed for ${tenant.orgId}: ${String(cause)}`);
      });
    }
    return { items, dryRun };
  };

  const schedules = createSchedules({
    db,
    agentTasks: createPostgresAgentTaskStorage(db),
    // Fifteen minutes without a heartbeat means the worker is gone, not slow: the reclaim schedule runs on that cadence.
    agentStaleAfterMs: 15 * 60 * 1000,
    evidence: evidence.service,
    retentionHandler,
    replayRetention: { analytics: analytics.service, storage: replayStorage },
    audiences,
    formSubmissions,
    notificationsStore,
    notifications,
    workflows,
    tenantDirectory,
    verifyAuditChains,
    digestVariables,
    workflowSweepLimit: WORKFLOW_SWEEP_LIMIT,
    workerErrorSink: observabilityErrors.service,
  });

  mountPlatformTenantRoutes(app, {
    provisioner: tenantProvisioning,
    directory: tenantDirectory,
    schedules,
  });
  // Platform-controlled admin panels/routes: platform-only management API + the signed-in manifest.
  // The shared documents storage supplies the reserved admin_* rows, version history and op log.
  mountPlatformAdminRoutes(app, { storage, extensionInstalls, database: db });

  // Both capability transports share one store/sink and the external-connection resolver (F3/AR-B3).
  mountCapabilityTransports(app, {
    registry: capabilities,
    wiring: capabilityWiring,
    tenantSettings: docs.service.tenantSettings,
    isExtensionInstalled,
    externalConnections,
    runtime: runtimeLimits.limiter,
  });

  // ---- Forms (RFC-FORM-001) -------------------------------------------------
  // The services are built earlier (next to the retention sweep); this registers the public capabilities, the admin
  // routes and the fan-out. Both capabilities ride the generic publishable-key lane, so there is no new edge route
  // and no new credential type.
  registerFormCapabilities(capabilities, {
    submissions: formSubmissions,
    ...(formUploads ? { uploads: formUploads } : {}),
    consent: formConsent,
    emit: (event, payload) => {
      void eventBus.publish(event as DomainEventName, payload);
    },
  });
  registerFormActivityTypes(audiences.service.activityTypes);

  const _evalDomain = mountEvalRoutes(app, {
    stateMachines: commerceStatic.stateMachines.map((contribution) => contribution.definition),
    capabilities,
    tenants: tenant.service,
    evidence: evidence.service,
    workerErrorSink: observabilityErrors.service,
  });

  app.route("/api/auth", auth.routes);
  mountPlatformAuditRoutes(app, evidence.service, platformCredentials.routes);
  mountAdminOverviewRoute(app, {
    probe: databaseProbe,
    settings: docs.service.tenantSettings,
    content: {
      countPublishedByType: (orgId, type) => docs.service.content.countPublishedByType(orgId, type),
    },
    forms: {
      counts: (orgId) => formSubmissions.counts(orgId),
      countPublished: (orgId) => formsService.countPublished(orgId),
    },
    notifications: notifications.service,
    webhooks: webhooks.service,
    workflows: workflows.service,
    team: auth.identity,
    audit: {
      listVisible: async (orgId, permissions) =>
        filterVisibleAudit(
          await evidence.service.listAudit(orgId),
          auditSubjectPermissions,
          (permission) => permissions.has(permission),
        ),
    },
    commsReady: async (orgId) =>
      Boolean((await secrets.service.resolveCommsCredentials(orgId))?.fromEmail),
  });

  await startBackgroundWork(
    tenantProvisioning.service,
    schedules,
    notifications,
    db,
    () => {
      tenantProvisioning.startNotificationTemplateRepairWorker();
    },
    observabilityErrors.service,
  );

  return app;
}
