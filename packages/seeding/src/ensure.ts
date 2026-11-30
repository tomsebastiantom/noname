/**
 * One find-or-create primitive for the seeder (SEED-05).
 *
 * The platform profile grew eleven `ensure*` functions; each re-implemented "list, match, update or create, publish" and
 * each matched on something different (a name, a key, `data.template_key`, the first row with a status), so two
 * identical-looking steps could have different idempotence. A resource now declares its identity, its comparer and its
 * publish policy, and one function applies them.
 */

export type EnsureOutcome = "created" | "updated" | "unchanged";

export type EnsureSpec<T> = {
  /** What is being ensured, for the log line ("notification_email content type"). */
  label: string;
  /** Current rows, however the resource lists them. */
  list: () => Promise<readonly T[]>;
  /** The identity: two rows are the same resource when this returns the same value. */
  identify: (row: T) => string | null;
  /** The identity of the resource being ensured. */
  key: string;
  /** Whether an existing row needs its definition rewritten (the comparer). */
  needsUpdate?: (row: T) => boolean | Promise<boolean>;
  create: () => Promise<void>;
  update?: (row: T) => Promise<void>;
  /** Publish after create/update; a resource that must be live declares it here rather than in each helper. */
  publish?: () => Promise<void>;
  log?: (message: string) => void;
};

export type EnsureResult<T> = {
  outcome: EnsureOutcome;
  row: T | null;
};

/**
 * Apply a resource's policy.
 *
 * An ambiguous identity (two rows claiming the same key) is an error, not "take the first one": picking silently is how
 * the eleven helpers disagreed.
 */
export async function ensure<T>(spec: EnsureSpec<T>): Promise<EnsureResult<T>> {
  const log = spec.log ?? ((message: string) => console.log(message));
  const rows = await spec.list();
  const matches = rows.filter((row) => spec.identify(row) === spec.key);

  if (matches.length > 1) {
    throw new Error(
      `seed identity "${spec.key}" matches ${matches.length} ${spec.label} rows; the seed cannot choose one`,
    );
  }

  const existing = matches[0] ?? null;

  if (existing) {
    const dirty = spec.needsUpdate ? await spec.needsUpdate(existing) : false;
    if (dirty && spec.update) {
      await spec.update(existing);
      await spec.publish?.();
      log(`${spec.label} "${spec.key}" updated.`);
      return { outcome: "updated", row: existing };
    }
    log(`${spec.label} "${spec.key}" already exists.`);
    return { outcome: "unchanged", row: existing };
  }

  await spec.create();
  await spec.publish?.();
  log(`${spec.label} "${spec.key}" created.`);
  return { outcome: "created", row: null };
}
