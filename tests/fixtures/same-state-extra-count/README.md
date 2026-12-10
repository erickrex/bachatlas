# Recorded fixture: the same-state, extra-count bug

Plan §4 and §14. In the seed, M002 Open Basic ends in `S_OPEN_TWO` and M030 Cross-Hand Change starts in `S_OPEN_TWO`, yet the seed pair `["M030", 0.89, 2, ["hand_change", "phrase_safe"]]` costs 2 extra counts. The original bug let matching state labels stand in for a reviewed pair, which put a 2-count transition into a zero-count routine.

`Transition/transition-M002-M030.md` is the pair as the converter writes it: `pending`, `source_extra_counts: 2`, `extra_counts: 2`, no cue and no reviewer. Both moves and both of their states are marked approved here by a placeholder reviewer, so the only thing that can keep the pair out is the pair record itself. `tests/build_catalog.test.ts` checks that it compiles to no `CAN_FOLLOW` pair, that approving it at 2 extra counts or without evidence fails the build, and that deleting the record does not let the matching states produce the pair.

Every record is synthetic test data. The reviewer name and dates are placeholders, not review decisions.
