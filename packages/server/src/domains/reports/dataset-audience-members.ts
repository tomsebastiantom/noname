import { PERMISSIONS } from "@noname/auth";
import { ServiceUnavailableError, ValidationError } from "../../kernel/errors/domain-error";
import { csvValue } from "../../platform/utils/csv";
import type {
  AudienceMemberRowSource,
  AudienceMemberState,
} from "../audiences/read-audience-member-rows";
import { readClosedFilters, resolveRange } from "./dataset-filters";
import { EXPORT_TIMEZONE, formatInstant, formatOptionalInstant } from "./instant";
import type { ReportDataset } from "./ports";

/**
 * `audiences.members` — one row per contact, behind the same permission as the admin panel (RFC-REPORTS-001 §5).
 *
 * **Why `tenant:manage` and not a read key.** The file *is* the contact list: a row names a person and the audience they
 * belong to. The RFC gives it `tenant:manage` for exactly that reason, and this dataset keeps the contract explicit
 * rather than relying on the route's coarse gate.
 *
 * **Closed filters.** `audienceKey` (required), `state` (`active` | `all`), `from`/`to` over the assignment time. The
 * audience key must name a real audience: an empty file for a typo reads as "this audience has no members", which is a
 * wrong answer to a real question.
 */

export const AUDIENCE_MEMBERS_DATASET = "audiences.members";

/**
 * The cap is higher than the other datasets on purpose: orders and deliveries are narrowed by a date range, while an
 * audience has no range to narrow — a 413 that says "narrow the range" when there is no range is a dead end, so the
 * bound is set where a contact list stops being a spreadsheet. It still bounds the in-memory file that
 * `service.ts` materialises (RFC §12's queued path is what lifts that).
 */
const MAX_ROWS = 25_000;

const COLUMNS = [
  "user_id",
  "audience_key",
  "assigned_at",
  "expires_at",
  "revoked_at",
  "definition_version",
  "source_activity_id",
] as const;

const HEADERS: readonly string[] = [
  "Member",
  "Audience",
  "Assigned at",
  "Expires at",
  "Revoked at",
  "Definition version",
  "Source activity",
];

const STATES: readonly AudienceMemberState[] = ["active", "all"];

export function createAudienceMembersDataset(
  source: AudienceMemberRowSource | null,
  options: { now?: () => Date } = {},
): ReportDataset {
  const now = () => options.now?.() ?? new Date();

  const requireSource = (): AudienceMemberRowSource => {
    if (!source) {
      throw new ServiceUnavailableError(
        `${AUDIENCE_MEMBERS_DATASET} is not configured on this deployment`,
        {
          dataset: AUDIENCE_MEMBERS_DATASET,
        },
      );
    }
    return source;
  };

  return {
    key: AUDIENCE_MEMBERS_DATASET,
    title: "Audience members",
    permission: PERMISSIONS.TENANT_MANAGE,
    pii: "high",
    maxRows: MAX_ROWS,
    async resolve(orgId, filters) {
      const reader = readClosedFilters(
        AUDIENCE_MEMBERS_DATASET,
        ["audienceKey", "state", "from", "to"],
        filters,
      );
      const audienceKey = reader.text("audienceKey");
      if (!audienceKey) throw new ValidationError("filters.audienceKey", "is required");
      const state = reader.oneOf("state", STATES, "the membership set to export") ?? "active";
      const range = resolveRange(reader.instant("from"), reader.instant("to"));
      const audience = await requireSource().audience(orgId, audienceKey);
      if (!audience) {
        throw new ValidationError("filters.audienceKey", "does not name an audience in this org");
      }
      return {
        dataset: AUDIENCE_MEMBERS_DATASET,
        filters: { audienceKey, state },
        range,
        columns: [...COLUMNS],
        timezone: EXPORT_TIMEZONE,
      };
    },
    async rows(orgId, spec, limit) {
      const audienceKey = spec.filters.audienceKey ?? "";
      const state = spec.filters.state === "all" ? "all" : "active";
      const rows = await requireSource().rows({
        orgId,
        audienceKey,
        state,
        // Activity is evaluated against one instant for the whole page, so a row cannot be "active" in the query and
        // expired by the time the next row is read.
        asOf: now(),
        from: bound(spec.range.from),
        to: bound(spec.range.to),
        limit,
      });
      return {
        headers: [...HEADERS],
        rows: rows.map((row) => [
          csvValue(row.userId),
          csvValue(row.audienceKey),
          formatInstant(row.assignedAt, spec.timezone),
          formatOptionalInstant(row.expiresAt, spec.timezone),
          formatOptionalInstant(row.revokedAt, spec.timezone),
          csvValue(row.definitionVersion),
          csvValue(row.sourceActivityId),
        ]),
      };
    },
  };
}

function bound(value: string | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}
