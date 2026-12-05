import { PERMISSIONS } from "@noname/auth";
import { ValidationError } from "../../kernel/errors/domain-error";
import { csvValue } from "../../platform/utils/csv";
import type {
  AudienceMemberRowSource,
  AudienceMemberState,
} from "../audiences/read-audience-member-rows";
import { readClosedFilters, resolveRange } from "./dataset-filters";
import { boundInstant, MAX_REPORT_ROWS, requiredSource } from "./dataset-sources";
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
 * The cap is higher than the other datasets on purpose, and *not* because this dataset lacks a range — it has one.
 *
 * `from`/`to` bound the **assignment** time, which is the wrong axis for "who is in this audience": narrowing by it
 * silently drops every long-standing member, so a range is not a safe way to get under a 10 000-row bound, and a 413
 * recommending it would be advising the operator to ship a wrong file. Where the range *is* the right axis (orders,
 * deliveries) the bound is lower, because narrowing there really does work. This bound still keeps the in-memory file
 * (`service.ts` materialises the CSV) at a few MB until §12's queued path exists.
 */
const MAX_ROWS = MAX_REPORT_ROWS;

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

  const requireSource = (): AudienceMemberRowSource =>
    requiredSource(source, AUDIENCE_MEMBERS_DATASET);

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
        from: boundInstant(spec.range.from, AUDIENCE_MEMBERS_DATASET),
        to: boundInstant(spec.range.to, AUDIENCE_MEMBERS_DATASET),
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
