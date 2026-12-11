// Where the page loads its data from.
//
// `npm run dev:fixture` runs Vite in the `fixture` mode: the dev server serves
// the synthetic browser fixture (tests/fixtures/browser/graph.json) at
// FIXTURE_GRAPH_PATH and the page shows a persistent banner. A production
// build has MODE "production", so FIXTURE_MODE is the constant `false` and
// the fixture branch is removed from the bundle.
import { FIXTURE_GRAPH_PATH } from './fixture_path.ts';

export const FIXTURE_MODE: boolean = import.meta.env.MODE === 'fixture';

export const BASE_URL: string = import.meta.env.BASE_URL;

export const GRAPH_URL = `${BASE_URL}${FIXTURE_MODE ? FIXTURE_GRAPH_PATH : 'data/graph.json'}`;

export const SONG_INDEX_URL = `${BASE_URL}data/songs/index.json`;

export const MOVE_CLIPS_URL = `${BASE_URL}data/move-clips.json`;

export const REJECTED_TRANSITIONS_URL = `${BASE_URL}data/rejected-transitions.json`;
