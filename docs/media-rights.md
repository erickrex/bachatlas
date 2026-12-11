# BachAtlas media rights

One record per audio excerpt the app can play (plan §13, R5.4). Each record gives the source, author, title, licence or permission record, excerpt boundaries and edits. `npm run check:media` checks that every song map in `public/data/songs/` points at a record here, and `npm run check:media -- --release` fails until every song's rights are documented and its labels are approved by ear.

The full source recording is kept outside `public/` in git-ignored `media/source/`; the release needs only the excerpt in `public/audio/eleven-bachata-excerpt.mp3` and its cut manifest in `media/excerpts/eleven-bachata.json`.

| Song | Rights status | Labelling status | Release-ready |
|---|---|---|---|
| [ElevenBachata](#eleven-bachata) | Documented, original track | Approved by ear (Rick, 2026-12-11) | **Yes** |

<a id="eleven-bachata"></a>

## ElevenBachata

| Field | Record |
|---|---|
| Song map | `public/data/songs/eleven-bachata.json` |
| Excerpt file | `public/audio/eleven-bachata-excerpt.mp3` |
| Title | ElevenBachata |
| Author | Rick (project owner; original track supplied on 10 December 2026) |
| Source | Local original file moved from `vault/ElevenBachata.mp3` to git-ignored `media/source/ElevenBachata.mp3`. |
| Source file | 4,698,322 bytes. SHA-256 `3c739bc2ad14426eef4a987ba16f62cbbb0c0af2a884c0a19ea14bf3c0510777`. MPEG-1 Layer III, 48 kHz, 192 kbit/s CBR, 8,126 audio frames (195.024 s). |
| Licence / permission | Original track provided directly by the project owner for BachAtlas (public repository, hosted demo, and hackathon video). |
| Excerpt | Source 0.000 s to 77.208 s (77.208 s). Source audio frames 0 to 3216 inclusive (`end_frame` 3217, exclusive), 1,152 samples per frame. First frame `main_data_begin` 0. |
| Excerpt file | 1,852,992 bytes. SHA-256 `56c130abb1f3af590c3e7dd87360f116954c367063464c672155967739495c92`. Manifest: `media/excerpts/eleven-bachata.json`. |
| Edits | Cut by `scripts/cut_excerpt.ts` keeping source frames 0 to 3216 byte for byte, with no decoding or re-encoding. Dropped the ID3v2 tag and Xing/Info/VBRI header frame. |
| Status | `documented` and labelled `by_ear` (Rick, 2026-12-11). **Release-ready.** |

## Beat grid

`public/data/songs/eleven-bachata.json` holds the by-ear approved beat grid (`132.0 BPM`, count 1 at `0.000 s`, Intro / Derecho / Majao sections verified by Rick on 11 December 2026). Open `tools/label.html` through `npm run dev` to inspect or adjust song labels.

## Reference dance video clips

| Field | Record |
|---|---|
| Manifest | `public/data/move-clips.json` (`11` mapped 8-beat windows across `10` unique `.mp4` files in `public/videos/`; `M014` and `M051` share `videos/M014-ladyturn_left.mp4` at distinct windows) |
| Recording and ownership | Rick recorded and owns all the dance footage. He supplied the clips on 10 and 11 December 2026. |
| Rights & performer permission | Provided by the project owner with permission to distribute in the public BachAtlas repository, hosted GitHub Pages demo, and Relate by Neo4j Hackathon submission video. |
| Verification | Every file's byte length and SHA-256 digest is pinned in `public/data/move-clips.json`, together with granular per-clip review checks (`action`, `boundaries`, `count_phase_audio`). `M011`, `M015`, `M022`, and `M035` remain unmapped and render fallback cards. |
