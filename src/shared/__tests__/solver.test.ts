import { describe, expect, it } from 'vitest';
import { computeBotMove, playbackMs } from '../bot';
import { BOT_PACE } from '../constants';
import { createDeck, evaluateMeld, shuffleDeck, validateTurnCommit } from '../engine';
import { findBestPlay, solveMelds } from '../solver';
import type { Meld, Tile } from '../types';

const S = { r: 'red', b: 'blue', a: 'amber', k: 'black' } as const;
let copy = 0;
/** "r5" → red 5; "j" → joker. Each call makes a fresh id. */
const T = (code: string): Tile => {
  copy += 1;
  if (code === 'j') return { id: `j-${copy}`, suit: 'joker', value: 0, isJoker: true };
  const suit = S[code[0] as keyof typeof S];
  return { id: `${suit}-${code.slice(1)}-${copy}`, suit, value: Number(code.slice(1)), isJoker: false };
};
const meld = (codes: string, row = 0, x = 0): Meld => ({
  id: `m-${codes.replace(/\s/g, '')}-${copy}`,
  tiles: codes.split(' ').map(T),
  row,
  x,
});

function checkLegal(table: Meld[], rack: Tile[], s: ReturnType<typeof findBestPlay>, hasBrokenIce = true) {
  const v = validateTurnCommit({
    turnStartTable: table,
    turnStartRack: rack,
    nextTable: s.nextTable,
    nextRack: s.nextRack,
    hasBrokenIce,
    iceBreakPoints: 30,
  });
  expect(v.valid, v.reason).toBe(true);
}

const game1Table = (): Meld[] => [
  meld('r12 a12 k12'),
  meld('b10 b11 b12 b13'),
  meld('b2 b3 b4'),
  meld('r5 b5 a5'),
  meld('r6 a6 k6'),
  meld('b1 a1 k1'),
  meld('k3 k4 k5 k6 k7'),
  meld('k13 b13 a13'),
  meld('k8 k9 k10 k11'),
  meld('r3 a3 k3'),
  meld('r8 b8 a8 k8'),
  meld('a2 a3 a4'),
  meld('b5 b6 b7 b8'),
  meld('r9 a9 j'),
  meld('b4 a4 k4'),
  meld('a7 b7 r7'),
  meld('a5 a6 a7 a8 a9 a10'),
  meld('a10 a11 a12'),
  meld('r2 r3 r4'),
];

describe("The AI's move search", () => {
  it('finds the 4-meld chain that went out in game 1 (b10 + k13)', () => {
    const table = game1Table();
    const rack = [T('b10'), T('k13')];
    const t0 = performance.now();
    const s = findBestPlay({ table, rack, hasBrokenIce: true, iceBreakPoints: 30 });
    const ms = performance.now() - t0;
    expect(s.kind).toBe('play');
    expect(s.played).toHaveLength(2);
    expect(s.nextRack).toHaveLength(0);
    checkLegal(table, rack, s);
    // Only the melds the chain needs change; the rest stay exactly where they were
    expect(s.touchedMeldIds.length).toBeLessThanOrEqual(5);
    console.log(`game-1 chain: ${ms.toFixed(1)} ms, touched ${s.touchedMeldIds.length}`);
  });

  it('borrows from four-tile groups to make a run (r2 + r3 + r4)', () => {
    const table = [meld('r3 b3 a3 k3'), meld('r4 b4 a4 k4'), meld('r12 a12 k12')];
    const rack = [T('r2'), T('k13')];
    const s = findBestPlay({ table, rack, hasBrokenIce: true, iceBreakPoints: 30 });
    expect(s.kind).toBe('play');
    expect(s.played.map((t) => t.value)).toEqual([2]);
    checkLegal(table, rack, s);
    expect(s.touchedMeldIds).not.toContain(table[2].id);
  });

  it('says so when nothing can be played', () => {
    const table = [meld('r12 a12 k12'), meld('b10 b11 b12 b13')];
    const rack = [T('r2'), T('b7'), T('a5')];
    const s = findBestPlay({ table, rack, hasBrokenIce: true, iceBreakPoints: 30 });
    expect(s.kind).toBe('none');
  });

  it('before the ice break: rack only, 30+ points, most tiles', () => {
    const rack = ['r12', 'a12', 'k12', 'b7', 'b8', 'b10', 'b10', 'a6', 'a8', 'a8', 'r2', 'k1', 'k11'].map(T);
    const s = findBestPlay({ table: [], rack, hasBrokenIce: false, iceBreakPoints: 30 });
    expect(s.kind).toBe('play');
    expect(s.points).toBeGreaterThanOrEqual(30);
    checkLegal([], rack, s, false);
  });

  it('does not open with less than the ice break', () => {
    const rack = ['r2', 'r3', 'r4', 'b9', 'k1'].map(T);
    const s = findBestPlay({ table: [], rack, hasBrokenIce: false, iceBreakPoints: 30 });
    expect(s.kind).toBe('none');
  });

  it('gives up cleanly when the work budget runs out', () => {
    const table = [meld('r3 b3 a3 k3'), meld('r4 b4 a4 k4'), meld('r12 a12 k12')];
    const rack = [T('r2'), T('k13')];
    const s = findBestPlay({ table, rack, hasBrokenIce: true, iceBreakPoints: 30, budget: 1 });
    expect(s.exhausted).toBe(true);
    expect(s.kind).toBe('none');
  });

  it('uses jokers in runs and groups', () => {
    const res = solveMelds({ mandatory: [], optional: ['r5', 'j', 'r7', 'b9', 'a9'].map(T) });
    expect(res).not.toBeNull();
    for (const m of res!.melds) expect(evaluateMeld(m).valid).toBe(true);
    expect(res!.usedOptional.length).toBeGreaterThanOrEqual(3);
  });

  it('stays legal and fast on late-game tables built by real play', () => {
    let worst = 0;
    for (let game = 0; game < 6; game += 1) {
      const deck = shuffleDeck(createDeck());
      const racks = [deck.slice(0, 14), deck.slice(14, 28), deck.slice(28, 42)];
      const pool = deck.slice(42);
      const broke = [false, false, false];
      let table: Meld[] = [];
      for (let turn = 0; turn < 60 && pool.length > 0; turn += 1) {
        const p = turn % 3;
        const mv = computeBotMove({ table, rack: racks[p], hasBrokenIce: broke[p], iceBreakPoints: 30 });
        if (mv.action === 'commit') {
          table = mv.nextTable;
          racks[p] = mv.nextRack;
          broke[p] = true;
          if (racks[p].length === 0) break;
        } else {
          racks[p] = [...racks[p], pool.shift()!];
        }
        if (turn % 6 === 5) {
          const t0 = performance.now();
          const s = findBestPlay({ table, rack: racks[0], hasBrokenIce: broke[0], iceBreakPoints: 30 });
          worst = Math.max(worst, performance.now() - t0);
          if (s.kind === 'play') checkLegal(table, racks[0], s, broke[0]);
        }
      }
    }
    console.log(`worst suggestion time: ${worst.toFixed(1)} ms`);
    expect(worst).toBeLessThan(1500);
  });
});

describe('The AI plays with the search and shows its turn one tile at a time', () => {
  const commitOf = (table: Meld[], rack: Tile[], budget?: number) => {
    const mv = computeBotMove({ table, rack, hasBrokenIce: true, iceBreakPoints: 30, budget });
    expect(mv.action).toBe('commit');
    const v = validateTurnCommit({
      turnStartTable: table,
      turnStartRack: rack,
      nextTable: mv.nextTable,
      nextRack: mv.nextRack,
      hasBrokenIce: true,
      iceBreakPoints: 30,
    });
    expect(v.valid, v.reason).toBe(true);
    // The last step is the final table, the hand only ever shrinks, one tile per step
    expect(mv.steps[mv.steps.length - 1].table).toEqual(mv.nextTable);
    mv.steps.forEach((st, i) => {
      expect(st.text).not.toMatch(/undefined|NaN/);
      if (st.kind !== 'split') expect(st.placedTileIds).toHaveLength(1);
      expect(st.holdMs).toBeGreaterThanOrEqual(BOT_PACE.floor);
      if (i > 0) expect(st.rackCount).toBeLessThanOrEqual(mv.steps[i - 1].rackCount);
      // Every step's felt holds every tile exactly once (nothing vanishes mid-move)
      const onFelt = st.table.flatMap((m) => m.tiles.map((t) => t.id));
      expect(new Set(onFelt).size).toBe(onFelt.length);
    });
    expect(mv.steps[mv.steps.length - 1].rackCount).toBe(mv.nextRack.length);
    return mv;
  };
  const told = (mv: ReturnType<typeof computeBotMove>) => mv.steps.map((s) => [s.kind, s.text]);

  it('goes out with the chain from game 1, every tile it touches moved on its own', () => {
    const mv = commitOf(game1Table(), [T('b10'), T('k13')]);
    expect(mv.nextRack).toHaveLength(0);
    expect(mv.steps.length).toBeGreaterThanOrEqual(2);
  });

  it('says it extended a meld', () => {
    const mv = commitOf([meld('r3 r4 r5')], [T('r6'), T('b1')]);
    expect(told(mv)).toEqual([['extend', '把 紅 6 接到 紅 3–5']]);
  });

  it('pulls a run apart, then fits the tile in', () => {
    const mv = commitOf([meld('r3 r4 r5 r6 r7')], [T('r5'), T('b1')]);
    expect(told(mv)).toEqual([
      ['split', '拆開 紅 3–7'],
      ['place', '接上 紅 5，湊成 紅 5–7'],
    ]);
    // The halves stay in reading order
    expect(mv.nextTable.map((m) => m.tiles[0].value)).toEqual([3, 5]);
  });

  it('puts the tile in for the joker, takes the joker down, then builds with it', () => {
    const mv = commitOf([meld('r5 j r7')], [T('r6'), T('k1'), T('k2')]);
    expect(mv.nextRack).toHaveLength(0);
    expect(told(mv)).toEqual([
      ['extend', '把 紅 6 放進 紅 5–7（含百搭）'],
      ['joker', '換下百搭'],
      ['place', '接上 墨 1'],
      ['place', '接上 墨 2，湊成 墨 1–3（含百搭）'],
    ]);
  });

  it('lays its own new set down tile by tile before reworking the table', () => {
    const mv = commitOf([meld('r3 b3 a3 k3'), meld('r9 r10 r11')], [T('r2'), T('r4'), T('a7'), T('b7'), T('k7')]);
    const firstThree = mv.steps.slice(0, 3);
    expect(firstThree.map((s) => s.kind)).toEqual(['place', 'place', 'place']);
    expect(firstThree[0].text).toMatch(/^放下 . 7$/);
    expect(firstThree[2].text).toMatch(/湊成 三張 7$/);
    // Then a 3 comes off the four 3s to start 紅 2–4
    expect(mv.steps[3]).toMatchObject({ kind: 'move', text: '把 紅 3 從 四張 3 拿出來' });
    expect(mv.steps[mv.steps.length - 1].text).toBe('接上 紅 4，湊成 紅 2–4');
  });

  it('takes as long as a person would: about a second a tile, a little longer to look between plays', () => {
    const mv = commitOf([meld('r3 b3 a3 k3'), meld('r9 r10 r11')], [T('r2'), T('r4'), T('a7'), T('b7'), T('k7')]);
    const ms = playbackMs(mv.steps);
    expect(ms).toBeGreaterThan(mv.steps.length * BOT_PACE.placeNext);
    expect(ms).toBeLessThan(mv.steps.length * 2000);
  });

  it('falls back to the quick heuristic when the search would take too long', () => {
    const mv = commitOf([meld('r3 r4 r5')], [T('r6'), T('b1')], 1);
    expect(mv.nextRack).toHaveLength(1);
  });
});
