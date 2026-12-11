// Startup data for the page: graph.json, the song index and the song maps
// (plan §5, §7, §13; R8.3).
//
// graph.json is parsed twice, independently: its `load` plan goes to a fresh
// worker, and `catalogFacts` reads the same parameters for the independent
// validator. A song map that fails its schema is not offered.
import { z } from 'zod';
import { type SongIndex as SongIndexType, SongIndex, type SongMap as SongMapType, SongMap } from '../catalog/schema.ts';
import type { LoadPlan } from '../graph/protocol.ts';
import { type CatalogFacts, catalogFacts } from '../planner/validate.ts';
import type { Style } from '../planner/routine.ts';

/** The one reviewed style (plan §3). It stays in every query. */
export const STYLE: Style = 'moderna';

const COUNT_KEYS = ['nodes', 'relationships', 'states', 'moves', 'starts_in', 'ends_in', 'can_follow'] as const;
export type GraphCounts = Record<(typeof COUNT_KEYS)[number], number>;

const StatementShape = z.strictObject({
  id: z.string().regex(/\S/),
  statement: z.string().regex(/\S/),
  params: z.record(z.string(), z.unknown()).nullable(),
});
const LoadPlanShape = z.strictObject({
  label: z.string(),
  statements: z.array(StatementShape),
  checks: z.array(StatementShape.extend({ expectRows: z.array(z.record(z.string(), z.unknown())) })),
});
const GraphFileShape = z.looseObject({
  catalog_hash: z.string(),
  relate_version: z.string(),
  counts: z.strictObject(Object.fromEntries(COUNT_KEYS.map((k) => [k, z.int().nonnegative()])) as Record<
    (typeof COUNT_KEYS)[number],
    z.ZodInt
  >),
  load: LoadPlanShape,
});

/** A state as the UI names it, from the load parameters. */
export interface StateInfo {
  id: string;
  title: string;
  reviewed: boolean;
}

export interface GraphBundle {
  plan: LoadPlan;
  facts: CatalogFacts;
  catalog_hash: string;
  relate_version: string;
  counts: GraphCounts;
  /** Every state in the catalog, in load order. */
  states: StateInfo[];
}

export class DataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DataError';
  }
}

const firstIssue = (error: z.ZodError) => {
  const issue = error.issues[0]!;
  return `${issue.path.join('.') || '(file)'}: ${issue.message}`;
};

/** Parse graph.json. Throws DataError when it is not a valid bachatlas-graph file. */
export function parseGraphFile(value: unknown): GraphBundle {
  let facts: CatalogFacts;
  try {
    facts = catalogFacts(value);
  } catch (err) {
    throw new DataError(err instanceof Error ? err.message : String(err));
  }
  const file = GraphFileShape.safeParse(value);
  if (!file.success) throw new DataError(`graph.json: ${firstIssue(file.error)}`);
  const stateRows = file.data.load.statements.find((s) => s.id === 'graph-load-states')?.params?.states;
  const rows = z.array(z.looseObject({ id: z.string(), title: z.string(), reviewed: z.boolean().nullable() })).safeParse(stateRows);
  if (!rows.success) throw new DataError(`graph.json: graph-load-states ${firstIssue(rows.error)}`);
  return {
    plan: file.data.load,
    facts,
    catalog_hash: file.data.catalog_hash,
    relate_version: file.data.relate_version,
    counts: file.data.counts,
    states: rows.data.map((s) => ({ id: s.id, title: s.title, reviewed: s.reviewed === true })),
  };
}

/** States a routine may start in: reviewed states, in load order. Feasibility decides which are offered. */
export const candidateStartStates = (bundle: GraphBundle): string[] =>
  bundle.states.filter((s) => s.reviewed).map((s) => s.id);

/**
 * Levels with at least one reviewed move in the style. A higher level adds
 * nothing when no move has it, so it is not offered.
 */
export function candidateLevels(facts: CatalogFacts, style: Style = STYLE): (0 | 1 | 2)[] {
  const ranks = new Set<number>();
  for (const m of facts.moves.values()) if (m.reviewed && m.styles.includes(style)) ranks.add(m.level_rank);
  return ([0, 1, 2] as const).filter((r) => ranks.has(r));
}

/** Reviewed moves in the catalog. The build compiles only approved records, so this equals the move count. */
export const approvedMoveCount = (facts: CatalogFacts) => [...facts.moves.values()].filter((m) => m.reviewed).length;

// ---------------------------------------------------------------------------
// Songs
// ---------------------------------------------------------------------------

export interface SongOption {
  id: string;
  title: string;
  artist: string;
  /** The validated song map, or null when it failed its schema or did not load. */
  song: SongMapType | null;
  /** Why the song is not offered. */
  problem: string | null;
}

export function parseSongIndex(value: unknown): SongIndexType {
  const parsed = SongIndex.safeParse(value);
  if (!parsed.success) throw new DataError(`Song index: ${firstIssue(parsed.error)}`);
  return parsed.data;
}

/** Validate one song map against its index entry. */
export function songOption(entry: SongIndexType['songs'][number], value: unknown): SongOption {
  const base = { id: entry.id, title: entry.title, artist: entry.artist };
  const parsed = SongMap.safeParse(value);
  if (!parsed.success) return { ...base, song: null, problem: `Its song map failed its checks (${firstIssue(parsed.error)}).` };
  const song = parsed.data;
  if (song.id !== entry.id || song.title !== entry.title || song.artist !== entry.artist) {
    return { ...base, song: null, problem: 'Its song map does not match the song index.' };
  }
  return { ...base, song, problem: null };
}

/** The song to select first: the first offered song with documented rights, else the first offered song. */
export function defaultSongId(options: readonly SongOption[]): string | null {
  const offered = options.filter((o) => o.song !== null);
  return (offered.find((o) => o.song!.rights.status === 'documented') ?? offered[0])?.id ?? null;
}

/** Honest status notes for a song (plan §7, §13). */
export function songNotes(song: SongMapType): string[] {
  const notes: string[] = [];
  if (song.labelling.status !== 'approved') notes.push('Beat grid: automated draft, not yet checked by ear');
  if (song.rights.status !== 'documented') notes.push('Rights details pending');
  return notes;
}

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------

export type FetchJson = (url: string) => Promise<unknown>;

/** `fetch` a JSON file, failing on any HTTP error. */
export const fetchJson: FetchJson = async (url) => {
  const response = await fetch(url, { cache: 'no-cache' });
  if (!response.ok) throw new DataError(`Could not fetch ${url} (${response.status} ${response.statusText})`);
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new DataError(`${url} is not valid JSON`);
  }
};

/** Load every song map in the index. A map that fails to load or parse is kept with its problem, not offered. */
export async function loadSongs(fetcher: FetchJson, base: string, index: SongIndexType): Promise<SongOption[]> {
  return Promise.all(
    index.songs.map(async (entry) => {
      try {
        return songOption(entry, await fetcher(`${base}${entry.path}`));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { id: entry.id, title: entry.title, artist: entry.artist, song: null, problem: `Its song map did not load (${message}).` };
      }
    }),
  );
}

// ---------------------------------------------------------------------------
// Reference move clips (imported from bachata_buddy)
// ---------------------------------------------------------------------------

const MoveClipEntryShape = z.looseObject({
  move_id: z.string().regex(/\S/),
  clip_id: z.string().regex(/\S/),
  video_path: z.string().regex(/\S/),
  source_video: z.string().regex(/\S/),
  move_label: z.string().regex(/\S/),
  energy_level: z.string().regex(/\S/),
  estimated_tempo: z.number(),
  difficulty: z.string().regex(/\S/),
  clip_bpm: z.number().positive().optional(),
  clip_start_s: z.number().nonnegative().optional(),
  clip_end_s: z.number().positive().optional(),
  clip_beats: z.number().int().positive().optional(),
  clip_duration_s: z.number().positive().optional(),
});

const MoveClipsManifestShape = z.looseObject({
  format: z.literal('bachatlas-move-clips'),
  clips: z.record(z.string(), MoveClipEntryShape),
});

export interface MoveClipInfo {
  move_id: string;
  clip_id: string;
  video_path: string;
  source_video: string;
  move_label: string;
  energy_level: string;
  estimated_tempo: number;
  difficulty: string;
  clip_bpm?: number;
  clip_start_s?: number;
  clip_end_s?: number;
  clip_beats?: number;
  clip_duration_s?: number;
}

export interface MoveClipPreview {
  clip: MoveClipInfo;
  url: string;
}

export type MoveClipMap = ReadonlyMap<string, MoveClipInfo>;

export function parseMoveClips(value: unknown): MoveClipMap {
  const parsed = MoveClipsManifestShape.safeParse(value);
  if (!parsed.success) return new Map();
  const map = new Map<string, MoveClipInfo>();
  for (const [id, entry] of Object.entries(parsed.data.clips)) {
    map.set(id, entry);
  }
  return map;
}

/** Load optional reference video clips. Missing or malformed clip manifests never block app startup. */
export async function loadMoveClips(fetcher: FetchJson, url: string): Promise<MoveClipMap> {
  try {
    return parseMoveClips(await fetcher(url));
  } catch {
    return new Map();
  }
}

// ---------------------------------------------------------------------------
// Explicitly rejected transitions (exported from vault review records)
// ---------------------------------------------------------------------------

const RejectedTransitionShape = z.looseObject({
  id: z.string().regex(/\S/),
  from: z.string().regex(/\S/),
  to: z.string().regex(/\S/),
  from_title: z.string().regex(/\S/),
  to_title: z.string().regex(/\S/),
  shared_state: z.string().nullable(),
  reviewer: z.string().regex(/\S/),
  reviewed_at: z.string().regex(/\S/),
  reason: z.string().regex(/\S/),
});

const RejectedManifestShape = z.looseObject({
  format: z.literal('bachatlas-rejected-transitions'),
  rejected: z.array(RejectedTransitionShape),
});

export type RejectedTransition = z.infer<typeof RejectedTransitionShape>;

export function parseRejectedTransitions(value: unknown): RejectedTransition[] {
  const parsed = RejectedManifestShape.safeParse(value);
  return parsed.success ? parsed.data.rejected : [];
}

/** Load explicitly rejected vault transitions. Never blocks startup if absent. */
export async function loadRejectedTransitions(fetcher: FetchJson, url: string): Promise<RejectedTransition[]> {
  try {
    return parseRejectedTransitions(await fetcher(url));
  } catch {
    return [];
  }
}
