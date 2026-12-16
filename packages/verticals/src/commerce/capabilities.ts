import {
  type IntegrationOperationCaller,
  MAX_PAGE_CURSOR_LENGTH,
  type ProviderEventMapping,
  type StateMachineDefinition,
} from "@noname/contracts";
import { z } from "zod";
import {
  COMMERCE_ORDER_PAID_ACTIVITY_V1,
  type CommerceRegisteredActivityType,
} from "./activity-types";
import type { StateMachineInstanceDTO, StateMachineInstanceSearch } from "./aggregate-contract";
import {
  CART_PAID_STATE,
  CART_STATE_MACHINE,
  cartOrderStates,
  commerceStateMachines,
  inventoryStateMachine,
} from "./aggregate-types";
import { type CheckoutSnapshot, readCheckoutSnapshot } from "./checkout-snapshot";
import { type Clock, systemClock } from "./clock";
import { commerceEvidencePermissions } from "./evidence";
import { COMMERCE_PERMISSION_KEYS } from "./manifest";
import {
  currencyExponent,
  DEFAULT_CHECKOUT_CURRENCIES,
  normalizeCurrency,
  toMinorUnits,
} from "./money";
import type { CommerceEvidencePort } from "./order-projection";
import {
  type CapabilityContext,
  type CapabilityDescriptor,
  type CapabilityHandler,
  capabilityDescriptor,
  capabilityToolDescriptor,
  PERMISSIONS,
} from "./types";

type CommerceStateMachines = {
  getInstance(orgId: string, id: string): Promise<StateMachineInstanceDTO | null>;
  transition(
    orgId: string,
    id: string,
    event: string,
    params: Record<string, unknown>,
    expectedRevision?: number,
  ): Promise<StateMachineInstanceDTO>;
  searchInstances?(
    orgId: string,
    query: StateMachineInstanceSearch,
  ): Promise<{ items: StateMachineInstanceDTO[]; nextCursor: string | null }>;
  replayPersistedTransition?(
    orgId: string,
    id: string,
    event: string,
    expectedParams: Record<string, unknown>,
    expectedFinalState: string,
    expectedFromState?: string,
  ): Promise<boolean>;
};

/**
 * The commerce vertical reaches providers only through named operations (SRV-CM-12, §J): no method, no endpoint, no provider-supplied path.
 *
 * The raw proxy this replaced let the adapter — and therefore any caller of it — pick the provider's URL; the binding owns that now, and the type here cannot express one.
 */
type CommerceIntegrations = {
  call: IntegrationOperationCaller;
};

/** The provider response fields the commerce flow needs; a narrower read than the whole Stripe object. */
const checkoutSessionResult = z.object({ id: z.string(), url: z.string() });
const refundResult = z.object({ id: z.string(), status: z.string().optional() });

type CommerceCatalog = {
  findByType(
    orgId: string,
    type: string,
  ): Promise<Array<{ data: Record<string, unknown>; status?: string }>>;
};

export interface CheckoutSessionRequest {
  orgId: string;
  integrationId: string;
  amount: number;
  currency: string;
  aggregateInstanceId: string;
  idempotencyKey: string;
  metadata: Record<string, string>;
}

export interface CheckoutSessionResult {
  externalCheckoutId: string;
  redirectUrl: string;
}

export interface CheckoutProviderAdapter {
  createSession(
    request: CheckoutSessionRequest,
    integrations: CommerceIntegrations,
  ): Promise<CheckoutSessionResult>;
}

export function createStripeCheckoutAdapter(): CheckoutProviderAdapter {
  return {
    async createSession(request, integrations) {
      // One call: the binding builds the form, the schema bounds the money, and the provider path never appears here.
      const raw = await integrations.call(request.orgId, "checkout.create", {
        amountMinor: request.amount,
        currency: request.currency,
        aggregateInstanceId: request.aggregateInstanceId,
        orderRef: readString(request.metadata.orderRef) ?? request.aggregateInstanceId,
        successUrl: readString(request.metadata.successUrl) || undefined,
        cancelUrl: readString(request.metadata.cancelUrl) || undefined,
        metadata: request.metadata,
        idempotencyKey: request.idempotencyKey,
      });
      const parsed = checkoutSessionResult.safeParse(raw);
      if (!parsed.success) throw new Error("Stripe returned an invalid checkout session");
      return { externalCheckoutId: parsed.data.id, redirectUrl: parsed.data.url };
    },
  };
}

export function createCheckoutProviderRegistry(
  adapters: Record<string, CheckoutProviderAdapter>,
): Record<string, CheckoutProviderAdapter> {
  return Object.fromEntries(
    Object.entries(adapters).map(([name, adapter]) => [name.trim().toLowerCase(), adapter]),
  );
}

export interface RefundRequest {
  orgId: string;
  integrationId: string;
  /** Provider payment reference to refund against (Stripe: the payment intent). */
  paymentReference: string;
  /** Omitted means a full refund. */
  amountMinor?: number;
  idempotencyKey: string;
  aggregateInstanceId: string;
  orderRef: string;
}

export interface RefundResult {
  refundReference: string;
  /** Provider-reported status; confirmation still requires a normalized event. */
  status: string;
}

export interface RefundProviderAdapter {
  createRefund(request: RefundRequest, integrations: CommerceIntegrations): Promise<RefundResult>;
}

export function createStripeRefundAdapter(): RefundProviderAdapter {
  return {
    async createRefund(request, integrations) {
      // Correlation metadata travels as the operation's own fields: the binding decides how the provider wants them.
      const raw = await integrations.call(request.orgId, "refund.create", {
        paymentReference: request.paymentReference,
        amountMinor: request.amountMinor,
        orderRef: request.orderRef,
        idempotencyKey: request.idempotencyKey,
      });
      const parsed = refundResult.safeParse(raw);
      if (!parsed.success) throw new Error("Stripe returned an invalid refund");
      return { refundReference: parsed.data.id, status: parsed.data.status ?? "pending" };
    },
  };
}

export function createRefundProviderRegistry(
  adapters: Record<string, RefundProviderAdapter>,
): Record<string, RefundProviderAdapter> {
  return Object.fromEntries(
    Object.entries(adapters).map(([name, adapter]) => [name.trim().toLowerCase(), adapter]),
  );
}

type ProviderForwardedEvent = {
  orgId: string;
  integrationId: string;
  connectionId: string;
  providerEventId?: string;
  deliveryId?: string;
  eventType: string;
  /**
   * The provider's own event time (ISO string), filled by webhook ingress (VER-08). Structural, like the rest of this
   * type: the vertical must not depend on `@noname/server`, and the wire type is a string because the event is queued.
   */
  occurredAt?: string;
  payload: Record<string, unknown>;
};

export type CommerceContributionDeps = {
  runtime: CommerceStateMachines;
  integrations: CommerceIntegrations;
  catalog?: CommerceCatalog;
  evidence?: CommerceEvidencePort;
  /** Time as an input (VER-08): omit for real time, inject to make a projection replayable. */
  clock?: Clock;
};

/**
 * Every capability the commerce vertical registers (VER-04).
 *
 * The names were literals in two places — the handler map and the descriptor list — joined by eight
 * `handlers["commerce.x"]` assertions. Rename one and the descriptor shipped `handler: undefined` with nothing to notice:
 * `Record<string, CapabilityRegistration>` accepts any key, so the registry could not complain either. This union is the
 * one place a name is declared; the handler map and the descriptors are both keyed by it.
 */
export const COMMERCE_CAPABILITY_NAMES = [
  "commerce.checkout",
  "commerce.orders.search",
  "commerce.orders.get",
  "commerce.orders.cancel",
  "commerce.orders.fulfill",
  "commerce.orders.refund",
  "commerce.inventory.reserve",
  "commerce.inventory.release",
] as const;

export type CommerceCapabilityName = (typeof COMMERCE_CAPABILITY_NAMES)[number];

/**
 * One state machine the vertical contributes (ADR-RUNTIME-NAMING-AND-AGGREGATE-PORT §D3).
 *
 * The manifest is how a vertical says "this is my state machine" without the runtime importing the vertical: the
 * **type** is data, the **definition** is the JSON the vertical owns, and the two lists name what already exists —
 * the capabilities that address an instance of this type and the provider events that drive its transitions. Nothing
 * here is a second declaration: every field is read off `aggregate-types/index.ts`, `capabilities.ts`'s closed union
 * and the provider-mapping factory, so a definition cannot list a capability or mapping that is not real.
 */
export interface StateMachineContribution {
  /** The state machine the runtime is asked for (`cart`, `inventory_reservation`) — never a code branch. */
  type: string;
  /** The definition document the vertical owns (states, transitions, guards). */
  definition: StateMachineDefinition;
  /** Capabilities whose work operates on an instance of this type. */
  capabilities: readonly CommerceCapabilityName[];
  /** Provider events whose normalizer produces transitions for this type. */
  providerMappings: readonly ProviderEventMapping[];
}

/**
 * What {@link createCommerceContribution} returns: the vertical's whole contribution as one value (VER-04).
 *
 * `capabilities` stays a record keyed by the closed union — that is the shape the registry converts to entries, and converting here would move the duplicate guarantee away
 * from the registry edge that owns it. The rest are the pieces bootstrap used to import separately.
 */
export interface VerticalManifest {
  id: string;
  capabilities: Record<CommerceCapabilityName, CapabilityDescriptor>;
  /** The state machines this vertical contributes, each with its definition, capabilities and provider mappings. */
  stateMachines: readonly StateMachineContribution[];
  providerMappings: readonly ProviderEventMapping[];
  activityTypes: readonly CommerceRegisteredActivityType[];
  /** The evidence record types this vertical writes — from `commerceEvidencePermissions`, which the evidence domain already merges. */
  evidenceTypes: readonly string[];
  /** The record/subject type → permission map the evidence domain merges, so a wiring reads it from the manifest rather than from `. /evidence`. */
  evidencePermissions: typeof commerceEvidencePermissions;
  /** The cart's identity and the state that means "paid" — core used to import these two constants directly. */
  cart: { stateMachine: string; paidState: string };
  /** The capabilities a publishable key may call, read off the descriptors rather than restated. */
  publicRoutes: readonly string[];
  /** Every permission the contribution requires, derived from the descriptors. */
  permissions: readonly string[];
}

/**
 * The state machines this vertical contributes, keyed by their definition name.
 *
 * The capability lists are the one thing a definition cannot state about itself: `cart` is addressed by the checkout
 * and order capabilities, `inventory_reservation` by the two inventory commands (the reservation's `RESERVE_ITEM` /
 * `RELEASE_ITEM` events are what those handlers drive). Provider events reach the cart only — the inventory
 * reservation is driven by commerce's own command path, not by a provider.
 */
export function createCommerceStateMachineContributions(
  providerMappings: readonly ProviderEventMapping[] = createCommerceProviderEventMappings(),
): readonly StateMachineContribution[] {
  const capabilitiesFor: Record<string, readonly CommerceCapabilityName[]> = {
    [CART_STATE_MACHINE]: [
      "commerce.checkout",
      "commerce.orders.search",
      "commerce.orders.get",
      "commerce.orders.cancel",
      "commerce.orders.fulfill",
      "commerce.orders.refund",
    ],
    [inventoryStateMachine.name]: ["commerce.inventory.reserve", "commerce.inventory.release"],
  };
  const mappingsFor: Record<string, readonly ProviderEventMapping[]> = {
    [CART_STATE_MACHINE]: providerMappings,
    [inventoryStateMachine.name]: [],
  };
  return commerceStateMachines.map((definition) => ({
    type: definition.name,
    definition,
    capabilities: capabilitiesFor[definition.name] ?? [],
    providerMappings: mappingsFor[definition.name] ?? [],
  }));
}

/**
 * The vertical's contribution without the engine-dependent half.
 *
 * The capabilities need the runtime domain, so a single factory cannot serve both without a cycle. This is the part that has
 * no dependency on it: definitions, provider mappings and activity types.
 *
 * **The `guards` field is gone** (L31 round 2, review P2). It was the process-global guard map's input, and the registry it
 * fed is deleted: the guard a transition evaluates is a condition inside the published document, and the predicate it was
 * declared equal to is reached through `createCommerceStateMachineGuards()` (exported below) by the equivalence oracle — the
 * differential test and the shipped-expression test — not through the manifest. Leaving the field would have kept a
 * "one source of truth" claim half-true: a value manufactured at composition that nothing read.
 */
export type CommerceStaticContribution = Omit<
  VerticalManifest,
  "capabilities" | "publicRoutes" | "permissions"
>;

export function createCommerceStaticContribution(): CommerceStaticContribution {
  const providerMappings = createCommerceProviderEventMappings();
  return {
    id: "commerce",
    stateMachines: createCommerceStateMachineContributions(providerMappings),
    providerMappings,
    activityTypes: [COMMERCE_ORDER_PAID_ACTIVITY_V1],
    evidenceTypes: Object.keys(commerceEvidencePermissions.recordTypes),
    evidencePermissions: commerceEvidencePermissions,
    cart: { stateMachine: CART_STATE_MACHINE, paidState: CART_PAID_STATE },
  };
}

export function createCommerceContribution(deps: CommerceContributionDeps): VerticalManifest {
  const clock = deps.clock ?? systemClock;
  // The factory's return type already is this record; annotating again would be a second copy that can drift.
  const handlers = createCommerceCapabilities({
    ...deps,
    clock,
    checkoutProviders: createCheckoutProviderRegistry({ stripe: createStripeCheckoutAdapter() }),
    refundProviders: createRefundProviderRegistry({ stripe: createStripeRefundAdapter() }),
    supportedCurrencies: DEFAULT_CHECKOUT_CURRENCIES,
  });
  const authorizeOrder = async (rawInput: unknown, context: CapabilityContext) => {
    const parsed = orderDetailInput.safeParse(rawInput);
    if (!parsed.success) return false;
    const instance = await deps.runtime.getInstance(context.orgId, parsed.data.orderId);
    return Boolean(instance && isOrderInstance(instance));
  };
  const authorizeCheckout = async (rawInput: unknown, context: CapabilityContext) => {
    const parsed = checkoutInput.safeParse(rawInput);
    if (!parsed.success) return false;
    const instance = await deps.runtime.getInstance(context.orgId, parsed.data.instanceId);
    if (instance?.stateMachine !== "cart") return false;
    const ownerUserId = readString(instance.context?.ownerUserId);
    return context.actorId
      ? ownerUserId === context.actorId
      : !ownerUserId && instance.context?.guest === true;
  };
  const extension = "commerce";
  const capabilities: Record<CommerceCapabilityName, CapabilityDescriptor> = {
    "commerce.checkout": capabilityDescriptor(
      handlers["commerce.checkout"],
      "command",
      PERMISSIONS.STOREFRONT_VIEW,
      {
        extension,
        publicAccess: "publishable-key",
        authorize: authorizeCheckout,
        tool: capabilityToolDescriptor(
          "Reserve the caller's cart and create a provider checkout session; returns the redirect URL.",
          checkoutInput,
        ),
      },
    ),
    "commerce.orders.search": capabilityDescriptor(
      handlers["commerce.orders.search"],
      "query",
      COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
      {
        extension,
        tool: capabilityToolDescriptor(
          "Search placed orders for the current organization.",
          orderSearchInput,
        ),
      },
    ),
    "commerce.orders.get": capabilityDescriptor(
      handlers["commerce.orders.get"],
      "query",
      COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
      {
        extension,
        authorize: authorizeOrder,
        tool: capabilityToolDescriptor("Read one order with its evidence trail.", orderDetailInput),
      },
    ),
    "commerce.orders.cancel": capabilityDescriptor(
      handlers["commerce.orders.cancel"],
      "command",
      COMMERCE_PERMISSION_KEYS.ORDERS_MANAGE,
      {
        extension,
        authorize: authorizeOrder,
        tool: capabilityToolDescriptor(
          "Cancel a paid order at its current revision.",
          cancelOrderInput,
        ),
      },
    ),
    "commerce.orders.fulfill": capabilityDescriptor(
      handlers["commerce.orders.fulfill"],
      "command",
      COMMERCE_PERMISSION_KEYS.ORDERS_MANAGE,
      {
        extension,
        authorize: authorizeOrder,
        tool: capabilityToolDescriptor(
          "Mark a paid order fulfilled, optionally with a carrier and tracking number.",
          fulfillOrderInput,
        ),
      },
    ),
    "commerce.orders.refund": capabilityDescriptor(
      handlers["commerce.orders.refund"],
      "command",
      COMMERCE_PERMISSION_KEYS.ORDERS_MANAGE,
      {
        extension,
        authorize: authorizeOrder,
        tool: capabilityToolDescriptor(
          "Refund a paid order; the provider confirms asynchronously, so the order can stay refund_pending.",
          refundOrderInput,
        ),
      },
    ),
    "commerce.inventory.reserve": capabilityDescriptor(
      handlers["commerce.inventory.reserve"],
      "command",
      COMMERCE_PERMISSION_KEYS.ORDERS_MANAGE,
      {
        extension,
        authorize: async (rawInput: unknown, context: CapabilityContext) => {
          // The gate only needs the identifier it looks up: parsing the full input here made a
          // `{itemId}`-only reserve fail as 404 before the handler could answer the missing
          // `quantity` as the 400 it is.
          const parsed = inventoryReserveInput.pick({ itemId: true }).safeParse(rawInput);
          if (!parsed.success) return false;
          const instance = await deps.runtime.getInstance(context.orgId, parsed.data.itemId);
          return !!instance && instance.stateMachine === "inventory_reservation";
        },
        tool: capabilityToolDescriptor(
          "Reserve stock for an inventory item.",
          inventoryReserveInput,
        ),
      },
    ),
    "commerce.inventory.release": capabilityDescriptor(
      handlers["commerce.inventory.release"],
      "command",
      COMMERCE_PERMISSION_KEYS.ORDERS_MANAGE,
      {
        extension,
        authorize: async (rawInput: unknown, context: CapabilityContext) => {
          const parsed = inventoryReleaseInput.pick({ reservationId: true }).safeParse(rawInput);
          if (!parsed.success) return false;
          const instance = await deps.runtime.getInstance(context.orgId, parsed.data.reservationId);
          return !!instance && instance.stateMachine === "inventory_reservation";
        },
        tool: capabilityToolDescriptor(
          "Release a stock reservation back to the item.",
          inventoryReleaseInput,
        ),
      },
    ),
  };
  const staticHalf = createCommerceStaticContribution();
  const descriptors = Object.entries(capabilities) as Array<
    [CommerceCapabilityName, CapabilityDescriptor]
  >;
  return {
    ...staticHalf,
    capabilities,
    publicRoutes: descriptors.filter(([, d]) => d.publicAccess).map(([name]) => name),
    permissions: [...new Set(descriptors.map(([, d]) => d.permission as string))],
  } satisfies VerticalManifest;
}

export type CommerceProviderMappingOptions = {
  integrationId: string;
  successEventType: string;
  asyncSuccessEventType?: string;
  failureEventType: string;
  expiredEventType?: string;
  requirePaidStatus?: boolean;
  /**
   * Provider refund event types. Refunds reach a terminal state only through a
   * normalized provider outcome; without these a `refund_pending` order has no
   * path to `refunded` and is stuck forever.
   */
  refundEventTypes?: string[];
};

/**
 * The mapping shape is the shared contract's (VER-05): the vertical may not depend on the server package, so it used to re-declare this structurally — and two declarations of
 * one shape can drift. `@noname/contracts` is a dependency of both sides, so the single declaration lives there.
 */

/**
 * The provider's own event time, when the payload carries one (VER-08).
 *
 * Stripe sends `created` as unix seconds; a normalizer that reads the clock instead records *queue* time, so a replay or a
 * retry rewrites when the customer paid. Absent is absent: the projection falls back to the persisted transition, which is
 * reproducible from stored data.
 */
/**
 * The provider's event time as an ISO string, or absent.
 *
 * Read from the event the ingress stamped (VER-08) rather than from `payload`: the payload here is the provider's data
 * object, and for several event types it carries no time at all.
 */
/**
 * The only date shape the order filter can parse (`postgres.ts`'s CASE predicate) and therefore the only one worth storing or displaying.
 *
 * `toISOString()` is not enough: outside years 1000-9999 it emits an expanded form (`+010000-01-01T…`) that the predicate rejects, and year 0000 matches the
 * shape but Postgres has no year 0. Both would put the filter on `created_at` while the label showed the other value - the disagreement VER-08 clause 2 is about.
 */
const CANONICAL_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The stored value, accepted only if it is ALREADY the canonical shape the filter parses. No normalisation: a date-only value must fall back on both sides. */
function storedInstant(value: unknown): string | undefined {
  return typeof value === "string" && CANONICAL_INSTANT.test(value) ? value : undefined;
}

function canonicalInstant(value: unknown): string | undefined {
  const parsed = readDate(value);
  if (!parsed) return undefined;
  const iso = parsed.toISOString();
  return CANONICAL_INSTANT.test(iso) ? iso : undefined;
}

function providerEventTime(event: ProviderForwardedEvent): string | undefined {
  // Strict ISO or nothing. The order filter's SQL predicate only parses this one shape and otherwise falls back to the instance's created_at, while the
  // summary renders whatever a loose `new Date()` accepts - so a sloppier value would make the shown date and the filter disagree (VER-08 clause 2).
  // Normalising here is what makes the two expressions agree by construction rather than by luck.
  return canonicalInstant(event.occurredAt);
}

export function createCommerceProviderEventMappings(
  options: CommerceProviderMappingOptions = {
    integrationId: "stripe",
    successEventType: "checkout.session.completed",
    asyncSuccessEventType: "checkout.session.async_payment_succeeded",
    failureEventType: "checkout.session.async_payment_failed",
    expiredEventType: "checkout.session.expired",
    requirePaidStatus: true,
    refundEventTypes: ["charge.refunded", "refund.created", "refund.updated", "refund.failed"],
  },
) {
  const requirePaidStatus =
    options.requirePaidStatus ?? options.integrationId.toLowerCase() === "stripe";
  const normalizePaymentEvent = (
    event: ProviderForwardedEvent,
    normalizedEvent: "PAYMENT_SUCCEEDED" | "PAYMENT_FAILED",
  ) => {
    const payload = event.payload;
    if (
      normalizedEvent === "PAYMENT_SUCCEEDED" &&
      requirePaidStatus &&
      readString(payload.payment_status)?.toLowerCase() !== "paid"
    ) {
      return null;
    }
    const metadata =
      payload.metadata && typeof payload.metadata === "object"
        ? (payload.metadata as Record<string, unknown>)
        : {};
    /**
     * The cart this event belongs to is the one **we** named in the session's metadata at checkout, and nothing else.
     *
     * `client_reference_id` is the provider's own reference for the session — Stripe documents it as a place to put
     * "an identifier" — and a hosted checkout that is not a cart (a form submission) puts its row id there. Reading it as
     * a state machine instance id made every paid form look like a cart event: the worker transitioned an instance that does not
     * exist, the receipt failed, and BullMQ retried the whole delivery, republishing `commerce.checkout.paid` each time
     * (walk-d DEF-WD-1). A state machine is named by explicit correlation metadata or the event drives no transition at all.
     */
    const aggregateInstanceId = readString(
      metadata.aggregateInstanceId ?? metadata.aggregate_instance_id,
    );
    if (!aggregateInstanceId) return null;
    return {
      event: normalizedEvent,
      params: {
        paymentRef:
          readString(payload.payment_intent ?? payload.payment_reference) ?? event.providerEventId,
        amount: payload.amount_total ?? payload.amount,
        currency: payload.currency,
        paidAt: normalizedEvent === "PAYMENT_SUCCEEDED" ? providerEventTime(event) : undefined,
        reason:
          normalizedEvent === "PAYMENT_FAILED"
            ? (readString(payload.payment_status ?? payload.status) ?? event.eventType)
            : undefined,
      },
      aggregateInstanceId,
    };
  };

  const mappings: ProviderEventMapping[] = [
    {
      integrationId: options.integrationId,
      eventType: options.successEventType,
      normalize: (event: ProviderForwardedEvent) =>
        normalizePaymentEvent(event, "PAYMENT_SUCCEEDED"),
    },
    {
      integrationId: options.integrationId,
      eventType: options.failureEventType,
      normalize: (event: ProviderForwardedEvent) => normalizePaymentEvent(event, "PAYMENT_FAILED"),
    },
  ];
  if (options.asyncSuccessEventType) {
    mappings.push({
      integrationId: options.integrationId,
      eventType: options.asyncSuccessEventType,
      normalize: (event: ProviderForwardedEvent) =>
        normalizePaymentEvent(event, "PAYMENT_SUCCEEDED"),
    });
  }
  if (options.expiredEventType) {
    mappings.push({
      integrationId: options.integrationId,
      eventType: options.expiredEventType,
      normalize: (event: ProviderForwardedEvent) => normalizePaymentEvent(event, "PAYMENT_FAILED"),
    });
  }

  /**
   * Refund outcomes. Deliberately stricter than the payment path:
   * - the state machine instance must come from metadata we set when submitting the
   *   refund (a payment_intent alone cannot identify the order if one payment
   *   ever maps to several orders), and
   * - a merely "pending" refund produces no transition, so an order is never
   *   marked refunded before the provider confirms it.
   */
  const normalizeRefundEvent = (event: ProviderForwardedEvent) => {
    const payload = event.payload;
    const metadata =
      payload.metadata && typeof payload.metadata === "object"
        ? (payload.metadata as Record<string, unknown>)
        : {};
    const aggregateInstanceId = readString(
      metadata.aggregateInstanceId ?? metadata.aggregate_instance_id,
    );
    if (!aggregateInstanceId) return null;

    const status = readString(payload.status)?.toLowerCase();
    const confirmedByStatus = status === "succeeded";
    const confirmedByCharge = event.eventType === "charge.refunded" && payload.refunded === true;
    const failedByStatus = status === "failed" || status === "canceled";
    if (!confirmedByStatus && !confirmedByCharge && !failedByStatus) return null;

    const confirmed = confirmedByStatus || confirmedByCharge;
    return {
      event: confirmed ? "REFUND_CONFIRMED" : "REFUND_FAILED",
      params: {
        refundReference: readString(payload.id) ?? event.providerEventId,
        paymentRef: readString(payload.payment_intent ?? payload.charge) ?? undefined,
        amount: payload.amount_refunded ?? payload.amount,
        currency: payload.currency,
        // The event carries its own instant now (ingress stamps it from the provider's event object), so this is the
        // refund's time rather than the charge's — the reason this line reverted once already (VER-08).
        refundedAt: confirmed ? providerEventTime(event) : undefined,
        reason: confirmed ? undefined : (status ?? event.eventType),
      },
      aggregateInstanceId,
    };
  };

  for (const eventType of options.refundEventTypes ?? []) {
    mappings.push({
      integrationId: options.integrationId,
      eventType,
      normalize: normalizeRefundEvent,
    });
  }

  return mappings;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readDate(value: unknown): Date | undefined {
  if (typeof value !== "string") return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : undefined;
}

async function buildCheckoutSnapshot(
  clock: Clock,
  catalog: CommerceCatalog | undefined,
  orgId: string,
  cartContext: Record<string, unknown>,
  supportedCurrencies: readonly string[],
): Promise<CheckoutSnapshot> {
  const items = Array.isArray(cartContext.items) ? cartContext.items : [];
  if (items.length === 0) throw new Error("Cart is empty");
  const products = catalog ? await catalog.findByType(orgId, "product") : [];
  const publishedProducts = products.filter(
    (product) => product.status === undefined || product.status === "published",
  );
  const productById = new Map(
    publishedProducts.map((product) => [
      String(product.data.productId ?? product.data.id ?? ""),
      product.data,
    ]),
  );
  const enabledCurrencies = new Set(supportedCurrencies.map(normalizeCurrency));
  const lines = items.map((rawItem) => {
    const item = rawItem as { productId?: unknown; quantity?: unknown };
    const productId = typeof item.productId === "string" ? item.productId.trim() : "";
    const quantity = item.quantity;
    if (
      !productId ||
      !Number.isInteger(quantity) ||
      Number(quantity) < 1 ||
      Number(quantity) > 999
    ) {
      throw new Error("Cart contains an invalid line item");
    }
    const product = productById.get(productId);
    if (!product) throw new Error(`Product is unavailable: ${productId}`);
    const currency = normalizeCurrency(
      typeof product.currency === "string" ? product.currency : "CAD",
    );
    if (!enabledCurrencies.has(currency)) throw new Error(`Currency ${currency} is not enabled`);
    const unitAmountMinor = toMinorUnits(Number(product.price), currency);
    if (unitAmountMinor <= 0) throw new Error(`Product price is unavailable: ${productId}`);
    const lineAmountMinor = unitAmountMinor * Number(quantity);
    if (!Number.isSafeInteger(lineAmountMinor)) throw new Error("Order amount exceeds safe limits");
    return {
      productId,
      title: typeof product.title === "string" ? product.title : productId,
      quantity: Number(quantity),
      unitAmountMinor,
      lineAmountMinor,
      currency,
    };
  });
  const currency = lines[0]?.currency;
  if (!currency || lines.some((line) => line.currency !== currency)) {
    throw new Error("A cart must contain products in one currency");
  }
  if (
    typeof cartContext.currency === "string" &&
    normalizeCurrency(cartContext.currency) !== currency
  ) {
    throw new Error("Cart currency does not match trusted catalog pricing");
  }
  const totalMinor = lines.reduce((sum, line) => sum + line.lineAmountMinor, 0);
  if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0) {
    throw new Error("Cart total is unavailable");
  }
  return {
    schemaVersion: 1,
    currency,
    minorUnitExponent: currencyExponent(currency),
    totalMinor,
    lines: lines.map(({ currency: _currency, ...line }) => line),
    capturedAt: clock.now().toISOString(),
  };
}

function readOrderSnapshot(value: unknown): CheckoutSnapshot | null {
  const read = readCheckoutSnapshot(value);
  return read.ok ? read.snapshot : null;
}

function _encodeStripeCheckoutForm(request: CheckoutSessionRequest): string {
  const values = new URLSearchParams({
    mode: "payment",
    success_url: request.metadata.successUrl ?? "",
    cancel_url: request.metadata.cancelUrl ?? "",
    client_reference_id: request.aggregateInstanceId,
  });
  values.set("line_items[0][price_data][currency]", request.currency);
  values.set("line_items[0][price_data][unit_amount]", String(request.amount));
  values.set("line_items[0][price_data][product_data][name]", "Order payment");
  values.set("line_items[0][quantity]", "1");
  values.set("metadata[aggregateEvent]", "PAYMENT_SUCCEEDED");
  for (const [key, value] of Object.entries(request.metadata)) {
    values.set(`metadata[${key}]`, value);
  }
  return values.toString();
}

const checkoutInput = z.object({
  instanceId: z.string().uuid(),
  integrationId: z.string().min(1).max(100),
  successEvent: z.string().min(1).max(100).default("checkout"),
  failureEvent: z.string().min(1).max(100).default("checkout_failed"),
  metadata: z.record(z.string(), z.string().max(200)).default({}),
});

// Declared with the state machine definition, not copied here (VER-01).
const orderStates = cartOrderStates;
const orderSearchInput = z.object({
  search: z.string().trim().max(120).optional(),
  status: z.enum(orderStates).optional(),
  currency: z
    .string()
    .regex(/^[A-Za-z]{3}$/)
    .optional(),
  createdAfter: z.string().datetime().optional(),
  createdBefore: z.string().datetime().optional(),
  cursor: z.string().max(MAX_PAGE_CURSOR_LENGTH).optional(),
  limit: z.number().int().min(1).max(50).default(25),
});
const orderDetailInput = z.object({ orderId: z.string().uuid() });
const cancelOrderInput = z.object({
  orderId: z.string().uuid(),
  expectedRevision: z.number().int().min(1),
  reason: z.string().trim().min(3).max(500),
});
const fulfillOrderInput = z.object({
  orderId: z.string().uuid(),
  expectedRevision: z.number().int().min(1),
  fulfillmentReference: z.string().trim().max(200).optional(),
  carrier: z.string().trim().max(100).optional(),
  trackingNumber: z.string().trim().max(200).optional(),
});
const refundOrderInput = z.object({
  orderId: z.string().uuid(),
  expectedRevision: z.number().int().min(1),
  amountMinor: z.number().int().min(0).optional(),
  reason: z.string().trim().max(500).optional(),
});
/**
 * Inventory inputs are declared once: the authorize gate and the handler both parse this object,
 * and the MCP tool schema is generated from it (F3), so the three cannot disagree.
 */
const inventoryReserveInput = z.object({
  itemId: z.string(),
  quantity: z.number().int().min(1),
  orderId: z.string().optional(),
  reservationReference: z.string().optional(),
});
const inventoryReleaseInput = z.object({
  reservationId: z.string(),
  reason: z.string().optional(),
});

type OrderSnapshot = {
  currency: string;
  minorUnitExponent: number;
  totalMinor: number;
  lines: Array<Record<string, unknown>>;
  capturedAt?: string;
};

function orderSnapshot(instance: StateMachineInstanceDTO): OrderSnapshot | null {
  // The same parser the list and the projection use: one rule for "is this snapshot valid".
  const read = readCheckoutSnapshot(instance.context?.checkoutSnapshot);
  return read.ok ? read.snapshot : null;
}

export function createCommerceStateMachineGuards() {
  return {
    "commerce.payment.matches-checkout": ({
      instance,
      params,
    }: {
      instance: { context: Record<string, unknown> };
      params: Record<string, unknown>;
    }) => {
      const context = instance.context;
      const rawSnapshot = context.checkoutSnapshot;
      const snapshot = readOrderSnapshot(rawSnapshot);
      const malformedSnapshot = rawSnapshot !== undefined && snapshot === null;
      let expectedCurrency: string | undefined = snapshot?.currency;
      if (!expectedCurrency && typeof context.checkoutCurrency === "string") {
        try {
          expectedCurrency = normalizeCurrency(context.checkoutCurrency);
        } catch {
          return {
            passed: false,
            name: "commerce.payment.matches-checkout",
            reason: "invalid stored currency",
          };
        }
      }
      const expectedAmount = snapshot?.totalMinor ?? context.checkoutAmount;
      const actualAmount = params.amount;
      const actualCurrency = params.currency;
      const amountMatches =
        expectedAmount === undefined ||
        (typeof expectedAmount === "number" &&
          Number.isSafeInteger(expectedAmount) &&
          typeof actualAmount === "number" &&
          Number.isSafeInteger(actualAmount) &&
          actualAmount === expectedAmount);
      let currencyMatches = expectedCurrency === undefined;
      if (expectedCurrency !== undefined) {
        try {
          currencyMatches =
            typeof actualCurrency === "string" &&
            normalizeCurrency(actualCurrency) === expectedCurrency;
        } catch {
          currencyMatches = false;
        }
      }
      const passed = !malformedSnapshot && amountMatches && currencyMatches;
      return {
        passed,
        name: "commerce.payment.matches-checkout",
        reason: passed
          ? undefined
          : "provider amount/currency does not match the reserved checkout snapshot",
      };
    },
  };
}

function isOrderInstance(instance: StateMachineInstanceDTO): boolean {
  const context = instance.context ?? {};
  const hasLegacyPaymentFact =
    Number.isSafeInteger(context.checkoutAmount) || typeof context.paymentRef === "string";
  return (
    instance.stateMachine === "cart" &&
    (orderStates as readonly string[]).includes(instance.currentState) &&
    (orderSnapshot(instance) !== null || hasLegacyPaymentFact)
  );
}

function toOrderSummary(instance: StateMachineInstanceDTO) {
  const context = instance.context ?? {};
  const snapshot = orderSnapshot(instance);
  let currency = snapshot?.currency ?? "CAD";
  if (!snapshot) {
    try {
      currency = normalizeCurrency(readString(context.checkoutCurrency) ?? "CAD");
    } catch {
      currency = "CAD";
    }
  }
  const amountFromLegacy = Number.isSafeInteger(context.checkoutAmount)
    ? Number(context.checkoutAmount)
    : null;
  return {
    id: instance.id,
    orderRef: readString(context.orderRef) ?? `order:${instance.id}`,
    status: instance.currentState,
    paymentStatus: "paid",
    fulfillmentStatus: instance.currentState === "fulfilled" ? "fulfilled" : "unfulfilled",
    paymentRef: readString(context.paymentRef) ?? null,
    amountMinor: snapshot?.totalMinor ?? amountFromLegacy,
    currency,
    minorUnitExponent: snapshot?.minorUnitExponent ?? currencyExponent(currency),
    lineItems: snapshot?.lines ?? [],
    detailCompleteness: snapshot ? "complete" : "partial",
    // The stored value is taken only if the filter could parse it; otherwise both sides use the recording instant.
    createdAt: storedInstant(context.paidAt) ?? instance.createdAt?.toISOString() ?? null,
    updatedAt: instance.updatedAt?.toISOString() ?? null,
    revision: instance.revision ?? 1,
  };
}

async function changeOrderState(
  runtime: CommerceStateMachines,
  context: CapabilityContext,
  orderId: string,
  expectedRevision: number,
  event: "CANCEL_ORDER" | "MARK_FULFILLED" | "REFUND_ORDER",
  params: Record<string, unknown>,
) {
  const instance = await runtime.getInstance(context.orgId, orderId);
  if (!instance || !isOrderInstance(instance)) throw new Error("Order not found");
  const targetState =
    event === "CANCEL_ORDER"
      ? "cancelled"
      : event === "MARK_FULFILLED"
        ? "fulfilled"
        : "refund_pending";
  if (instance.currentState === targetState && runtime.replayPersistedTransition) {
    const replayed = await runtime.replayPersistedTransition(
      context.orgId,
      orderId,
      event,
      params,
      targetState,
      "paid",
    );
    if (replayed) {
      const replayedInstance = await runtime.getInstance(context.orgId, orderId);
      if (replayedInstance && isOrderInstance(replayedInstance))
        return toOrderSummary(replayedInstance);
    }
  }
  const changed = await runtime.transition(context.orgId, orderId, event, params, expectedRevision);
  const updated = await runtime.getInstance(context.orgId, orderId);
  if (updated && isOrderInstance(updated)) return toOrderSummary(updated);
  if (isOrderInstance(changed)) return toOrderSummary(changed);
  throw new Error("Order transition result is unavailable");
}

export function createCommerceCapabilities(deps: {
  runtime: CommerceStateMachines;
  integrations: CommerceIntegrations;
  catalog?: CommerceCatalog;
  checkoutProviders: Record<string, CheckoutProviderAdapter>;
  /** Supplied by `createCommerceContribution`; absent means refunds are unavailable. */
  refundProviders?: Record<string, RefundProviderAdapter>;
  supportedCurrencies?: readonly string[];
  evidence?: CommerceEvidencePort;
  /** Time as an input (VER-08); defaults to the system clock so the capability keeps working without one. */
  clock?: Clock;
}): Record<CommerceCapabilityName, CapabilityHandler> {
  const clock = deps.clock ?? systemClock;
  return {
    "commerce.checkout": async (rawInput, context) => {
      const input = checkoutInput.parse(rawInput);
      const instance = await deps.runtime.getInstance(context.orgId, input.instanceId);
      if (instance?.stateMachine !== "cart") throw new Error("Cart not found");
      const cartContext = instance.context ?? {};
      const ownerUserId =
        typeof cartContext.ownerUserId === "string" ? cartContext.ownerUserId : undefined;
      if (context.actorId) {
        if (ownerUserId !== context.actorId)
          throw new Error("Cart is not owned by authenticated user");
      } else if (ownerUserId || cartContext.guest !== true) {
        throw new Error("Guest checkout requires an unowned guest cart");
      }
      if (instance.currentState === "awaiting_payment") {
        const checkoutId = readString(cartContext.checkoutId);
        const redirectUrl = readString(cartContext.checkoutUrl);
        if (checkoutId && redirectUrl) {
          return {
            provider: readString(cartContext.checkoutProvider) ?? input.integrationId,
            externalCheckoutId: checkoutId,
            redirectUrl,
          };
        }
        throw new Error("Checkout session is already being prepared; retry shortly");
      }
      if (instance.currentState !== "active" && instance.currentState !== "checkout_pending") {
        throw new Error("Cart is not checkout-ready");
      }
      let checkoutSnapshot: CheckoutSnapshot;
      let pendingInstance = instance;
      const providerName = input.integrationId.trim().toLowerCase();
      const provider = deps.checkoutProviders[providerName];
      if (!provider) throw new Error("Checkout provider is not configured");
      if (instance.currentState === "active") {
        checkoutSnapshot = await buildCheckoutSnapshot(
          clock,
          deps.catalog,
          context.orgId,
          cartContext,
          deps.supportedCurrencies ?? DEFAULT_CHECKOUT_CURRENCIES,
        );
        const orderRef = `order:${instance.id}`;
        const operationKey = `commerce-checkout:${instance.id}:${instance.revision ?? 1}`;
        await deps.runtime.transition(
          context.orgId,
          instance.id,
          "checkout_reserving",
          {
            checkoutProvider: providerName,
            checkoutOperationKey: operationKey,
            checkoutAmount: checkoutSnapshot.totalMinor,
            checkoutCurrency: checkoutSnapshot.currency,
            orderRef,
            checkoutSnapshot,
          },
          instance.revision,
        );
        const reserved = await deps.runtime.getInstance(context.orgId, instance.id);
        if (reserved?.currentState !== "checkout_pending") {
          throw new Error("Cart checkout reservation could not be confirmed");
        }
        pendingInstance = reserved;
      } else {
        if (readString(cartContext.checkoutProvider) !== providerName) {
          throw new Error("Cart checkout is reserved with a different provider");
        }
        const storedSnapshot = readOrderSnapshot(cartContext.checkoutSnapshot);
        if (!storedSnapshot) throw new Error("Reserved checkout snapshot is unavailable");
        checkoutSnapshot = storedSnapshot;
      }

      const orderRef = readString(pendingInstance.context?.orderRef) ?? `order:${instance.id}`;
      const operationKey = readString(pendingInstance.context?.checkoutOperationKey);
      if (!operationKey) throw new Error("Checkout operation key is unavailable");
      const result = await provider.createSession(
        {
          orgId: context.orgId,
          integrationId: providerName,
          amount: checkoutSnapshot.totalMinor,
          currency: checkoutSnapshot.currency.toLowerCase(),
          aggregateInstanceId: instance.id,
          idempotencyKey: operationKey,
          metadata: { ...input.metadata, aggregateInstanceId: instance.id, orderRef },
        },
        deps.integrations,
      );

      await deps.runtime.transition(
        context.orgId,
        instance.id,
        "checkout_started",
        {
          checkoutId: result.externalCheckoutId,
          checkoutUrl: result.redirectUrl,
          checkoutProvider: providerName,
        },
        pendingInstance.revision,
      );
      return {
        provider: providerName,
        externalCheckoutId: result.externalCheckoutId,
        redirectUrl: result.redirectUrl,
      };
    },
    "commerce.orders.search": async (rawInput, context) => {
      const input = orderSearchInput.parse(rawInput);
      if (!deps.runtime.searchInstances) throw new Error("Order search is unavailable");
      if (input.createdAfter && input.createdBefore && input.createdAfter > input.createdBefore) {
        throw new Error("createdAfter must be earlier than createdBefore");
      }
      const currency = input.currency ? normalizeCurrency(input.currency) : undefined;
      const page = await deps.runtime.searchInstances(context.orgId, {
        stateMachine: "cart",
        // Every placed-order state, from the one declaration beside the state machine — not a hand-written subset (VER-09).
        states: input.status ? [input.status] : [...orderStates],
        contextAnyOf: currency
          ? { checkoutCurrency: [currency, currency.toLowerCase()] }
          : undefined,
        search: input.search,
        searchContextFields: ["orderRef", "paymentRef"],
        contextDateField: "paidAt",
        contextDateAfter: input.createdAfter ? new Date(input.createdAfter) : undefined,
        contextDateBefore: input.createdBefore ? new Date(input.createdBefore) : undefined,
        cursor: input.cursor,
        limit: input.limit,
      });
      return {
        items: page.items.filter(isOrderInstance).map(toOrderSummary),
        nextCursor: page.nextCursor,
      };
    },
    "commerce.orders.get": async (rawInput, context) => {
      const input = orderDetailInput.parse(rawInput);
      const instance = await deps.runtime.getInstance(context.orgId, input.orderId);
      if (!instance || !isOrderInstance(instance)) throw new Error("Order not found");
      const order = toOrderSummary(instance);
      if (!deps.evidence?.listRecords) return { ...order, evidenceRecords: [], evidenceLinks: [] };
      const orderRef = order.orderRef;
      const paymentRef = order.paymentRef;
      const [orderRecords, paymentRecords] = await Promise.all([
        deps.evidence.listRecords({
          orgId: context.orgId,
          subjectType: "commerce.order",
          subjectId: orderRef,
          limit: 20,
        }),
        paymentRef
          ? deps.evidence.listRecords({
              orgId: context.orgId,
              subjectType: "commerce.payment",
              subjectId: paymentRef,
              limit: 10,
            })
          : Promise.resolve([]),
      ]);
      const evidenceRecords = [...orderRecords, ...paymentRecords].sort(
        (a, b) => a.recordedAt.getTime() - b.recordedAt.getTime(),
      );
      const evidenceLinks = deps.evidence.listLinks
        ? (
            await Promise.all(
              evidenceRecords.map(
                async (record) =>
                  (
                    await deps.evidence?.listLinks?.(context.orgId, record.id)
                  )?.map((link) => ({
                    recordId: record.id,
                    ...link,
                  })) ?? [],
              ),
            )
          ).flat()
        : [];
      return {
        ...order,
        evidenceRecords: evidenceRecords.map((record) => ({
          id: record.id,
          type: record.type,
          subjectId: record.subjectId,
          data: record.data,
          recordedAt: record.recordedAt.toISOString(),
        })),
        evidenceLinks,
      };
    },
    "commerce.orders.cancel": async (rawInput, context) => {
      const input = cancelOrderInput.parse(rawInput);
      return changeOrderState(
        deps.runtime,
        context,
        input.orderId,
        input.expectedRevision,
        "CANCEL_ORDER",
        {
          actorId: context.actorId,
          reason: input.reason,
          operationId: context.idempotencyKey,
        },
      );
    },
    "commerce.orders.fulfill": async (rawInput, context) => {
      const input = fulfillOrderInput.parse(rawInput);
      return changeOrderState(
        deps.runtime,
        context,
        input.orderId,
        input.expectedRevision,
        "MARK_FULFILLED",
        {
          actorId: context.actorId,
          fulfillmentReference: input.fulfillmentReference,
          carrier: input.carrier,
          trackingNumber: input.trackingNumber,
          operationId: context.idempotencyKey,
        },
      );
    },
    "commerce.orders.refund": async (rawInput, context) => {
      const input = refundOrderInput.parse(rawInput);
      const instance = await deps.runtime.getInstance(context.orgId, input.orderId);
      if (!instance || !isOrderInstance(instance)) throw new Error("Order not found");
      if (instance.currentState === "refunded") return toOrderSummary(instance);
      if (instance.currentState !== "paid" && instance.currentState !== "refund_pending") {
        throw new Error("Only a paid order can be refunded");
      }

      const orderContext = instance.context ?? {};
      const paymentReference = readString(orderContext.paymentRef);
      if (!paymentReference) {
        // Fail closed. Entering `refund_pending` without a provider reference would
        // create an order whose refund can never be confirmed — it would sit in
        // that state forever, because only a provider event can complete it.
        throw new Error("Order has no provider payment reference; refund cannot be confirmed");
      }

      const providerName = (readString(orderContext.checkoutProvider) ?? "stripe").toLowerCase();
      const provider = deps.refundProviders?.[providerName];
      if (!provider) throw new Error("Refund provider is not configured");

      /**
       * The state write comes first, and that order is the whole point.
       *
       * This used to call the provider and then transition the order, so a failed commit left an
       * external refund with no recorded state — money out, order still "paid". Now the order enters
       * `refund_pending` *before* the network call, the provider idempotency key is derived from that
       * pending revision (a retry of the same command cannot double-refund), and the provider result
       * completes the transition. A resume after a crash sees `refund_pending`, reuses the stored
       * revision and amount, and confirms; the provider webhook (`REFUND_CONFIRMED`) is a second path
       * to the same completion.
       */
      let refundRevision: number;
      let amountMinor: number | undefined;
      let currency: string;
      if (instance.currentState === "refund_pending") {
        const storedRevision = orderContext.refundRevision;
        if (!Number.isSafeInteger(storedRevision)) {
          throw new Error(
            "Refund is pending without a recorded revision; confirm it from the provider",
          );
        }
        refundRevision = storedRevision as number;
        amountMinor = Number.isSafeInteger(orderContext.refundAmountMinor)
          ? (orderContext.refundAmountMinor as number)
          : undefined;
        currency = readString(orderContext.refundCurrency) ?? "CAD";
      } else {
        const snapshot = orderSnapshot(instance);
        currency = snapshot?.currency ?? readString(orderContext.checkoutCurrency) ?? "CAD";
        const capturedMinor =
          snapshot?.totalMinor ??
          (Number.isSafeInteger(orderContext.checkoutAmount)
            ? Number(orderContext.checkoutAmount)
            : null);
        amountMinor = input.amountMinor ?? capturedMinor ?? undefined;
        if (amountMinor !== undefined) {
          if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
            throw new Error("Refund amount must be a positive integer in minor units");
          }
          if (capturedMinor !== null && amountMinor > capturedMinor) {
            throw new Error("Refund amount exceeds the captured amount");
          }
        }

        refundRevision = instance.revision ?? 1;
        await deps.runtime.transition(
          context.orgId,
          input.orderId,
          "REFUND_ORDER",
          {
            actorId: context.actorId,
            refundRevision,
            refundAmountMinor: amountMinor,
            refundCurrency: currency,
            refundReason: input.reason,
            operationId: context.idempotencyKey,
          },
          input.expectedRevision,
        );
      }

      const orderRef = readString(orderContext.orderRef) ?? `order:${instance.id}`;
      let result: Awaited<ReturnType<RefundProviderAdapter["createRefund"]>>;
      try {
        result = await provider.createRefund(
          {
            orgId: context.orgId,
            integrationId: providerName,
            paymentReference,
            amountMinor,
            // Stable per pending revision: a retry of the same command cannot double-refund.
            idempotencyKey: `commerce-refund:${instance.id}:${refundRevision}`,
            aggregateInstanceId: instance.id,
            orderRef,
          },
          deps.integrations,
        );
      } catch (cause) {
        // The provider call fails ambiguously (timeout, 5xx, a body we cannot parse): it may have
        // created the refund. Keep `refund_pending` and its original revision so a retry rebuilds the
        // same idempotency key, and let the provider's refund.* webhook deliver the definitive
        // outcome (`REFUND_FAILED` returns the order to `paid`). Advancing the revision here would
        // re-key the retry and create a second refund.
        throw new Error(
          `Refund outcome is unknown; retry is safe (same idempotency key): ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
          { cause },
        );
      }

      const pending = await deps.runtime.getInstance(context.orgId, input.orderId);
      if (!pending || !isOrderInstance(pending)) throw new Error("Order not found");

      const status = result.status.trim().toLowerCase();
      if (status === "succeeded") {
        await deps.runtime.transition(
          context.orgId,
          input.orderId,
          "REFUND_CONFIRMED",
          { refundReference: result.refundReference, refundAmountMinor: amountMinor },
          pending.revision ?? input.expectedRevision,
        );
        const confirmed = await deps.runtime.getInstance(context.orgId, input.orderId);
        if (confirmed && isOrderInstance(confirmed)) return toOrderSummary(confirmed);
        throw new Error("Order transition result is unavailable");
      }

      if (status === "failed") {
        await deps.runtime.transition(
          context.orgId,
          input.orderId,
          "REFUND_FAILED",
          { refundError: result.refundReference ? undefined : "provider reported failure" },
          pending.revision ?? input.expectedRevision,
        );
        const reverted = await deps.runtime.getInstance(context.orgId, input.orderId);
        if (reverted && isOrderInstance(reverted)) return toOrderSummary(reverted);
        throw new Error("Order transition result is unavailable");
      }

      // Pending (or an unknown status): the order stays `refund_pending`; the webhook is the only
      // authority that may confirm it. Returning the summary keeps the caller informed without lying.
      return toOrderSummary(pending);
    },
    "commerce.inventory.reserve": async (rawInput, context) => {
      const input = inventoryReserveInput.parse(rawInput);
      const instance = await deps.runtime.getInstance(context.orgId, input.itemId);
      if (instance?.stateMachine !== "inventory_reservation") {
        throw new Error("Inventory item not found");
      }
      await deps.runtime.transition(
        context.orgId,
        instance.id,
        "RESERVE_ITEM",
        {
          quantityReserved: input.quantity,
          reservationReference: input.reservationReference ?? `reserve:${context.idempotencyKey}`,
          orderId: input.orderId,
        },
        instance.revision ?? 1,
      );
      const updated = await deps.runtime.getInstance(context.orgId, instance.id);
      if (updated && updated.currentState === "reserved") {
        return {
          reserved: true,
          itemId: instance.id,
          quantity: input.quantity,
          reference: input.reservationReference ?? `reserve:${context.idempotencyKey}`,
        };
      }
      throw new Error("Inventory reservation failed");
    },
    "commerce.inventory.release": async (rawInput, context) => {
      const input = inventoryReleaseInput.parse(rawInput);
      const instance = await deps.runtime.getInstance(context.orgId, input.reservationId);
      if (instance?.stateMachine !== "inventory_reservation") {
        throw new Error("Inventory reservation not found");
      }
      await deps.runtime.transition(
        context.orgId,
        instance.id,
        "RELEASE_ITEM",
        {
          reason: input.reason ?? "Released",
        },
        instance.revision ?? 1,
      );
      const updated = await deps.runtime.getInstance(context.orgId, instance.id);
      if (
        updated &&
        (updated.currentState === "available" || updated.currentState === "released")
      ) {
        return { released: true, itemId: instance.id, reason: input.reason ?? "Released" };
      }
      throw new Error("Inventory release failed");
    },
  };
}
