import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { MalScrobbleComponent } from './mal-scrobble.component';
import { AnimeService } from '../services/anime.service';
import { MalScrobbleCandidate } from '../models/anime.models';

function candidate(overrides: Partial<MalScrobbleCandidate> = {}): MalScrobbleCandidate {
  return {
    malId: 21,
    animeId: null,
    title: 'Show',
    coverImageUrl: null,
    malWatched: 3,
    plexWatched: 7,
    suggestedEpisodes: 7,
    suggestedStatus: 'watching',
    ...overrides,
  };
}

describe('MalScrobbleComponent', () => {
  const setup = (preview: MalScrobbleCandidate[], applyImpl?: () => unknown) => {
    const apply = vi.fn(applyImpl ?? (() => of({ succeeded: [21], failed: [] })));
    const animeService = {
      getMalScrobblePreview: vi.fn(() => of({ items: preview })),
      applyMalScrobbles: apply,
    };

    TestBed.configureTestingModule({
      imports: [MalScrobbleComponent],
      providers: [
        provideTranslateService({ fallbackLang: 'en' }),
        { provide: AnimeService, useValue: animeService },
      ],
    });

    const fixture = TestBed.createComponent(MalScrobbleComponent);
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, apply };
  };

  it('loads the preview into rows', () => {
    const { component } = setup([candidate(), candidate({ malId: 22, title: 'Other' })]);

    expect(component.loading()).toBe(false);
    expect(component.items()).toHaveLength(2);
    expect(component.pending()).toHaveLength(2);
  });

  it('selects and clears every pending row', () => {
    const { component } = setup([candidate(), candidate({ malId: 22 })]);

    component.toggleAll();
    expect(component.selectedCount()).toBe(2);
    expect(component.allSelected()).toBe(true);
    expect(component.canApply()).toBe(true);

    component.toggleAll();
    expect(component.selectedCount()).toBe(0);
    expect(component.canApply()).toBe(false);
  });

  it('applies only the selected rows with their suggested progress', () => {
    const { component, apply } = setup([candidate(), candidate({ malId: 22, suggestedStatus: 'completed' })]);

    component.toggle(22);
    component.applySelected();

    expect(apply).toHaveBeenCalledWith([
      { malId: 22, episodesWatched: 7, status: 'completed' },
    ]);
    // Landed rows leave the pending set and keep a success receipt.
    expect(component.pending().map((i) => i.malId)).toEqual([21]);
    expect(component.outcomeOf(22)).toEqual({ ok: true });
    expect(component.appliedCount()).toBe(1);
  });

  it('keeps the row pending with the server error when the write fails', () => {
    const { component } = setup([candidate()], () =>
      of({ succeeded: [], failed: [{ malId: 21, error: 'Error.ApplyMalScrobbles' }] }),
    );

    component.toggle(21);
    component.applySelected();

    expect(component.outcomeOf(21)).toEqual({ ok: false, error: 'Error.ApplyMalScrobbles' });
    expect(component.pending()).toHaveLength(0);
    expect(component.appliedCount()).toBe(0);
  });

  it('flags a request-level failure without inventing per-row outcomes', () => {
    const { component } = setup([candidate()], () => throwError(() => new Error('offline')));

    component.toggle(21);
    component.applySelected();

    expect(component.applyFailed()).toBe(true);
    expect(component.applying()).toBe(false);
    expect(component.outcomeOf(21)).toBeUndefined();
  });

  it('surfaces a preview load failure and recovers on retry', () => {
    const animeService = {
      getMalScrobblePreview: vi
        .fn()
        .mockReturnValueOnce(throwError(() => new Error('offline')))
        .mockReturnValueOnce(of({ items: [candidate()] })),
      applyMalScrobbles: vi.fn(),
    };

    TestBed.configureTestingModule({
      imports: [MalScrobbleComponent],
      providers: [
        provideTranslateService({ fallbackLang: 'en' }),
        { provide: AnimeService, useValue: animeService },
      ],
    });

    const fixture = TestBed.createComponent(MalScrobbleComponent);
    fixture.detectChanges();

    expect(fixture.componentInstance.loadFailed()).toBe(true);
    expect(fixture.componentInstance.items()).toHaveLength(0);

    fixture.componentInstance.load();
    expect(fixture.componentInstance.loadFailed()).toBe(false);
    expect(fixture.componentInstance.items()).toHaveLength(1);
  });

  it('ignores toggles while a batch is in flight', () => {
    const inFlight = new Subject<unknown>();
    const { component } = setup([candidate()], () => inFlight);

    component.toggle(21);
    component.applySelected();
    expect(component.applying()).toBe(true);

    component.toggle(21);
    expect(component.selectedCount()).toBe(1);

    inFlight.next({ succeeded: [21], failed: [] });
    expect(component.applying()).toBe(false);
  });
});
