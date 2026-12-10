#!/usr/bin/env python3
"""Audit the historical seed without approving dance content or changing it."""

from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_SEED = ROOT / "bachata_knowledge_base.example.json"


def audit(seed_path: Path) -> dict:
    raw = seed_path.read_bytes()
    data = json.loads(raw)
    states = data["canonical_states"]
    moves = data["moves"]
    state_ids = {state["id"] for state in states}
    moves_by_id = {move["id"]: move for move in moves}
    if len(state_ids) != len(states) or len(moves_by_id) != len(moves):
        raise ValueError("Move and state IDs must be unique.")

    errors = []
    held = []
    costs = Counter()
    state_match_edges = 0
    matching_state_match_edges = 0
    matching_boundaries = 0
    mechanical_candidates = 0
    seen_pairs = set()

    for move in moves:
        for field in ("entry_state", "exit_state"):
            if move[field] not in state_ids:
                errors.append(f"{move['id']}: missing {field} {move[field]}")
        for edge in move["ordered_next"]:
            if not isinstance(edge, list) or len(edge) != 4:
                errors.append(f"{move['id']}: expected four transition fields")
                continue
            target_id, score, extra_counts, reasons = edge
            pair = (move["id"], target_id)
            if pair in seen_pairs:
                errors.append(f"Duplicate transition: {pair}")
            seen_pairs.add(pair)
            target = moves_by_id.get(target_id)
            if target is None:
                errors.append(f"{move['id']}: missing target {target_id}")
                continue
            if isinstance(score, bool) or not isinstance(score, (int, float)) or not 0 <= score <= 1:
                errors.append(f"{pair}: score must be between zero and one")
            if isinstance(extra_counts, bool) or not isinstance(extra_counts, int) or extra_counts < 0:
                errors.append(f"{pair}: extra counts must be a nonnegative integer")
                continue
            if not isinstance(reasons, list) or not all(isinstance(reason, str) for reason in reasons):
                errors.append(f"{pair}: reasons must be a list of strings")
                continue
            costs[extra_counts] += 1
            matches = move["exit_state"] == target["entry_state"]
            matching_boundaries += int(matches)
            if "state_match" in reasons:
                state_match_edges += 1
                matching_state_match_edges += int(matches)
            holds = []
            if extra_counts:
                holds.append("nonzero_extra_counts_outside_mvp")
                if matches:
                    holds.append("coarse_state_equality_does_not_remove_extra_counts")
            if not matches:
                holds.append("boundary_state_mismatch")
            if not holds:
                mechanical_candidates += 1
            else:
                held.append({
                    "source_move_id": move["id"],
                    "source_title": move["name"],
                    "target_move_id": target_id,
                    "target_title": target["name"],
                    "source_exit_state": move["exit_state"],
                    "target_entry_state": target["entry_state"],
                    "source_extra_counts": extra_counts,
                    "source_reasons": reasons,
                    "hold_reasons": holds,
                    "review_status": "pending",
                })

    if errors:
        raise ValueError("Invalid seed:\n" + "\n".join(errors))
    edge_count = sum(costs.values())
    return {
        "schema_version": 1,
        "source_file": seed_path.name,
        "source_sha256": hashlib.sha256(raw).hexdigest(),
        "source_status": data["knowledge_base"]["status"],
        "source_created_for": data["knowledge_base"]["created_for"],
        "review_status": "pending_instructor_review",
        "release_approved_moves": 0,
        "release_approved_transitions": 0,
        "notice": (
            "Mechanical candidates still require individual move, state, and pair review. "
            "This audit supplies no instructor approvals and changes no source records."
        ),
        "counts": {
            "moves": len(moves),
            "states": len(states),
            "transitions": edge_count,
            "transitions_with_matching_coarse_boundaries": matching_boundaries,
            "transitions_tagged_state_match": state_match_edges,
            "matching_transitions_tagged_state_match": matching_state_match_edges,
            "zero_extra_count_transitions": costs[0],
            "nonzero_extra_count_transitions": sum(n for cost, n in costs.items() if cost),
            "mechanical_candidates_requiring_review": mechanical_candidates,
            "held_transitions": len(held),
        },
        "move_durations": {str(k): v for k, v in sorted(Counter(m["duration_beats"] for m in moves).items())},
        "extra_count_distribution": {str(k): v for k, v in sorted(costs.items())},
        "held_transitions": held,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("seed", nargs="?", type=Path, default=DEFAULT_SEED)
    destination = parser.add_mutually_exclusive_group()
    destination.add_argument("--output", type=Path, help="Write the deterministic JSON report.")
    destination.add_argument("--check", type=Path, help="Check that an existing report matches the seed.")
    args = parser.parse_args()
    try:
        report = audit(args.seed)
        rendered = json.dumps(report, indent=2, ensure_ascii=False) + "\n"
        if args.check:
            if args.check.read_text(encoding="utf-8") != rendered:
                print(f"Audit report is stale: {args.check}", file=sys.stderr)
                return 1
            counts = report["counts"]
            print(
                f"Audit matches: {counts['moves']} moves, {counts['transitions']} transitions, "
                f"{counts['held_transitions']} held for review. No instructor approvals."
            )
        elif args.output:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            args.output.write_text(rendered, encoding="utf-8")
        else:
            sys.stdout.write(rendered)
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(f"Seed audit failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
