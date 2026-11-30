// Keeps the requests of one API key inside the limits of its account. The
// data source refuses a request that passes them, and its limits count for
// the whole account, so every request of a key has to go through one queue.

import { MINUTE_MS } from '../../shared/time';

export interface QueueLimits {
  requestsPerMinute: number;
  /** How many requests may run at the same time. */
  maxConcurrency: number;
}

/** The limits of a trial account, the lowest there are. They hold until the account read gives the real ones. */
export const DEFAULT_QUEUE_LIMITS: QueueLimits = { requestsPerMinute: 10, maxConcurrency: 1 };

/** The clock and the wait the queue uses. A test passes its own, so it never waits in real time. */
export interface QueueTime {
  /** The time in milliseconds. */
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const systemTime: QueueTime = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export interface RequestQueue {
  /**
   * Runs `call` when the limits allow it, and returns or throws what it does.
   * Calls start in the order they were handed in.
   */
  run<T>(call: () => Promise<T>): Promise<T>;
  /** Sets the limits the account read gave. The requests of the last minute still count. */
  setLimits(limits: QueueLimits): void;
  limits(): QueueLimits;
}

export function createRequestQueue(options: { time?: QueueTime; limits?: QueueLimits } = {}): RequestQueue {
  const time = options.time ?? systemTime;
  let limits = options.limits ?? DEFAULT_QUEUE_LIMITS;

  let running = 0;
  // When each request of the last minute started. The data source counts the
  // same way: a request takes its place in the minute when it starts.
  const starts: number[] = [];
  const waiting: (() => void)[] = [];
  let waking = false;

  function startWaiting(): void {
    while (waiting.length > 0 && running < limits.maxConcurrency) {
      const now = time.now();
      while (starts[0] !== undefined && starts[0] <= now - MINUTE_MS) starts.shift();

      const oldest = starts[0];
      if (oldest !== undefined && starts.length >= limits.requestsPerMinute) {
        // The minute is full. Look again when its oldest request leaves it.
        if (!waking) {
          waking = true;
          void time.sleep(oldest + MINUTE_MS - now).then(() => {
            waking = false;
            startWaiting();
          });
        }
        return;
      }

      starts.push(now);
      running += 1;
      waiting.shift()?.();
    }
  }

  return {
    run<T>(call: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        waiting.push(() => {
          // The call runs inside a promise chain, so one that throws before
          // its first await still frees its slot.
          Promise.resolve()
            .then(call)
            .then(resolve, reject)
            .finally(() => {
              running -= 1;
              startWaiting();
            });
        });
        startWaiting();
      });
    },
    setLimits(next) {
      limits = { ...next };
      startWaiting();
    },
    limits: () => ({ ...limits }),
  };
}

export interface QueueRegistry {
  /** The queue of a key. The same key always gets the same queue. */
  forKey(apiKey: string): RequestQueue;
}

/**
 * Holds one queue for each API key. Create one for the whole server, and get
 * the queue of every client from it, so two clients on one key share its limits.
 */
export function createQueueRegistry(time: QueueTime = systemTime): QueueRegistry {
  const queues = new Map<string, RequestQueue>();
  return {
    forKey(apiKey) {
      let queue = queues.get(apiKey);
      if (!queue) {
        queue = createRequestQueue({ time });
        queues.set(apiKey, queue);
      }
      return queue;
    },
  };
}
