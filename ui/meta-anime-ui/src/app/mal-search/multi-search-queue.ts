import { SeasonalAnimeItem } from '../models/anime.models';
import { LineStatus, ParsedQuery, RESULTS_PER_QUERY } from './multi-search-parse';

export interface QueueUpdate {
  id: string;
  status?: LineStatus;
  results?: SeasonalAnimeItem[];
}

/** Live queue counters, mirrored into the component so the UI never guesses. */
export interface QueueState {
  running: boolean;
  paused: boolean;
  /** Requests currently awaiting a response (0 while paused-but-settling). */
  inFlight: number;
}

/** Everything the queue needs from the outside, so it stays framework-free and testable. */
export interface MultiSearchQueueDeps {
  /** One search. Must reject with an error carrying `status` (and optional `headers.get`) on HTTP failure. */
  search(query: string, signal: AbortSignal): Promise<SeasonalAnimeItem[]>;
  /** Called for every status/result transition. */
  onUpdate(update: QueueUpdate): void;
  /** Called once when the queue drains or is cancelled. */
  onIdle?(state: 'done' | 'cancelled'): void;
  /** Called on every running/paused/in-flight change. */
  onStateChange?(state: QueueState): void;
  concurrency?: number;
  spacingMs?: number;
  /** 429 retries per line. */
  maxAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  sleep?(ms: number, signal?: AbortSignal): Promise<void>;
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

/** `setTimeout` that resolves early when the signal aborts (so cancel never waits out a back-off). */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();

  return new Promise<void>((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };

    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

/**
 * Rate-limit-safe execution of an arbitrary number of MAL searches.
 *
 * Pure TypeScript: the HTTP call, the clock and the RNG are injected, so pause/resume, cancel,
 * pacing and 429 back-off can be unit-tested without Angular or a network.
 *
 * Cancellation is exhaustive: every line that was queued or in flight is moved to `cancelled`
 * before the abort, so the UI never keeps a spinner that will never resolve.
 */
export class MultiSearchQueue {
  private state: 'idle' | 'running' | 'paused' | 'cancelled' = 'idle';
  private controller: AbortController | null = null;
  private paused = false;

  /** Ids currently awaiting a response. */
  private readonly inFlightIds = new Set<string>();
  /** Workers parked by pause/resume; resolved when the queue resumes or is cancelled. */
  private readonly parkedWorkers: Array<() => void> = [];
  /** Ids picked by the workers but not started yet (includes lines parked behind a pause). */
  private readonly queuedIds = new Set<string>();

  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly random: () => number;

  constructor(private readonly deps: MultiSearchQueueDeps) {
    this.sleep = deps.sleep ?? abortableSleep;
    this.random = deps.random ?? Math.random;
  }

  get isRunning(): boolean {
    return this.state === 'running' || this.state === 'paused';
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get inFlight(): number {
    return this.inFlightIds.size;
  }

  /** Runs the given queries. Already-running work is cancelled first. */
  async run(queries: ParsedQuery[], only?: string[]): Promise<void> {
    this.cancel();

    this.state = 'running';
    this.paused = false;
    this.controller = new AbortController();
    this.inFlightIds.clear();
    this.queuedIds.clear();

    const signal = this.controller.signal;
    const work = only ? queries.filter((q) => only.includes(q.id)) : queries;

    // Too-short lines never hit the API — they are flagged immediately for the issues bar.
    const searchable: ParsedQuery[] = [];
    for (const query of work) {
      if (query.tooShort) this.deps.onUpdate({ id: query.id, status: 'too_short' });
      else searchable.push(query);
    }

    for (const query of searchable) this.queuedIds.add(query.id);
    this.emitState();

    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (!signal.aborted) {
        await this.waitWhilePaused(signal);
        if (signal.aborted || cursor >= searchable.length) return;

        const query = searchable[cursor++];
        this.queuedIds.delete(query.id);
        this.inFlightIds.add(query.id);
        this.emitState();

        this.deps.onUpdate({ id: query.id, status: 'loading' });
        await this.runOne(query, signal);

        this.inFlightIds.delete(query.id);
        this.emitState();

        if (signal.aborted) return;
        await this.sleep(this.deps.spacingMs ?? DEFAULTS.spacingMs, signal);
      }
    };

    const concurrency = Math.max(1, this.deps.concurrency ?? DEFAULTS.concurrency);
    await Promise.all(Array.from({ length: concurrency }, worker));

    if (signal.aborted) return;

    // Pause with work left: workers parked, queue stays "paused" until resume().
    if (this.paused) return;

    this.state = 'idle';
    this.controller = null;
    this.queuedIds.clear();
    this.emitState();
    this.deps.onIdle?.('done');
  }

  pause(): void {
    if (this.state !== 'running') return;
    this.paused = true;
    this.state = 'paused';
    this.emitState();
  }

  resume(): void {
    if (this.state !== 'paused') return;
    this.paused = false;
    this.state = 'running';
    this.releaseParkedWorkers();
    this.emitState();
  }

  /**
   * Stops the run and gives **every** unfinished line a terminal status, so no spinner survives
   * the cancellation. In-flight requests are aborted afterwards (their rejections are ignored).
   */
  cancel(): void {
    if (!this.controller) return;

    const unfinished = [...this.inFlightIds, ...this.queuedIds];
    this.inFlightIds.clear();
    this.queuedIds.clear();

    for (const id of unfinished) {
      this.deps.onUpdate({ id, status: 'cancelled', results: [] });
    }

    this.controller.abort();
    this.controller = null;
    this.paused = false;
    this.state = 'cancelled';
    this.releaseParkedWorkers();
    this.emitState();
    this.deps.onIdle?.('cancelled');
  }

  private emitState(): void {
    this.deps.onStateChange?.({
      running: this.state === 'running' || this.state === 'paused',
      paused: this.paused,
      inFlight: this.inFlightIds.size,
    });
  }

  /**
   * Parks a worker until `resume()`/`cancel()`. Event-driven on purpose: polling with a sleep
   * spins the event loop whenever an instant (test) sleep is injected.
   */
  private waitWhilePaused(signal: AbortSignal): Promise<void> {
    if (!this.paused || signal.aborted) return Promise.resolve();

    return new Promise<void>((resolve) => {
      const release = (): void => {
        signal.removeEventListener('abort', release);
        resolve();
      };

      this.parkedWorkers.push(release);
      signal.addEventListener('abort', release, { once: true });
    });
  }

  private releaseParkedWorkers(): void {
    for (const release of this.parkedWorkers.splice(0)) release();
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
        // Cancelled runs already emitted `cancelled` for this id — never overwrite it.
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

        await this.sleep(delay, signal);
        if (signal.aborted) return;
      }
    }
  }
}
