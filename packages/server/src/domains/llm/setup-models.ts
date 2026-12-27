import type { LlmModelSource } from "@noname/contracts";
import type { LlmModelRecord } from "./entity";

/**
 * One model selected in a guided setup (new provider or Add key to an existing provider). The
 * service's validation catalogue and the memory fake's commit share this shape so the merge rules
 * below are defined once.
 */
export interface SetupModelSelection {
  modelId: string;
  displayName?: string | null;
  source: LlmModelSource;
  metadata?: Record<string, unknown>;
}

export interface SetupModelMerge {
  /** Every provider model after the merge: the existing rows plus the selected rows. */
  effective: LlmModelRecord[];
  /** The final row for each selected model, in selection order. */
  selected: LlmModelRecord[];
}

export interface SetupModelMergeOptions {
  providerId: string;
  /**
   * Called only when a selected model does not exist yet. The service uses synthetic ids for its
   * validation catalogue; the memory fake uses the real next model id.
   */
  newId: (index: number) => string;
}

/**
 * Pure merge for setup-selected model rows (the D-039 fetch merge plus the L119 manual rule):
 *
 * - absent row: inserted `available: true`; fetched rows get `lastSeenAt: at`, manual rows get
 *   `lastSeenAt: null`;
 * - existing fetched row + selected fetched: refresh displayName/lastSeen/metadata/updatedAt and
 *   **never** change `available` (an admin-disabled row stays disabled) or `source`;
 * - existing manual row + selected fetched: untouched;
 * - selected manual: insert-only — an existing row (fetched or manual) is never flipped, renamed or
 *   re-enabled.
 *
 * Callers validate selection uniqueness/bounds first; this function performs no I/O and does not
 * mutate its inputs. The Postgres adapter's SQL mirror is cross-checked by the real-DB integration
 * suite against the service that calls this helper.
 */
export function mergeSetupModelRows(
  existing: readonly LlmModelRecord[],
  selected: readonly SetupModelSelection[],
  at: Date,
  options: SetupModelMergeOptions,
): SetupModelMerge {
  const models = new Map(existing.map((row) => [row.modelId, row]));
  const selectedRows = selected.map((entry, index) => {
    const current = models.get(entry.modelId);
    if (!current) {
      const row: LlmModelRecord = {
        id: options.newId(index),
        providerId: options.providerId,
        modelId: entry.modelId,
        displayName: entry.displayName ?? null,
        source: entry.source,
        available: true,
        lastSeenAt: entry.source === "fetched" ? at : null,
        metadata: entry.metadata ?? {},
        createdAt: at,
        updatedAt: at,
      };
      models.set(entry.modelId, row);
      return row;
    }
    if (entry.source === "fetched" && current.source === "fetched") {
      const row: LlmModelRecord = {
        ...current,
        displayName: entry.displayName ?? current.displayName,
        lastSeenAt: at,
        metadata: { ...current.metadata, ...(entry.metadata ?? {}) },
        updatedAt: at,
      };
      models.set(entry.modelId, row);
      return row;
    }
    return current;
  });
  return { effective: [...models.values()], selected: selectedRows };
}
