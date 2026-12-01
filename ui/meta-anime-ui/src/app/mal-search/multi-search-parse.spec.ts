import { describe, expect, it } from 'vitest';
import { MIN_QUERY_LENGTH, parseMultiSearchInput } from './multi-search-parse';

describe('parseMultiSearchInput', () => {
  it('splits on newlines and trims each line', () => {
    const { queries } = parseMultiSearchInput('  Cowboy Bebop  \r\n\r\nTrigun\n');
    expect(queries.map((q) => q.query)).toEqual(['Cowboy Bebop', 'Trigun']);
  });

  it('strips list markers so a pasted list works as-is', () => {
    const { queries } = parseMultiSearchInput('1. Berserk\n2) Monster\n- Trigun\n* Akira\n• Paprika');
    expect(queries.map((q) => q.query)).toEqual(['Berserk', 'Monster', 'Trigun', 'Akira', 'Paprika']);
  });

  it('de-duplicates case-insensitively and counts the dropped lines', () => {
    const { queries, duplicates } = parseMultiSearchInput('Cowboy Bebop\nCOWBOY BEBOP\ncowboy bebop\nTrigun');
    expect(queries.map((q) => q.query)).toEqual(['Cowboy Bebop', 'Trigun']);
    expect(duplicates).toBe(2);
  });

  it('flags lines under the MAL minimum without dropping them', () => {
    const { queries, tooShort } = parseMultiSearchInput('86\nK\nAi\nTrigun');
    expect(queries.length).toBe(4);
    expect(tooShort).toBe(3);
    expect(queries.filter((q) => q.tooShort).map((q) => q.query)).toEqual(['86', 'K', 'Ai']);
    expect(queries.find((q) => q.query === 'Trigun')?.tooShort).toBe(false);
  });

  it('has no cap: 200 lines stay 200 queries', () => {
    const raw = Array.from({ length: 200 }, (_, i) => `Anime number ${i}`).join('\n');
    const { queries, duplicates } = parseMultiSearchInput(raw);
    expect(queries.length).toBe(200);
    expect(duplicates).toBe(0);
  });

  it('assigns stable ids independent of position', () => {
    const first = parseMultiSearchInput('Trigun\nBerserk').queries;
    const second = parseMultiSearchInput('Berserk\nTrigun').queries;

    expect(first.map((q) => q.id).sort()).toEqual(second.map((q) => q.id).sort());
    expect(new Set(first.map((q) => q.id)).size).toBe(2);
  });

  it('keeps the MAL minimum in sync with the flag', () => {
    expect(MIN_QUERY_LENGTH).toBe(3);
    expect(parseMultiSearchInput('abc').queries[0].tooShort).toBe(false);
    expect(parseMultiSearchInput('ab').queries[0].tooShort).toBe(true);
  });
});
