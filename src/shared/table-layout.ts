import { evaluateMeld, makeMeldId, smartArrangeMeld } from './engine';
import type { Meld, Tile } from './types';

/* ──────────────────────────────────────────────────────────────────────────
   The felt is a flow, like lines of text.

   What every player shares is the ORDER of the melds on the table. Each screen
   lays that order out for itself: rows fill left to right and wrap when the
   next meld doesn't fit, at the largest tile size that keeps the whole table
   in view. A phone and a tablet show the same table in the same reading order,
   each without wasted space on the right or melds hanging off the edge.

   `row` and `x` on a meld are only a screen's own layout (x in tile pitches),
   kept so drop logic can measure distances. They are never read as an
   instruction by another screen or by the server.
   ────────────────────────────────────────────────────────────────────────── */

/** Every size on the felt, derived from one tile width so the table scales as a whole */
export interface FeltGeometry {
  /** Usable width of the felt in px */
  widthPx: number;
  tileW: number;
  tileH: number;
  /** Space between two tiles in a meld */
  tileGap: number;
  /** A meld tray's padding (inside its 1px border) */
  trayPad: number;
  /** Space between two melds on a row */
  meldGap: number;
  /** Space between rows: room for a meld's label and its 放入 button */
  rowGap: number;
  /** Room above the first row for the same */
  topPad: number;
  font: number;
  pip: number;
  /** Tile corner radius: smaller tiles get tighter corners so they don't turn into pills */
  radius: number;
}

const TRAY_BORDER = 1;

export function geometryForTile(tileW: number, widthPx: number): FeltGeometry {
  const w = Math.max(14, Math.round(tileW));
  return {
    widthPx,
    tileW: w,
    tileH: Math.round(w * 1.36),
    tileGap: Math.max(2, Math.round(w * 0.09)),
    trayPad: Math.max(3, Math.round(w * 0.1)),
    meldGap: Math.max(8, Math.round(w * 0.3)),
    rowGap: Math.max(12, Math.round(w * 0.34)),
    topPad: 12,
    font: Math.round(w * 4.9) / 10,
    pip: Math.round(w * 2.65) / 10,
    radius: Math.max(6, Math.min(10, Math.round(w * 0.25))),
  };
}

/** Before a screen has measured its felt (and on the server): a phone-sized felt */
export const DEFAULT_FELT: FeltGeometry = geometryForTile(36, 350);

export function meldPxWidth(count: number, g: FeltGeometry): number {
  const n = Math.max(1, count);
  return n * g.tileW + (n - 1) * g.tileGap + 2 * (g.trayPad + TRAY_BORDER);
}

export function meldPxHeight(g: FeltGeometry): number {
  return g.tileH + 2 * (g.trayPad + TRAY_BORDER);
}

export function rowPitch(g: FeltGeometry): number {
  return meldPxHeight(g) + g.rowGap;
}

/** One tile plus the gap after it: the unit `x` is measured in */
export function tilePitch(g: FeltGeometry): number {
  return g.tileW + g.tileGap;
}

/** A meld's width in tile pitches */
export function meldWidthUnits(count: number, g: FeltGeometry = DEFAULT_FELT): number {
  return meldPxWidth(count, g) / tilePitch(g);
}

export interface MeldPlacement {
  row: number;
  left: number;
  top: number;
  width: number;
}

export interface FeltLayout {
  placements: Map<string, MeldPlacement>;
  rows: number;
  /** Height of everything on the felt, labels included */
  heightPx: number;
}

/**
 * Lays the table out in its order: fill a row, wrap when the next meld doesn't fit.
 * `slackPx` keeps that much room free at the end of a row that has more than one meld, so
 * melds can grow during a turn without anything changing rows (see stickyLayout).
 */
export function flowLayout(table: Meld[], g: FeltGeometry, slackPx = 0): FeltLayout {
  const placements = new Map<string, MeldPlacement>();
  const pitch = rowPitch(g);
  let row = 0;
  let x = 0;
  let placedAny = false;
  for (const m of table) {
    if (m.tiles.length === 0) continue;
    const width = meldPxWidth(m.tiles.length, g);
    if (placedAny && x > 0 && x + width > g.widthPx - slackPx + 0.5) {
      row += 1;
      x = 0;
    }
    placements.set(m.id, { row, left: x, top: g.topPad + row * pitch, width });
    x += width + g.meldGap;
    placedAny = true;
  }
  const rows = placedAny ? row + 1 : 0;
  return {
    placements,
    rows,
    heightPx: rows === 0 ? 0 : g.topPad + rows * pitch - g.rowGap + 6,
  };
}

/** The table as this screen lays it out: every meld gets its row and x (in tile pitches) */
export function layoutTable(table: Meld[], g: FeltGeometry = DEFAULT_FELT): Meld[] {
  const lay = flowLayout(table, g);
  const pitch = tilePitch(g);
  return table
    .filter((m) => m.tiles.length > 0)
    .map((m) => {
      const p = lay.placements.get(m.id)!;
      return { ...m, row: p.row, x: p.left / pitch };
    });
}

/* --------------------------------------------------------------------------
   Sticky layout: nothing re-wraps while someone is playing.

   The flow above is the tidy layout. It is laid out once per turn, when the turn changes
   hands (and on 整理牌面 or when the screen changes size). While a turn is being played,
   by me, an AI or another player, every change keeps the melds that are already on the
   felt where they are:
   - a meld that grows takes free space on its right. If the row is short of room, its
     neighbours on that row shift along. Only when the row can't hold it at all does the
     rightmost meld of that row go elsewhere: to where new melds go.
   - a meld that shrinks or leaves keeps its place, or leaves a gap;
   - a new meld goes where it was dropped (my drops), beside the meld it came out of (a
     run split in two, tiles pulled out of a set) if that row has room, or else where the
     flow puts new melds: the end of the last row, any gap with room, a new row last.
   The tile size stays put too: a table that outgrows the felt scrolls until the turn ends.
   -------------------------------------------------------------------------- */

/** What the next sticky step needs from the last one */
export interface StickyFelt {
  layout: FeltLayout;
  /** Which meld each tile on the felt sat in */
  tileHome: Map<string, string>;
}

/** Where I let go of tiles on open felt, so the meld they make lands there */
export interface DropHint {
  tileIds: Set<string>;
  /** Row index under the point */
  row: number;
  /** Point's x in px */
  left: number;
}

export function stickyFelt(table: Meld[], layout: FeltLayout): StickyFelt {
  const tileHome = new Map<string, string>();
  for (const m of table) for (const t of m.tiles) tileHome.set(t.id, m.id);
  return { layout, tileHome };
}

interface Slot {
  id: string;
  left: number;
  width: number;
}

function rowsOf(placements: Map<string, MeldPlacement>, keep?: (id: string) => boolean): Slot[][] {
  const rows: Slot[][] = [];
  const sorted = [...placements.entries()]
    .filter(([id]) => !keep || keep(id))
    .sort((a, b) => a[1].row - b[1].row || a[1].left - b[1].left);
  for (const [id, p] of sorted) {
    while (rows.length <= p.row) rows.push([]);
    rows[p.row].push({ id, left: p.left, width: p.width });
  }
  return rows;
}

/** Free spans on a row: a meld fits at [start, end - width] and goes in at `index` */
function freeSpans(row: Slot[], g: FeltGeometry): Array<{ start: number; end: number; index: number }> {
  const spans: Array<{ start: number; end: number; index: number }> = [];
  let start = 0;
  row.forEach((s, i) => {
    spans.push({ start, end: s.left - g.meldGap, index: i });
    start = s.left + s.width + g.meldGap;
  });
  spans.push({ start, end: g.widthPx, index: row.length });
  return spans;
}

/** Puts `slot` in a free span of `row` without moving anything: the first, or the one nearest `nearX` */
function fitInRow(row: Slot[], slot: Slot, g: FeltGeometry, nearX?: number): Slot | null {
  let best: { index: number; left: number; d: number } | null = null;
  for (const sp of freeSpans(row, g)) {
    if (sp.end - sp.start < slot.width - 0.5) continue;
    const left =
      nearX === undefined
        ? sp.start
        : Math.min(Math.max(nearX - slot.width / 2, sp.start), sp.end - slot.width);
    const d = nearX === undefined ? 0 : Math.abs(left + slot.width / 2 - nearX);
    if (!best || d < best.d) best = { index: sp.index, left, d };
    if (nearX === undefined) break;
  }
  if (!best) return null;
  const placed = { ...slot, left: Math.max(0, best.left) };
  row.splice(best.index, 0, placed);
  return placed;
}

/** Where the flow puts a new meld: the end of the last row, else any gap with room, else a new row */
function appendSlot(rows: Slot[][], slot: Slot, g: FeltGeometry): { row: number; slot: Slot } {
  let lastRow = rows.length - 1;
  while (lastRow >= 0 && rows[lastRow].length === 0) lastRow -= 1;
  if (lastRow >= 0) {
    const row = rows[lastRow];
    const tail = row[row.length - 1];
    const start = tail.left + tail.width + g.meldGap;
    if (start + slot.width <= g.widthPx + 0.5) {
      const placed = { ...slot, left: start };
      row.push(placed);
      return { row: lastRow, slot: placed };
    }
  }
  for (let r = 0; r < rows.length; r += 1) {
    const placed = fitInRow(rows[r], slot, g);
    if (placed) return { row: r, slot: placed };
  }
  const placed = { ...slot, left: 0 };
  rows.push([placed]);
  return { row: rows.length - 1, slot: placed };
}

/**
 * Clears overlaps on a row with the least movement: shift right what overlaps, then pull
 * back from the right edge what sticks out. What the row still can't hold comes off its
 * right end, rightmost first.
 */
function settleRow(row: Slot[], g: FeltGeometry): Slot[] {
  const off: Slot[] = [];
  for (;;) {
    const lefts = row.map((s) => s.left);
    for (let i = 0; i < row.length; i += 1) {
      const min = i === 0 ? 0 : lefts[i - 1] + row[i - 1].width + g.meldGap;
      if (lefts[i] < min) lefts[i] = min;
    }
    for (let i = row.length - 1; i >= 0; i -= 1) {
      const max = (i === row.length - 1 ? g.widthPx : lefts[i + 1] - g.meldGap) - row[i].width;
      if (lefts[i] > max) lefts[i] = max;
    }
    if (row.length <= 1 || lefts[0] >= -0.5) {
      row.forEach((s, i) => {
        s.left = Math.max(0, lefts[i]);
      });
      return off;
    }
    off.unshift(row.pop()!);
  }
}

function layoutFromRows(rows: Slot[][], g: FeltGeometry): FeltLayout {
  const placements = new Map<string, MeldPlacement>();
  const pitch = rowPitch(g);
  let used = 0;
  rows.forEach((row, r) => {
    for (const s of row) {
      placements.set(s.id, { row: r, left: s.left, top: g.topPad + r * pitch, width: s.width });
    }
    if (row.length > 0) used = r + 1;
  });
  return { placements, rows: used, heightPx: used === 0 ? 0 : g.topPad + used * pitch - g.rowGap + 6 };
}

/** The meld most of this meld's felt tiles came from, in the last layout */
function cameFrom(m: Meld, tileHome: Map<string, string>): string | null {
  const counts = new Map<string, number>();
  for (const t of m.tiles) {
    const home = tileHome.get(t.id);
    if (home && home !== m.id) counts.set(home, (counts.get(home) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestN = 0;
  for (const [id, n] of counts) {
    if (n > bestN) {
      best = id;
      bestN = n;
    }
  }
  return best;
}

/**
 * The table laid out as a change to `prev`: see the note above. No `prev`: the tidy flow.
 * `reserve` (meld id → tiles) makes room for the size a meld is about to reach: an AI's turn
 * is known in advance, so a meld it starts with one tile is placed where all of it will fit.
 */
export function stickyLayout(
  table: Meld[],
  prev: StickyFelt | null,
  g: FeltGeometry,
  hint: DropHint | null = null,
  reserve: Map<string, number> | null = null
): FeltLayout {
  if (!prev) return flowLayout(table, g);
  const live = table.filter((m) => m.tiles.length > 0);
  const byId = new Map(live.map((m) => [m.id, m]));
  const widthOf = (m: Meld) => meldPxWidth(Math.max(m.tiles.length, reserve?.get(m.id) ?? 0), g);

  // 1. Melds already on the felt keep their row and their left edge
  const rows = rowsOf(prev.layout.placements, (id) => byId.has(id));
  for (const row of rows) for (const s of row) s.width = widthOf(byId.get(s.id)!);

  // 2. New melds, in the table's order
  for (const m of live) {
    if (prev.layout.placements.has(m.id)) continue;
    const slot: Slot = { id: m.id, left: 0, width: widthOf(m) };

    // a) I dropped these tiles at a point: there, as near as the row has room, else where
    //    new melds go (the same answer the landing outline gave while dragging)
    if (hint && m.tiles.some((t) => hint.tileIds.has(t.id))) {
      if (hint.row < rows.length) {
        if (!fitInRow(rows[hint.row], slot, g, hint.left)) appendSlot(rows, slot, g);
      } else {
        const left = Math.min(Math.max(0, hint.left - slot.width / 2), Math.max(0, g.widthPx - slot.width));
        rows.push([{ ...slot, left }]);
      }
      continue;
    }

    // b) Made out of a meld's tiles: right beside it, if its row can make room without
    //    sending anything to another row
    const source = cameFrom(m, prev.tileHome);
    if (source) {
      const r = rows.findIndex((row) => row.some((s) => s.id === source));
      if (r !== -1) {
        const trial = rows[r].map((s) => ({ ...s }));
        const i = trial.findIndex((s) => s.id === source);
        trial.splice(i + 1, 0, { ...slot, left: trial[i].left + trial[i].width + g.meldGap });
        if (settleRow(trial, g).length === 0) {
          rows[r] = trial;
          continue;
        }
      } else {
        const was = prev.layout.placements.get(source);
        if (was && was.row < rows.length && fitInRow(rows[was.row], slot, g, was.left + slot.width / 2)) continue;
      }
    }

    // c) Where the flow puts new melds
    appendSlot(rows, slot, g);
  }

  // 3. Rows that grew past the edge make room; what they can't hold goes where new melds go
  const off: Slot[] = [];
  for (const row of rows) off.push(...settleRow(row, g));
  for (const s of off) appendSlot(rows, s, g);

  return layoutFromRows(rows, g);
}

/**
 * Where a new meld `width` px wide would land if I let go at `hint` (row index, x px) on
 * this layout: the same rule the sticky layout uses for a drop.
 */
export function dropSlot(
  placements: Map<string, MeldPlacement>,
  g: FeltGeometry,
  width: number,
  hint: { row: number; left: number }
): { row: number; left: number } {
  const rows = rowsOf(placements);
  const slot: Slot = { id: '__landing__', left: 0, width };
  if (hint.row >= rows.length) {
    return {
      row: rows.length,
      left: Math.min(Math.max(0, hint.left - width / 2), Math.max(0, g.widthPx - width)),
    };
  }
  const near = fitInRow(rows[hint.row], slot, g, hint.left);
  if (near) return { row: hint.row, left: near.left };
  const at = appendSlot(rows, slot, g);
  return { row: at.row, left: at.slot.left };
}

/** Melds with this screen's row and x (tile pitches): from `placements` when given, else the flow */
export function positionTable(
  table: Meld[],
  g: FeltGeometry,
  placements?: Map<string, MeldPlacement> | null
): Meld[] {
  if (!placements) return layoutTable(table, g);
  const pitch = tilePitch(g);
  const out: Meld[] = [];
  for (const m of table) {
    if (m.tiles.length === 0) continue;
    const p = placements.get(m.id);
    if (p) {
      out.push({ ...m, row: p.row, x: p.left / pitch });
    } else {
      // Not laid out yet (the right half of a run just pulled apart): right after the meld before it
      const before = out[out.length - 1];
      out.push({
        ...m,
        row: before?.row ?? 0,
        x: before ? (before.x ?? 0) + meldWidthUnits(before.tiles.length, g) + g.meldGap / pitch : 0,
      });
    }
  }
  return out;
}

/** Largest and smallest comfortable tile widths for a felt this wide */
export function feltTileLimits(widthPx: number, compact = false): { maxTileW: number; minTileW: number } {
  const narrow = widthPx < 560;
  const wide = widthPx >= 900;
  let maxTileW = narrow ? 38 : wide ? 50 : 46;
  // Below ~24px a numeral drops under 12px: past that the felt scrolls instead of shrinking
  let minTileW = narrow ? 24 : 28;
  if (compact) {
    maxTileW = Math.round(maxTileW * 0.86);
    minTileW -= 2;
  }
  return { maxTileW, minTileW };
}

/**
 * The tile size for this table on this felt: the largest that shows every meld without
 * scrolling, never below the readable minimum (past that the felt scrolls). The longest
 * meld always fits across. `prevTileW` adds a little stickiness: the table doesn't grow
 * back by a pixel or two every time a tile comes off, only shrinks when it must.
 */
export function fitFelt(
  table: Meld[],
  widthPx: number,
  heightPx: number,
  limits: { maxTileW: number; minTileW: number },
  prevTileW?: number,
  /** Room to keep free at row ends, in tile pitches (as the flow will be laid out) */
  slackTiles = 0
): FeltGeometry {
  const sizes = table.filter((m) => m.tiles.length > 0).map((m) => m.tiles.length);
  const widest = sizes.length > 0 ? Math.max(...sizes) : 1;
  const acrossOk = (w: number) => meldPxWidth(widest, geometryForTile(w, widthPx)) <= widthPx;
  const fits = (w: number) => {
    const g = geometryForTile(w, widthPx);
    return acrossOk(w) && flowLayout(table, g, slackTiles * tilePitch(g)).heightPx <= heightPx;
  };

  let best: number | null = null;
  for (let w = limits.maxTileW; w >= limits.minTileW; w -= 1) {
    if (fits(w)) {
      best = w;
      break;
    }
  }
  if (best === null) {
    // Too much for one screen: scroll at the readable minimum, the longest meld still across
    let w = limits.minTileW;
    while (w > 16 && !acrossOk(w)) w -= 1;
    best = w;
  } else if (
    prevTileW !== undefined &&
    prevTileW < best &&
    best - prevTileW <= 2 &&
    prevTileW >= limits.minTileW &&
    fits(prevTileW)
  ) {
    best = prevTileW;
  }
  return geometryForTile(best, widthPx);
}

/** Where a meld dropped at `pt` goes in a positioned table's order: right after the meld that reads last before the point */
function readingInsertIndex(laid: Meld[], pt: { row: number; x: number }, g: FeltGeometry): number {
  const r = Math.floor(pt.row);
  let at = 0;
  let bestKey = -Infinity;
  laid.forEach((m, i) => {
    const mr = m.row ?? 0;
    const start = m.x ?? 0;
    const mid = start + meldWidthUnits(m.tiles.length, g) / 2;
    if (mr < r || (mr === r && mid <= pt.x)) {
      const key = mr * 1e6 + start;
      if (key > bestKey) {
        bestKey = key;
        at = i + 1;
      }
    }
  });
  return at;
}

/**
 * Where a meld dropped at `pt` (row, x in tile pitches on this screen's layout) goes in the
 * table's order: right after the meld that reads last before the point (rows top to bottom,
 * left to right), at the start if none does.
 */
export function insertionIndexAt(
  table: Meld[],
  pt: { row: number; x: number },
  g: FeltGeometry = DEFAULT_FELT,
  placements?: Map<string, MeldPlacement> | null
): number {
  return readingInsertIndex(positionTable(table, g, placements), pt, g);
}

/**
 * The table's melds in a reading order that is easy to scan: runs by colour and starting
 * number, then sets of one number from low to high, melds still being built last.
 * Only on request (整理牌面): otherwise melds keep the order they were played in.
 */
export function tidyTableOrder(table: Meld[]): Meld[] {
  const suitOrder: Record<string, number> = { red: 0, blue: 1, amber: 2, black: 3, joker: 4 };
  const keyed = table
    .filter((m) => m.tiles.length > 0)
    .map((m, i) => {
      const ev = evaluateMeld(m.tiles);
      const real = m.tiles.find((t) => !t.isJoker);
      if (!ev.valid || !real) return { m, i, k: [2, 0, 0] };
      if (ev.kind === 'run') return { m, i, k: [0, suitOrder[real.suit] ?? 9, ev.resolvedValues[0]] };
      return { m, i, k: [1, real.value, 0] };
    });
  keyed.sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.k[2] - b.k[2] || a.i - b.i);
  return keyed.map((x) => x.m);
}

/**
 * A run, or a run still being built: one suit, no value twice. Groups and mixed piles are not.
 */
export function isRunLike(tiles: Tile[]): boolean {
  const ev = evaluateMeld(tiles);
  if (ev.valid) return ev.kind === 'run';
  const real = tiles.filter((t) => !t.isJoker);
  if (real.length < 2) return false;
  if (!real.every((t) => t.suit === real[0].suit)) return false;
  return new Set(real.map((t) => t.value)).size === real.length;
}

export interface TileRemoval {
  table: Meld[];
  tile: Tile | null;
  sourceMeldId: string | null;
  /** When the tile came out of the middle of a run: the id of the new right-hand half */
  splitRightId: string | null;
}

/**
 * Takes one tile off the felt. Pulling a tile out of the middle of a run leaves two runs,
 * the way it would on a real table: the left half keeps the meld, the right half follows
 * it straight after in the table's order.
 */
export function removeTileFromTable(table: Meld[], tileId: string): TileRemoval {
  const next: Meld[] = [];
  let tile: Tile | null = null;
  let sourceMeldId: string | null = null;
  let splitRightId: string | null = null;

  for (const m of table) {
    const idx: number = tile ? -1 : m.tiles.findIndex((t) => t.id === tileId);
    if (idx === -1) {
      next.push(m);
      continue;
    }
    tile = m.tiles[idx];
    sourceMeldId = m.id;
    const inMiddle = idx > 0 && idx < m.tiles.length - 1;
    if (inMiddle && isRunLike(m.tiles)) {
      splitRightId = makeMeldId();
      next.push({ ...m, tiles: m.tiles.slice(0, idx) });
      next.push({ id: splitRightId, tiles: m.tiles.slice(idx + 1) });
    } else {
      const tiles = m.tiles.slice();
      tiles.splice(idx, 1);
      if (tiles.length > 0) next.push({ ...m, tiles });
    }
  }

  return { table: tile ? next : table, tile, sourceMeldId, splitRightId };
}

/**
 * What adding `tiles` to `meld` makes: one meld when they simply fit, or, for a single tile
 * whose number a run already has, the run split in two at that number with the new tile
 * starting the right half (紅 3–7 + 紅 5 → 紅 3–5、紅 5–7). Null when neither is a valid set.
 */
export function planInsert(meld: Meld, tiles: Tile[]): Tile[][] | null {
  if (tiles.length === 0) return null;
  const combined = smartArrangeMeld([...meld.tiles, ...tiles]);
  if (evaluateMeld(combined).valid) return [combined];
  if (tiles.length !== 1 || tiles[0].isJoker) return null;
  const tile = tiles[0];
  const ev = evaluateMeld(meld.tiles);
  if (!ev.valid || ev.kind !== 'run') return null;
  const runSuit = meld.tiles.find((t) => !t.isJoker)?.suit;
  if (runSuit !== tile.suit) return null;
  const at = ev.resolvedValues.indexOf(tile.value);
  if (at === -1) return null;
  const left = meld.tiles.slice(0, at + 1);
  const rightHalf = [tile, ...meld.tiles.slice(at + 1)];
  if (!evaluateMeld(left).valid || !evaluateMeld(rightHalf).valid) return null;
  return [left, rightHalf];
}

/**
 * A meld still being built (fewer than three tiles, or not yet a set) that these tiles could
 * grow into a set: a partial group (one number, no colour twice) or a partial run (one colour,
 * no number twice, at most one gap more than the jokers can fill).
 */
export function couldBecomeMeld(tiles: Tile[]): boolean {
  if (tiles.length === 0 || tiles.length > 13) return false;
  if (evaluateMeld(smartArrangeMeld(tiles)).valid) return true;
  const real = tiles.filter((t) => !t.isJoker);
  const jokers = tiles.length - real.length;
  if (real.length === 0) return tiles.length <= 2;
  const distinctSuits = new Set(real.map((t) => t.suit)).size === real.length;
  if (real.every((t) => t.value === real[0].value) && distinctSuits && tiles.length <= 4) return true;
  if (!real.every((t) => t.suit === real[0].suit)) return false;
  const values = real.map((t) => t.value).sort((a, b) => a - b);
  if (new Set(values).size !== values.length) return false;
  const missing = values[values.length - 1] - values[0] + 1 - values.length;
  return missing <= jokers + 1;
}

/**
 * Applies a plan from planInsert to the table: the target keeps its id and place (first half),
 * a second half follows it straight after in the table's order.
 */
export function applyInsertPlan(table: Meld[], targetId: string, plan: Tile[][]): Meld[] {
  const next: Meld[] = [];
  for (const m of table) {
    if (m.id !== targetId) {
      next.push(m);
      continue;
    }
    next.push({ ...m, tiles: plan[0] });
    if (plan[1]) next.push({ id: makeMeldId(), tiles: plan[1] });
  }
  return next;
}

/** True when 2 tiles form a natural staging pair (adjacent/gap-1 same-suit, same-number diff-suit, or joker). */
export function areTwoTilesNaturalPair(a: Tile, b: Tile): { match: boolean; priority: number } {
  if (a.isJoker && b.isJoker) return { match: false, priority: 99 };
  if (a.isJoker || b.isJoker) return { match: true, priority: 3 };
  if (a.value === b.value && a.suit !== b.suit) return { match: true, priority: 1 };
  if (a.suit === b.suit) {
    const diff = Math.abs(a.value - b.value);
    if (diff === 1) return { match: true, priority: 1 };
    if (diff === 2) return { match: true, priority: 2 };
  }
  return { match: false, priority: 99 };
}

/**
 * Automatically partitions an arbitrary multi-tile selection (e.g. 6 tiles forming 2 melds)
 * into maximal disjoint valid 3+ melds plus natural 2-tile staging pairs / singletons.
 */
export function partitionTilesIntoMelds(tiles: Tile[]): {
  validMelds: Tile[][];
  remainderGroups: Tile[][];
  totalValidPoints: number;
} {
  if (tiles.length === 0) {
    return { validMelds: [], remainderGroups: [], totalValidPoints: 0 };
  }

  const singleArranged = smartArrangeMeld(tiles);
  const singleEval = evaluateMeld(singleArranged);
  if (singleEval.valid) {
    return {
      validMelds: [singleArranged],
      remainderGroups: [],
      totalValidPoints: singleEval.points,
    };
  }

  // Generate candidate valid 3+ subsets from tiles
  const candidates: Array<{ tiles: Tile[]; points: number }> = [];
  const jokers = tiles.filter((t) => t.isJoker);
  const nonJokers = tiles.filter((t) => !t.isJoker);

  // Group candidates by value
  const byVal = new Map<number, Tile[]>();
  for (const t of nonJokers) {
    const list = byVal.get(t.value);
    if (list) list.push(t);
    else byVal.set(t.value, [t]);
  }
  for (const [, valTiles] of byVal.entries()) {
    const bySuit = new Map<string, Tile>();
    for (const t of valTiles) {
      if (!bySuit.has(t.suit)) bySuit.set(t.suit, t);
    }
    const uniq = Array.from(bySuit.values());
    if (uniq.length >= 3) {
      const arr = smartArrangeMeld(uniq);
      const ev = evaluateMeld(arr);
      if (ev.valid) candidates.push({ tiles: arr, points: ev.points });
      if (uniq.length === 4) {
        for (let skip = 0; skip < 4; skip += 1) {
          const sub = smartArrangeMeld(uniq.filter((_, i) => i !== skip));
          const subEv = evaluateMeld(sub);
          if (subEv.valid) candidates.push({ tiles: sub, points: subEv.points });
        }
      }
    } else if (uniq.length === 2 && jokers.length > 0) {
      for (const j of jokers) {
        const arr = smartArrangeMeld([...uniq, j]);
        const ev = evaluateMeld(arr);
        if (ev.valid) candidates.push({ tiles: arr, points: ev.points });
      }
    }
  }

  // Run candidates by suit
  for (const suit of ['red', 'blue', 'amber', 'black'] as const) {
    const suitTiles = nonJokers.filter((t) => t.suit === suit);
    const byNum = new Map<number, Tile>();
    for (const t of suitTiles) {
      if (!byNum.has(t.value)) byNum.set(t.value, t);
    }
    const sorted = Array.from(byNum.values()).sort((a, b) => a.value - b.value);

    // Pure runs
    for (let i = 0; i < sorted.length; i += 1) {
      const seq: Tile[] = [sorted[i]];
      for (let j = i + 1; j < sorted.length; j += 1) {
        if (sorted[j].value !== sorted[j - 1].value + 1) break;
        seq.push(sorted[j]);
        if (seq.length >= 3) {
          const ev = evaluateMeld(seq);
          if (ev.valid) candidates.push({ tiles: seq.slice(), points: ev.points });
        }
      }
    }

    // Runs with 1 joker
    if (jokers.length > 0) {
      for (let i = 0; i < sorted.length; i += 1) {
        for (let j = i + 1; j < sorted.length; j += 1) {
          const slice = sorted.slice(i, j + 1);
          const span = slice[slice.length - 1].value - slice[0].value + 1;
          if (span - slice.length <= 1 && slice.length + 1 >= 3 && slice.length + 1 <= 13) {
            const arr = smartArrangeMeld([...slice, jokers[0]]);
            const ev = evaluateMeld(arr);
            if (ev.valid) candidates.push({ tiles: arr, points: ev.points });
          }
        }
      }
    }
  }

  // Deduplicate exact ID sets & pick maximal disjoint partition
  const seen = new Set<string>();
  const unique: Array<{ tiles: Tile[]; points: number }> = [];
  candidates
    .sort((a, b) => b.tiles.length - a.tiles.length || b.points - a.points)
    .forEach((c) => {
      const key = c.tiles
        .map((t) => t.id)
        .sort()
        .join('|');
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(c);
      }
    });

  let bestChosen: Array<{ tiles: Tile[]; points: number }> = [];
  let bestScore = -1;

  function dfs(
    idx: number,
    used: Set<string>,
    cur: Array<{ tiles: Tile[]; points: number }>,
    score: number
  ) {
    if (score > bestScore) {
      bestScore = score;
      bestChosen = cur.slice();
    }
    for (let i = idx; i < Math.min(unique.length, 24); i += 1) {
      const cand = unique[i];
      if (cand.tiles.some((t) => used.has(t.id))) continue;
      cand.tiles.forEach((t) => used.add(t.id));
      cur.push(cand);
      dfs(i + 1, used, cur, score + cand.tiles.length * 100 + cand.points);
      cur.pop();
      cand.tiles.forEach((t) => used.delete(t.id));
    }
  }

  dfs(0, new Set(), [], 0);

  const usedIds = new Set(bestChosen.flatMap((c) => c.tiles.map((t) => t.id)));
  const leftovers = tiles.filter((t) => !usedIds.has(t.id));
  const remainderGroups: Tile[][] = [];
  const paired = new Set<string>();

  for (let i = 0; i < leftovers.length; i += 1) {
    const a = leftovers[i];
    if (paired.has(a.id)) continue;
    let bestPartner: Tile | null = null;
    let bestPri = 99;
    for (let j = i + 1; j < leftovers.length; j += 1) {
      const b = leftovers[j];
      if (paired.has(b.id)) continue;
      const res = areTwoTilesNaturalPair(a, b);
      if (res.match && res.priority < bestPri) {
        bestPri = res.priority;
        bestPartner = b;
      }
    }
    if (bestPartner) {
      paired.add(a.id);
      paired.add(bestPartner.id);
      remainderGroups.push(smartArrangeMeld([a, bestPartner]));
    } else {
      paired.add(a.id);
      remainderGroups.push([a]);
    }
  }

  return {
    validMelds: bestChosen.map((c) => c.tiles),
    remainderGroups,
    totalValidPoints: bestChosen.reduce((s, c) => s + c.points, 0),
  };
}

export interface DropResolution {
  kind: 'merge-complete' | 'merge-pair' | 'partition-place' | 'place';
  targetMeldIds: string[];
  nextTable: Meld[];
  previewLabel?: string;
  /** Where a new meld will land on this screen (row, x in tile pitches) */
  landingSlot?: { row: number; x: number; widthUnits: number };
}

function distToMeld(m: Meld, pt: { row: number; x: number } | null | undefined, g: FeltGeometry): number {
  if (!pt) return 0;
  const rowDiff = Math.abs((m.row ?? 0) + 0.5 - pt.row) * 1.4;
  const start = m.x ?? 0;
  const end = start + meldWidthUnits(m.tiles.length, g);
  const dx = pt.x < start ? start - pt.x : pt.x > end ? pt.x - end : 0;
  return Math.hypot(dx, rowDiff);
}

function withTiles(table: Meld[], id: string, tiles: Tile[]): Meld[] {
  return table.map((m) => (m.id === id ? { ...m, tiles } : m));
}

/**
 * Where dropped tiles go when they land on the felt rather than on a meld:
 * 1. Two half-built melds + the tiles make one set: they join up.
 * 2. One half-built meld + the tiles make a set: they finish it.
 * 3. Dropped right beside a set they extend: they join it.
 * 4. One tile next to a natural partner (7 next to 8, 7 next to another 7): a pair to build on.
 * 5. Otherwise a new meld (or several, when the tiles hold more than one set), placed in the
 *    table's order where they were dropped, or at the end.
 * `dropPoint` is in this screen's layout (row, x in tile pitches); `felt` is that layout.
 */
export function resolveEmptySpaceDrop(params: {
  table: Meld[];
  droppedTiles: Tile[];
  sourceMeldId?: string | null;
  /** Other melds the tile just came out of (the right half of a run it was pulled from) */
  extraSourceMeldIds?: string[];
  lockedMeldIds: Set<string>;
  dropPoint?: { row: number; x: number } | null;
  felt?: FeltGeometry;
  /** This screen's layout, when it isn't the tidy flow (mid-turn the felt is sticky) */
  placements?: Map<string, MeldPlacement> | null;
}): DropResolution {
  const {
    table,
    droppedTiles,
    sourceMeldId = null,
    extraSourceMeldIds = [],
    lockedMeldIds,
    dropPoint = null,
    felt = DEFAULT_FELT,
    placements = null,
  } = params;

  const baseTable = positionTable(table, felt, placements);
  const editableMelds = baseTable.filter(
    (m) =>
      m.tiles.length > 0 &&
      !lockedMeldIds.has(m.id) &&
      m.id !== sourceMeldId &&
      !extraSourceMeldIds.includes(m.id)
  );

  const incompleteMelds = editableMelds.filter((m) => !evaluateMeld(m.tiles).valid);

  // Layer 1: two half-built melds + dropped tile(s) -> one set
  let bestBridge: { anchor: Meld; absorbed: Meld; arranged: Tile[]; points: number; dist: number } | null = null;
  for (let i = 0; i < incompleteMelds.length; i += 1) {
    for (let j = i + 1; j < incompleteMelds.length; j += 1) {
      const m1 = incompleteMelds[i];
      const m2 = incompleteMelds[j];
      if (m1.tiles.length + m2.tiles.length + droppedTiles.length > 13) continue;
      const combined = smartArrangeMeld([...m1.tiles, ...m2.tiles, ...droppedTiles]);
      const ev = evaluateMeld(combined);
      if (!ev.valid) continue;
      const d1 = distToMeld(m1, dropPoint, felt);
      const d2 = distToMeld(m2, dropPoint, felt);
      const anchor = d1 <= d2 ? m1 : m2;
      const absorbed = anchor === m1 ? m2 : m1;
      const dist = Math.min(d1, d2);
      if (!bestBridge || dist < bestBridge.dist) {
        bestBridge = { anchor, absorbed, arranged: combined, points: ev.points, dist };
      }
    }
  }
  if (bestBridge) {
    const b = bestBridge;
    const next = withTiles(
      baseTable.filter((m) => m.id !== b.absorbed.id),
      b.anchor.id,
      b.arranged
    );
    return {
      kind: 'merge-complete',
      targetMeldIds: [b.anchor.id, b.absorbed.id],
      nextTable: next,
      previewLabel: `放開縫合成組 · ${b.points}點`,
    };
  }

  // Layer 2: finish one half-built meld
  let bestSingle: { meld: Meld; arranged: Tile[]; points: number; dist: number } | null = null;
  for (const m of incompleteMelds) {
    const combined = smartArrangeMeld([...m.tiles, ...droppedTiles]);
    const ev = evaluateMeld(combined);
    if (!ev.valid) continue;
    const dist = distToMeld(m, dropPoint, felt);
    if (
      !bestSingle ||
      (dropPoint
        ? dist < bestSingle.dist - 0.05 ||
          (Math.abs(dist - bestSingle.dist) <= 0.05 && ev.points > bestSingle.points)
        : ev.points > bestSingle.points)
    ) {
      bestSingle = { meld: m, arranged: combined, points: ev.points, dist };
    }
  }
  if (bestSingle) {
    return {
      kind: 'merge-complete',
      targetMeldIds: [bestSingle.meld.id],
      nextTable: withTiles(baseTable, bestSingle.meld.id, bestSingle.arranged),
      previewLabel: `放開成組 · ${bestSingle.points}點`,
    };
  }

  // Layer 3: dropped right beside a set the tiles extend
  if (dropPoint) {
    let bestL3: { meld: Meld; arranged: Tile[]; dist: number } | null = null;
    for (const m of editableMelds) {
      if (!evaluateMeld(m.tiles).valid) continue;
      const rowDiff = Math.abs((m.row ?? 0) + 0.5 - dropPoint.row);
      const start = m.x ?? 0;
      const end = start + meldWidthUnits(m.tiles.length, felt);
      const hDist = dropPoint.x < start ? start - dropPoint.x : dropPoint.x > end ? dropPoint.x - end : 0;
      if (rowDiff > 0.75 || hDist > 1.15) continue;
      const combined = smartArrangeMeld([...m.tiles, ...droppedTiles]);
      if (!evaluateMeld(combined).valid) continue;
      const dist = Math.hypot(hDist, rowDiff);
      if (!bestL3 || dist < bestL3.dist) bestL3 = { meld: m, arranged: combined, dist };
    }
    if (bestL3) {
      return {
        kind: 'merge-complete',
        targetMeldIds: [bestL3.meld.id],
        nextTable: withTiles(baseTable, bestL3.meld.id, bestL3.arranged),
        previewLabel: '放開併入此組',
      };
    }
  }

  // Layer 4: one tile next to a natural partner
  if (droppedTiles.length === 1) {
    const singletons = editableMelds.filter((m) => m.tiles.length === 1);
    let bestL4: { meld: Meld; arranged: Tile[]; priority: number; dist: number } | null = null;
    for (const m of singletons) {
      const pair = areTwoTilesNaturalPair(m.tiles[0], droppedTiles[0]);
      if (!pair.match) continue;
      const dist = distToMeld(m, dropPoint, felt);
      if ((m.tiles[0].isJoker || droppedTiles[0].isJoker) && dropPoint && dist > 3.5 && singletons.length > 1) {
        continue;
      }
      if (!bestL4 || pair.priority < bestL4.priority || (pair.priority === bestL4.priority && dist < bestL4.dist)) {
        bestL4 = {
          meld: m,
          arranged: smartArrangeMeld([m.tiles[0], droppedTiles[0]]),
          priority: pair.priority,
          dist,
        };
      }
    }
    if (bestL4) {
      return {
        kind: 'merge-pair',
        targetMeldIds: [bestL4.meld.id],
        nextTable: withTiles(baseTable, bestL4.meld.id, bestL4.arranged),
        previewLabel: '放開自動湊對',
      };
    }
  }

  // Layer 5: new meld(s), in the table's order where dropped (or at the end)
  const at = dropPoint ? readingInsertIndex(baseTable, dropPoint, felt) : baseTable.length;
  const partition = partitionTilesIntoMelds(droppedTiles);
  const allGroups = [...partition.validMelds, ...partition.remainderGroups];

  if (allGroups.length > 1) {
    const fresh = allGroups.map((tiles) => ({ id: makeMeldId(), tiles }));
    const next = [...baseTable.slice(0, at), ...fresh, ...baseTable.slice(at)];
    return {
      kind: 'partition-place',
      targetMeldIds: [],
      nextTable: placements ? next : layoutTable(next, felt),
      previewLabel: `自動拆為 ${allGroups.length} 組`,
    };
  }

  const arranged = smartArrangeMeld(droppedTiles);
  const meld: Meld = { id: makeMeldId(), tiles: arranged };
  const next = [...baseTable.slice(0, at), meld, ...baseTable.slice(at)];
  let landingSlot: DropResolution['landingSlot'];
  if (placements && dropPoint) {
    // Mid-turn: where the sticky layout will put it
    const spot = dropSlot(placements, felt, meldPxWidth(arranged.length, felt), {
      row: Math.floor(dropPoint.row),
      left: dropPoint.x * tilePitch(felt),
    });
    landingSlot = { row: spot.row, x: spot.left / tilePitch(felt), widthUnits: meldWidthUnits(arranged.length, felt) };
  } else {
    const landed = layoutTable(next, felt).find((m) => m.id === meld.id)!;
    landingSlot = { row: landed.row ?? 0, x: landed.x ?? 0, widthUnits: meldWidthUnits(arranged.length, felt) };
  }
  return {
    kind: 'place',
    targetMeldIds: [],
    nextTable: placements ? next : layoutTable(next, felt),
    landingSlot,
  };
}
