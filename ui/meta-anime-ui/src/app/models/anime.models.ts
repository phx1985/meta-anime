export enum AnimeSource {
  Unknown = 0,
  MyAnimeList = 1,
  Plex = 2,
}

export interface MalProgressionInfo {
  episodesWatched: number;
  totalEpisodes: number;
}

export interface MalRatingInfo {
  myScore: number;
  malMean: number;
}

export interface MalAlternativeTitles {
  en?: string;
  ja?: string;
  synonyms?: string[];
}

export interface PlexProgressionInfo {
  viewedEpisodes: number;
  totalEpisodes: number;
}

export interface SonarrSeasonInfo {
  seasonNumber: number;
  availableEpisodes: number;
  totalEpisodes: number;
}

export interface PlexAnimeInfo {
  title: string;
  id?: string;
  url?: string;
  progression?: PlexProgressionInfo;
}

export interface MalAnimeInfo {
  title: string;
  id?: string;
  url?: string;
  viewState?: string;
  addedDate?: string;
  progression?: MalProgressionInfo;
  rating?: MalRatingInfo;
  genres?: string[];
  synopsis?: string;
  startDate?: string;
  endDate?: string;
  alternativeTitles?: MalAlternativeTitles;
  coverImageUrl?: string;
  status?: string;
  mediaType?: string;
  trailerUrl?: string;
  popularity?: number;
  rank?: number;
  pictures?: string[];
  ageRating?: string;
}

export interface SonarrAnimeInfo {
  title: string;
  id?: string;
  url?: string;
  exists: boolean;
  addedDate?: string;
  seasonInfo?: SonarrSeasonInfo[];
  codecDistribution?: { [key: string]: number };
  sizeOnDisk?: number;
}

export interface AnimeDetailsResponse {
  aniDbId: string;
  title: string;
  description?: string;
  plexAnimes?: PlexAnimeInfo[];
  malAnimes?: MalAnimeInfo[];
  sonarrAnimes?: SonarrAnimeInfo[];
}

export interface AnimeResponse {
  id: string;
  sourceId: string;
  title: string;
  description?: string;
  animeSource: AnimeSource;
}

export interface ViewingProgressStats {
  malEpisodesWatched: number;
  malTotalEpisodes: number;
  plexEpisodesWatched: number;
  plexTotalEpisodes: number;
}

export interface PlexProgressionInfo {
  viewedEpisodes: number;
  totalEpisodes: number;
}

export interface CoverageGapItem {
  aniDbId: string;
  title: string;
  originalTitle?: string;
  malUrl?: string;
  plexUrl?: string;
  sonarrUrl?: string;
  plexProgress?: PlexProgressionInfo;
  year?: number;
  thumbnailUrl?: string;
}

export interface MalSearchResult {
  id: string;
  title: string;
  thumbnailUrl?: string;
  year?: number;
  mediaType?: string;
  isAlreadyInLibrary?: boolean;
}

/** Target MAL item used by GapConfirmModal for the read-only comparison view. */
export interface ConfirmTarget {
  id: string;
  title: string;
  year?: number;
  thumbnailUrl?: string;
  mediaType?: string;
}

/** User-confirmed AniDbId cross-link stored in PropertyBag. */
export interface CrossLinkEntry {
  sourceAniDbId: string;
  aniDbTitle?: string;
  malId: string;
  malTitle?: string;
}

export interface AnimeStatisticsResponse {
  plexAnime: number;
  myAnimeListAnime: number;
  sonarrAnime: number;
  matchedAnime: number;
  sonarrNotInMal: number;
  plexNotInMal: number;
  genreStats: { [key: string]: number };
  viewingProgress: ViewingProgressStats;
}

export interface ActivityPeriodStats {
  today: number;
  thisWeek: number;
  thisMonth: number;
  thisYear: number;
}

export interface StoragePeriodStats {
  today: number;
  thisWeek: number;
  thisMonth: number;
  thisYear: number;
}

export interface ActivityChartPoint {
  label: string;
  downloads: number;
  storageBytes: number;
}

export interface ActivityChartData {
  week: ActivityChartPoint[];
  month: ActivityChartPoint[];
  year: ActivityChartPoint[];
}

export interface ActivityStatsResponse {
  downloads: ActivityPeriodStats;
  storage: StoragePeriodStats;
  chart: ActivityChartData;
  lastUpdated?: string | null;
}

/** The four selectable activity periods — also the `period` query token of the episodes API. */
export type ActivityPeriod = 'today' | 'thisWeek' | 'thisMonth' | 'thisYear';

/** One imported episode in the activity drill-down list. */
export interface ActivityEpisodeItem {
  seriesTitle: string;
  seasonNumber: number;
  episodeNumber: number;
  sizeBytes: number;
  occurredAt: string;
}

/** Episode list for one activity period (newest first, capped by `limit`). */
export interface ActivityEpisodesResponse {
  period: ActivityPeriod;
  totalCount: number;
  totalBytes: number;
  items: ActivityEpisodeItem[];
}

export interface PagedResponse<T> {
  data: T[];
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface AnimeFilters {
  title?: string;
  source?: string;
  status?: string[];
  genre?: string[];
  genreOperator?: 'or' | 'and';
  theme?: string[];
  themeOperator?: 'or' | 'and';
  demographic?: string[];
  demographicOperator?: 'or' | 'and';
  sortBy?: string;
  sortOrder?: string;
  airingStatus?: string[];
  hasFile?: boolean;
  codec?: string[];
  mediaType?: string[];
  ageRating?: string[];
}

/** Serialisable snapshot of the filter panel state for saved presets. */
export interface SavedFilterState {
  title?: string;
  genre?: string[];
  genreOperator?: 'or' | 'and';
  theme?: string[];
  themeOperator?: 'or' | 'and';
  demographic?: string[];
  demographicOperator?: 'or' | 'and';
  watchState?: string[];
  airingStatus?: string[];
  hasFile?: 'any' | 'yes' | 'no';
  codec?: string[];
  mediaType?: string[];
  ageRating?: string[];
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  /** Name of the active preset when the state was saved; absent when no preset was active. */
  activePresetName?: string;
}

export interface FilterPreset {
  id: string;
  /** i18n key for built-in presets, plain label for user presets */
  labelKey: string;
  isBuiltIn: boolean;
  filters: SavedFilterState;
}

export interface CreateAnimeRequest {
  sourceId: string;
  title: string;
  description?: string;
  animeSource: AnimeSource;
}

export interface UpdateAnimeRequest {
  title: string;
  description?: string;
}

export interface SeasonalAnimeItem {
  malId: string;
  title: string;
  synopsis?: string;
  genres?: string[];
  coverImageUrl?: string;
  malScore: number;
  startDate?: string;
  mediaType?: string;
  status?: string;
  malUrl?: string;
  inMal: boolean;
  inPlex: boolean;
  plexUrl?: string;
  inSonarr: boolean;
  sonarrUrl?: string;
  tvdbId?: string;
  englishTitle?: string;
  malViewState?: string;
  aniDbId?: string;
  ageRating?: string;
  endDate?: string;
  numEpisodes?: number | null;
  airedEpisodesEst?: number | null;
}

export type SeasonName = 'winter' | 'spring' | 'summer' | 'fall';

// ── Franchise Constellation ──────────────────────────────────────────────────

export interface FranchiseRelation {
  malId: string;
  title: string;
  coverImageUrl?: string;
  relationType?: string;
  relationTypeFormatted?: string;
  mediaType?: string;
  airingStatus?: string;
  watchingStatus?: string;
}

export interface FranchiseConstellationData {
  malId: string;
  title: string;
  coverImageUrl?: string;
  synopsis?: string;
  startDate?: string;
  endDate?: string;
  mediaType?: string;
  airingStatus?: string;
  watchingStatus?: string;
  relations: FranchiseRelation[];
}

/** A single node in the full BFS-crawled franchise graph. */
export interface FranchiseGraphNode {
  malId: string;
  title: string;
  coverImageUrl?: string;
  synopsis?: string;
  startDate?: string;
  endDate?: string;
  mediaType?: string;
  airingStatus?: string;
  watchingStatus?: string;
  isRoot: boolean;
  /** True when this node has relations that were pruned (branch depth cap or 40-card limit). */
  isTruncated?: boolean;
}

/** A directed edge in the franchise graph. */
export interface FranchiseGraphEdge {
  fromMalId: string;
  toMalId: string;
  /** Raw MAL relation_type (e.g. 'prequel', 'sequel') from `fromMalId`'s perspective. */
  relationType?: string;
}

/** Full multi-hop franchise graph produced by BFS. */
export interface FranchiseGraph {
  rootMalId: string;
  nodes: FranchiseGraphNode[];
  edges: FranchiseGraphEdge[];
}

/** One "because you liked X" source behind a seasonal suggestion. */
export interface SeasonalSuggestionReasonSource {
  malId: string;
  title: string;
}

/** Explainability payload — `kind` is `taste` when backed by history, `popular` otherwise. */
export interface SeasonalSuggestionReason {
  tags: string[];
  because: SeasonalSuggestionReasonSource[];
  kind: 'taste' | 'popular' | string;
}

/** A "For you" card: the seasonal item plus its match score and reason. */
export interface SeasonalSuggestionItem extends SeasonalAnimeItem {
  /** AniList country of origin is CN/TW. */
  isDonghua?: boolean;
  matchScore: number;
  reasons: SeasonalSuggestionReason[];
  /** Populated for every card (the grid DTO carries them too). */
  endDate?: string;
  numEpisodes?: number | null;
  airedEpisodesEst?: number | null;
}

/** Scope of the suggestion pool. */
export type SeasonalSuggestionScope = 'current' | 'last2' | 'last4' | 'custom';

/** Serialisable snapshot of the seasonal filter panel state for saved presets. */
export interface SeasonalSavedFilterState {
  genre?: string[];
  genreOperator?: 'or' | 'and';
  theme?: string[];
  themeOperator?: 'or' | 'and';
  demographic?: string[];
  demographicOperator?: 'or' | 'and';
  malStatus?: string[];
  mediaType?: string[];
  ageRating?: string[];
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface SeasonalFilterPreset {
  id: string;
  label: string;
  filters: SeasonalSavedFilterState;
}

// ── Seiyuu Nexus ─────────────────────────────────────────────────────────────

export type NexusNodeType = 'anime' | 'character' | 'va';

export interface NexusNode {
  id: string;
  type: NexusNodeType;
  label: string;
  imageUrl?: string;
  /** Only on anime nodes. */
  malId?: string;
  /** Only on VA nodes. */
  personId?: number;
  /** Only on character nodes. */
  characterId?: number;
  /** Only on character nodes: 'Main' | 'Supporting'. */
  role?: string;
  /** True if this is the root/starting anime. */
  isRoot?: boolean;
  /** True if anime node is in the local library. */
  inLibrary?: boolean;
}

export interface NexusEdge {
  fromId: string;
  toId: string;
  /** e.g. 'hasCharacter', 'voices', 'appearsIn' */
  relation: string;
  /** Dub language for 'voices' edges (e.g. 'Japanese', 'English'). Null for other edge types. */
  language?: string;
}

export interface SeiyuuNexusResponse {
  rootMalId: string;
  rootAnimeTitle: string;
  nodes: NexusNode[];
  edges: NexusEdge[];
  /** ISO timestamp of when this cast data was last synced. */
  lastUpdated?: string;
}

export interface VoiceActorProfileResponse {
  personId: number;
  name: string;
  familyName?: string;
  givenName?: string;
  imageUrl?: string;
  age?: number;
  bloodType?: string | null;
  /** AniList-sourced: always null today — UI hides the cell when null. */
  heightCm?: number | null;
  /** AniList-sourced: always null today — UI hides the cell when null. */
  weightKg?: number | null;
  /** Fuzzy/partial ('--05-12', '1985--') or null — UI renders what exists. */
  birthday?: string | null;
}

/** One row of the Activity Hub feed (GET /api/v1/activity/feed). */
/** One resolved deep link into a provider. */
export interface ActivityProviderLink {
  provider: 'mal' | 'sonarr' | 'plex' | string;
  label: string;
  externalUrl: string;
}

export interface ActivityFeedItem {
  id: string;
  type: 'AnimeAdded' | 'AnimeRemoved' | 'AnimeUpdated' | 'EpisodeDownloaded' | 'EpisodeWatched' | 'SeasonCompleted' | 'SyncCompleted';
  title: string;
  subtitle?: string | null;
  severity?: 'info' | 'success' | 'warning' | 'error' | string;
  malId?: number | null;
  tvdbId?: number | null;
  sonarrSeriesId?: number | null;
  /** Internal anime id: lets the detail drawer open even without a MAL id. */
  animeId?: string | null;
  posterUrl?: string | null;
  metadataJson?: string | null;
  isReverted?: boolean;
  providerLinks?: ActivityProviderLink[];
  timestamp: string;
}

/** Activity polling cadence (GET/PUT /api/v1/activity/config). */
export interface ActivityConfigResponse {
  intervalMinutes: number;
  lastRunAt?: string | null;
  /** False when no Plex host/token is stored: "Watched on Plex" cannot move until it is. */
  plexConfigured?: boolean;
}

/** One bucket of the multi-series activity trend (GET /api/v1/activity/trend). */
export interface ActivityTrendPoint {
  label: string;
  ingested: number;
  added: number;
  watched: number;
  syncs: number;
}

export interface ActivityTrendResponse {
  period: string;
  points: ActivityTrendPoint[];
}

/** Net counters for the Activity hub KPI cards (GET /api/v1/activity/summary). */
export interface ActivitySummaryResponse {
  added: number;
  removed: number;
  netAdded: number;
  ingested: number;
  watched: number;
  seasonsCompleted: number;
  syncRuns: number;
  days: number;
}

export interface ActivityFeedResponse {
  items: ActivityFeedItem[];
  total: number;
  page: number;
  pageSize: number;
}

/** One pending Plex → MAL progress update (GET /api/v1/mal/scrobble-preview). */
export interface MalScrobbleCandidate {
  malId: number;
  /** Local anime id — present only when the MAL entry is already in the library. */
  animeId?: string | null;
  title: string;
  coverImageUrl?: string | null;
  /** Episode count currently stored on MyAnimeList. */
  malWatched: number;
  /** Distinct episodes Plex recorded a watch event for. */
  plexWatched: number;
  /** Value a write would send — Plex progress capped at the show's episode total. */
  suggestedEpisodes: number;
  suggestedStatus: 'watching' | 'completed' | string;
}

export interface MalScrobblePreviewResponse {
  items: MalScrobbleCandidate[];
}

export interface MalScrobbleApplyItem {
  malId: number;
  episodesWatched: number;
  status: string;
}

export interface MalScrobbleFailure {
  malId: number;
  error: string;
}

/** Per-id outcome of a scrobble batch (HTTP 200 even on partial failure). */
export interface MalScrobbleApplyResponse {
  succeeded: number[];
  failed: MalScrobbleFailure[];
}
