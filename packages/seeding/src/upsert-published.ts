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
  /** The list endpoint answers the standard cursor page `{items, nextCursor}` instead of a bare array. */
  listPage?: boolean;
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
  /**
   * Body for the publish call. Localized content entries require `{ locales | all,
   * expectedRevision }`; layouts keep an empty publish body.
   */
  publishBody?: (row: Row) => unknown;
  /** Publish again even when the entry-level status already says published (new draft changes). */
  alwaysPublish?: boolean;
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
  let rows: Row[];
  if (options.listPage) {
    // Follow the server's cursors until the row is found (or the list is exhausted). A seed run
    // must stay idempotent when a type has more than one page of entries.
    rows = [];
    let cursor: string | null = null;
    do {
      const separator = options.listPath.includes("?") ? "&" : "?";
      const pageQuery: string = `limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const response = await api<{
        data: Row[] | { items?: Row[]; nextCursor?: string | null };
      }>("GET", `${options.listPath}${separator}${pageQuery}`);
      const data: Row[] | { items?: Row[]; nextCursor?: string | null } = response.data;
      if (Array.isArray(data)) {
        rows.push(...data);
        cursor = null;
      } else {
        rows.push(...(data?.items ?? []));
        cursor = data?.nextCursor ?? null;
      }
      if (rows.some(options.match)) break;
    } while (cursor);
  } else {
    const { data } = await api<{ data: Row[] | { items?: Row[] } }>("GET", options.listPath);
    rows = Array.isArray(data) ? data : (data?.items ?? []);
  }
  const existing = rows.find(options.match);
  const resolve = async (body: unknown | BodyResolver<Row> | undefined) =>
    typeof body === "function" ? await (body as BodyResolver<Row>)(existing) : body;

  if (existing) {
    if (options.skipIfExists)
      return { id: existing.id, created: false, published: existing.status === "published" };
    let current = existing;
    if (options.updatePath && options.updateBody !== undefined) {
      const updated = await api<{ data?: Row }>(
        "PUT",
        options.updatePath(existing.id),
        await resolve(options.updateBody),
      );
      if (updated?.data && typeof updated.data.id === "string") current = updated.data;
    }
    if (options.publishPath && (options.alwaysPublish || existing.status !== "published")) {
      await api("PUT", options.publishPath(current.id), options.publishBody?.(current));
      return { id: current.id, created: false, published: true };
    }
    return { id: current.id, created: false, published: false };
  }

  const { data: created } = await api<{ data: Row }>(
    "POST",
    options.createPath,
    await resolve(options.createBody),
  );
  // Some create endpoints ignore fields the update accepts, so a created row may need one more write before it is complete.
  if (options.afterCreate)
    await api("PUT", options.afterCreate.path(created.id), options.afterCreate.body);
  // A row with no publish step is live when written (a flag), so there is nothing to finish.
  if (!options.publishPath) return { id: created.id, created: true, published: false };
  await api("PUT", options.publishPath(created.id), options.publishBody?.(created));
  return { id: created.id, created: true, published: true };
}
