## What it does

BachAtlas helps you practice bachata to music and understand why one move fits after another.

Choose your level and starting hold to build a 4-, 8-, or 12-bar routine. Practice to our original track "ElevenBachata" at 132 BPM. Loop a move, follow the count, or read cues for either partner.

When you swap a middle move, BachAtlas finds alternatives that fit both neighboring moves and preserve the timing. **Relate Graph** highlights both new connections.

## How we built it

We used Relate to model 15 moves, 3 partner positions, and 58 approved transitions. Each `CAN_FOLLOW` relationship records a cue and a reviewer. **Why it connects** shows the cue and lets you inspect the Cypher query and its parameters.

One Markdown catalog produces a native Relate database and a JSON file for Relate WebAssembly. The app runs entirely in the browser.

## Challenges we ran into

Some clips showed a different handhold than the cues described. We corrected the cues and removed two clips with unclear starting or ending holds. Eleven moves now have beat-synced video. Four use practice cards.

## Accomplishments we're proud of

A separate validator checks every routine after generation or a swap. The native and browser graphs matched in all 599 test cases.

## What we learned

Matching holds alone can lead to awkward sequences. Cross-Body Lead starts and ends in the same open hold, yet our reviewer rejected two in a row. Recording that decision lets BachAtlas explain why it skips the repeat.
