import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  computed,
  effect,
  inject,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import { Subject, firstValueFrom, takeUntil } from 'rxjs';
import { AnimeService } from '../../services/anime.service';
import { SeasonalAnimeItem } from '../../models/anime.models';
import { AnimeCardComponent } from '../../anime-list/anime-card/anime-card.component';
import { AnimeDetailPanelComponent } from '../../anime-detail-panel/anime-detail-panel.component';
import { toAnimeDetails } from '../seasonal-item-details';
import {
  EMPTY_LINE,
  LineState,
  ParsedQuery,
  RESULTS_PER_QUERY,
  parseMultiSearchInput,
} from '../multi-search-parse';
import { MultiSearchQueue, QueueUpdate } from '../multi-search-queue';

type ListFilter = 'all' | 'missing' | 'owned';

/** Server caps one bulk call at 25 ids; 5 keeps the dock progress ticking every ~1.75 s. */
const ADD_CHUNK = 5;

/** Clusters rendered before the "show more" sentinel takes over (200-query pastes). */
const INITIAL_CLUSTER_WINDOW = 40;
const CLUSTER_PAGE = 30;
const STORAGE_KEY = 'malSearch.multi.v1';

interface PersistedState {
  rawInput: string;
  addStatus: string;
}

/**
 * MAL multi-search / multi-add.
 *
 * One query per line (no cap), executed by {@link MultiSearchQueue} (2 workers, 400 ms pacing,
 * Retry-After aware 429 back-off) and rendered as a flowing canvas of `fit-content` clusters that
 * each hold the standard `app-anime-card`. Owned cards are dimmed and unselectable but still open
 * the detail panel; the selection checkbox never does.
 *
 * Every queue mechanic lives in plain TypeScript (`multi-search-queue.ts`) so it is testable
 * without Angular or a network.
 */
@Component({
  selector: 'app-mal-multi-search',
  standalone: true,
  imports: [FormsModule, TranslatePipe, AnimeCardComponent, AnimeDetailPanelComponent],
  templateUrl: './mal-multi-search.component.html',
  styleUrl: './mal-multi-search.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MalMultiSearchComponent implements OnDestroy {
  private readonly animeService = inject(AnimeService);

  readonly closed = output<void>();

  readonly statuses = ['plan_to_watch', 'watching', 'completed', 'on_hold', 'dropped'] as const;

  private readonly restored = this.restore();

  readonly rawInput = signal(this.restored.rawInput);
  readonly parsed = computed(() => parseMultiSearchInput(this.rawInput()));
  readonly queries = computed(() => this.parsed().queries);

  readonly collapsed = signal(false);
  /** False until the first run — keeps the workspace bar from reading "0 résultats" after a restore. */
  readonly hasSearched = signal(false);
  readonly running = signal(false);
  readonly paused = signal(false);
  /** Requests still awaiting a response; drives "Mise en pause…". */
  readonly inFlight = signal(0);
  readonly issuesOpen = signal(false);
  readonly reviewOpen = signal(false);
  readonly visibleLimit = signal(INITIAL_CLUSTER_WINDOW);

  readonly listFilter = signal<ListFilter>('all');
  readonly selected = signal<Map<string, SeasonalAnimeItem>>(new Map());
  readonly selectedCount = computed(() => this.selected().size);
  readonly selectedItems = computed(() => [...this.selected().values()]);

  readonly addStatus = signal(this.restored.addStatus);
  readonly adding = signal(false);
  readonly addDone = signal(0);
  readonly addTotal = signal(0);
  readonly added = signal<string[]>([]);
  readonly failed = signal<string[]>([]);
  /** Full items for failed ids, so a retry survives a filter change or a re-render. */
  readonly failedItems = signal<Map<string, SeasonalAnimeItem>>(new Map());

  readonly panelItem = signal<SeasonalAnimeItem | null>(null);

  private readonly lineStates = signal<Map<string, LineState>>(new Map());

  private readonly queue = new MultiSearchQueue({
    search: (query, signal) => this.searchWithAbort(query, signal),
    onUpdate: (update) => this.applyUpdate(update),
    onIdle: () => this.finishRun(),
    onStateChange: (state) => {
      this.running.set(state.running);
      this.paused.set(state.paused);
      this.inFlight.set(state.inFlight);
    },
  });

  constructor() {
    // Session persistence: an accidental reload must not wipe a 100-line paste.
    effect(() => {
      const snapshot: PersistedState = { rawInput: this.rawInput(), addStatus: this.addStatus() };
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
      } catch {
        /* storage disabled (private mode) — persistence is best effort */
      }
    });
  }

  ngOnDestroy(): void {
    this.queue.cancel();
  }

  // ── derived state ─────────────────────────────────────────────────────────

  stateOf(query: ParsedQuery): LineState {
    return this.lineStates().get(query.id) ?? EMPTY_LINE;
  }

  /** Queries actually sent to the API — too-short lines never count as progress. */
  readonly searchableQueries = computed(() => this.queries().filter((q) => !q.tooShort));

  /** Queries that reached a terminal state (cancelled counts: the progress bar must stop). */
  readonly settledQueries = computed(
    () =>
      this.searchableQueries().filter((q) => {
        const status = this.stateOf(q).status;
        return status === 'success' || status === 'empty' || status === 'error' || status === 'cancelled';
      }).length,
  );

  /** Backwards-compatible alias used by the template. */
  readonly searchedQueries = this.settledQueries;

  readonly progressPercent = computed(() => {
    const total = this.searchableQueries().length;
    return total === 0 ? 0 : Math.round((this.searchedQueries() / total) * 100);
  });

  private readonly allResults = computed(() => {
    const states = this.lineStates();
    const items: SeasonalAnimeItem[] = [];

    for (const query of this.queries()) {
      const state = states.get(query.id);
      if (state?.results?.length) items.push(...state.results);
    }

    return items;
  });

  readonly counts = computed(() => {
    const all = this.allResults();
    let owned = 0;
    for (const item of all) if (item.inMal) owned++;
    return { all: all.length, owned, missing: all.length - owned };
  });

  /** Clusters in paste order, filter applied, empty ones dropped. */
  readonly visibleGroups = computed(() => {
    const filter = this.listFilter();
    const states = this.lineStates();

    return this.queries()
      .map((query) => {
        const state = states.get(query.id);
        const results = state?.results ?? [];
        const visible = results.filter((item) =>
          filter === 'all' ? true : filter === 'owned' ? item.inMal : !item.inMal,
        );
        return { id: query.id, query, status: state?.status ?? 'pending', visible };
      })
      .filter((group) => group.visible.length > 0);
  });

  /** Clusters actually rendered — the rest wait behind the "show more" sentinel. */
  readonly renderedGroups = computed(() => this.visibleGroups().slice(0, this.visibleLimit()));

  readonly hasMoreGroups = computed(() => this.visibleGroups().length > this.visibleLimit());

  readonly remainingGroups = computed(() => Math.max(0, this.visibleGroups().length - this.visibleLimit()));

  loadMoreGroups(): void {
    this.visibleLimit.update((limit) => limit + CLUSTER_PAGE);
  }

  readonly visibleCount = computed(() => this.visibleGroups().reduce((n, g) => n + g.visible.length, 0));
  readonly hiddenByFilter = computed(() => this.counts().all - this.visibleCount());

  /** Per-kind tally for the issues bar — empty/error/too-short never become empty frames. */
  readonly issues = computed(() => {
    const buckets: Record<'empty' | 'tooShort' | 'error' | 'cancelled', ParsedQuery[]> = {
      empty: [],
      tooShort: [],
      error: [],
      cancelled: [],
    };

    for (const query of this.queries()) {
      const status = this.stateOf(query).status;
      if (status === 'too_short') buckets.tooShort.push(query);
      else if (status === 'empty') buckets.empty.push(query);
      else if (status === 'error') buckets.error.push(query);
      else if (status === 'cancelled') buckets.cancelled.push(query);
    }

    const retryableQueries = [...buckets.error, ...buckets.empty, ...buckets.cancelled];

    return {
      ...buckets,
      total: retryableQueries.length + buckets.tooShort.length,
      retryable: retryableQueries.length,
      retryableQueries,
    };
  });

  // ── search ────────────────────────────────────────────────────────────────

  canSearch(): boolean {
    return !this.running() && this.searchableQueries().length > 0;
  }

  start(): void {
    if (this.searchableQueries().length === 0) return;

    this.queue.cancel();
    this.lineStates.set(new Map());
    this.selected.set(new Map());
    this.clearSummary();
    this.reviewOpen.set(false);
    this.issuesOpen.set(false);
    this.visibleLimit.set(INITIAL_CLUSTER_WINDOW);

    this.hasSearched.set(true);
    this.running.set(true);
    this.paused.set(false);
    this.collapsed.set(true);

    void this.queue.run(this.queries());
  }

  cancel(): void {
    this.queue.cancel();
    this.running.set(false);
    this.paused.set(false);
  }

  togglePause(): void {
    if (!this.running()) return;

    if (this.paused()) this.queue.resume();
    else this.queue.pause();
  }

  /** "Mise en pause…" while requests are still settling, "En pause" once nothing is in flight. */
  readonly pauseLabelKey = computed(() =>
    this.paused()
      ? this.inFlight() > 0
        ? 'malSearch.multi.pausing'
        : 'malSearch.multi.paused'
      : 'malSearch.multi.pause',
  );

  toggleEdit(): void {
    this.collapsed.update((value) => !value);
  }

  /** Retries one query in place (empty or errored). */
  retry(id: string): void {
    this.retryMany([id]);
  }

  retryAll(): void {
    this.retryMany([...this.issues().error, ...this.issues().empty].map((query) => query.id));
  }

  private retryMany(ids: string[]): void {
    if (ids.length === 0) return;

    this.lineStates.update((states) => {
      const next = new Map(states);
      for (const id of ids) next.set(id, { status: 'pending', results: [] });
      return next;
    });

    this.clearSummary();
    this.reviewOpen.set(false);
    void this.queue.run(this.queries(), ids);
  }

  private applyUpdate(update: QueueUpdate): void {
    this.lineStates.update((states) => {
      const next = new Map(states);
      const previous = next.get(update.id);
      next.set(update.id, {
        status: update.status ?? previous?.status ?? 'pending',
        results: update.results ?? previous?.results ?? [],
      });
      return next;
    });
  }

  private finishRun(): void {
    this.running.set(false);
    this.paused.set(false);
  }

  /** Bridges the queue's AbortSignal to an observable unsubscribe so Cancel stops in-flight calls. */
  private async searchWithAbort(query: string, signal: AbortSignal): Promise<SeasonalAnimeItem[]> {
    const aborted$ = new Subject<void>();
    const onAbort = (): void => aborted$.next();
    signal.addEventListener('abort', onAbort);

    try {
      return await firstValueFrom(
        this.animeService.searchMalAnimeWithDetails(query, RESULTS_PER_QUERY).pipe(takeUntil(aborted$)),
      );
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  // ── filters ───────────────────────────────────────────────────────────────

  setFilter(filter: ListFilter): void {
    this.listFilter.set(filter);
  }

  // ── selection ─────────────────────────────────────────────────────────────

  isSelected(item: SeasonalAnimeItem): boolean {
    return this.selected().has(item.malId);
  }

  isSelectable(item: SeasonalAnimeItem): boolean {
    return !item.inMal;
  }

  toggle(item: SeasonalAnimeItem): void {
    if (!this.isSelectable(item)) return;

    const next = new Map(this.selected());
    if (next.has(item.malId)) next.delete(item.malId);
    else next.set(item.malId, item);
    this.selected.set(next);
  }

  /** First unowned match of every visible cluster. */
  selectTopMatches(): void {
    const next = new Map(this.selected());

    for (const group of this.visibleGroups()) {
      const best = group.visible.find((item) => !item.inMal);
      if (best && !next.has(best.malId)) next.set(best.malId, best);
    }

    this.selected.set(next);
  }

  /** Cluster-header shortcut: tick or untick that cluster's #1 unowned match. */
  toggleTopUnowned(group: { visible: SeasonalAnimeItem[] }): void {
    const best = this.topUnowned(group);
    if (best) this.toggle(best);
  }

  clearSelection(): void {
    this.selected.set(new Map());
  }

  removeFromSelection(malId: string): void {
    const next = new Map(this.selected());
    next.delete(malId);
    this.selected.set(next);
  }

  /** Top unowned candidate of a cluster (drives its header shortcut button). */
  topUnowned(group: { visible: SeasonalAnimeItem[] }): SeasonalAnimeItem | undefined {
    return group.visible.find((item) => !item.inMal);
  }

  // ── detail panel ──────────────────────────────────────────────────────────

  openPanel(item: SeasonalAnimeItem): void {
    this.panelItem.set(item);
  }

  closePanel(): void {
    this.panelItem.set(null);
  }

  detailsFor(item: SeasonalAnimeItem) {
    return toAnimeDetails(item);
  }

  // ── batch add ─────────────────────────────────────────────────────────────

  openReview(): void {
    if (this.selectedCount() === 0) return;
    this.reviewOpen.set(true);
  }

  cancelReview(): void {
    this.reviewOpen.set(false);
  }

  async confirmAdd(): Promise<void> {
    if (this.adding() || this.selectedCount() === 0) return;

    this.reviewOpen.set(false);
    this.adding.set(true);
    this.added.set([]);
    this.failed.set([]);
    this.failedItems.set(new Map());

    // Snapshot: the user may keep ticking while the batch runs.
    const itemsToAdd = new Map(this.selected());
    const ids = [...itemsToAdd.keys()];
    this.addTotal.set(ids.length);
    this.addDone.set(0);

    const succeeded = new Set<string>();
    const failed = new Set<string>();

    for (let index = 0; index < ids.length; index += ADD_CHUNK) {
      const chunk = ids.slice(index, index + ADD_CHUNK);

      try {
        const result = await firstValueFrom(this.animeService.bulkAddMalList(chunk, this.addStatus()));
        for (const id of result.succeeded) succeeded.add(id);
        for (const id of result.failed) failed.add(id);
      } catch {
        for (const id of chunk) failed.add(id);
      }

      // Live sync: each chunk flips its cards before the next request starts.
      this.applyAdded(succeeded);
      this.addDone.set(Math.min(index + chunk.length, ids.length));
    }

    // Keep the full item objects for failures so a retry never depends on the current filter.
    const nextFailedItems = new Map<string, SeasonalAnimeItem>();
    for (const id of failed) {
      if (succeeded.has(id)) continue;
      const item = itemsToAdd.get(id);
      if (item) nextFailedItems.set(id, item);
    }

    this.failedItems.set(nextFailedItems);
    this.added.set([...succeeded]);
    this.failed.set([...nextFailedItems.keys()]);
    this.adding.set(false);
    this.addTotal.set(0);
    this.addDone.set(0);
  }

  retryFailed(): void {
    const items = this.failedItems();
    if (items.size === 0) return;

    const next = new Map<string, SeasonalAnimeItem>();
    for (const [id, item] of items) {
      if (!item.inMal) next.set(id, item);
    }

    this.clearSummary();
    this.selected.set(next);
    void this.confirmAdd();
  }

  /** Clears the completion banner (new run, retry, edit or explicit dismiss). */
  clearSummary(): void {
    this.added.set([]);
    this.failed.set([]);
    this.failedItems.set(new Map());
  }

  /** Host guard: true while leaving the mode would throw away work. */
  hasUnsavedWork(): boolean {
    return this.running() || this.counts().all > 0 || this.selectedCount() > 0;
  }

  /** Textarea edit: keep the input reactive and drop a stale completion banner. */
  onInputChange(value: string): void {
    this.rawInput.set(value);
    if (this.added().length > 0 || this.failed().length > 0) this.clearSummary();
  }

  /** Flips succeeded cards to in-list and drops them from the selection. Idempotent. */
  private applyAdded(succeeded: Set<string>): void {
    if (succeeded.size === 0) return;

    this.lineStates.update((states) => {
      const next = new Map(states);

      for (const [lineId, state] of next) {
        if (state.results.length === 0) continue;

        let changed = false;
        const results = state.results.map((item) => {
          if (item.inMal || !succeeded.has(item.malId)) return item;
          changed = true;
          return { ...item, inMal: true };
        });

        if (changed) next.set(lineId, { ...state, results });
      }

      return next;
    });

    const remaining = new Map(this.selected());
    for (const id of succeeded) remaining.delete(id);
    this.selected.set(remaining);
  }

  // ── helpers ───────────────────────────────────────────────────────────────

  private restore(): PersistedState {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return { rawInput: '', addStatus: 'plan_to_watch' };

      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      return {
        rawInput: typeof parsed.rawInput === 'string' ? parsed.rawInput : '',
        addStatus: typeof parsed.addStatus === 'string' ? parsed.addStatus : 'plan_to_watch',
      };
    } catch {
      return { rawInput: '', addStatus: 'plan_to_watch' };
    }
  }

  trackQuery(_index: number, query: ParsedQuery): string {
    return query.id;
  }

  trackItem(_index: number, item: SeasonalAnimeItem): string {
    return item.malId;
  }
}
