/**
 * The provider-event contract shared by the integrations domain and the verticals (VER-05).
 *
 * These are types, not wire schemas: a provider event travels through a queue between two trusted packages, and the mapping's `normalize` is a function — the thing that must not
 * drift is the *shape* each side agrees on, which is exactly what a shared type fixes. With one declaration, a field added on one side is a compile error on the other.
 */

/** What ingress forwards: the provider's event plus what identifies who it belongs to. */
export interface ProviderForwardedEvent {
  orgId: string;
  integrationId: string;
  connectionId: string;
  providerEventId?: string;
  deliveryId?: string;
  eventType: string;
  /**
   * The provider's own event time as an ISO string, read from the envelope at ingress (VER-08).
   *
   * A string, not a `Date`: this event is serialized into the job, and a `Date` would arrive as a string anyway — with `instanceof Date` false on the other side.
   */
  occurredAt?: string;
  payload: Record<string, unknown>;
}

/** What a normalizer answers: the event with its identity already attached by the worker. */
export interface NormalizedProviderEvent {
  orgId: string;
  integrationId: string;
  connectionId: string;
  providerEventId?: string;
  deliveryId?: string;
  sourceEventType: string;
  event: string;
  params: Record<string, unknown>;
  aggregateInstanceId?: string;
  /** Carried through from the forwarded event: the provider's own time, never a clock read (VER-08). */
  occurredAt?: string;
}

/** The identity fields the worker attaches, which a normalizer must not set itself. */
export type NormalizerOutput = Omit<
  NormalizedProviderEvent,
  | "orgId"
  | "integrationId"
  | "connectionId"
  | "providerEventId"
  | "deliveryId"
  | "sourceEventType"
  | "occurredAt"
>;

/** One provider event type, and how to read it. Returning null means "not interesting", not "failed". */
export interface ProviderEventMapping {
  integrationId: string;
  eventType: string;
  normalize: (event: ProviderForwardedEvent) => NormalizerOutput | null;
}

/** A guard is a named predicate over a forwarded event; the registry refuses two implementations claiming one name (VER-05). */
export type ProviderEventGuard = (event: ProviderForwardedEvent) => boolean | Promise<boolean>;

/** A guard reference inside a state machine definition: which registered guard, with what parameters. */
export interface GuardDefinition {
  type: string;
  params?: Record<string, unknown>;
}

export interface StateMachineTransitionDefinition {
  target: string;
  guard?: GuardDefinition;
  actions?: string[];
}

export interface StateMachineStateDefinition {
  on?: Record<string, StateMachineTransitionDefinition>;
  entry?: string[];
  exit?: string[];
  final?: boolean;
}

/**
 * A state machine definition — the JSON the verticals own and the engine loads (SRV-EX-01's mirror).
 *
 * Sharing the type is what removes the mirror: the vertical hands this object to the engine, and one declaration means a field added on either side is a compile error on the other.
 */
export interface StateMachineDefinition {
  name: string;
  initial: string;
  states: Record<string, StateMachineStateDefinition>;
  /** Current or pinned version; metadata, not part of the stored JSON. */
  version?: number;
}
