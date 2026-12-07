import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { TranslateService, provideTranslateService } from '@ngx-translate/core';
import { App } from './app';
import { SyncSignalRService } from './services/sync-signalr.service';
import { signal } from '@angular/core';
import { of } from 'rxjs';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService({ fallbackLang: 'en' }),
        {
          provide: SyncSignalRService,
          useValue: {
            connect: () => {},
            syncDone$: of(false),
            syncError$: of(false),
            // The navbar renders an activity badge from this signal.
            isActivitySyncRunning: signal(false),
          },
        },
      ],
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should render the navbar brand', async () => {
    // No HTTP loader in the test: seed the one key the brand renders, otherwise the
    // pipe falls back to echoing the raw key.
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('en', { app: { title: 'Meta Anime' } });
    translate.use('en');

    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.navbar-brand')?.textContent).toContain('Meta Anime');
  });
});
