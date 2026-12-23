import type { AuthorizationPort } from "../../kernel/auth/ports";
import type {
  ContentDocumentService,
  DocumentStorage,
  LayoutDocumentService,
} from "../../kernel/documents/ports";
import type { AIPipeline } from "../ai-generation/ports";
import type { AnalyticsService } from "../analytics/ports";
import type { ActivityTypeRegistry } from "../audiences/activity-rules";
import type { LayoutCollabRoomManager } from "../collab";
import type { OrderRowSource } from "../commerce/read-order-rows";
import type { FlagService } from "../flags/ports";
import type { IntegrationsService } from "../integrations/ports";
import type { DeliveryRowSource } from "../notifications/read-delivery-rows";
import type { DatasetRegistry } from "../reports/ports";
import type { StateMachineRuntime } from "../runtime/ports";
import type { SecretsService } from "../secrets/ports";
import type { ArtifactCollector } from "./artifacts";
import type { AgentCapabilityRuntime } from "./capabilities/runtime";
import type { AgentCollabRuntime } from "./collab/agent-collab-runtime";
import type { AgentRunContext, TokenAccumulator } from "./context";
import type { AgentDraftSink } from "./tools";

/**
 * AR-C1 layering: the tool dependency/scope vocabulary is framework-neutral and shared by the
 * tool definitions and the native loop. It no longer lives beside an adapter registration.
 */
export interface AgentToolDeps {
  secrets: Pick<SecretsService, "resolveLlmApiKey">;
  authorization: AuthorizationPort;
  /** The full storage: reads and the content write validator both go through it (org-scoped in SQL). */
  documents: DocumentStorage;
  analytics: AnalyticsService;
  integrations: Pick<IntegrationsService, "triggerOAuthAction">;
  aiPipeline: AIPipeline;
  layout: Pick<LayoutDocumentService, "create" | "update" | "get">;
  content: Pick<
    ContentDocumentService,
    "create" | "updateById" | "findById" | "findByType" | "search"
  >;
  runtime: Pick<StateMachineRuntime, "define">;
  layoutCollabRooms: Pick<
    LayoutCollabRoomManager,
    "getSpec" | "applySpec" | "flushPersist" | "broadcastAgentTask"
  >;
  reads?: AgentToolReadPorts;
  capabilities?: AgentCapabilityRuntime;
  /**
   * Enabled first-party extensions for a tenant. The layout generation prompt and its surface allowlist are
   * built from this list so an AI page can only name components the storefront registry will actually load.
   */
  enabledExtensions?: (orgId: string) => Promise<readonly string[]>;
}

export interface AgentToolReadPorts {
  orders: OrderRowSource;
  deliveries: DeliveryRowSource;
  datasets: () => DatasetRegistry;
  flags: Pick<FlagService, "list" | "get">;
  activityTypes: ActivityTypeRegistry;
}

/** Everything one run contributes to its tools: the sink, its artifacts, its token meter, its context. */
export interface AgentToolScope {
  orgId: string;
  artifacts: ArtifactCollector;
  tokens: TokenAccumulator;
  runContext: AgentRunContext | null;
  drafts?: AgentDraftSink;
  collabRuntime: AgentCollabRuntime;
}
