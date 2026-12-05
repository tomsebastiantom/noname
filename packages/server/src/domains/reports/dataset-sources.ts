import { ServiceUnavailableError } from "../../kernel/errors/domain-error";

/**
 * Two things every dataset in this domain needs and none of them should spell out for itself.
 *
 * Both were copy-pasted into three dataset files before this existed; the copies had already started to differ in how
 * they worded the same failure, which is how "the four datasets agree" stops being true.
 */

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
 * The stored range is ISO-8601 text (RFC §4: resolved at export time and stored resolved); the query needs the instant.
 *
 * A value that does not parse becomes `null` rather than an "Invalid Date": the spec is written by `dataset-filters`, so
 * this branch means the row was hand-edited, and treating it as "no bound" keeps the export working while the file's own
 * range column still shows what was asked for.
 */
export function boundInstant(value: string | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}
