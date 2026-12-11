// The BachAtlas page (plan §1, §11): song choice, setup bar, timeline and
// detail area.
//
// Startup (R8.3): fetch graph.json and the song index, load the graph into a
// fresh worker, and show the app only after every load statement and check
// succeeded. A failed load, a missed deadline or a later worker failure
// discards the worker (GraphClient does) and offers Retry.
//
// Routines (R1, plan §9): the setup bar offers only combinations that
// `supportedChoices` proved feasible for the chosen song. Generate runs the
// planner, then the independent validator; a routine is shown only when both
// accept it. Otherwise the reason is shown, and nothing is relaxed.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { SongMap } from '../catalog/schema';
import { type ClientState, GraphClient } from '../graph/client';
import { createRelateWorker } from '../graph/createWorker';
import type { LoadReport } from '../graph/protocol';
import { planRoutine, type QueryRunner, type SupportedChoice, supportedChoices } from '../planner/plan';
import type { Failure, Routine } from '../planner/routine';
import { validateRoutine } from '../planner/validate';
import {
  defaultSelection,
  formatHash,
  type HashRequest,
  isCompleteHash,
  isSupported,
  lengthsForSong,
  parseHash,
  parseSeed,
  randomSeed,
  reconcile,
  type Selection,
} from './choices';
import { BASE_URL, FIXTURE_MODE, GRAPH_URL, MOVE_CLIPS_URL, REJECTED_TRANSITIONS_URL, SONG_INDEX_URL } from './config';
import {
  approvedMoveCount,
  candidateLevels,
  candidateStartStates,
  defaultSongId,
  fetchJson,
  type GraphBundle,
  loadMoveClips,
  loadRejectedTransitions,
  loadSongs,
  type MoveClipMap,
  type MoveClipPreview,
  parseGraphFile,
  parseSongIndex,
  type RejectedTransition,
  STYLE,
  type SongOption,
} from './data';
import { describeError } from './describe';
import type { RoutineEdit } from './ReplacePanel';
import { RoutineView } from './RoutineView';
import { EmptyState, levelName, SetupBar } from './SetupBar';
import { SongPicker } from './SongPicker';

type Boot =
  | { phase: 'loading' }
  | { phase: 'failed'; message: string }
  | {
      phase: 'ready';
      bundle: GraphBundle;
      report: LoadReport;
      songs: SongOption[];
      clips: MoveClipMap;
      rejected: RejectedTransition[];
    };

export { describeError };

async function boot(client: GraphClient): Promise<Omit<Extract<Boot, { phase: 'ready' }>, 'phase'>> {
  const [graphJson, indexJson, clips, rejected] = await Promise.all([
    fetchJson(GRAPH_URL),
    fetchJson(SONG_INDEX_URL),
    loadMoveClips(fetchJson, MOVE_CLIPS_URL),
    loadRejectedTransitions(fetchJson, REJECTED_TRANSITIONS_URL),
  ]);
  const bundle = parseGraphFile(graphJson);
  const index = parseSongIndex(indexJson);
  // start() loads into a fresh worker and resolves only after every statement and check passed.
  const [report, songs] = await Promise.all([client.start(bundle.plan), loadSongs(fetchJson, BASE_URL, index)]);
  return { bundle, report, songs, clips, rejected };
}

export function App() {
  const clientRef = useRef<GraphClient | null>(null);
  const [boot_, setBoot] = useState<Boot>({ phase: 'loading' });

  const start = () => {
    const client = (clientRef.current ??= new GraphClient({
      createWorker: createRelateWorker,
      onStateChange: (state: ClientState) => {
        // A worker that fails after loading is discarded; offer Retry.
        if (state.status === 'failed') {
          setBoot((b) => (b.phase === 'ready' ? { phase: 'failed', message: describeError(state.error) } : b));
        }
      },
    }));
    setBoot({ phase: 'loading' });
    boot(client).then(
      (ready) => setBoot({ phase: 'ready', ...ready }),
      (err: unknown) => {
        client.dispose();
        setBoot({ phase: 'failed', message: describeError(err) });
      },
    );
  };

  useEffect(() => {
    start();
    return () => clientRef.current?.dispose();
  }, []);

  return (
    <>
      {FIXTURE_MODE && (
        <p class="fixture-banner" role="note">
          <strong>Synthetic fixture data — not reviewed by an instructor</strong>
        </p>
      )}
      <header class="top">
        <h1>BachAtlas</h1>
        <p class="pitch">Plan a bachata practice routine. See how every move connects.</p>
      </header>
      <main class="shell" data-graph-state={boot_.phase}>
        {boot_.phase === 'loading' && (
          <p role="status" aria-live="polite">
            Loading the reviewed catalog into the graph engine…
          </p>
        )}
        {boot_.phase === 'failed' && (
          <div role="alert" class="failure">
            <p>The graph engine did not load. {boot_.message}</p>
            <button type="button" onClick={start}>
              Retry
            </button>
          </div>
        )}
        {boot_.phase === 'ready' && clientRef.current && (
          <Workspace
            client={clientRef.current}
            bundle={boot_.bundle}
            songs={boot_.songs}
            clips={boot_.clips}
            rejected={boot_.rejected}
          />
        )}
      </main>
      {boot_.phase === 'ready' && (
        <footer class="foot">
          <p>
            {FIXTURE_MODE ? 'Synthetic fixture' : 'Powered by Relate'} {boot_.report.engineVersion} ·{' '}
            {boot_.bundle.counts.moves} moves · {boot_.bundle.counts.states} positions · {boot_.bundle.counts.can_follow}{' '}
            verified transitions
          </p>
        </footer>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Workspace: everything after a successful load
// ---------------------------------------------------------------------------

type Support =
  | { status: 'checking' }
  | { status: 'ready'; song_id: string; choices: SupportedChoice[] }
  | { status: 'failed'; message: string };

type Outcome =
  | { status: 'idle' }
  | { status: 'planning' }
  | { status: 'failed'; heading: string; message: string; details: string[]; suggestions: string[] }
  /** `edits`: replacements applied since generation; each changed routine passed the validator before it was shown. */
  | { status: 'ready'; routine: Routine; song_id: string; edits: RoutineEdit[] };

interface WorkspaceProps {
  client: GraphClient;
  bundle: GraphBundle;
  songs: SongOption[];
  clips: MoveClipMap;
  rejected: RejectedTransition[];
}

const readHash = (): HashRequest => (typeof location === 'undefined' ? {} : parseHash(location.hash));

function Workspace({ client, bundle, songs, clips, rejected }: WorkspaceProps) {
  const initialHash = useMemo(readHash, []);
  /** A complete request from the link, generated once its song's choices are known. */
  const linkRequest = useRef<HashRequest | null>(isCompleteHash(initialHash) ? initialHash : null);

  const offered = songs.filter((s) => s.song !== null);
  const [songId, setSongId] = useState<string | null>(() =>
    initialHash.song !== undefined && offered.some((s) => s.id === initialHash.song) ? initialHash.song : defaultSongId(songs),
  );
  const song: SongMap | null = offered.find((s) => s.id === songId)?.song ?? null;

  const [support, setSupport] = useState<Support>({ status: 'checking' });
  const [selection, setSelection] = useState<Selection | null>(null);
  const [seedText, setSeedText] = useState(() => String(initialHash.seed ?? randomSeed()));
  const [outcome, setOutcome] = useState<Outcome>({ status: 'idle' });
  /** The outcome as last rendered or set, for callbacks that finish after a render. */
  const latestOutcome = useRef<Outcome>(outcome);
  latestOutcome.current = outcome;
  const request = useRef(0);

  const run: QueryRunner = (statement) => client.query(statement);
  const moveTitle = (id: string) => bundle.facts.moves.get(id)?.title ?? id;
  const stateTitle = (id: string) => bundle.states.find((s) => s.id === id)?.title ?? id;
  const moveClip = (id: string): MoveClipPreview | null => {
    const clip = clips.get(id);
    return clip ? { clip, url: `${BASE_URL}${clip.video_path}` } : null;
  };
  const seed = parseSeed(seedText);
  const seedError = seed === null ? 'Enter a whole number from 0 to 4294967295.' : null;

  async function generate(target: SongMap, sel: Selection, seedValue: number) {
    const token = ++request.current;
    setOutcome({ status: 'planning' });
    try {
      const result = await planRoutine(
        { run, song: target, catalog_hash: bundle.catalog_hash },
        { song_id: target.id, blocks: sel.blocks, max_level: sel.max_level, style: STYLE, start_state: sel.start_state, exclude: [], seed: seedValue },
      );
      if (token !== request.current) return;
      if (!result.ok) {
        setOutcome(failureOutcome('No routine was generated', result.failure));
        return;
      }
      // Never display a routine the independent validator rejects.
      const verdict = validateRoutine(result.routine, bundle.facts, target);
      if (!verdict.ok) {
        setOutcome({
          status: 'failed',
          heading: 'The independent validator rejected the routine',
          message: 'The planned routine is not shown because it breaks these rules:',
          details: verdict.violations.map((v) => v.message),
          suggestions: [],
        });
        return;
      }
      setOutcome({ status: 'ready', routine: result.routine, song_id: target.id, edits: [] });
      const hash = formatHash({ song: target.id, max_level: sel.max_level, start_state: sel.start_state, blocks: sel.blocks, seed: seedValue });
      history.replaceState(null, '', hash);
    } catch (err) {
      if (token !== request.current) return;
      // A worker failure switches the page to Retry through onStateChange.
      setOutcome({ status: 'failed', heading: 'The graph query failed', message: describeError(err), details: [], suggestions: [] });
    }
  }

  /** Apply a complete request from a link: generate it if proven, else say why not. Never widened. */
  function applyLink(target: SongMap, choices: readonly SupportedChoice[], link: Required<HashRequest>) {
    const wanted = { max_level: link.max_level, start_state: link.start_state, blocks: link.blocks };
    setSeedText(String(link.seed));
    if (isSupported(choices, wanted)) {
      setSelection(wanted);
      void generate(target, wanted, link.seed);
      return;
    }
    setSelection((prev) => reconcile(choices, prev ?? wanted));
    setOutcome({
      status: 'failed',
      heading: 'The link asks for a routine this catalog cannot fill',
      message: `${levelName(link.max_level)} level from ${stateTitle(link.start_state)} for ${link.blocks} blocks is not a proven combination for “${target.title}”. Choose one the setup bar offers.`,
      details: [],
      suggestions: [],
    });
  }

  // The latest song and proven choices, for the hashchange listener.
  const latest = useRef<{ song: SongMap | null; choices: SupportedChoice[] | null }>({ song: null, choices: null });

  // A link opened in this tab changes only the hash: apply it too.
  useEffect(() => {
    const onHash = () => {
      const link = parseHash(location.hash);
      if (!isCompleteHash(link) || !offered.some((s) => s.id === link.song)) return;
      const { song: current, choices } = latest.current;
      if (current?.id === link.song && choices) {
        applyLink(current, choices, link);
      } else {
        // The choices check for that song applies it when it finishes.
        linkRequest.current = link;
        setSongId(link.song);
      }
    };
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);

  // Prove which combinations the chosen song supports.
  useEffect(() => {
    if (song === null) return;
    const token = ++request.current;
    setSupport({ status: 'checking' });
    setOutcome({ status: 'idle' });
    supportedChoices(run, song, {
      levels: candidateLevels(bundle.facts),
      start_states: candidateStartStates(bundle),
      lengths: lengthsForSong(song),
      style: STYLE,
    }).then(
      ({ choices }) => {
        if (token !== request.current) return;
        setSupport({ status: 'ready', song_id: song.id, choices });
        const link = linkRequest.current;
        linkRequest.current = null;
        if (link && isCompleteHash(link) && link.song === song.id) {
          applyLink(song, choices, link);
          return;
        }
        setSelection((prev) => defaultSelection(choices, prev ?? initialHash));
      },
      (err: unknown) => {
        if (token !== request.current) return;
        setSupport({ status: 'failed', message: describeError(err) });
      },
    );
  }, [song]);

  const choices = support.status === 'ready' && song && support.song_id === song.id ? support.choices : null;
  latest.current = { song, choices };
  const busy = outcome.status === 'planning' || support.status === 'checking';
  /**
   * Show a replaced routine, only if the independent validator accepts it
   * (replace.ts has validated it too). Returns null when shown, else why not.
   */
  const replaceRoutine = (previous: Routine, next: Routine, edit: RoutineEdit): string | null => {
    const shown = latestOutcome.current;
    if (shown.status !== 'ready' || song === null || shown.song_id !== song.id) return 'No routine is shown.';
    // The routine changed while the replacement was checked (a new generation, say): do not apply it.
    if (shown.routine !== previous) return 'The routine changed while the replacement was checked.';
    const verdict = validateRoutine(next, bundle.facts, song);
    if (!verdict.ok) {
      return `The independent validator rejected the changed routine: ${verdict.violations.map((v) => v.message).join('; ')}`;
    }
    const updated: Outcome = { ...shown, routine: next, edits: [...shown.edits, edit] };
    latestOutcome.current = updated;
    setOutcome(updated);
    return null;
  };

  const blockSeconds = (n: number) => (song ? song.blocks[n - 1]!.end_s - song.blocks[0]!.start_s : 0);

  return (
    <>
      <section class="setup" aria-labelledby="setup-heading">
        <h2 id="setup-heading">Set up a routine</h2>
        <SongPicker
          options={songs}
          selected={songId}
          disabled={outcome.status === 'planning'}
          onSelect={(id) => {
            setSongId(id);
            setOutcome({ status: 'idle' });
          }}
        />
        {song && support.status === 'checking' && (
          <p role="status" aria-live="polite">
            Checking which routines the reviewed catalog can fill for “{song.title}”…
          </p>
        )}
        {support.status === 'failed' && (
          <div role="alert" class="failure">
            <p>Could not check which routines are available. {support.message}</p>
          </div>
        )}
        {song && choices && choices.length === 0 && (
          <EmptyState
            counts={bundle.counts}
            approvedMoves={approvedMoveCount(bundle.facts)}
            songTitle={song.title}
            lengths={lengthsForSong(song)}
          />
        )}
        {song && choices && choices.length > 0 && selection && (
          <SetupBar
            choices={choices}
            selection={selection}
            onSelection={(next) => {
              setSelection(next);
              setOutcome({ status: 'idle' });
            }}
            stateTitle={stateTitle}
            lengthSeconds={blockSeconds}
            seedText={seedText}
            onSeedText={setSeedText}
            seedError={seedError}
            busy={busy}
            onGenerate={() => {
              if (seed !== null && isSupported(choices, selection)) void generate(song, selection, seed);
            }}
            onNewSeed={() => {
              const next = randomSeed();
              setSeedText(String(next));
              if (isSupported(choices, selection)) void generate(song, selection, next);
            }}
          />
        )}
      </section>

      {outcome.status === 'planning' && (
        <p role="status" aria-live="polite">
          Planning a routine from reviewed moves…
        </p>
      )}
      {outcome.status === 'failed' && (
        <div role="alert" class="failure">
          <p>
            <strong>{outcome.heading}.</strong> {outcome.message}
          </p>
          {outcome.details.length > 0 && (
            <ul>
              {outcome.details.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          )}
          {outcome.suggestions.length > 0 && (
            <>
              <p>You could:</p>
              <ul>
                {outcome.suggestions.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {outcome.status === 'ready' && song && outcome.song_id === song.id && (
        <RoutineView
          key={song.id}
          routine={outcome.routine}
          song={song}
          audioUrl={`${BASE_URL}${song.audio.path}`}
          moveTitle={moveTitle}
          stateTitle={stateTitle}
          moveClip={moveClip}
          states={bundle.states}
          rejected={rejected}
          graph={{ run, facts: bundle.facts, onReplace: replaceRoutine }}
          edits={outcome.edits}
        />
      )}
    </>
  );
}

function failureOutcome(heading: string, failure: Failure): Extract<Outcome, { status: 'failed' }> {
  return { status: 'failed', heading, message: failure.message, details: [], suggestions: failure.suggestions };
}
