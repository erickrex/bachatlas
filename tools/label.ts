// DOM wiring for tools/label.html, a dev-only page (plan §7, task 9). The
// labeller plays an excerpt, taps beats and count 1, marks sections and phrase
// ends, and downloads a song map that SongMap accepts. Nothing is uploaded.
import { SECTION_KINDS, SongIndex, SongMap } from '../src/catalog/schema.ts';
import {
  addBeat,
  blockAt,
  blocksOf,
  buildSongMap,
  clearBeats,
  deleteNearestBeat,
  type LabelState,
  sectionsOf,
  stateFromSong,
  validate,
} from './label_model.ts';

const base = import.meta.env.BASE_URL;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const audio = $<HTMLAudioElement>('audio');
const songSelect = $<HTMLSelectElement>('song');
const status = $<HTMLParagraphElement>('status');
const issues = $<HTMLUListElement>('issues');
const dateInput = $<HTMLInputElement>('date');
dateInput.value = new Date().toISOString().slice(0, 10);

let state: LabelState | null = null;

const announce = (message: string) => {
  status.textContent = message;
};
const fmt = (t: number) => t.toFixed(3);
const latency = () => (Number($<HTMLInputElement>('latency').value) || 0) / 1000;

async function loadIndex(): Promise<void> {
  const response = await fetch(`${base}data/songs/index.json`);
  const index = SongIndex.parse(await response.json());
  songSelect.replaceChildren(
    ...index.songs.map((song) => new Option(`${song.title} (${song.artist})`, `${base}${song.path}`)),
  );
  await loadSong(songSelect.value);
}

async function loadSong(url: string): Promise<void> {
  const response = await fetch(url);
  useSong(SongMap.parse(await response.json()));
}

function useSong(song: SongMap): void {
  state = stateFromSong(song);
  audio.src = `${base}${song.audio.path}`;
  $('song-info').textContent =
    `${song.title} by ${song.artist}. Labelling: ${song.labelling.status} (${song.labelling.method}). ` +
    `Rights: ${song.rights.status}, see ${song.rights.record}.`;
  $<HTMLTextAreaElement>('notes').value =
    song.labelling.status === 'approved' || song.labelling.method === 'by_ear' ? (song.labelling.notes ?? '') : '';
  if (song.labelling.labeller) $<HTMLInputElement>('labeller').value = song.labelling.labeller;
  if (song.labelling.labelled_at) dateInput.value = song.labelling.labelled_at;
  $<HTMLInputElement>('verified').checked = song.labelling.status === 'approved';
  render();
  announce(`Loaded ${song.title}`);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function render(): void {
  if (!state) return;
  const s = state;
  const blocks = blocksOf(s);
  const sections = sectionsOf(s, blocks.length);
  $('nbeats').textContent = String(s.beats.length);

  $('sections').replaceChildren(
    ...sections.map((section) => {
      const row = document.createElement('tr');
      const kind = document.createElement('select');
      kind.setAttribute('aria-label', `Kind of ${section.id}`);
      for (const k of SECTION_KINDS) kind.add(new Option(k, k, false, k === section.kind));
      kind.addEventListener('change', () => {
        s.sectionStarts.set(section.start_block, kind.value as (typeof SECTION_KINDS)[number]);
        render();
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Merge into previous';
      remove.disabled = section.start_block === 0;
      remove.addEventListener('click', () => {
        s.sectionStarts.delete(section.start_block);
        render();
        announce(`Removed the section start at block ${section.start_block}`);
      });
      row.append(cell(section.id), cell(`${section.start_block} to ${section.end_block - 1}`), wrap(kind), wrap(remove));
      return row;
    }),
  );

  $('blocks').replaceChildren(
    ...blocks.map((block) => {
      const row = document.createElement('tr');
      row.dataset.block = String(block.index);
      const section = sections.find((x) => block.index >= x.start_block && block.index < x.end_block);
      const phrase = document.createElement('input');
      phrase.type = 'checkbox';
      phrase.checked = s.phraseEnds.has(block.index);
      phrase.setAttribute('aria-label', `Block ${block.index} ends a phrase`);
      phrase.addEventListener('change', () => {
        if (phrase.checked) s.phraseEnds.add(block.index);
        else s.phraseEnds.delete(block.index);
      });
      const seek = document.createElement('button');
      seek.type = 'button';
      seek.textContent = 'Play from here';
      seek.setAttribute('aria-label', `Play from block ${block.index}`);
      seek.addEventListener('click', () => {
        audio.currentTime = Math.max(0, block.start_s - 0.5);
        void audio.play();
      });
      row.append(cell(String(block.index)), cell(fmt(block.start_s)), cell(fmt(block.end_s)), cell(section?.kind ?? ''), wrap(phrase), wrap(seek));
      return row;
    }),
  );
  tick();
}

const cell = (text: string) => {
  const td = document.createElement('td');
  td.textContent = text;
  return td;
};
const wrap = (child: HTMLElement) => {
  const td = document.createElement('td');
  td.append(child);
  return td;
};

/** Live readout and the optional click on labelled beats. */
let lastTime = 0;
let clickContext: AudioContext | null = null;
function tick(): void {
  if (!state) return;
  const t = audio.currentTime;
  const blocks = blocksOf(state);
  const current = blockAt(blocks, t);
  $('t').textContent = fmt(t);
  $('blk').textContent = current === null ? '–' : String(current);
  const sections = sectionsOf(state, blocks.length);
  $('secnow').textContent =
    current === null ? '–' : (sections.find((x) => current >= x.start_block && current < x.end_block)?.kind ?? '–');
  const countEl = $('count');
  const first = state.count1 === null ? -1 : state.beats.indexOf(state.count1);
  let beatIndex = -1;
  while (beatIndex + 1 < state.beats.length && state.beats[beatIndex + 1]! <= t) beatIndex++;
  if (current !== null && first >= 0 && beatIndex >= first) {
    const count = ((beatIndex - first) % 8) + 1;
    countEl.textContent = String(count);
    countEl.classList.toggle('one', count === 1);
  } else {
    countEl.textContent = '–';
    countEl.classList.remove('one');
  }
  for (const row of document.querySelectorAll<HTMLTableRowElement>('#blocks tr')) {
    row.classList.toggle('current', row.dataset.block === String(current));
  }
  if ($<HTMLInputElement>('click').checked && !audio.paused && t > lastTime && t - lastTime < 0.25) {
    for (let i = 0; i < state.beats.length; i++) {
      const b = state.beats[i]!;
      if (b > lastTime && b <= t) click(first >= 0 && i >= first && (i - first) % 8 === 0);
    }
  }
  lastTime = t;
}

function click(accent: boolean): void {
  clickContext ??= new AudioContext();
  if (clickContext.state === 'suspended') void clickContext.resume();
  const osc = clickContext.createOscillator();
  const gain = clickContext.createGain();
  osc.frequency.value = accent ? 1760 : 880;
  gain.gain.setValueAtTime(0.3, clickContext.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, clickContext.currentTime + 0.05);
  osc.connect(gain).connect(clickContext.destination);
  osc.start();
  osc.stop(clickContext.currentTime + 0.06);
}

let frameId: number | null = null;
const loop = () => {
  tick();
  frameId = audio.paused ? null : requestAnimationFrame(loop);
};
const startLoop = () => {
  if (frameId === null) frameId = requestAnimationFrame(loop);
};
const stopLoop = () => {
  if (frameId !== null) {
    cancelAnimationFrame(frameId);
    frameId = null;
  }
  tick();
};
audio.addEventListener('play', startLoop);
audio.addEventListener('pause', stopLoop);
audio.addEventListener('ended', stopLoop);
audio.addEventListener('seeked', tick);
audio.addEventListener('timeupdate', tick);
audio.addEventListener('loadedmetadata', tick);

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

const actions: Record<string, () => void> = {
  play: () => void (audio.paused ? audio.play() : audio.pause()),
  back: () => (audio.currentTime = Math.max(0, audio.currentTime - 2)),
  fwd: () => (audio.currentTime = Math.min(audio.duration || Infinity, audio.currentTime + 2)),
  tap: () => {
    if (!state) return;
    const t = addBeat(state, audio.currentTime - latency());
    render();
    announce(`Beat at ${fmt(t)} s`);
  },
  tap1: () => {
    if (!state) return;
    const t = addBeat(state, audio.currentTime - latency(), true);
    render();
    announce(`Count 1 at ${fmt(t)} s`);
  },
  del: () => {
    if (!state) return;
    const removed = deleteNearestBeat(state, audio.currentTime);
    render();
    announce(removed === null ? 'No beat to delete' : `Deleted the beat at ${fmt(removed)} s`);
  },
  sec: () => {
    if (!state) return;
    const block = blockAt(blocksOf(state), audio.currentTime);
    if (block === null) return announce('The playhead is outside every block');
    if (!state.sectionStarts.has(block)) state.sectionStarts.set(block, 'derecho');
    render();
    announce(`Section starts at block ${block}; choose its kind in the sections table`);
  },
  phrase: () => {
    if (!state) return;
    const block = blockAt(blocksOf(state), audio.currentTime);
    if (block === null) return announce('The playhead is outside every block');
    if (state.phraseEnds.has(block)) state.phraseEnds.delete(block);
    else state.phraseEnds.add(block);
    render();
    announce(`Block ${block} ${state.phraseEnds.has(block) ? 'ends' : 'no longer ends'} a phrase`);
  },
  clear: () => {
    if (!state || !confirm('Clear every beat and tap the excerpt again?')) return;
    clearBeats(state);
    render();
    announce('Cleared all beats');
  },
  download,
};
for (const [id, action] of Object.entries(actions)) $(id).addEventListener('click', action);

const keys: Record<string, string> = { k: 'play', j: 'back', l: 'fwd', b: 'tap', n: 'tap1', x: 'del', s: 'sec', e: 'phrase' };
document.addEventListener('keydown', (event) => {
  const target = event.target as HTMLElement;
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (target.closest('input[type="text"], input[type="number"], input[type="date"], textarea, select')) return;
  const key = event.key.toLowerCase();
  if (key in keys) {
    event.preventDefault();
    actions[keys[key]!]!();
  } else if (key === 'c') {
    const box = $<HTMLInputElement>('click');
    box.checked = !box.checked;
    announce(`Click ${box.checked ? 'on' : 'off'}`);
  } else if (key === '[' || key === ']') {
    const rate = $<HTMLSelectElement>('rate');
    rate.selectedIndex = Math.max(0, Math.min(rate.options.length - 1, rate.selectedIndex + (key === ']' ? 1 : -1)));
    rate.dispatchEvent(new Event('change'));
    announce(`Speed ${rate.value}×`);
  }
});

$<HTMLSelectElement>('rate').addEventListener('change', (event) => {
  audio.playbackRate = Number((event.target as HTMLSelectElement).value);
});
songSelect.addEventListener('change', () => void loadSong(songSelect.value));
$<HTMLInputElement>('file').addEventListener('change', async (event) => {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  let raw: unknown;
  try {
    raw = JSON.parse(await file.text());
  } catch (error) {
    showIssues([`Could not read ${file.name} as JSON: ${(error as Error).message}`]);
    return;
  }
  const parsed = SongMap.safeParse(raw);
  if (!parsed.success) return showIssues(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  useSong(parsed.data);
});

function showIssues(list: string[]): void {
  issues.replaceChildren(
    ...list.map((text) => {
      const li = document.createElement('li');
      li.textContent = text;
      return li;
    }),
  );
}

function download(): void {
  if (!state) return;
  const song = buildSongMap(state, {
    approved: $<HTMLInputElement>('verified').checked,
    labeller: $<HTMLInputElement>('labeller').value,
    date: dateInput.value,
    notes: $<HTMLTextAreaElement>('notes').value,
  });
  const problems = validate(song);
  if (problems.length > 0) {
    showIssues(problems);
    announce(`Not saved: ${problems.length} problem(s), listed below the download button`);
    return;
  }
  const li = document.createElement('li');
  li.className = 'ok';
  li.textContent = `Saved ${state.base.id}.json. Replace public/data/songs/${state.base.id}.json with it and run npm run check:media.`;
  issues.replaceChildren(li);
  const blob = new Blob([`${JSON.stringify(song, null, 2)}\n`], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${state.base.id}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  announce('Song map downloaded');
}

void loadIndex().catch((error: unknown) => {
  showIssues([`Could not load the song index: ${(error as Error).message}`]);
});
