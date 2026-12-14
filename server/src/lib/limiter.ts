import { ApiError } from "./errors.js";

/**
 * Runs at most `maxRunning` tasks at once, queueing up to `maxQueued` more.
 * When the queue is full, `run` rejects with 503 BUSY instead of piling up work.
 */
export function createLimiter(maxRunning: number, maxQueued: number) {
  let running = 0;
  const queue: (() => void)[] = [];

  /** Hands the finished task's slot to the next queued task, or frees it. */
  const next = () => {
    const waiter = queue.shift();
    if (waiter) waiter();
    else running -= 1;
  };

  return {
    get running() {
      return running;
    },
    get queued() {
      return queue.length;
    },
    async run<T>(task: () => Promise<T>): Promise<T> {
      if (running >= maxRunning) {
        if (queue.length >= maxQueued) {
          throw new ApiError(503, "BUSY", "The server is busy; try again in a moment");
        }
        // `next` hands a finished task's slot straight to us.
        await new Promise<void>((resolve) => queue.push(resolve));
      } else {
        running += 1;
      }
      try {
        return await task();
      } finally {
        next();
      }
    },
  };
}
