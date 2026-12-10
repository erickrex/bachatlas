// Pure labelling model for tools/label.html: turns taps into a song map that
// SongMap accepts (plan §7). No DOM here, so tests can exercise it directly.
import { BEATS_PER_BLOCK, SECTION_KINDS, SongMap } from '../src/catalog/schema.ts';

export type SectionKind = (typeof SECTION_KINDS)[number];

export interface LabelState {
  /** The loaded song map; its metadata, audio, excerpt and rights are kept as they are. */
  base: SongMap;
  /** Beat times in excerpt seconds, ascending. */
  beats: number[];
  /** Time of the beat that is count 1 of block 0, or null before it is tapped. */
  count1: number | null;
  /** Section starts by block index; block 0 always starts a section. */
  sectionStarts: Map<number, SectionKind>;
  phraseEnds: Set<number>;
  /** True once every beat was cleared and tapped again by the labeller. */
  freshTaps: boolean;
}

export interface Labelling {
  approved: boolean;
  labeller: string;
  date: string;
  notes: string;
}

const ms = (t: number) => Math.round(t * 1000) / 1000;

export function stateFromSong(song: SongMap): LabelState {
  return {
    base: song,
    beats: [...song.beats_s],
    count1: song.blocks[0]?.start_s ?? null,
    sectionStarts: new Map(song.sections.map((s) => [s.start_block, s.kind])),
    phraseEnds: new Set(song.phrase_end_blocks),
    freshTaps: song.labelling.method === 'by_ear',
  };
}

/** Drop every beat so the labeller can tap the whole excerpt afresh. */
export function clearBeats(state: LabelState): void {
  state.beats = [];
  state.count1 = null;
  state.freshTaps = true;
}

/** Insert a beat, keeping the list sorted; a tap within 60 ms of a beat replaces it. */
export function addBeat(state: LabelState, time: number, isCount1 = false): number {
  const t = ms(Math.max(0, time));
  const near = state.beats.findIndex((b) => Math.abs(b - t) < 0.06);
  if (near >= 0) {
    if (state.count1 === state.beats[near]) state.count1 = t;
    state.beats.splice(near, 1);
  }
  const at = state.beats.findIndex((b) => b > t);
  state.beats.splice(at < 0 ? state.beats.length : at, 0, t);
  if (isCount1) state.count1 = t;
  return t;
}

/** Remove the beat nearest `time`. Returns the removed time, or null. */
export function deleteNearestBeat(state: LabelState, time: number): number | null {
  if (state.beats.length === 0) return null;
  let best = 0;
  state.beats.forEach((b, i) => {
    if (Math.abs(b - time) < Math.abs(state.beats[best]! - time)) best = i;
  });
  const [removed] = state.beats.splice(best, 1);
  if (removed === state.count1) state.count1 = null;
  return removed ?? null;
}

/** Complete eight-beat blocks from count 1; incomplete blocks at the end are dropped. */
export function blocksOf(state: LabelState): SongMap['blocks'] {
  if (state.count1 === null) return [];
  const first = state.beats.indexOf(state.count1);
  if (first < 0) return [];
  const blocks: SongMap['blocks'] = [];
  for (let k = 0; first + BEATS_PER_BLOCK * (k + 1) < state.beats.length; k++) {
    blocks.push({
      index: k,
      start_s: state.beats[first + BEATS_PER_BLOCK * k]!,
      end_s: state.beats[first + BEATS_PER_BLOCK * (k + 1)]!,
    });
  }
  return blocks;
}

/** Sections that cover every block once: each runs to the next start. */
export function sectionsOf(state: LabelState, blockCount: number): SongMap['sections'] {
  if (blockCount === 0) return [];
  const starts = [...state.sectionStarts.entries()]
    .filter(([block]) => block > 0 && block < blockCount)
    .sort(([a], [b]) => a - b);
  const firstKind = state.sectionStarts.get(0) ?? 'derecho';
  const all: [number, SectionKind][] = [[0, firstKind], ...starts];
  return all.map(([start, kind], i) => ({
    id: `sec-${i + 1}`,
    kind,
    start_block: start,
    end_block: all[i + 1]?.[0] ?? blockCount,
  }));
}

/** Index of the block containing `time`, or null outside every block. */
export function blockAt(blocks: SongMap['blocks'], time: number): number | null {
  const block = blocks.find((b) => time >= b.start_s && time < b.end_s);
  return block ? block.index : null;
}

/** Build the song map to download. Validate it with SongMap before saving. */
export function buildSongMap(state: LabelState, labelling: Labelling): unknown {
  const blocks = blocksOf(state);
  const { base } = state;
  const notes = labelling.notes.trim() === '' ? null : labelling.notes.trim();
  return {
    id: base.id,
    title: base.title,
    artist: base.artist,
    licence: base.licence,
    source_url: base.source_url,
    audio: base.audio,
    excerpt: base.excerpt,
    rights: base.rights,
    // The credit line belongs to the recording, not to the labels: keep it.
    ...(base.attribution === undefined ? {} : { attribution: base.attribution }),
    labelling: labelling.approved
      ? { status: 'approved', method: 'by_ear', labeller: labelling.labeller.trim() || null, labelled_at: labelling.date || null, notes }
      : {
          // Work in progress keeps the loaded method (and notes) unless every
          // beat was tapped afresh: kept draft beats are still automated.
          status: 'pending',
          method: state.freshTaps ? 'by_ear' : base.labelling.method,
          labeller: labelling.labeller.trim() || null,
          labelled_at: labelling.date || null,
          notes: notes ?? base.labelling.notes,
        },
    beats_s: state.beats.map(ms),
    blocks,
    sections: sectionsOf(state, blocks.length),
    phrase_end_blocks: [...state.phraseEnds].filter((b) => b < blocks.length).sort((a, b) => a - b),
  };
}

/** Validate a built song map; returns readable issues, empty when valid. */
export function validate(song: unknown): string[] {
  const result = SongMap.safeParse(song);
  if (result.success) return [];
  return result.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
}
