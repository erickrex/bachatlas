# BachAtlas provenance

> This summary was added on 12 December 2026 and describes the release. The clip manifest in this revision lists 38 entries. This revision used draft excerpts of "Bachata" by Elijah_K and "Bubalu". The media rights record lists their sources and permissions.

## Dance videos and music

I recorded and own all the dance footage in BachAtlas. The app shows clips for 11 moves and practice cards for the other four. The [clip manifest](../public/data/move-clips.json) records the timing and review status of each clip, including any differences between the footage and the written cues.

I checked the tempo, first beat, and song sections of my original track "ElevenBachata" by ear. See [media rights](media-rights.md) for recording and distribution details.

## Move catalog

I reused [an existing set of example data](../bachata_knowledge_base.example.json) as the starting point for the catalog. The [seed audit](seed_audit.json) records the original file's SHA-256 hash.

On 29 November 2026, Kiro generated a [draft catalog](../bachata_knowledge_base.candidates.json) from that data. I reviewed the [Markdown records](../vault/) and approved 15 moves, 3 partner positions, and 58 transitions. I also rejected two transitions because they felt awkward even though the holds matched.

The build uses the approved records to create the native Relate database and the browser graph. The [validation notes](validation.md) cover the practice session, clip corrections, and technical checks.

## AI assistance

- Kiro generated the draft catalog, project specifications, and initial app implementation.
- Codex helped with planning, documentation, the seed audit, query tests, and the move graph illustration. I used OpenAI's image generator for the logo.
- Antigravity helped review the code and footage, redesign the interface, and sync clips to the music.
