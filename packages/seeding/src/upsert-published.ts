/**
 * The seeder's "find it, else create it, then publish it" procedure, once (SEED-05).
 *
 * Nine helpers hand-rolled this: list a collection, match a row by some key, PUT the existing one or POST a new one, then publish what is not published yet. The
 * differences between them are the list path, the matcher, the create body and the publish path — everything else is the same procedure, and each copy is a place
 * where the order (create → publish → report) can drift.
 *
 * `api` is injected so the procedure can be tested without an HTTP server or a fake global.
 */

export type SeederApi = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/**
 * A body built from the row the matcher found (or `undefined` when none).
 *
 * **It may be async, and must be awaited.** An icon-bearing payload uploads an asset first, so
 * several callers pass an `async` builder; a synchronous `resolve()` passed the pending Promise
 * straight to `api()`, where `JSON.stringify(promise)` is `"{}"` — a create that failed validation
 * for every required field instead of reporting the real cause. Only a fresh database runs the
 * create path (an existing row takes the update path), which is why a re-seed never showed it.
 */
export type BodyResolver<Row> = (existing: Row | undefined) => unknown | Promise<unknown>;

export interface UpsertPublishedOptions<Row extends { id: string; status?: string }> {
  /** Where the collection is listed. */
  listPath: string;
  /** Which row this call owns. Two helpers matching differently is the whole reason this is a parameter. */
  match: (row: Row) => boolean;
  /** Where a new row is created, and what to send. A function receives the matched row (undefined when none) for payloads that depend on it. */
  createPath: string;
  createBody: unknown | BodyResolver<Row>;
  /** Where an existing row is updated, when the caller has something to change. */
  updatePath?: (id: string) => string;
  updateBody?: unknown | BodyResolver<Row>;
  /** Where a row is published. Absent for rows that have no publish step (a feature flag is live when written). */
  publishPath?: (id: string) => string;
  /** Human name for the log lines. */
  label: string;
  /** A second write a *created* row needs before publishing (e.g. a field the create path does not accept). */
  afterCreate?: { path: (id: string) => string; body: unknown };
  /** An existing row is kept rather than updated — the idempotent half of a re-run. */
  skipIfExists?: boolean;
}

export interface UpsertPublishedResult {
  id: string;
  created: boolean;
  published: boolean;
}

/**
 * Apply the procedure and report what happened, so the caller's log line can say "created and published" versus "already published" instead of guessing.
 */
export async function upsertPublished<Row extends { id: string; status?: string }>(
  api: SeederApi,
  options: UpsertPublishedOptions<Row>,
): Promise<UpsertPublishedResult> {
  const { data: rows } = await api<{ data: Row[] }>("GET", options.listPath);
  const existing = rows.find(options.match);
  const resolve = async (body: unknown | BodyResolver<Row> | undefined) =>
    typeof body === "function" ? await (body as BodyResolver<Row>)(existing) : body;

  if (existing) {
    if (options.skipIfExists)
      return { id: existing.id, created: false, published: existing.status === "published" };
    if (options.updatePath && options.updateBody !== undefined) {
      await api("PUT", options.updatePath(existing.id), await resolve(options.updateBody));
    }
    if (options.publishPath && existing.status !== "published") {
      await api("PUT", options.publishPath(existing.id));
      return { id: existing.id, created: false, published: true };
    }
    return { id: existing.id, created: false, published: false };
  }

  const { data: created } = await api<{ data: { id: string } }>(
    "POST",
    options.createPath,
    await resolve(options.createBody),
  );
  // Some create endpoints ignore fields the update accepts, so a created row may need one more write before it is complete.
  if (options.afterCreate)
    await api("PUT", options.afterCreate.path(created.id), options.afterCreate.body);
  // A row with no publish step is live when written (a flag), so there is nothing to finish.
  if (!options.publishPath) return { id: created.id, created: true, published: false };
  await api("PUT", options.publishPath(created.id));
  return { id: created.id, created: true, published: true };
}
