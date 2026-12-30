import { type JobsOptions, Queue } from "bullmq";
import { logRaw } from "../../platform/logger";
import { traceQueuePublish } from "./bullmq-trace";
import { getRedisConnection } from "./redis";

const queues = new Map<string, Queue<unknown>>();

/** The Queue-layer publish span: add/addBulk run under a PRODUCER span with producer context. */
function traceQueue<T>(queue: Queue<T>, queueName: string): Queue<T> {
  return new Proxy(queue, {
    get(target, property, receiver) {
      if (property === "add") {
        return (...args: unknown[]) => {
          const name = typeof args[0] === "string" ? args[0] : String(args[0] ?? "");
          return traceQueuePublish(queueName, [name], () =>
            (target.add as (...input: unknown[]) => Promise<unknown>).apply(target, args),
          );
        };
      }
      if (property === "addBulk") {
        return (...args: unknown[]) => {
          const jobs = Array.isArray(args[0]) ? args[0] : [];
          const names = jobs.map((job) => {
            if (job && typeof job === "object" && "name" in job) {
              return String((job as { name?: unknown }).name ?? "");
            }
            return "";
          });
          return traceQueuePublish(queueName, names, () =>
            (target.addBulk as (...input: unknown[]) => Promise<unknown>).apply(target, args),
          );
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function getBullmqQueue<T>(
  queueName: string,
  options?: { defaultJobOptions?: JobsOptions },
): Queue<T> {
  const existing = queues.get(queueName) as Queue<T> | undefined;
  if (existing) return traceQueue(existing, queueName);

  const queue = new Queue<T>(queueName, {
    connection: getRedisConnection(),
    defaultJobOptions: options?.defaultJobOptions,
  });
  queues.set(queueName, queue as Queue<unknown>);
  return traceQueue(queue, queueName);
}

export async function closeBullmqQueue(queueName: string): Promise<void> {
  const queue = queues.get(queueName);
  if (!queue) return;
  await queue.close();
  queues.delete(queueName);
}

export async function closeAllBullmqQueues(): Promise<void> {
  for (const [name, queue] of [...queues]) {
    try {
      await queue.close();
    } catch (err) {
      logRaw("warn", `[worker] queue ${name} close failed`, err);
    }
    queues.delete(name);
  }
}
