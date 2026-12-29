import { describe, expect, it } from 'vitest';
import { evaluateMeld } from '../engine';
import {
  couldBecomeMeld,
  dropSlot,
  feltTileLimits,
  fitFelt,
  flowLayout,
  geometryForTile,
  insertionIndexAt,
  layoutTable,
  meldPxWidth,
  planInsert,
  resolveEmptySpaceDrop,
  stickyFelt,
  stickyLayout,
  tidyTableOrder,
  type FeltLayout,
} from '../table-layout';
import type { Meld, Tile } from '../types';

const t = (suit: Tile['suit'], value: number, copy = 'a'): Tile => ({
  id: suit === 'joker' ? `joker-${copy}` : `${suit}-${value}-${copy}`,
  suit,
  value: suit === 'joker' ? 0 : value,
  isJoker: suit === 'joker',
});
const vals = (tiles: Tile[]) => tiles.map((x) => (x.isJoker ? 'j' : x.value));
const run = (suit: Tile['suit'], from: number, to: number, copy = 'a'): Tile[] =>
  Array.from({ length: to - from + 1 }, (_, i) => t(suit, from + i, copy));

describe('Dropping a tile onto a meld', () => {
  const meld = (tiles: Tile[]): Meld => ({ id: 'm', tiles, row: 0, x: 0 });

  it('extends a run at either end', () => {
    expect(planInsert(meld(run('red', 3, 5)), [t('red', 6, 'b')])?.map(vals)).toEqual([[3, 4, 5, 6]]);
    expect(planInsert(meld(run('red', 3, 5)), [t('red', 2, 'b')])?.map(vals)).toEqual([[2, 3, 4, 5]]);
  });

  it('splits a run in two when it already has that number', () => {
    const plan = planInsert(meld(run('red', 3, 7)), [t('red', 5, 'b')]);
    expect(plan?.map(vals)).toEqual([
      [3, 4, 5],
      [5, 6, 7],
    ]);
    expect(plan!.every((m) => evaluateMeld(m).valid)).toBe(true);
  });

  it("refuses a split that would leave a half too short, and tiles that don't belong", () => {
    expect(planInsert(meld(run('red', 3, 6)), [t('red', 4, 'b')])).toBeNull();
    expect(planInsert(meld(run('red', 3, 6)), [t('blue', 4)])).toBeNull();
  });

  it('adds the fourth colour to a group', () => {
    const plan = planInsert(meld([t('red', 9), t('blue', 9), t('amber', 9)]), [t('black', 9)]);
    expect(plan).toHaveLength(1);
    expect(plan![0]).toHaveLength(4);
  });
});

describe('The felt flows like lines of text', () => {
  const m = (id: string, tiles: Tile[]): Meld => ({ id, tiles });
  const threes = (n: number): Meld[] =>
    Array.from({ length: n }, (_, i) => m(`m${i}`, run((['red', 'blue', 'amber', 'black'] as const)[i % 4], 1 + (i % 9), 3 + (i % 9), String(i))));

  it('fills a row left to right and wraps only when the next meld does not fit', () => {
    const g = geometryForTile(36, 350);
    const table = [m('a', run('red', 1, 6)), m('b', run('blue', 1, 4)), m('c', run('amber', 1, 3))];
    const lay = flowLayout(table, g);
    const a = lay.placements.get('a')!;
    const b = lay.placements.get('b')!;
    const c = lay.placements.get('c')!;
    expect(a).toMatchObject({ row: 0, left: 0 });
    // 6 + 4 tiles don't fit 350px at 36px tiles: b starts row 1, and c joins it there
    expect(a.width + g.meldGap + b.width).toBeGreaterThan(350);
    expect(b).toMatchObject({ row: 1, left: 0 });
    expect(c.row).toBe(1);
    for (const p of lay.placements.values()) expect(p.left + p.width).toBeLessThanOrEqual(350);
  });

  it('never leaves room on the right that the next meld would have fit in', () => {
    const g = geometryForTile(30, 340);
    const table = threes(12);
    const lay = flowLayout(table, g);
    const rows = new Map<number, Meld[]>();
    for (const t of table) {
      const r = lay.placements.get(t.id)!.row;
      rows.set(r, [...(rows.get(r) ?? []), t]);
    }
    for (let r = 0; r < lay.rows - 1; r += 1) {
      const last = rows.get(r)!.at(-1)!;
      const next = rows.get(r + 1)![0];
      const p = lay.placements.get(last.id)!;
      expect(p.left + p.width + g.meldGap + meldPxWidth(next.tiles.length, g)).toBeGreaterThan(340);
    }
  });

  it('gives a meld wider than the felt a row of its own', () => {
    const g = geometryForTile(36, 300);
    const lay = flowLayout([m('long', run('red', 1, 13)), m('s', run('blue', 1, 3))], g);
    expect(lay.placements.get('long')).toMatchObject({ row: 0, left: 0 });
    expect(lay.placements.get('s')!.row).toBe(1);
  });

  it('picks the largest tiles that keep the whole table in view', () => {
    const limits = feltTileLimits(350);
    const few = fitFelt(threes(3), 350, 400, limits);
    expect(few.tileW).toBe(limits.maxTileW);
    const many = fitFelt(threes(16), 350, 330, limits);
    expect(many.tileW).toBeLessThan(limits.maxTileW);
    expect(flowLayout(threes(16), many).heightPx).toBeLessThanOrEqual(330);
    // One size up would not fit
    expect(flowLayout(threes(16), geometryForTile(many.tileW + 1, 350)).heightPx).toBeGreaterThan(330);
  });

  it('scrolls at a readable size rather than shrinking tiles past it', () => {
    const limits = feltTileLimits(350);
    const g = fitFelt(threes(60), 350, 200, limits);
    expect(g.tileW).toBe(limits.minTileW);
    expect(g.font).toBeGreaterThanOrEqual(11.5);
  });

  it('does not grow back by a pixel or two every time a tile comes off', () => {
    const limits = feltTileLimits(350);
    const table = threes(16);
    const best = fitFelt(table, 350, 330, limits).tileW;
    expect(fitFelt(table, 350, 330, limits, best - 1).tileW).toBe(best - 1);
    expect(fitFelt(table, 350, 330, limits, best - 3).tileW).toBe(best);
    // ...but always shrinks when it has to
    expect(fitFelt(table, 350, 330, limits, best + 4).tileW).toBe(best);
  });

  it('puts a meld dropped on open felt into the order where it was dropped', () => {
    const g = geometryForTile(36, 350);
    const table = [m('a', run('red', 1, 3)), m('b', run('blue', 1, 3)), m('c', run('amber', 1, 6))];
    const laid = layoutTable(table, g);
    expect(laid.map((x) => x.row)).toEqual([0, 0, 1]);
    expect(insertionIndexAt(table, { row: 0.5, x: 0.2 }, g)).toBe(0);
    expect(insertionIndexAt(table, { row: 0.5, x: (laid[1].x ?? 0) + 0.5 }, g)).toBe(1);
    expect(insertionIndexAt(table, { row: 0.5, x: 9.5 }, g)).toBe(2);
    expect(insertionIndexAt(table, { row: 5, x: 0 }, g)).toBe(3);

    const res = resolveEmptySpaceDrop({
      table,
      droppedTiles: [t('black', 9)],
      lockedMeldIds: new Set(),
      dropPoint: { row: 0.5, x: (laid[1].x ?? 0) + 0.5 },
      felt: g,
    });
    expect(res.kind).toBe('place');
    expect(res.nextTable.map((x) => x.id).slice(0, 1)).toEqual(['a']);
    expect(res.nextTable[1].tiles[0].id).toBe('black-9-a');
    // The dashed landing outline is exactly where the meld lands
    const landed = layoutTable(res.nextTable, g)[1];
    expect(res.landingSlot).toMatchObject({ row: landed.row, x: landed.x });
  });

  it('tidies the table on request: runs by colour and number, then sets, then half-built melds', () => {
    const table = [
      m('g7', [t('red', 7), t('blue', 7), t('amber', 7)]),
      m('b4', run('blue', 4, 6)),
      m('half', [t('black', 2)]),
      m('r9', run('red', 9, 11)),
      m('r2', run('red', 2, 4)),
      m('g3', [t('red', 3, 'b'), t('blue', 3, 'b'), t('black', 3, 'b')]),
    ];
    expect(tidyTableOrder(table).map((x) => x.id)).toEqual(['r2', 'r9', 'b4', 'g3', 'g7', 'half']);
  });
});

describe('Half-built melds that a tile could grow into a set', () => {
  it('take a matching number or a neighbour in the same colour', () => {
    expect(couldBecomeMeld([t('blue', 12), t('joker', 0)])).toBe(true);
    expect(couldBecomeMeld([t('blue', 12), t('amber', 12)])).toBe(true);
    expect(couldBecomeMeld([t('red', 5), t('red', 7)])).toBe(true);
    expect(couldBecomeMeld([t('red', 5), t('red', 6), t('red', 8), t('joker', 0)])).toBe(true);
  });

  it('refuse a colour twice in a group, a number twice in a run, or two gaps', () => {
    expect(couldBecomeMeld([t('blue', 12), t('blue', 12, 'b')])).toBe(false);
    expect(couldBecomeMeld([t('red', 5), t('blue', 6)])).toBe(false);
    expect(couldBecomeMeld([t('red', 3), t('red', 7)])).toBe(false);
  });
});

describe('Nothing re-wraps while a turn is played', () => {
  const m = (id: string, tiles: Tile[]): Meld => ({ id, tiles });
  const g = geometryForTile(30, 340);
  const step = (
    before: Meld[],
    lay: FeltLayout,
    after: Meld[],
    hint: Parameters<typeof stickyLayout>[3] = null,
    reserve: Map<string, number> | null = null
  ) => stickyLayout(after, stickyFelt(before, lay), g, hint, reserve);
  const spot = (lay: FeltLayout, id: string) => {
    const p = lay.placements.get(id)!;
    return { row: p.row, left: Math.round(p.left) };
  };
  const noOverlap = (lay: FeltLayout) => {
    const all = [...lay.placements.values()];
    for (const p of all) expect(p.left + p.width).toBeLessThanOrEqual(g.widthPx + 0.5);
    for (const a of all)
      for (const b of all)
        if (a !== b && a.row === b.row) expect(a.left + a.width + g.meldGap <= b.left + 0.5 || b.left + b.width + g.meldGap <= a.left + 0.5).toBe(true);
  };
  // Row 0: a (3) + b (3) with room to spare; row 1: c (4)
  const start = [m('a', run('red', 1, 3)), m('b', run('blue', 1, 3)), m('c', run('amber', 1, 4))];

  it('lets a meld grow into the room on its right while every other meld stays put', () => {
    const lay = flowLayout(start, g);
    expect(spot(lay, 'b').row).toBe(0);
    const grown = [m('a', run('red', 1, 3)), m('b', run('blue', 1, 4)), m('c', run('amber', 1, 4))];
    const next = step(start, lay, grown);
    for (const id of ['a', 'b', 'c']) expect(spot(next, id)).toEqual(spot(lay, id));
    noOverlap(next);
  });

  it('shifts neighbours along the row when a meld grows into them, never to another row', () => {
    const lay = flowLayout(start, g);
    const grown = [m('a', run('red', 1, 5)), m('b', run('blue', 1, 3)), m('c', run('amber', 1, 4))];
    const next = step(start, lay, grown);
    expect(spot(next, 'a')).toEqual(spot(lay, 'a'));
    expect(spot(next, 'b').row).toBe(0);
    expect(spot(next, 'b').left).toBeGreaterThan(spot(lay, 'b').left);
    expect(spot(next, 'c')).toEqual(spot(lay, 'c'));
    noOverlap(next);
  });

  it('when a row truly cannot hold a grown meld, moves only its rightmost meld, to where new melds go', () => {
    const lay = flowLayout(start, g);
    const grown = [m('a', run('red', 1, 8)), m('b', run('blue', 1, 3)), m('c', run('amber', 1, 4))];
    const next = step(start, lay, grown);
    expect(spot(next, 'a')).toEqual(spot(lay, 'a'));
    expect(spot(next, 'c')).toEqual(spot(lay, 'c'));
    expect(spot(next, 'b').row).toBe(1); // after c on the last row, not a fresh row
    noOverlap(next);
  });

  it("puts an AI's new meld at the end of the last row when it has room, not on a new row", () => {
    const lay = flowLayout(start, g);
    const more = [...start, m('n', run('black', 5, 7))];
    const next = step(start, lay, more);
    expect(spot(next, 'n').row).toBe(1);
    expect(next.rows).toBe(2);
    for (const id of ['a', 'b', 'c']) expect(spot(next, id)).toEqual(spot(lay, id));
  });

  it('puts the right half of a split run beside its left half', () => {
    const before = [m('a', run('red', 1, 6)), m('c', run('amber', 1, 3))];
    const lay = flowLayout(before, g);
    const after = [m('a', run('red', 1, 3)), m('a2', run('red', 4, 6)), m('c', run('amber', 1, 3))];
    const next = step(before, lay, after);
    expect(spot(next, 'a')).toEqual(spot(lay, 'a'));
    expect(spot(next, 'a2').row).toBe(spot(lay, 'a').row);
    expect(spot(next, 'a2').left).toBeGreaterThan(spot(lay, 'a').left);
    noOverlap(next);
  });

  it('lands a meld I drop where I let go, and the dragging outline shows that same spot', () => {
    const lay = flowLayout(start, g);
    const tiles = run('black', 9, 11);
    const hintAt = { row: 1, left: 300 };
    const width = meldPxWidth(tiles.length, g);
    const outline = dropSlot(lay.placements, g, width, hintAt);
    const next = step(start, lay, [...start, m('d', tiles)], { tileIds: new Set(tiles.map((x) => x.id)), ...hintAt });
    expect(spot(next, 'd')).toEqual({ row: outline.row, left: Math.round(outline.left) });
    expect(spot(next, 'd').row).toBe(1);
    expect(spot(next, 'd').left + width).toBeLessThanOrEqual(g.widthPx);
    for (const id of ['a', 'b', 'c']) expect(spot(next, id)).toEqual(spot(lay, id));
  });

  it("places a meld an AI starts with one tile where its whole final size fits", () => {
    // Row 0 has room for one tile at its end, not for three
    const before = [m('a', run('red', 1, 4)), m('b', run('blue', 1, 4))];
    const lay = flowLayout(before, g);
    const a = lay.placements.get('a')!;
    const b = lay.placements.get('b')!;
    const tail = g.widthPx - (b.left + b.width + g.meldGap);
    expect(b.row).toBe(0);
    expect(tail).toBeGreaterThanOrEqual(meldPxWidth(1, g));
    expect(tail).toBeLessThan(meldPxWidth(3, g));
    const first = [...before, m('n', [t('black', 8)])];
    const placed = step(before, lay, first, null, new Map([['n', 3]]));
    expect(spot(placed, 'n')).toEqual({ row: 1, left: 0 });
    // ...and it never moves as it grows to its final size
    const grown = [...before, m('n', run('black', 8, 10))];
    expect(spot(stickyLayout(grown, stickyFelt(first, placed), g, null, new Map([['n', 3]])), 'n')).toEqual({ row: 1, left: 0 });
    expect(spot(placed, 'a')).toEqual({ row: a.row, left: Math.round(a.left) });
  });

  it('leaves a gap where a meld left instead of pulling the rest of the table up', () => {
    const lay = flowLayout(start, g);
    const next = step(start, lay, [start[1], start[2]]);
    expect(spot(next, 'b')).toEqual(spot(lay, 'b'));
    expect(spot(next, 'c')).toEqual(spot(lay, 'c'));
  });

  it('reads a drop point in the order the melds show on screen', () => {
    // Mid-turn a new meld sits at the end of the last row: drops read the screen, not the order
    const lay = flowLayout(start, g);
    const more = [...start, m('n', run('black', 5, 6))];
    const next = step(start, lay, more);
    const pitch = g.tileW + g.tileGap;
    const n = next.placements.get('n')!;
    // Dropping right of n's middle on its row goes right after n in the order
    const at = insertionIndexAt(more, { row: n.row + 0.5, x: (n.left + n.width) / pitch + 0.2 }, g, next.placements);
    expect(at).toBe(more.findIndex((x) => x.id === 'n') + 1);
  });
});
