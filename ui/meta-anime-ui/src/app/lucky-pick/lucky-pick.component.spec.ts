import { Signal, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LuckyPickComponent } from './lucky-pick.component';
import { LuckyPickService, LuckyPickState } from '../services/lucky-pick.service';
import { AnimeDetailsResponse } from '../models/anime.models';

/**
 * The roll engine lives in LuckyPickService; the component owns presentation, the
 * Escape/R keyboard contract and the outputs the launcher listens to. The spec pins
 * exactly that split, so it must not reintroduce the removed `spin()` or reach into
 * the now-`protected close()`.
 */
interface LuckyPickStub {
  state: Signal<LuckyPickState>;
  result: Signal<AnimeDetailsResponse | null>;
  history: Signal<AnimeDetailsResponse[]>;
  pending: Signal<AnimeDetailsResponse | null>;
  spinMs: Signal<number>;
  planToWatch: Signal<boolean>;
  onlyFinished: Signal<boolean>;
  onlyWithFiles: Signal<boolean>;
  prefersReducedMotion: boolean;
  roll: ReturnType<typeof vi.fn>;
  dismiss: ReturnType<typeof vi.fn>;
  toggleFilter: ReturnType<typeof vi.fn>;
  showHistorical: ReturnType<typeof vi.fn>;
  /* Test handles on the private signals. */
  _state: ReturnType<typeof signal<LuckyPickState>>;
  _result: ReturnType<typeof signal<AnimeDetailsResponse | null>>;
  _history: ReturnType<typeof signal<AnimeDetailsResponse[]>>;
  _pending: ReturnType<typeof signal<AnimeDetailsResponse | null>>;
}

/** Members the template/launcher never see but the behaviour tests must drive. */
interface LuckyPickProtected {
  isSpinning(): boolean;
  isResult(): boolean;
  isNoMatch(): boolean;
  isError(): boolean;
  quip(): string;
  searchingPhrase(): string;
  title: string;
  synopsis: string;
  isSynopsisTruncated: boolean;
  tagChips: { label: string; kind: string }[];
  hiddenTagCount: number;
  openDetail(): void;
  toggleFilter(key: 'planToWatch' | 'finished' | 'hasFiles'): void;
  tryAgain(): void;
  mediaTypeLabel(type: string): string;
}

function createStub(): LuckyPickStub {
  const _state = signal<LuckyPickState>('idle');
  const _result = signal<AnimeDetailsResponse | null>(null);
  const _history = signal<AnimeDetailsResponse[]>([]);
  const _pending = signal<AnimeDetailsResponse | null>(null);

  return {
    state: _state.asReadonly(),
    result: _result.asReadonly(),
    history: _history.asReadonly(),
    pending: _pending.asReadonly(),
    spinMs: signal(0).asReadonly(),
    planToWatch: signal(true).asReadonly(),
    onlyFinished: signal(false).asReadonly(),
    onlyWithFiles: signal(true).asReadonly(),
    prefersReducedMotion: true,
    roll: vi.fn(),
    dismiss: vi.fn(),
    toggleFilter: vi.fn(),
    showHistorical: vi.fn(),
    _state,
    _result,
    _history,
    _pending,
  };
}

function anime(overrides: Record<string, unknown> = {}): AnimeDetailsResponse {
  return {
    aniDbId: '1234',
    title: 'Fallback Title',
    malAnimes: [
      {
        alternativeTitles: { en: 'Preferred Title' },
        synopsis: 'A short synopsis.',
        url: 'https://myanimelist.net/anime/1',
        mediaType: 'tv',
        genres: ['Action', 'Adventure', 'Comedy', 'Drama', 'Fantasy', 'Horror', 'Mystery'],
      },
    ],
    ...overrides,
  } as unknown as AnimeDetailsResponse;
}

describe('LuckyPickComponent', () => {
  let lucky: LuckyPickStub;

  const create = () => {
    const fixture = TestBed.createComponent(LuckyPickComponent);
    fixture.detectChanges();
    return fixture;
  };

  const view = (fixture: ReturnType<typeof create>) =>
    fixture.componentInstance as unknown as LuckyPickProtected;

  beforeEach(() => {
    lucky = createStub();
    TestBed.configureTestingModule({
      imports: [LuckyPickComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService({ fallbackLang: 'en' }),
        { provide: LuckyPickService, useValue: lucky },
      ],
    });
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.clearAllMocks();
  });

  it('creates the component and kicks off an opening roll', () => {
    const fixture = create();
    expect(fixture.componentInstance).toBeTruthy();
    expect(lucky.roll).toHaveBeenCalledWith('open');
  });

  // ── Escape / keyboard contract ─────────────────────────────────────────────

  it('emits closed when Escape is pressed', () => {
    const fixture = create();
    let closed = 0;
    fixture.componentInstance.closed.subscribe(() => closed++);

    fixture.componentInstance.onKeydown(new KeyboardEvent('keydown', { key: 'Escape' }));

    expect(closed).toBe(1);
    expect(lucky.dismiss).toHaveBeenCalled();
  });

  it('ignores Escape while the detail panel is open', () => {
    const fixture = create();
    let closed = 0;
    fixture.componentInstance.closed.subscribe(() => closed++);
    fixture.componentRef.setInput('detailPanelOpen', true);

    fixture.componentInstance.onKeydown(new KeyboardEvent('keydown', { key: 'Escape' }));

    expect(closed).toBe(0);
  });

  it('rerolls on R and ignores R while typing in a field', () => {
    const fixture = create();
    const component = fixture.componentInstance;

    component.onKeydown(new KeyboardEvent('keydown', { key: 'r' }));
    expect(lucky.roll).toHaveBeenLastCalledWith('reroll');

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    lucky.roll.mockClear();

    component.onKeydown(new KeyboardEvent('keydown', { key: 'r' }));
    expect(lucky.roll).not.toHaveBeenCalled();
  });

  // ── Outputs / actions ──────────────────────────────────────────────────────

  it('emits animeSelected with the internal id when a result is open', () => {
    const fixture = create();
    let selected: string | null = null;
    fixture.componentInstance.animeSelected.subscribe((id) => (selected = id));

    view(fixture).openDetail();
    expect(selected).toBeNull(); // nothing loaded yet

    lucky._result.set(anime());
    view(fixture).openDetail();
    expect(selected).toBe('1234');
  });

  it('delegates filter toggles to the shared roll engine', () => {
    const fixture = create();
    view(fixture).toggleFilter('hasFiles');
    expect(lucky.toggleFilter).toHaveBeenCalledWith('hasFiles');
  });

  // ── State projection ───────────────────────────────────────────────────────

  it('projects the shared state onto the spin/result flags', () => {
    const fixture = create();
    const component = view(fixture);

    lucky._state.set('spinning');
    expect(component.isSpinning()).toBe(true);
    expect(component.isResult()).toBe(false);

    lucky._state.set('result');
    expect(component.isSpinning()).toBe(false);
    expect(component.isResult()).toBe(true);

    lucky._state.set('no-match');
    expect(component.isNoMatch()).toBe(true);

    lucky._state.set('error');
    expect(component.isError()).toBe(true);
  });

  // ── Display getters ────────────────────────────────────────────────────────

  it('prefers the english alternative title and falls back to the main title', () => {
    const fixture = create();
    expect(view(fixture).title).toBe('');

    lucky._result.set(anime());
    expect(view(fixture).title).toBe('Preferred Title');

    lucky._result.set(anime({ malAnimes: [{ alternativeTitles: { en: '   ' } }] }));
    expect(view(fixture).title).toBe('Fallback Title');
  });

  it('falls back to the description when the MAL synopsis is missing', () => {
    const fixture = create();
    lucky._result.set(anime({ malAnimes: [{ title: 'x' }], description: 'Series description' } as never));
    expect(view(fixture).synopsis).toBe('Series description');
  });

  it('caps tag chips at five and reports the overflow count', () => {
    const fixture = create();
    lucky._result.set(anime());
    const component = view(fixture);

    expect(component.tagChips).toHaveLength(5);
    expect(component.tagChips.every((chip) => chip.kind === 'genre')).toBe(true);
    expect(component.hiddenTagCount).toBe(2);
  });

  it('formats media types from i18n with an uppercase fallback', () => {
    const fixture = create();
    expect(view(fixture).mediaTypeLabel('tv')).toBe('TV');
    expect(view(fixture).mediaTypeLabel('movie')).toBe('MOVIE');
  });

  // ── Synopsis truncation ────────────────────────────────────────────────────

  it('reports isSynopsisTruncated=false when the synopsis is short', () => {
    const fixture = create();
    lucky._result.set(anime({ malAnimes: [{ synopsis: 'Short text.' }] } as never));
    expect(view(fixture).isSynopsisTruncated).toBe(false);
  });

  it('keeps the 300-character boundary untruncated', () => {
    const fixture = create();
    lucky._result.set(anime({ malAnimes: [{ synopsis: 'A'.repeat(300) }] } as never));
    expect(view(fixture).isSynopsisTruncated).toBe(false);
  });

  it('reports isSynopsisTruncated=true past the threshold', () => {
    const fixture = create();
    lucky._result.set(anime({ malAnimes: [{ synopsis: 'A'.repeat(301) }] } as never));
    expect(view(fixture).isSynopsisTruncated).toBe(true);
  });
});
