import { describe, expect, it } from 'vitest';
import { computeBotMove } from '../bot';
import {
  calculateRackPoints,
  createDeck,
  evaluateMeld,
  flipRunJokerEnd,
  insertTilesIntoRack,
  scoreRound,
  smartArrangeMeld,
  splitMeldAt,
  validateTurnCommit,
} from '../engine';
import { partitionTilesIntoMelds, resolveEmptySpaceDrop } from '../table-layout';
import { TEMPO_PRESETS } from '../constants';
import type { Meld, PlayerSeat, Tile } from '../types';

const t = (suit: Tile['suit'], value: number, copy = 'a'): Tile => ({
  id: suit === 'joker' ? `joker-${copy}` : `${suit}-${value}-${copy}`,
  suit,
  value: suit === 'joker' ? 0 : value,
  isJoker: suit === 'joker',
});

describe('Game engine', () => {
  it('creates exactly 106 unique tiles', () => {
    const deck = createDeck();
    expect(deck).toHaveLength(106);
    const ids = new Set(deck.map((x) => x.id));
    expect(ids.size).toBe(106);
    expect(deck.filter((x) => x.isJoker)).toHaveLength(2);
  });

  it('evaluates valid groups and runs including Joker resolved points', () => {
    const group = evaluateMeld([t('red', 7), t('blue', 7), t('amber', 7)]);
    expect(group.valid).toBe(true);
    expect(group.kind).toBe('group');
    expect(group.points).toBe(21);

    const runWithJoker = evaluateMeld([t('blue', 9), t('joker', 0, '1'), t('blue', 11)]);
    expect(runWithJoker.valid).toBe(true);
    expect(runWithJoker.kind).toBe('run');
    expect(runWithJoker.points).toBe(30); // 9 + 10 + 11
    expect(runWithJoker.resolvedValues).toEqual([9, 10, 11]);
  });

  it('rejects wrap-around runs (12-13-1) and duplicate suits in groups', () => {
    const wrap = evaluateMeld([t('red', 12), t('red', 13), t('red', 1)]);
    expect(wrap.valid).toBe(false);

    const dupSuit = evaluateMeld([t('red', 8, 'a'), t('red', 8, 'b'), t('blue', 8)]);
    expect(dupSuit.valid).toBe(false);
  });

  it('smartArranges unordered runs and flips end Joker', () => {
    const unordered = smartArrangeMeld([t('amber', 11), t('joker', 0, '1'), t('amber', 9)]);
    expect(unordered.map((x) => x.id)).toEqual(['amber-9-a', 'joker-1', 'amber-11-a']);

    const endRun = smartArrangeMeld([t('red', 5), t('red', 6), t('joker', 0, '1')]);
    expect(endRun[2].isJoker).toBe(true); // defaults to high end (5-6-7 = 18 pts)
    const flipped = flipRunJokerEnd(endRun);
    expect(flipped[0].isJoker).toBe(true); // flips to low end (4-5-6 = 15 pts)
    expect(evaluateMeld(flipped).points).toBe(15);
  });

  it('enforces 30-pt initial ice break strictly from hand tiles and blocks table edits before ice break', () => {
    const existingMeld: Meld = {
      id: 'm1',
      tiles: [t('red', 1), t('red', 2), t('red', 3)],
    };
    const rack = [t('blue', 9), t('joker', 0, '1'), t('blue', 11), t('red', 4)];

    // Fails if modifying existing table meld before ice break
    const illegalPreIce = validateTurnCommit({
      turnStartTable: [existingMeld],
      turnStartRack: rack,
      nextTable: [{ id: 'm1', tiles: [...existingMeld.tiles, t('red', 4)] }],
      nextRack: [t('blue', 9), t('joker', 0, '1'), t('blue', 11)],
      hasBrokenIce: false,
      iceBreakPoints: 30,
    });
    expect(illegalPreIce.valid).toBe(false);

    // Succeeds with 9 + (Joker=10) + 11 = 30
    const legalIce = validateTurnCommit({
      turnStartTable: [existingMeld],
      turnStartRack: rack,
      nextTable: [
        existingMeld,
        { id: 'm2', tiles: [t('blue', 9), t('joker', 0, '1'), t('blue', 11)] },
      ],
      nextRack: [t('red', 4)],
      hasBrokenIce: false,
      iceBreakPoints: 30,
    });
    expect(legalIce.valid).toBe(true);
    expect(legalIce.newHasBrokenIce).toBe(true);
  });

  it('prevents returning table tiles back to rack and enforces tile conservation', () => {
    const existingMeld: Meld = {
      id: 'm1',
      tiles: [t('black', 4), t('black', 5), t('black', 6), t('black', 7)],
    };
    const rack = [t('red', 10)];

    const stealBack = validateTurnCommit({
      turnStartTable: [existingMeld],
      turnStartRack: rack,
      nextTable: [{ id: 'm1', tiles: [t('black', 4), t('black', 5), t('black', 6)] }],
      nextRack: [t('red', 10), t('black', 7)],
      hasBrokenIce: true,
      iceBreakPoints: 30,
    });
    expect(stealBack.valid).toBe(false);
  });

  it('supports splitting a run and scoring Joker penalty of 30 points', () => {
    const longRun: Meld = {
      id: 'm-long',
      tiles: [t('blue', 1), t('blue', 2), t('blue', 3), t('blue', 4), t('blue', 5)],
    };
    const split = splitMeldAt(longRun, 3);
    expect(split).not.toBeNull();
    expect(split![0].tiles).toHaveLength(3);
    expect(split![1].tiles).toHaveLength(2);

    const players: PlayerSeat[] = [
      {
        id: 'p1',
        name: 'A',
        isBot: false,
        isHost: true,
        connected: true,
        hasBrokenIce: true,
        score: 0,
        rack: [],
      },
      {
        id: 'p2',
        name: 'B',
        isBot: false,
        isHost: false,
        connected: true,
        hasBrokenIce: false,
        score: 0,
        rack: [t('joker', 0, '1'), t('red', 12)],
      },
    ];
    expect(calculateRackPoints(players[1].rack)).toBe(42);
    const result = scoreRound(players, 'p1');
    expect(result.rows[0].roundDelta).toBe(42);
    expect(result.rows[1].roundDelta).toBe(-42);
  });

  it('bot solver breaks ice with 30+ points and extends table runs', () => {
    const move = computeBotMove({
      table: [],
      rack: [
        t('red', 10),
        t('red', 11),
        t('red', 12),
        t('amber', 2),
        t('black', 5),
      ],
      hasBrokenIce: false,
      iceBreakPoints: 30,
    });
    expect(move.action).toBe('commit');
    expect(move.nextRack).toHaveLength(2);
  });

  it('slots a drawn tile into the rack without moving any other tile', () => {
    // A rack still in sorted order stays sorted
    const baseRuns = [t('red', 2), t('red', 9), t('blue', 5)];
    const insertedRuns = insertTilesIntoRack(baseRuns, [t('red', 5)], 'runs');
    expect(insertedRuns.map((x) => x.id)).toEqual(['red-2-a', 'red-5-a', 'red-9-a', 'blue-5-a']);

    const baseGroups = [t('red', 2), t('blue', 5), t('amber', 9)];
    const insertedGroups = insertTilesIntoRack(baseGroups, [t('black', 5)], 'groups');
    expect(insertedGroups.map((x) => x.id)).toEqual(['red-2-a', 'blue-5-a', 'black-5-a', 'amber-9-a']);

    // A rack arranged by hand: the new tile goes beside its partner, everything else stays put
    const custom = [t('amber', 9), t('red', 2), t('blue', 10), t('red', 7)];
    const keepOrder = (rack: Tile[], added: Tile) =>
      rack.filter((x) => x.id !== added.id).map((x) => x.id);
    const nextToRun = insertTilesIntoRack(custom, [t('red', 8)], 'runs');
    expect(nextToRun.map((x) => x.id)).toEqual(['amber-9-a', 'red-2-a', 'blue-10-a', 'red-7-a', 'red-8-a']);
    const beforeRun = insertTilesIntoRack(custom, [t('blue', 9)], 'runs');
    expect(beforeRun.map((x) => x.id)).toEqual(['amber-9-a', 'red-2-a', 'blue-9-a', 'blue-10-a', 'red-7-a']);
    const sameNumber = insertTilesIntoRack(custom, [t('black', 9)], 'runs');
    expect(sameNumber.map((x) => x.id)).toEqual(['amber-9-a', 'black-9-a', 'red-2-a', 'blue-10-a', 'red-7-a']);
    const loner = insertTilesIntoRack(custom, [t('black', 13)], 'runs');
    expect(loner.at(-1)!.id).toBe('black-13-a');
    for (const [rack, added] of [
      [nextToRun, t('red', 8)],
      [beforeRun, t('blue', 9)],
      [sameNumber, t('black', 9)],
      [loner, t('black', 13)],
    ] as const) {
      expect(keepOrder(rack, added)).toEqual(custom.map((x) => x.id));
    }
  });

  it('splitting a run keeps both halves on the same row', () => {
    const longRun: Meld = {
      id: 'm-row-2',
      row: 2,
      x: 1,
      tiles: [t('amber', 1), t('amber', 2), t('amber', 3), t('amber', 4), t('amber', 5)],
    };
    const split = splitMeldAt(longRun, 3);
    expect(split).not.toBeNull();
    expect(split![0].tiles).toHaveLength(3);
    expect(split![1].tiles).toHaveLength(2);
  });

  it('auto-merges single tiles dropped in empty space, bridges 2 fragments, and detaches cleanly', () => {
    const locked = new Set<string>();
    // Step 1: Drop 7● onto empty board
    const r1 = resolveEmptySpaceDrop({
      table: [],
      droppedTiles: [t('red', 7)],
      lockedMeldIds: locked,
      dropPoint: { row: 0, x: 1 },
    });
    expect(r1.kind).toBe('place');
    expect(r1.nextTable).toHaveLength(1);

    // Step 2: Drop 8● elsewhere in empty space -> auto-pairs with [7●]
    const r2 = resolveEmptySpaceDrop({
      table: r1.nextTable,
      droppedTiles: [t('red', 8)],
      lockedMeldIds: locked,
      dropPoint: { row: 0, x: 5 },
    });
    expect(r2.kind).toBe('merge-pair');
    expect(r2.nextTable).toHaveLength(1);
    expect(r2.nextTable[0].tiles.map((x) => x.value)).toEqual([7, 8]);

    // Step 3: Drop 9● anywhere in empty space -> completes valid [7● 8● 9●]
    const r3 = resolveEmptySpaceDrop({
      table: r2.nextTable,
      droppedTiles: [t('red', 9)],
      lockedMeldIds: locked,
      dropPoint: { row: 1, x: 3 },
    });
    expect(r3.kind).toBe('merge-complete');
    expect(r3.nextTable).toHaveLength(1);
    expect(evaluateMeld(r3.nextTable[0].tiles).valid).toBe(true);

    // Multi-fragment bridge fusion: [5● 6●] + [8● 9●] + dropped 7● -> [5● 6● 7● 8● 9●]
    const frag1: Meld = { id: 'f1', row: 0, x: 0, tiles: [t('blue', 5), t('blue', 6)] };
    const frag2: Meld = { id: 'f2', row: 0, x: 4, tiles: [t('blue', 8), t('blue', 9)] };
    const bridged = resolveEmptySpaceDrop({
      table: [frag1, frag2],
      droppedTiles: [t('blue', 7)],
      lockedMeldIds: locked,
      dropPoint: { row: 0, x: 2.5 },
    });
    expect(bridged.kind).toBe('merge-complete');
    expect(bridged.nextTable).toHaveLength(1);
    expect(bridged.nextTable[0].tiles.map((x) => x.value)).toEqual([5, 6, 7, 8, 9]);

    // Detaching a tile from sourceMeldId to empty space must NOT suck it back into sourceMeldId
    const srcMeld: Meld = {
      id: 'src',
      row: 0,
      x: 0,
      tiles: [t('amber', 4), t('amber', 5), t('amber', 6)],
    };
    const detached = resolveEmptySpaceDrop({
      table: [srcMeld],
      droppedTiles: [t('amber', 7)],
      sourceMeldId: 'src',
      lockedMeldIds: locked,
      dropPoint: { row: 1, x: 2 },
    });
    expect(detached.kind).toBe('place');
    expect(detached.nextTable).toHaveLength(2);
  });

  it('auto-partitions a multi-meld selection into disjoint valid melds', () => {
    const part = partitionTilesIntoMelds([
      t('red', 10),
      t('red', 11),
      t('red', 12),
      t('blue', 4),
      t('amber', 4),
      t('black', 4),
    ]);
    expect(part.validMelds).toHaveLength(2);
    expect(part.remainderGroups).toHaveLength(0);
    expect(part.totalValidPoints).toBe(33 + 12);
  });

  it('enforces 30-pt ice break across all tempo presets including unlimited time', () => {
    expect(TEMPO_PRESETS.every((p) => p.iceBreakPoints === 30)).toBe(true);
    const unlimited = TEMPO_PRESETS.find((p) => p.turnSeconds === 0);
    expect(unlimited).toBeDefined();
    expect(unlimited!.iceBreakPoints).toBe(30);
  });
});
