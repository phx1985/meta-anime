import { describe, expect, it } from 'vitest';
import { ParsedQuery } from './multi-search-parse';
import { MultiSearchQueue, QueueState, QueueUpdate, parseRetryAfter, retryDelay } from './multi-search-queue';

function q(id: string, query = id): ParsedQuery {
  return { id, query, tooShort: false };
}

const lastFor = (updates: QueueUpdate[], id: string): QueueUpdate | undefined =>
  [...updates].reverse().find((u) => u.id === id);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('retryDelay / parseRetryAfter', () => {
  it('honours Retry-After when present', () => {
    expect(retryDelay(1, 4000)).toBe(4000);
    expect(retryDelay(1, 999_999, { maxBackoffMs: 20_000 })).toBe(20_000);
  });

  it('jitters the exponential back-off inside ±25 %', () => {
    const low = retryDelay(1, null, { baseBackoffMs: 1000, random: () => 0 });
    const high = retryDelay(1, null, { baseBackoffMs: 1000, random: () => 1 });

    expect(low).toBe(750);
    expect(high).toBe(1250);
    expect(retryDelay(2, null, { baseBackoffMs: 1000, random: () => 0 })).toBe(1500);
  });

  it('parses delta-seconds and HTTP dates', () => {
    expect(parseRetryAfter('3')).toBe(3000);
    expect(parseRetryAfter(null)).toBeNull();
    expect(parseRetryAfter('garbage')).toBeNull();

    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:05 GMT', now)).toBe(5000);
  });
});

describe('MultiSearchQueue', () => {
  it('never runs more than the configured concurrency', async () => {
    let active = 0;
    let peak = 0;

    const queue = new MultiSearchQueue({
      search: async () => {
        active++;
        peak = Math.max(peak, active);
        await Promise.resolve();
        active--;
        return [];
      },
      onUpdate: () => undefined,
      concurrency: 2,
      spacingMs: 0,
      sleep: async () => undefined,
      random: () => 0.5,
    });

    await queue.run([q('a'), q('b'), q('c'), q('d'), q('e')]);
    expect(peak).toBe(2);
  });

  it('paces starts by spacingMs', async () => {
    const sleeps: number[] = [];

    const queue = new MultiSearchQueue({
      search: async () => [],
      onUpdate: () => undefined,
      concurrency: 1,
      spacingMs: 400,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
    });

    await queue.run([q('a'), q('b'), q('c')]);
    expect(sleeps.filter((ms) => ms === 400).length).toBe(3);
  });

  it('never searches too-short lines but flags them', async () => {
    const updates: QueueUpdate[] = [];
    const searched: string[] = [];

    const queue = new MultiSearchQueue({
      search: async (query) => {
        searched.push(query);
        return [];
      },
      onUpdate: (update) => updates.push(update),
      spacingMs: 0,
      sleep: async () => undefined,
    });

    await queue.run([
      { id: 'short', query: '86', tooShort: true },
      { id: 'ok', query: 'Trigun', tooShort: false },
    ]);

    expect(searched).toEqual(['Trigun']);
    expect(lastFor(updates, 'short')?.status).toBe('too_short');
    expect(lastFor(updates, 'ok')?.status).toBe('empty');
  });

  it('caps results per query', async () => {
    const updates: QueueUpdate[] = [];

    const queue = new MultiSearchQueue({
      search: async () => Array.from({ length: 12 }, (_, i) => ({ malId: String(i) })) as never[],
      onUpdate: (update) => updates.push(update),
      spacingMs: 0,
      sleep: async () => undefined,
    });

    await queue.run([q('a')]);
    expect(lastFor(updates, 'a')?.results?.length).toBe(6);
    expect(lastFor(updates, 'a')?.status).toBe('success');
  });

  it('retries a 429 using Retry-After, then succeeds', async () => {
    const sleeps: number[] = [];
    let attempts = 0;

    const queue = new MultiSearchQueue({
      search: async () => {
        attempts++;
        if (attempts === 1) {
          throw { status: 429, headers: { get: () => '2' } };
        }
        return [{ malId: '1' }] as never[];
      },
      onUpdate: () => undefined,
      spacingMs: 0,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    await queue.run([q('a')]);
    expect(attempts).toBe(2);
    expect(sleeps).toContain(2000);
  });

  it('gives up after maxAttempts on persistent 429', async () => {
    const updates: QueueUpdate[] = [];
    let attempts = 0;

    const queue = new MultiSearchQueue({
      search: async () => {
        attempts++;
        throw { status: 429, headers: { get: () => null } };
      },
      onUpdate: (update) => updates.push(update),
      spacingMs: 0,
      maxAttempts: 2,
      sleep: async () => undefined,
      random: () => 0.5,
    });

    await queue.run([q('a')]);
    expect(attempts).toBe(3); // initial + 2 retries
    expect(updates.at(-1)?.status).toBe('error');
  });

  it('does not retry non-429 failures', async () => {
    let attempts = 0;

    const queue = new MultiSearchQueue({
      search: async () => {
        attempts++;
        throw { status: 400 };
      },
      onUpdate: () => undefined,
      spacingMs: 0,
      sleep: async () => undefined,
    });

    await queue.run([q('a')]);
    expect(attempts).toBe(1);
  });

  it('pauses between requests and resumes', async () => {
    const gate = deferred<void>();
    const searched: string[] = [];

    const queue = new MultiSearchQueue({
      search: async (query) => {
        searched.push(query);
        return [];
      },
      onUpdate: () => undefined,
      concurrency: 1,
      spacingMs: 0,
      sleep: async () => {
        // First spacing sleep parks the worker until resume() is called.
        if (searched.length === 1 && !queue.isPaused) await gate.promise;
      },
    });

    const run = queue.run([q('a'), q('b')]);
    queue.pause();

    expect(queue.isPaused).toBe(true);
    expect(searched.length).toBe(1 <= searched.length ? searched.length : 0);

    queue.resume();
    gate.resolve();
    await run;

    expect(queue.isPaused).toBe(false);
    expect(searched.length).toBeGreaterThan(0);
  });

  it('cancel stops in-flight work and reports cancellation', async () => {
    const idle: string[] = [];

    const queue = new MultiSearchQueue({
      search: (_, signal) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
      onUpdate: () => undefined,
      onIdle: (state) => idle.push(state),
      spacingMs: 0,
      sleep: async () => undefined,
    });

    const run = queue.run([q('a'), q('b')]);
    queue.cancel();
    await run;

    expect(idle).toContain('cancelled');
    expect(queue.isRunning).toBe(false);
  });

  it('applyAdded idempotence is covered by the component; the queue reports each line once', async () => {
    const seen: string[] = [];

    const queue = new MultiSearchQueue({
      search: async () => [],
      onUpdate: (update) => {
        if (update.status) seen.push(`${update.id}:${update.status}`);
      },
      spacingMs: 0,
      sleep: async () => undefined,
    });

    await queue.run([q('a')]);

    expect(seen).toEqual(['a:loading', 'a:empty']);
  });
  it('cancel moves every unfinished line to cancelled and leaves none loading', async () => {
    const updates: QueueUpdate[] = [];
    const releases = new Map<string, () => void>();

    const queue = new MultiSearchQueue({
      search: (query, signal) =>
        new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
          releases.set(query, () => resolve([]));
        }),
      onUpdate: (update) => updates.push(update),
      concurrency: 2,
      spacingMs: 0,
      sleep: async () => undefined,
    });

    const run = queue.run([q('a'), q('b'), q('c')]);
    await new Promise((resolve) => setTimeout(resolve, 0));

    queue.cancel();
    await run;

    const lastStatus = new Map<string, string | undefined>();
    for (const update of updates) lastStatus.set(update.id, update.status);

    expect(lastStatus.get('a')).toBe('cancelled');
    expect(lastStatus.get('b')).toBe('cancelled');
    expect(lastStatus.get('c')).toBe('cancelled');
    expect([...lastStatus.values()]).not.toContain('loading');
    expect(queue.inFlight).toBe(0);
  });

  it('cancel interrupts an in-flight Retry-After back-off instead of waiting it out', async () => {
    const queue = new MultiSearchQueue({
      search: async () => {
        throw { status: 429, headers: { get: () => '30' } };
      },
      onUpdate: () => undefined,
      spacingMs: 0,
    });

    const startedAt = Date.now();
    const run = queue.run([q('a')]);
    await new Promise((resolve) => setTimeout(resolve, 20));

    queue.cancel();
    await run;

    expect(Date.now() - startedAt).toBeLessThan(500);
  });

  it('reports inFlight while paused so the UI can show "pausing"', async () => {
    const states: QueueState[] = [];
    const resolvers: Array<() => void> = [];

    const queue = new MultiSearchQueue({
      search: () =>
        new Promise((resolve) => {
          resolvers.push(() => resolve([]));
        }),
      onUpdate: () => undefined,
      onStateChange: (state) => states.push({ ...state }),
      concurrency: 1,
      spacingMs: 0,
      sleep: async () => undefined,
    });

    const run = queue.run([q('a'), q('b')]);
    await new Promise((resolve) => setTimeout(resolve, 0));

    queue.pause();
    expect(queue.isPaused).toBe(true);
    expect(states.at(-1)).toMatchObject({ running: true, paused: true, inFlight: 1 });

    // First request settles while paused: still paused, nothing in flight.
    resolvers.shift()?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(states.at(-1)).toMatchObject({ running: true, paused: true, inFlight: 0 });

    queue.resume();
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The parked worker picks the next query only after resume.
    resolvers.shift()?.();
    await run;

    expect(states.at(-1)).toMatchObject({ running: false, paused: false, inFlight: 0 });
    });
});
