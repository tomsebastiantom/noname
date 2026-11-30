/**
 * A deadline for a single unit of work (EVAL-02).
 *
 * A check that never resolves held the eval worker forever: the queue renewed its lock while the event loop lived, so
 * `stalled` never fired and every later run queued behind it. The unit that must fail is the **check**, not the process.
 */
export class DeadlineExceededError extends Error {
  constructor(
    readonly label: string,
    readonly deadlineMs: number,
  ) {
    super(`${label} exceeded its ${deadlineMs}ms deadline`);
    this.name = "DeadlineExceededError";
  }
}

/**
 * `work`, or a `DeadlineExceededError` after `deadlineMs`.
 *
 * The timer is always cleared, so a fast result does not leave a pending timer holding the process open. The work itself
 * is not aborted — a promise cannot be cancelled — which is why the deadline belongs beside an abort signal on the I/O
 * that can honour one; here it bounds the wait.
 */
export async function withDeadline<T>(
  work: Promise<T>,
  deadlineMs: number,
  label: string,
): Promise<T> {
  if (!(deadlineMs > 0)) return work;

  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new DeadlineExceededError(label, deadlineMs)), deadlineMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
