import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslatePipe } from '@ngx-translate/core';
import { AnimeService } from '../services/anime.service';
import { MalScrobbleCandidate } from '../models/anime.models';

/** Transparent 38×54 placeholder: keeps the row grid aligned when a MAL cover fails to load. */
const MAL_COVER_PLACEHOLDER =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="38" height="54"></svg>');

/** Per-row outcome after an apply: a landed write or the error code the server reported. */
type ApplyOutcome = { ok: true } | { ok: false; error: string };

/**
 * Preview drawer for Plex → MAL progress updates.
 *
 * Nothing is written silently: this lists every anime where Plex has watched episodes the
 * user's MAL list has not recorded yet, lets the user pick the rows, and only then posts them
 * to the paced `scrobble-apply` endpoint. Succeeded rows stay visible with a confirmation chip
 * so the batch reads as a receipt rather than a disappearing list.
 */
@Component({
  selector: 'app-mal-scrobble',
  standalone: true,
  imports: [TranslatePipe],
  templateUrl: './mal-scrobble.component.html',
  styleUrl: './mal-scrobble.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MalScrobbleComponent implements OnInit {
  private readonly animeService = inject(AnimeService);
  private readonly destroyRef = inject(DestroyRef);

  readonly items = signal<MalScrobbleCandidate[]>([]);
  readonly loading = signal(true);
  readonly loadFailed = signal(false);
  readonly applying = signal(false);
  readonly applyFailed = signal(false);

  /** Selected malIds. Persisted as a Set so a reload of the list can prune cleanly. */
  private readonly selectedIds = signal<ReadonlySet<number>>(new Set());
  /** malId → outcome, so a row keeps its receipt after the batch returns. */
  private readonly outcomes = signal<ReadonlyMap<number, ApplyOutcome>>(new Map());

  /** Rows still waiting to be written — the ones selection and the apply button act on. */
  readonly pending = computed(() =>
    this.items().filter((item) => this.outcomes().get(item.malId) === undefined),
  );

  readonly appliedCount = computed(
    () => [...this.outcomes().values()].filter((outcome) => outcome.ok).length,
  );

  readonly selectedCount = computed(() => this.selectedIds().size);

  readonly allSelected = computed(() => {
    const pending = this.pending();
    return pending.length > 0 && pending.every((item) => this.selectedIds().has(item.malId));
  });

  readonly canApply = computed(() => !this.applying() && this.selectedCount() > 0);

  ngOnInit(): void {
    this.load();
  }

  /** Reloads the preview; keeps the outcome map so applied rows stay confirmed across a refresh. */
  load(): void {
    this.loading.set(true);
    this.loadFailed.set(false);

    this.animeService
      .getMalScrobblePreview()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.items.set(response.items ?? []);
          this.pruneSelection();
          this.loading.set(false);
        },
        error: () => {
          this.items.set([]);
          this.loadFailed.set(true);
          this.loading.set(false);
        },
      });
  }

  toggle(malId: number): void {
    if (this.applying()) return;
    const next = new Set(this.selectedIds());
    if (next.has(malId)) next.delete(malId);
    else next.add(malId);
    this.selectedIds.set(next);
  }

  isSelected(malId: number): boolean {
    return this.selectedIds().has(malId);
  }

  outcomeOf(malId: number): ApplyOutcome | undefined {
    return this.outcomes().get(malId);
  }

  toggleAll(): void {
    if (this.applying()) return;
    this.selectedIds.set(
      this.allSelected() ? new Set() : new Set(this.pending().map((item) => item.malId)),
    );
  }

  /** Writes the selection to MAL in one paced batch; the server reports per-id outcomes. */
  applySelected(): void {
    const selected = this.pending().filter((item) => this.selectedIds().has(item.malId));
    if (selected.length === 0 || this.applying()) return;

    this.applying.set(true);
    this.applyFailed.set(false);

    const payload = selected.map((item) => ({
      malId: item.malId,
      episodesWatched: item.suggestedEpisodes,
      status: item.suggestedStatus,
    }));

    this.animeService
      .applyMalScrobbles(payload)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          const next = new Map(this.outcomes());
          const errors = new Map((response.failed ?? []).map((failure) => [failure.malId, failure.error]));

          for (const item of selected) {
            const error = errors.get(item.malId);
            next.set(item.malId, error ? { ok: false, error } : { ok: true });
          }

          this.outcomes.set(next);
          this.pruneSelection();
          this.applying.set(false);
        },
        error: () => {
          this.applyFailed.set(true);
          this.applying.set(false);
        },
      });
  }

  trackById(_index: number, item: MalScrobbleCandidate): number {
    return item.malId;
  }

  /** MAL's CDN can 404 or be unreachable offline — drop the broken image, keep the row aligned. */
  hideCover(event: Event): void {
    const image = event.target as HTMLImageElement | null;
    if (!image) return;
    image.src = MAL_COVER_PLACEHOLDER;
    image.classList.add('scrobble-row__cover--empty');
  }

  /** Drops ids that left the list (e.g. after a refresh) or were already written. */
  private pruneSelection(): void {
    const selectable = new Set(this.pending().map((item) => item.malId));
    this.selectedIds.set(new Set([...this.selectedIds()].filter((id) => selectable.has(id))));
  }
}
