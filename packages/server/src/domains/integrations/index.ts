import type { TenantSettingsService } from "../../kernel/documents/ports";
import type { ErrorObservationSink } from "../../kernel/errors/error-observation";
import type { EventSubscriber } from "../../kernel/runtime/event-bus";
import type { SecretsService } from "../secrets/ports";
import { nangoAdapterFromEnv } from "./adapters/nango";
import { registerExtensionDispatcher, startExtensionDeliveryWorker } from "./extension-dispatcher";
import { createIntegrationsRoutes } from "./http/api";
import type { CommsTestEmailSender, IntegrationOAuthPort, IntegrationsService } from "./ports";
import type { ProviderEventReceiptStore } from "./provider-event-receipts";
import { startProviderEventWorker } from "./provider-event-worker";
import type { ProviderEventMapping } from "./provider-events";
import { createIntegrationsService } from "./service";

export { createNangoAdapter, nangoAdapterFromEnv } from "./adapters/nango";
export { registerExtensionDispatcher, startExtensionDeliveryWorker } from "./extension-dispatcher";
export type { IntegrationId, IntegrationsService, OAuthConnectionsPublic } from "./ports";
export type { ProviderEventReceiptStore, ProviderReceiptClaim } from "./provider-event-receipts";
export { createProviderEventReceiptStore, providerEventKey } from "./provider-event-receipts";
export type {
  NormalizedProviderEvent,
  ProviderEventMapping,
  ProviderForwardedEvent,
} from "./provider-events";
export {
  createProviderEventRegistry,
  createStateMachineEventMapping,
  PROVIDER_EVENT_NORMALIZED,
  PROVIDER_EVENT_RECEIVED,
} from "./provider-events";
export { createIntegrationsService } from "./service";

export interface IntegrationsDomainDeps {
  /** The event bus. Required: an integrations domain that cannot subscribe would silently never dispatch. */
  subscribe: EventSubscriber;
  /** Whether an org has an extension installed — the dispatcher's gate. Required for the same reason. */
  isExtensionInstalled: (orgId: string, extension: string) => Promise<boolean>;
  secrets: SecretsService;
  tenantSettings: TenantSettingsService;
  /** Injected by composition from the notifications email adapter registry. */
  emailSender?: CommsTestEmailSender;
  oauth?: IntegrationOAuthPort | null;
  service?: IntegrationsService;
  providerEventMappings?: ProviderEventMapping[];
  /** The cart's identity and paid state, from the composition root's manifest (VER-04). */
  cartVocabulary: { stateMachine: string; paidState: string };
  providerEventRuntime?: import("../runtime/ports").StateMachineRuntime;
  providerEventReceipts?: ProviderEventReceiptStore;
  workerErrorSink?: ErrorObservationSink | null;
}

export function createIntegrationsDomain(deps: IntegrationsDomainDeps) {
  const oauth = deps.oauth === undefined ? nangoAdapterFromEnv() : deps.oauth;

  const service =
    deps.service ??
    createIntegrationsService({
      secrets: deps.secrets,
      tenantSettings: deps.tenantSettings,
      emailSender: deps.emailSender,
      oauth,
      providerEventMappings: deps.providerEventMappings,
      providerEventReceipts: deps.providerEventReceipts,
    });

  const routes = createIntegrationsRoutes({
    service,
    tenantSettings: deps.tenantSettings,
    oauth,
  });

  // Registered here, beside the dispatcher it wires, so composition has one call to forget rather than two to keep in step (SRV-C-02).
  registerExtensionDispatcher({
    subscribe: deps.subscribe,
    isExtensionInstalled: deps.isExtensionInstalled,
  });

  const deliveryWorker = startExtensionDeliveryWorker(deps.workerErrorSink ?? null);

  const providerEventWorker = startProviderEventWorker({
    mappings: deps.providerEventMappings,
    runtime: deps.providerEventRuntime,
    receipts: deps.providerEventReceipts,
    cart: deps.cartVocabulary,
    errorSink: deps.workerErrorSink ?? null,
  });

  return { service, routes, oauth, deliveryWorker, providerEventWorker };
}
