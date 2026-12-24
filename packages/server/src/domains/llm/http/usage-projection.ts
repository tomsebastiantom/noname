import type {
  LlmUsageBucket,
  LlmUsagePage,
  LlmUsageRowDto,
  LlmUsageSummaryDto,
} from "@noname/contracts";

/**
 * Opaque per-credential summary key used for platform-funded usage in org-facing responses.
 *
 * RFC §6.4/§10: a tenant never sees or chooses a platform credential id. Platform-funded rows still
 * report funding/provider/model/tokens, but their credential identity is collapsed to this single
 * bucket; BYOK rows keep the org's own credential id.
 */
export const PLATFORM_USAGE_BUCKET_KEY = "platform";

function mergeBuckets(buckets: readonly LlmUsageBucket[]): LlmUsageBucket[] {
  const merged = new Map<string | null, LlmUsageBucket>();
  for (const bucket of buckets) {
    const existing = merged.get(bucket.key);
    if (!existing) {
      merged.set(bucket.key, { ...bucket });
      continue;
    }
    existing.tokensIn += bucket.tokensIn;
    existing.tokensOut += bucket.tokensOut;
    existing.tokensTotal += bucket.tokensTotal;
    existing.runs += bucket.runs;
  }
  return [...merged.values()].sort(
    (a, b) => b.tokensTotal - a.tokensTotal || (a.key ?? "").localeCompare(b.key ?? ""),
  );
}

/**
 * Project a usage page for an org-facing reader (both `scope=own` and `scope=org`):
 *
 * - a row keeps `credentialId` only when it is tenant-funded **and** names one of the org's own
 *   BYOK credentials; every other row (platform-funded, or an id not in the org's BYOK set) reports
 *   `credentialId: null`; the id is never echoed in a filter error either;
 * - `summary.byCredential` buckets whose key is not one of the org's BYOK credential ids are
 *   collapsed into the single opaque `"platform"` bucket (a null/unattributed bucket stays null).
 *
 * Everything else (funding/provider/model/totals/per-user/per-model/per-funding) is unchanged.
 * Platform routes return the raw page (full fidelity, real credential ids).
 */
export function projectOrgUsagePage(
  page: LlmUsagePage,
  byokCredentialIds: ReadonlySet<string>,
): LlmUsagePage {
  const items: LlmUsageRowDto[] = page.items.map((row) => ({
    ...row,
    credentialId:
      row.funding === "tenant" &&
      row.credentialId !== null &&
      byokCredentialIds.has(row.credentialId)
        ? row.credentialId
        : null,
  }));
  const byCredential = mergeBuckets(
    page.summary.byCredential.map((bucket) => ({
      ...bucket,
      key:
        bucket.key === null || byokCredentialIds.has(bucket.key)
          ? bucket.key
          : PLATFORM_USAGE_BUCKET_KEY,
    })),
  );
  const summary: LlmUsageSummaryDto = { ...page.summary, byCredential };
  return { ...page, items, summary };
}
