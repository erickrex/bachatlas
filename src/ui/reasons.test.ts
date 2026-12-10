// Reason codes and ranking terms in words (R4.3). Synthetic data.
import { describe, expect, it } from 'vitest';
import { REASON_CODES } from '../catalog/schema';
import type { PlanSong } from '../planner/plan';
import { rankingFactors, reasonText, splitReasons } from './reasons';

describe('reasonText', () => {
  it('has plain text for every catalog reason code', () => {
    for (const code of REASON_CODES) {
      const r = reasonText(code);
      expect(r.kind, code).not.toBe('unknown');
      expect(r.text, code).toMatch(/^[A-Z].+\.$/);
      expect(r.text, code).not.toContain('_');
    }
  });

  it('explains state_match as necessary, not as the permission', () => {
    expect(reasonText('state_match')).toEqual({
      code: 'state_match',
      kind: 'state',
      text: 'Exit and entry share the exact state; the reviewed pair, not the match, permits it.',
    });
  });

  it('keeps an unknown code visible as given', () => {
    expect(reasonText('groove_lock')).toEqual({ code: 'groove_lock', kind: 'unknown', text: 'Unrecognised reason code “groove_lock”.' });
  });

  it('splits the state note from musical scoring', () => {
    const { state, scoring } = splitReasons(['state_match', 'energy_build', 'phrase_safe', 'groove_lock']);
    expect(state.map((r) => r.code)).toEqual(['state_match']);
    expect(scoring.map((r) => r.code)).toEqual(['energy_build', 'phrase_safe', 'groove_lock']);
  });
});

describe('rankingFactors', () => {
  const song: PlanSong = {
    id: 'synthetic-song',
    blocks: Array.from({ length: 4 }, (_, index) => ({ index, start_s: index * 4, end_s: index * 4 + 4 })),
    sections: [
      { id: 'a', kind: 'derecho', start_block: 0, end_block: 2 },
      { id: 'b', kind: 'mambo', start_block: 2, end_block: 4 },
    ],
    phrase_end_blocks: [],
  };
  const move = { counts: 16 as const, sections: ['mambo'], moments: ['phrase_end'], energy_rank: 2 };

  it('describes the pair score, section fit, energy and accent terms of plan §9', () => {
    const factors = rankingFactors(move, { score: 0.9 }, { start_block: 2, block_count: 2, section_kind: 'mambo' }, song);
    expect(factors).toEqual([
      'Reviewed pair score 0.9: +0.9 per block, 2 blocks.',
      "Section fit: Mambo is one of this move's sections, +0.5 per block, 2 blocks.",
      'Energy: the move is high and Mambo aims for high, +0.3 per block, 2 blocks.',
      'Accent: the move marks a phrase end and its last block ends a labelled phrase or section, +0.4.',
      'The planner also lowers the score of a recently repeated move and adds a small seeded variation between near-ties.',
    ]);
  });

  it('gives the first move its fixed term and no bonus where none applies', () => {
    const factors = rankingFactors({ ...move, counts: 8, moments: [] }, null, { start_block: 0, block_count: 1, section_kind: 'derecho' }, song);
    expect(factors[0]).toBe('First move: a fixed +0.75 for its one block, since no pair precedes it.');
    expect(factors[1]).toBe("Section fit: Derecho is not one of this move's sections, no bonus.");
    expect(factors[2]).toBe('Energy: the move is high and Derecho aims for medium, +0.15 for its one block.');
    expect(factors.some((f) => f.startsWith('Accent'))).toBe(false);
  });
});
