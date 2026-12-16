import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  pageCursorFingerprint,
} from "../../kernel/http/pagination";
import type {
  StateMachineDefinitionCursorPosition,
  StateMachineInstanceCursorPosition,
  StateMachineInstanceSearchFilter,
} from "./ports";

/** Cursor collection kinds: a token from one list/search is not valid for another. */
export const RUNTIME_INSTANCES_LIST_CURSOR_KIND = "runtime.instances";
export const RUNTIME_DEFINITIONS_LIST_CURSOR_KIND = "runtime.definitions";
export const RUNTIME_INSTANCE_SEARCH_CURSOR_KIND = "runtime.instances.search";

export const RUNTIME_INSTANCE_LIST_SORT = "createdAt:desc,id:desc";
export const RUNTIME_DEFINITION_LIST_SORT = "name:asc,version:asc";

export const RUNTIME_LIST_PAGE_LIMIT = { defaultLimit: 50, maxLimit: 200 } as const;

let processRuntimeCursorCodec: CursorCodec | null = null;

/**
 * The deployment codec for runtime cursors. Memoised so encode and decode use the same configured
 * key set within a process; the first use throws when env configuration is missing. Tests and
 * composition may inject a codec instead.
 */
export function runtimeCursorCodec(): CursorCodec {
  if (!processRuntimeCursorCodec) processRuntimeCursorCodec = cursorCodecFromEnv();
  return processRuntimeCursorCodec;
}

/** Binding of the instance list's visibility scope and fixed order (never `limit` or the cursor). */
export function runtimeInstancesListFingerprint(cartStateMachine: string): string {
  return pageCursorFingerprint({
    filters: { cartStateMachine },
    sort: RUNTIME_INSTANCE_LIST_SORT,
  });
}

export function runtimeDefinitionsListFingerprint(): string {
  return pageCursorFingerprint({ filters: {}, sort: RUNTIME_DEFINITION_LIST_SORT });
}

function sortedUniqueStrings(values: readonly string[] | undefined): string[] | null {
  if (!values || values.length === 0) return null;
  return [...new Set(values)].sort();
}

function normalizedContextValues(
  values: Record<string, string | number | boolean> | undefined,
): Record<string, string> | null {
  const entries = Object.entries(values ?? {});
  if (entries.length === 0) return null;
  return Object.fromEntries(
    entries
      .map(([key, value]) => [key, String(value)] as const)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );
}

function normalizedAnyOf(
  values: Record<string, Array<string | number | boolean>> | undefined,
): Record<string, string[]> | null {
  const entries = Object.entries(values ?? {});
  if (entries.length === 0) return null;
  return Object.fromEntries(
    entries
      .map(([key, list]) => [key, [...new Set(list.map((value) => String(value)))].sort()] as const)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );
}

function timeOrNull(value: Date | undefined): number | null {
  return value ? value.getTime() : null;
}

/**
 * Canonical binding of the normalized instance-search filters and order. Field order, repeated
 * values and `undefined` vs absent do not change the result; `limit` and the cursor never enter it.
 */
export function runtimeInstanceSearchFingerprint(query: StateMachineInstanceSearchFilter): string {
  return pageCursorFingerprint({
    filters: {
      stateMachine: query.stateMachine ?? null,
      states: sortedUniqueStrings(query.states),
      contextEquals: normalizedContextValues(query.contextEquals),
      contextAnyOf: normalizedAnyOf(query.contextAnyOf),
      contextExists: sortedUniqueStrings(query.contextExists),
      search: query.search?.trim() || null,
      searchContextFields: sortedUniqueStrings(query.searchContextFields),
      createdAfter: timeOrNull(query.createdAfter),
      createdBefore: timeOrNull(query.createdBefore),
      contextDateField: query.contextDateField ?? null,
      contextDateAfter: timeOrNull(query.contextDateAfter),
      contextDateBefore: timeOrNull(query.contextDateBefore),
    },
    sort: query.contextDateField
      ? `contextDate:${query.contextDateField}:desc,id:desc`
      : RUNTIME_INSTANCE_LIST_SORT,
  });
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGNED_INT64 = /^-?\d{1,19}$/;
const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

/** Validate the instance cursor position tuple `[sortAtMicros, id]`. */
export function assertStateMachineInstanceCursorPosition(
  raw: readonly unknown[],
): StateMachineInstanceCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    !SIGNED_INT64.test(raw[0]) ||
    typeof raw[1] !== "string" ||
    !UUID_SHAPE.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  const micros = BigInt(raw[0]);
  if (micros < INT64_MIN || micros > INT64_MAX) throw new InvalidCursorError("malformed");
  return [raw[0], raw[1]] as const;
}

/** Validate the definition cursor position tuple `[name, version]`. */
export function assertStateMachineDefinitionCursorPosition(
  raw: readonly unknown[],
): StateMachineDefinitionCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    raw[0].length === 0 ||
    typeof raw[1] !== "number" ||
    !Number.isInteger(raw[1]) ||
    raw[1] < 0 ||
    raw[1] > 2_147_483_647
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}
