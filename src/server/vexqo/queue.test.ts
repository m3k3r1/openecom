import { describe, expect, it } from 'vitest';
import { createQueueRegistry, createRequestQueue, DEFAULT_QUEUE_LIMITS, type QueueTime } from './queue';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

/**
 * A clock that a test moves by hand. `sleep` waits until the clock has been
 * moved past its end, so nothing here waits in real time.
 */
function fakeTime(start = 0) {
  let now = start;
  const sleepers: { at: number; wake: () => void }[] = [];
  const time: QueueTime = {
    now: () => now,
    sleep: (ms) => new Promise<void>((wake) => sleepers.push({ at: now + ms, wake })),
  };

  /** Lets everything that can run without the clock moving run. */
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

  /** Wakes the sleepers in the order of their times, until none is left. */
  async function runAll(): Promise<void> {
    for (;;) {
      await settle();
      if (sleepers.length === 0) return;
      sleepers.sort((a, b) => a.at - b.at);
      const next = sleepers.shift();
      if (!next) return;
      now = Math.max(now, next.at);
      next.wake();
    }
  }

  return { time, runAll };
}

/** Runs `count` calls of `seconds` each through the queue and reports when each started. */
async function runCalls(
  clock: ReturnType<typeof fakeTime>,
  queue: ReturnType<typeof createRequestQueue>,
  count: number,
  seconds: number,
) {
  const starts: number[] = [];
  let running = 0;
  let mostAtOnce = 0;

  const calls = Array.from({ length: count }, () =>
    queue.run(async () => {
      starts.push(clock.time.now());
      running += 1;
      mostAtOnce = Math.max(mostAtOnce, running);
      await clock.time.sleep(seconds * SECOND);
      running -= 1;
    }),
  );
  await clock.runAll();
  await Promise.all(calls);

  return { starts, mostAtOnce };
}

describe('createRequestQueue', () => {
  it('starts with 10 requests a minute and one at a time', () => {
    expect(DEFAULT_QUEUE_LIMITS).toEqual({ requestsPerMinute: 10, maxConcurrency: 1 });
    expect(createRequestQueue().limits()).toEqual({ requestsPerMinute: 10, maxConcurrency: 1 });
  });

  it('never overlaps twelve calls, and makes the eleventh wait for the next minute', async () => {
    const clock = fakeTime();
    const queue = createRequestQueue({ time: clock.time });

    const { starts, mostAtOnce } = await runCalls(clock, queue, 12, 1);

    expect(mostAtOnce).toBe(1);
    // Ten calls of one second each, one after another.
    expect(starts.slice(0, 10)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((second) => second * SECOND));
    // The eleventh starts when the first is a minute old, and the twelfth
    // when the second is.
    expect(starts[10]).toBe(MINUTE);
    expect(starts[11]).toBe(MINUTE + SECOND);
  });

  it('counts the minute from the start of each request, not from a fixed clock minute', async () => {
    // The clock stands at half past a minute.
    const clock = fakeTime(30 * SECOND);
    const queue = createRequestQueue({ time: clock.time, limits: { requestsPerMinute: 2, maxConcurrency: 1 } });

    // The first two start at 0:30 and 0:31. The clock minute turns at 1:00,
    // and the third still waits until the first is a minute old, at 1:30.
    const { starts } = await runCalls(clock, queue, 4, 1);

    expect(starts).toEqual([30 * SECOND, 31 * SECOND, 90 * SECOND, 91 * SECOND]);
  });

  it('lets a slow call hold its slot past the minute', async () => {
    const clock = fakeTime();
    const queue = createRequestQueue({ time: clock.time, limits: { requestsPerMinute: 2, maxConcurrency: 1 } });

    // Calls of 45 seconds: the second starts at 45 and ends at 90. The third
    // has room in the minute from 60 on and must wait for the slot.
    const { starts, mostAtOnce } = await runCalls(clock, queue, 3, 45);

    expect(mostAtOnce).toBe(1);
    expect(starts).toEqual([0, 45 * SECOND, 90 * SECOND]);
  });

  it('runs as many at a time as the limits allow once they are known', async () => {
    const clock = fakeTime();
    const queue = createRequestQueue({ time: clock.time });
    queue.setLimits({ requestsPerMinute: 30, maxConcurrency: 2 });

    const { starts, mostAtOnce } = await runCalls(clock, queue, 6, 1);

    expect(queue.limits()).toEqual({ requestsPerMinute: 30, maxConcurrency: 2 });
    expect(mostAtOnce).toBe(2);
    expect(starts).toEqual([0, 0, SECOND, SECOND, 2 * SECOND, 2 * SECOND]);
  });

  it('keeps counting the requests of the last minute when the limits change', async () => {
    const clock = fakeTime();
    const queue = createRequestQueue({ time: clock.time, limits: { requestsPerMinute: 2, maxConcurrency: 1 } });
    await runCalls(clock, queue, 2, 1);

    // Two requests started at 0 and 1. Three a minute leaves room for one more now.
    queue.setLimits({ requestsPerMinute: 3, maxConcurrency: 1 });
    const { starts } = await runCalls(clock, queue, 2, 1);

    expect(starts).toEqual([2 * SECOND, MINUTE]);
  });

  it('returns what the call returns, and frees the slot of a call that fails', async () => {
    const clock = fakeTime();
    const queue = createRequestQueue({ time: clock.time });

    // The expectation is set up before the clock runs, so the failure always has a reader.
    const failed = expect(
      queue.run(async () => {
        throw new Error('no answer');
      }),
    ).rejects.toThrow('no answer');
    const answered = queue.run(async () => 'answer');
    await clock.runAll();

    await failed;
    await expect(answered).resolves.toBe('answer');
  });
});

describe('createQueueRegistry', () => {
  it('gives one queue for one key and another for another key', () => {
    const queues = createQueueRegistry();

    const first = queues.forKey('key-one');
    first.setLimits({ requestsPerMinute: 60, maxConcurrency: 3 });

    expect(queues.forKey('key-one')).toBe(first);
    expect(queues.forKey('key-two')).not.toBe(first);
    expect(queues.forKey('key-two').limits()).toEqual({ requestsPerMinute: 10, maxConcurrency: 1 });
  });
});
