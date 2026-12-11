# BachAtlas media rights

One record per audio excerpt the app can play (plan §13, R5.4). Each record gives the source, author, title, licence or permission record, attribution, excerpt boundaries and edits. `npm run check:media` checks that every song map in `public/data/songs/` points at a record here, and `npm run check:media -- --release` fails until every song's rights are documented and its labels are approved by ear.

A field marked **not recorded** is unknown. It is not a statement that permission is missing, and nothing here should be read as legal advice.

The full source recordings are kept outside `public/` in `media/source/`, which is git-ignored: the release needs only the excerpts, and keeping full tracks out of the public repository avoids redistributing more than the excerpt. Each source can be fetched again from the URL below and checked against its SHA-256. The cut manifests are committed in `media/excerpts/`.

Both excerpts were cut by `scripts/cut_excerpt.ts` on 29 November 2026. The script copies whole MPEG frames byte for byte. It does not decode, re-encode, change volume or fade. Because MP3 frames can borrow bits from earlier frames, a player may output about 25 ms of silence for the first frame of each excerpt. Both excerpts start about 0.5 s before the drafted count 1, so this lead-in stays clear of the first beat.

| Song | Rights status | Labelling status | Release-ready |
|---|---|---|---|
| [ElevenBachata](#eleven-bachata) | Documented, original track | Approved by ear (Rick, 2026-12-11) | **Yes** |
| [Bubalu](#bubalu) *(archived draft in `media/drafts/`)* | Owner assertion, details pending | Automated draft, pending by-ear check | No |
| [Bachata, Elijah_K](#elijah-k-bachata) *(archived draft in `media/drafts/`)* | Documented, CC BY 4.0 | Automated draft, pending by-ear check | No |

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
| Edits | Kept source frames 0 to 3216 byte for byte, with no decoding or re-encoding. Dropped the ID3v2 tag and Xing/Info/VBRI header frame. |
| Status | `documented` and labelled `by_ear` (Rick, 2026-12-11). **Release-ready.** |

<a id="bubalu"></a>

## Bubalu

| Field | Record |
|---|---|
| Song map | `public/data/songs/bubalu.json` |
| Excerpt file | `public/audio/bubalu-excerpt.mp3` |
| Title | Bubalu, from the source file name. The file's ID3 tag has no title or artist. Its only frame is the encoder tag `TSSE Lavf62.3.100`. |
| Author | **Not recorded.** The source repository's `backend/fixtures/songs.json` lists a song titled "Babalu" by "J-Style & DJ Tronky", 265.0 s long, at `songs/Babalu.mp3`. Its length matches this file (265.15 s), but the file name differs, so the attribution is unverified. The song map shows the artist as "J-Style & DJ Tronky (unverified)" until the owner confirms it. |
| Composition | **Not recorded.** If the recording is a version of an existing composition, the permission needs to cover the composition as well as the recording. |
| Source | <https://github.com/erickrex/bachata_buddy/blob/main/data/songs/Bubalu.mp3>, downloaded from <https://raw.githubusercontent.com/erickrex/bachata_buddy/main/data/songs/Bubalu.mp3> on 29 November 2026. The last commit to change the file is `e4551e963558f1baef5f69d25f9c11788ee445eb` (5 December 2025). `main` was at `6a272ee23afa8f6e6abc03f12675b78d94b081b0`. |
| Source file | 6,364,268 bytes. Git blob `46cb4a5b0bc6d6fbdb72d181d3830c8d28117de7`. SHA-256 `1bbbe917e6a0d13b133b1c4f2e444cc09faa041ec7c447162bb23951b433d4c8`. MPEG-1 Layer III, 48 kHz, 192 kbit/s CBR, joint stereo, 11,048 audio frames (265.152 s). |
| Repository licence | The bachata_buddy repository is public and carries an MIT licence (Copyright (c) 2025 Erick Alberto Rea Reasco). That licence covers the repository's code. The repository has no notice about the recordings in `data/songs/`, so the MIT licence is not a licence for this recording. |
| Licence | **None recorded.** |
| Permission record | On 29 November 2026 the project owner wrote in the BachAtlas chat about the songs in `data/songs/` of that repository: "use these songs, we have previous authorization to use them". No further details were given. |
| Permission: grantor | **Not recorded** |
| Permission: date | **Not recorded** |
| Permission: form (written, email, contract) | **Not recorded** |
| Permission: where it is kept | **Not recorded** |
| Permission: scope, public repository | **Not recorded** |
| Permission: scope, hosted demo on GitHub Pages | **Not recorded** |
| Permission: scope, public hackathon video | **Not recorded** |
| Attribution line | **Not recorded.** The owner supplies the credit line the permission requires. |
| Excerpt | Source 14.304 s to 88.296 s (73.992 s). Source audio frames 596 to 3678 inclusive (`end_frame` 3679, exclusive), 1,152 samples per frame. First frame `main_data_begin` 470. |
| Excerpt file | 1,775,808 bytes. SHA-256 `7a94f7d1301ab19448ce36a4952f80f71c82ba806647b5db837987c078ecd0ac`. Manifest: `media/excerpts/bubalu.json`. |
| Edits | Kept source frames 596 to 3678 byte for byte, with no decoding or re-encoding. Dropped the ID3v2 tag and the Xing/Info header frame. |
| Status | `owner_assertion_pending_details`. Not release-ready. |

Pushing `public/audio/bubalu-excerpt.mp3` to the public repository's `main` branch publishes it in the repository and, through `.github/workflows/pages.yml`, on GitHub Pages. Record the permission's scope before doing either.

<a id="elijah-k-bachata"></a>

## Bachata, by Elijah_K

| Field | Record |
|---|---|
| Song map | `public/data/songs/elijah-k-bachata.json` |
| Excerpt file | `public/audio/elijah-k-bachata-excerpt.mp3` |
| Title | Bachata |
| Author | Elijah_K (FMA artist page <https://freemusicarchive.org/music/elijah-k/>) |
| Source | Free Music Archive track page <https://freemusicarchive.org/music/elijah-k/single/bachata/>, FMA track ID 265363, read on 29 November 2026. The page shows: released 2 April 2026; genres Latin, Bachata, Latin Pop; Instrumental: No; "AI generated?": No. These are the page's own statements. |
| Licence | Creative Commons Attribution 4.0 International (CC BY 4.0), <https://creativecommons.org/licenses/by/4.0/>, as shown on the track page on 29 November 2026: "Bachata by Elijah_K is licensed under a Attribution 4.0 International License." |
| How the file was obtained | The page's Download button redirects to the FMA login page. The project owner approved saving the file the page's player streams without an account. It was fetched once on 29 November 2026 at 22:34:22 UTC from `https://files.freemusicarchive.org/storage-freemusicarchive-org/tracks/zTC0AzkG3da9bUXX9lArEdjVWGxTbk5Y7vFSvtIq.mp3` (HTTP `Last-Modified: Wed, 27 May 2026 14:23:16 GMT`, `ETag: "6a16fe54-129502"`). The FMA terms of use forbid deep links to its MP3 files, so BachAtlas serves its own excerpt and links only to the track page. |
| Source file | 1,217,794 bytes. SHA-256 `bc7f6f4c509240293155fba1b428b09f56fdc4768c920874db9f0d4399589dff`. MPEG-1 Layer III, 44.1 kHz, 128 kbit/s CBR, joint stereo, 2,911 audio frames (76.042 s). |
| Embedded tags | `TIT2` Bachata, `TPE1` Elijah_K, `TALB` Bachata, `TDRC` 20250114, `TSSE` Lavf60.16.100. A `TXXX DESCRIPTION` frame reads "Provided to YouTube by IIP-DDS", with "Released on: 2025-01-11", "Producer: Elijah_K", "Music Publisher: Elijah_K" and "Composer: Elijah Kay". A `TXXX PURL` frame links <https://www.youtube.com/watch?v=Jsykjp7g4Q4>. |
| Rights notes | The tags suggest that the same recording is also distributed to YouTube through a distributor. A platform's automated copyright matching could therefore flag the hackathon video even though CC BY 4.0 permits the use. Keep this record and the attribution ready for a dispute. BachAtlas has not independently verified that the FMA uploader holds the rights. FMA's terms require contributing artists to hold them. |
| Attribution line | "Bachata" by Elijah_K (<https://freemusicarchive.org/music/elijah-k/single/bachata/>), licensed under CC BY 4.0 (<https://creativecommons.org/licenses/by/4.0/>). Excerpt 0:01.489 to 1:07.500, cut at MP3 frame boundaries without re-encoding; tags removed. |
| Where to show it | In the app wherever this excerpt plays, in the README, and in the submission video's credits. |
| Excerpt | Source 1.488980 s to 67.500408 s (66.011 s). Source audio frames 57 to 2583 inclusive (`end_frame` 2584, exclusive), 1,152 samples per frame. First frame `main_data_begin` 277. |
| Excerpt file | 1,056,183 bytes. SHA-256 `53bf3fe3686ae9330da3ffa4300ec5bb15b7eab16024c00f68871b589a407c45`. Manifest: `media/excerpts/elijah-k-bachata.json`. |
| Edits | Kept source frames 57 to 2583 byte for byte, with no decoding or re-encoding. Dropped the ID3v2 tag and the Xing/Info header frame. |
| Status | `documented`. Archived draft in `media/drafts/`; not in the release song index until labelled by ear. |

## Beat grids

Both song maps hold automated drafts: `labelling.status` is `pending` and `labelling.method` is `automated_draft`. No beat, block, section or phrase label in them has been checked by ear. Open `tools/label.html` through `npm run dev` to verify or relabel an excerpt, then replace the song map with the downloaded JSON.

The drafts were made on 29 November 2026 with librosa 1.0.1 (numpy 2.5.5, scipy 1.18.1, numba 0.68.1, soundfile 0.14.0) in a temporary Python virtual environment, which was deleted afterwards. librosa is not an application dependency.
