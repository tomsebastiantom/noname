/**
 * One in-process write lane per collab room (L46).
 *
 * The room persists on a debounce, `flushPersist` persists on demand (agent apply/revert), shutdown
 * persists everything, automerge-repo saves chunks from its own throttle, and `Repo.flush()` saves
 * the whole document again while a throttled save may still be in flight. Before this queue those
 * writes overlapped: Postgres answered the loser with `55P03`, the loser's state was dropped, and two
 * writers of one row could read-adopt each other's snapshots in a loop.
 *
 * The queue makes the room — not the pool — the unit of ordering: tasks submitted under the same key
 * run one at a time, in submission order, and a task that rejects does not break the lane for the
 * ones behind it. Different rooms still write in parallel, and nothing here drops work (the previous
 * `persisting` boolean did: a pass requested while another was running returned early).
 */

export type RoomWriteQueue = {
  /** Run `task` after every task already submitted under `key`. Rejects only with `task`'s own error. */
  run<T>(key: string, task: () => Promise<T>): Promise<T>;
};

export function createRoomWriteQueue(): RoomWriteQueue {
  /** Tail of each lane: a promise that never rejects, so the next task can chain onto it. */
  const tails = new Map<string, Promise<void>>();

  return {
    run<T>(key: string, task: () => Promise<T>): Promise<T> {
      const previous = tails.get(key) ?? Promise.resolve();
      const result = previous.then(() => task());
      const settled = result.then(
        () => undefined,
        () => undefined,
      );
      tails.set(key, settled);
      void settled.then(() => {
        if (tails.get(key) === settled) tails.delete(key);
      });
      return result;
    },
  };
}
