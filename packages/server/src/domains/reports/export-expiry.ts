import type { ReportExpiryReason, ReportsService } from "./ports";

/**
 * The gate-skip expiry shortening (RFC-REPORTS-001 §8 rule 3), reports' half of the seam.
 *
 * **The rule.** When the comms gate skips the `send` that was going to carry the download link, the run records the skip
 * and *the file still exists*. §14.5 decided what happens to it: shorten its life to now — the row and the object stay,
 * and the link stops working — rather than deleting it (which conflates "we withdrew it" with "the tenant deleted it")
 * and rather than leaving an unsent PII file downloadable for the rest of its 30-day TTL.
 *
 * **Why this is a factory and not a method call in the runner.** §4's arrow test: `workflows → reports`, never the
 * reverse, and `reports` must not read `workflow_runs`. So the runner owns *when* (it is the thing that sees
 * `send_skipped`) and this file owns *what*; the composition root joins them exactly as it already joins the export
 * handler. The runner receives an `ExportExpiryHandler` through the same options bag as `ExportHandler`.
 *
 * **This half is complete and tested without the runner.** The call site in `domains/workflows` is a wiring request in
 * this lane's handoff: that domain belongs to another lane this wave, and a lane does not edit another lane's paths.
 */
export interface ExpireRunExportsInput {
  orgId: string;
  /** The run whose exports are withdrawn. Recorded on `report_exports.workflow_run_id` at creation. */
  workflowRunId: string;
  /**
   * Why the run is retiring them. **Required**: an optional field with a default would let a `run-cancelled` caller file
   * a `send-skipped` audit fact by omission, and a wrong reason in the audit stream is worse than a missing one. A caller
   * that genuinely does not know says so with a value that says so.
   */
  reason: ReportExpiryReason;
  /**
   * The export the skipped `send` carried — `$.steps.<exportStepId>.exportId` from the run's facts.
   *
   * Omitting it withdraws every ready export of the run, which is right when the *run* is cancelled and wrong when one
   * send is skipped: a second export whose link was already delivered would stop working.
   */
  exportId?: string;
}

export interface ExpireRunExportsOutcome {
  /** How many exports this call withdrew. `0` means "nothing was ready", which is the idempotent second call. */
  expired: number;
}

/**
 * Named `…Input`/`…Outcome` rather than `…Request`/`…Response` on purpose: this never crosses the wire, and the repo's
 * `check:contracts` ratchet counts hand-spelled wire-shaped interfaces outside `@noname/contracts` precisely so they are
 * not invented. An in-process handler argument bag must not look like a payload.
 */
export type ExportExpiryHandler = (
  input: ExpireRunExportsInput,
) => Promise<ExpireRunExportsOutcome>;

export function createExportExpiryHandler(
  service: Pick<ReportsService, "expireRunExports">,
): ExportExpiryHandler {
  return async (input) => ({
    expired: await service.expireRunExports(
      input.orgId,
      input.workflowRunId,
      input.reason,
      ...(input.exportId ? [input.exportId] : []),
    ),
  });
}
