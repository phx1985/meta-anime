import { SeasonalAnimeItem } from '../models/anime.models';

/**
 * Lifecycle of one parsed query line.
 *
 * - `too_short` never reaches the API: MAL rejects queries under 3 chars after trimming, so the
 *   line is flagged during parsing and surfaced in the issues bar instead of burning a request.
 * - `paused` is set by the queue on the lines that were not started when Pause was pressed.
 */
export type LineStatus =
  | 'pending'
  | 'loading'
  | 'success'
  | 'empty'
  | 'error'
  | 'paused'
  | 'too_short'
  | 'cancelled';

/** One normalized query line. `id` is stable across re-parses of the same text. */
export interface ParsedQuery {
  id: string;
  query: string;
  tooShort: boolean;
}

export interface ParseResult {
  queries: ParsedQuery[];
  /** Lines dropped because an identical line (case-insensitive) already existed. */
  duplicates: number;
  /** Lines kept but flagged too short to be searched. */
  tooShort: number;
}

/** MAL search rejects anything shorter than this once trimmed. */
export const MIN_QUERY_LENGTH = 3;

/** Results requested from the API per query; also the number a cluster renders. */
export const RESULTS_PER_QUERY = 6;

/** FNV-1a, base36 — stable short id for a normalized query string. */
function hashQuery(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Splits a pasted/typed block into query lines. There is **no cap**: a 200-line paste is a
 * 200-query batch, throttled by the queue rather than truncated at the input.
 *
 * - newline separated (`\n` or `\r\n`), trimmed, blank lines dropped
 * - leading list markers (`1.`, `2)`, `-`, `*`, `•`) stripped so a pasted list works as-is
 * - case-insensitive de-duplication, original order preserved
 * - lines shorter than {@link MIN_QUERY_LENGTH} kept but flagged `tooShort`
 */
export function parseMultiSearchInput(raw: string): ParseResult {
  const seen = new Set<string>();
  const queries: ParsedQuery[] = [];
  let duplicates = 0;
  let tooShort = 0;

  for (const rawLine of (raw ?? '').split(/\r?\n/)) {
    const cleaned = rawLine.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim();
    if (!cleaned) continue;

    const key = cleaned.toLowerCase();
    if (seen.has(key)) {
      duplicates++;
      continue;
    }
    seen.add(key);

    const short = cleaned.length < MIN_QUERY_LENGTH;
    if (short) tooShort++;

    queries.push({ id: hashQuery(key), query: cleaned, tooShort: short });
  }

  return { queries, duplicates, tooShort };
}

/** Per-line state kept by the component and the queue. */
export interface LineState {
  status: LineStatus;
  results: SeasonalAnimeItem[];
}

export const EMPTY_LINE: LineState = { status: 'pending', results: [] };
