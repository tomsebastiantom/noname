import { ContractError, ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { parseInstant } from "./dataset-filters";

/**
 * Two things every dataset in this domain needs and none of them should spell out for itself.
 *
 * Both were copy-pasted into three dataset files before this existed; the copies had already started to differ in how
 * they worded the same failure, which is how "the four datasets agree" stops being true.
 */

/**
 * The ceiling on any dataset's row cap.
 *
 * The read ports honour the caller's `limit` instead of clamping it, because a hard-coded clamp duplicated these numbers
 * and would silently truncate the day a cap was raised past it. The number therefore lives here once, the largest
 * dataset's cap *is* it, and a registry test asserts no dataset exceeds it — so raising a cap without thinking about the
 * in-memory file is a red test rather than a production surprise.
 */
export const MAX_REPORT_ROWS = 25_000;

/**
 * The read source a dataset needs, or the deployment fault that is the honest answer when composition left it out.
 *
 * The dataset stays in the registry so its name is not reported as unknown — an unwired source is a composition mistake,
 * and blaming the caller for a typo in a dataset name that is correct sends them to the wrong place.
 */
export function requiredSource<T>(source: T | null, dataset: string): T {
  if (!source) {
    throw new ServiceUnavailableError(`${dataset} is not configured on this deployment`, {
      dataset,
    });
  }
  return source;
}

/**
 * The instant a stored range bound means — through the same parser the request went through.
 *
 * **Fail closed.** An unparsable bound is a stored-format violation, and treating it as "no bound" would silently widen
 * the export past the window the operator asked for: a file that claims to be yesterday's orders and is not. So it is a
 * coded contract error (500), the same class as a stored spec that fails its schema, rather than an empty filter.
 */
export function boundInstant(value: string | undefined, dataset: string): Date | null {
  if (!value) return null;
  const parsed = parseInstant(value);
  if (!parsed) {
    throw new ContractError(`report export spec range for ${dataset}`, [
      `"${value}" is not an ISO 8601 date or date-time`,
    ]);
  }
  return parsed;
}
