import { SeasonalAnimeItem } from '../models/anime.models';
import { LineStatus, ParsedQuery, RESULTS_PER_QUERY } from './multi-search-parse';

export interface QueueUpdate {
  id: string;
  status?: LineStatus;
  results?: SeasonalAnimeItem[];
}

/** Everything the queue needs from the outside, so it stays framework-free and testable. */
export interface MultiSearchQueueDeps {
  /** One search. Must reject with an error carrying `status` (and optional `headers.get`) on HTTP failure. */
  search(query: string, signal: AbortSignal): Promise<SeasonalAnimeItem[]>;
  /** Called for every status/result transition. */
  onUpdate(update: QueueUpdate): void;
  /** Called once when the queue drains, is cancelled, or pauses with nothing in flight. */
  onIdle?(state: 'done' | 'cancelled'): void;
  concurrency?: number;
  spacingMs?: number;
  /** 429 retries per line. */
  maxAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  sleep?(ms: number): Promise<void>;
  random?(): number;
}

export interface RetryAfterSource {
  status?: number;
  headers?: { get(name: string): string | null } | null;
}

const DEFAULTS = {
  concurrency: 2,
  spacingMs: 400,
  maxAttempts: 3,
  baseBackoffMs: 1500,
  maxBackoffMs: 20_000,
};

/** Parses `Retry-After` (delta-seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null;

  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;

  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, date - now);

  return null;
}

/**
 * Delay before retrying a 429.
 *
 * Honours `Retry-After` when the server sends one, otherwise jitters an exponential back-off
 * (±25 %) so a batch of lines hitting the limit does not retry in lockstep.
 */
export function retryDelay(
  attempt: number,
  retryAfterMs: number | null,
  options: { baseBackoffMs?: number; maxBackoffMs?: number; random?: () => number } = {},
): number {
  const base = options.baseBackoffMs ?? DEFAULTS.baseBackoffMs;
  const max = options.maxBackoffMs ?? DEFAULTS.maxBackoffMs;

  if (retryAfterMs !== null) return Math.min(Math.max(retryAfterMs, 0), max);

  const exponential = base * 2 ** Math.max(0, attempt - 1);
  const random = options.random ?? Math.random;
  const jitter = 0.75 + random() * 0.5; // 0.75 → 1.25
  return Math.min(Math.round(exponential * jitter), max);
}

/**
 * Rate-limit-safe execution of an arbitrary number of MAL searches.
 *
 * Pure TypeScript: the HTTP call, the clock and the RNG are injected, so pause/resume, cancel,
 * pacing and 429 back-off can be unit-tested without Angular or a network.
 *
 * Concurrency is {@link DEFAULTS.concurrency} with `spacingMs` between two starts — MAL/Jikan
 * tolerate ~3 req/s, and 2 workers × 400 ms stays comfortably under without feeling slow.
 */
export class MultiSearchQueue {
  private state: 'idle' | 'running' | 'paused' | 'cancelled' = 'idle';
  private controller: AbortController | null = null;
  private paused = false;

  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(private readonly deps: MultiSearchQueueDeps) {
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = deps.random ?? Math.random;
  }

  get isRunning(): boolean {
    return this.state === 'running';
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** Runs the given queries. Already-running work is cancelled first. */
  async run(queries: ParsedQuery[], only?: string[]): Promise<void> {
    this.cancel();

    this.state = 'running';
    this.paused = false;
    this.controller = new AbortController();

    const signal = this.controller.signal;
    const work = only ? queries.filter((q) => only.includes(q.id)) : queries;

    // Too-short lines never hit the API — they are flagged immediately for the issues bar.
    const searchable: ParsedQuery[] = [];
    for (const query of work) {
      if (query.tooShort) this.deps.onUpdate({ id: query.id, status: 'too_short' });
      else searchable.push(query);
    }

    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (!signal.aborted) {
        await this.waitWhilePaused(signal);
        if (signal.aborted || cursor >= searchable.length) return;

        const query = searchable[cursor++];
        this.deps.onUpdate({ id: query.id, status: 'loading' });
        await this.runOne(query, signal);

        await this.sleep(this.deps.spacingMs ?? DEFAULTS.spacingMs);
      }
    };

    const concurrency = Math.max(1, this.deps.concurrency ?? DEFAULTS.concurrency);
    await Promise.all(Array.from({ length: concurrency }, worker));

    if (signal.aborted) return;

    // Pause with work left: workers parked, queue stays "paused" until resume().
    if (this.paused) return;

    this.state = 'idle';
    this.controller = null;
    this.deps.onIdle?.('done');
  }

  pause(): void {
    if (this.state !== 'running') return;
    this.paused = true;
    this.state = 'paused';
  }

  resume(): void {
    if (this.state !== 'paused') return;
    this.paused = false;
    this.state = 'running';
  }

  cancel(): void {
    if (!this.controller) return;
    this.controller.abort();
    this.controller = null;
    this.paused = false;
    this.state = 'cancelled';
    this.deps.onIdle?.('cancelled');
  }

  private async waitWhilePaused(signal: AbortSignal): Promise<void> {
    while (this.paused && !signal.aborted) await this.sleep(150);
  }

  private async runOne(query: ParsedQuery, signal: AbortSignal): Promise<void> {
    const maxAttempts = this.deps.maxAttempts ?? DEFAULTS.maxAttempts;

    for (let attempt = 1; ; attempt++) {
      try {
        const results = await this.deps.search(query.query, signal);
        if (signal.aborted) return;

        const trimmed = results.slice(0, RESULTS_PER_QUERY);
        this.deps.onUpdate({
          id: query.id,
          status: trimmed.length > 0 ? 'success' : 'empty',
          results: trimmed,
        });
        return;
      } catch (error) {
        if (signal.aborted) return;

        const source = (error ?? {}) as RetryAfterSource;
        const isRateLimited = source.status === 429;
        if (!isRateLimited || attempt > maxAttempts) {
          this.deps.onUpdate({ id: query.id, status: 'error', results: [] });
          return;
        }

        const retryAfterMs = parseRetryAfter(source.headers?.get?.('Retry-After') ?? null);
        const delay = retryDelay(attempt, retryAfterMs, {
          baseBackoffMs: this.deps.baseBackoffMs,
          maxBackoffMs: this.deps.maxBackoffMs,
          random: this.random,
        });

        await this.sleep(delay);
        if (signal.aborted) return;
      }
    }
  }
}
