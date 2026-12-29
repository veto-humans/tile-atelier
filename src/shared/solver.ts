/**
 * AI 對手的出牌搜尋器（只給 AI 用，不對真人玩家提示）
 *
 * 核心是一個依數字 1→13 前進的動態規劃：每個花色同時最多有兩條順子在延伸
 * （每張牌只有兩副），每到一個數字，決定這個數字的每張牌是接到哪條順子、
 * 開新順子，還是和同數字的牌組成刻組。桌上的牌一定要用到（桌面必須維持合法），
 * 手牌可用可不用；目標是打出最多手牌，其次是打出最多點數。
 *
 * 找到最佳張數後，再縮小「需要動到的桌上牌組」，讓建議的擺法盡量貼近現況，
 * 玩家一眼看得懂哪裡變了。
 */
import { SUITS } from './constants';
import { evaluateMeld, makeMeldId } from './engine';
import type { Meld, Suit, Tile } from './types';

const SUIT_INDEX: Record<Suit, number> = { red: 0, blue: 1, amber: 2, black: 3 };
/**
 * A joker from the hand counts as a tile played, but between plays of the same size the one
 * that keeps the joker wins: it is worth more in hand (it fits anywhere later) than on the felt.
 * Bigger than any difference in face points, smaller than one tile.
 */
const JOKER_KEEP_BIAS = 200;
const TILE_WEIGHT = 1000;

interface DpAction {
  /** per suit: tile appended to slot 0 / slot 1 at this value (null = none) */
  slots: (Tile | null)[];
  /** real tiles going into groups at this value */
  groupTiles: Tile[];
  /** jokers going into groups at this value */
  groupJokers: number;
  /** jokers used in slots, per slot index (true = the slot tile is a joker) */
  slotJoker: boolean[];
}

interface DpNode {
  slots: number[]; // 8 entries: suit*2 + k, run length 0..3 (3 means 3 or more)
  jokersUsed: number;
  pts: number; // capped meld points (only tracked when minPoints > 0)
  score: number;
  parent: DpNode | null;
  act: DpAction | null;
}

/**
 * A cap on search work, counted in DP transitions tried (not time: a Cloudflare Worker's clock
 * doesn't move while it computes). Shared by every solve of one turn; once spent, solves
 * return null and `exhausted` is set.
 */
export interface SolveBudget {
  left: number;
  exhausted: boolean;
}

interface SolveInput {
  /** Tiles that must end up in valid melds */
  mandatory: Tile[];
  /** Tiles that may be used */
  optional: Tile[];
  /** Ice break: the melds formed must be worth at least this much (0 = no constraint) */
  minPoints?: number;
  budget?: SolveBudget;
}

export interface SolveResult {
  melds: Tile[][];
  usedOptional: Tile[];
  score: number;
  points: number;
}

/** Numeric state key: per suit the unordered pair of run lengths, then jokers used, then points */
function slotsKey(slots: number[]): number {
  let k = 0;
  for (let s = 3; s >= 0; s -= 1) {
    const a = slots[s * 2];
    const b = slots[s * 2 + 1];
    k = k * 16 + (a <= b ? a * 4 + b : b * 4 + a);
  }
  return k;
}
const stateKey = (slots: number[], jokersUsed: number, pts: number) =>
  slotsKey(slots) + 65536 * (jokersUsed + 3 * pts);

/**
 * Exact solver: returns the partition of all mandatory tiles plus the best subset of
 * optional tiles into valid runs and groups, or null if the mandatory tiles can't be laid out.
 */
export function solveMelds(input: SolveInput): SolveResult | null {
  const { mandatory, optional, minPoints = 0, budget } = input;
  const trackPts = minPoints > 0;

  // Index real tiles by suit/value
  const mand: Tile[][][] = SUITS.map(() => Array.from({ length: 14 }, () => [] as Tile[]));
  const opt: Tile[][][] = SUITS.map(() => Array.from({ length: 14 }, () => [] as Tile[]));
  const mandJokers: Tile[] = [];
  const optJokers: Tile[] = [];
  for (const t of mandatory) {
    if (t.isJoker) mandJokers.push(t);
    else mand[SUIT_INDEX[t.suit as Suit]][t.value].push(t);
  }
  for (const t of optional) {
    if (t.isJoker) optJokers.push(t);
    else opt[SUIT_INDEX[t.suit as Suit]][t.value].push(t);
  }
  const jokerTotal = mandJokers.length + optJokers.length;

  const work = { tried: 0 };
  let layer = new Map<number, DpNode>();
  const root: DpNode = { slots: [0, 0, 0, 0, 0, 0, 0, 0], jokersUsed: 0, pts: 0, score: 0, parent: null, act: null };
  layer.set(stateKey(root.slots, 0, 0), root);

  for (let v = 1; v <= 13; v += 1) {
    const next = new Map<number, DpNode>();
    // Per suit at this value: the real tiles in play when u optional ones join the table's, and their points
    const pre: SuitAtValue[] = [0, 1, 2, 3].map((si) => {
      const T = mand[si][v];
      const R = opt[si][v];
      const reals: Tile[][] = [];
      for (let u = 0; u <= R.length; u += 1) reals.push(u === 0 ? T : T.concat(R.slice(0, u)));
      return { mandCount: T.length, optCount: R.length, reals };
    });
    for (const node of layer.values()) {
      work.tried = 0;
      expandValue(node, v, pre, jokerTotal, trackPts ? minPoints : 0, next, work);
      if (budget) {
        budget.left -= work.tried;
        if (budget.left < 0) {
          budget.exhausted = true;
          return null;
        }
      }
    }
    layer = next;
    if (layer.size === 0) return null;
  }

  // Close everything: every open run must be 3+ long, every table joker placed
  let best: DpNode | null = null;
  let bestTotal = -1;
  for (const node of layer.values()) {
    if (node.slots.some((l) => l === 1 || l === 2)) continue;
    if (node.jokersUsed < mandJokers.length) continue;
    if (trackPts && node.pts < minPoints) continue;
    // Rack jokers count as tiles played; among plays of the same size, keeping one is better
    const rackJokers = node.jokersUsed - mandJokers.length;
    const total = node.score + rackJokers * (TILE_WEIGHT - JOKER_KEEP_BIAS);
    if (total > bestTotal) {
      best = node;
      bestTotal = total;
    }
  }
  if (!best) return null;

  return rebuild(best, mandJokers, optJokers, optional);
}

interface SuitAtValue {
  mandCount: number;
  optCount: number;
  /** reals[u]: the table's tiles of this suit and value plus the first u from the hand */
  reals: Tile[][];
}

function expandValue(
  node: DpNode,
  v: number,
  pre: SuitAtValue[],
  jokerTotal: number,
  minPoints: number,
  out: Map<number, DpNode>,
  work: { tried: number }
): void {
  const newSlots = node.slots.slice();
  const slotTiles: (Tile | null)[] = [null, null, null, null, null, null, null, null];
  const slotJoker: boolean[] = [false, false, false, false, false, false, false, false];
  const groupTiles: Tile[] = [];
  const groupBySuit = [0, 0, 0, 0];

  const rec = (s: number, jokersUsed: number, gain: number, runPts: number): void => {
    if (s === 4) {
      finishValue(jokersUsed, gain, runPts);
      return;
    }
    const a = node.slots[s * 2];
    const b = node.slots[s * 2 + 1];
    const { mandCount, optCount, reals } = pre[s];
    const s0 = s * 2;
    const s1 = s0 + 1;
    for (let u = 0; u <= optCount; u += 1) {
      const nReal = mandCount + u;
      if (nReal > 2) continue;
      const real = reals[u];
      for (let x0 = 0; x0 <= 1; x0 += 1) {
        for (let x1 = 0; x1 <= 1; x1 += 1) {
          if (a === b && x0 === 0 && x1 === 1) continue; // symmetric
          if (x0 === 0 && a !== 0 && a !== 3) continue; // a short run can't stop here
          if (x1 === 0 && b !== 0 && b !== 3) continue;
          const inSlots = x0 + x1;
          for (let js = 0; js <= inSlots; js += 1) {
            if (jokersUsed + js > jokerTotal) break;
            const realInSlots = inSlots - js;
            if (realInSlots > nReal) continue;
            const g = nReal - realInSlots;
            if (g > 2) continue;
            // Assign: real tiles to slots first, then jokers; the rest of the real tiles to groups.
            // (Which of two extended slots gets the joker doesn't change the state or the score.)
            let ri = 0;
            if (x0) {
              if (ri < realInSlots) {
                slotTiles[s0] = real[ri];
                slotJoker[s0] = false;
                ri += 1;
              } else {
                slotTiles[s0] = null;
                slotJoker[s0] = true;
              }
            } else {
              slotTiles[s0] = null;
              slotJoker[s0] = false;
            }
            if (x1) {
              if (ri < realInSlots) {
                slotTiles[s1] = real[ri];
                slotJoker[s1] = false;
                ri += 1;
              } else {
                slotTiles[s1] = null;
                slotJoker[s1] = true;
              }
            } else {
              slotTiles[s1] = null;
              slotJoker[s1] = false;
            }
            newSlots[s0] = x0 ? Math.min(a + 1, 3) : 0;
            newSlots[s1] = x1 ? Math.min(b + 1, 3) : 0;
            const groupStart = groupTiles.length;
            for (let k = realInSlots; k < nReal; k += 1) groupTiles.push(real[k]);
            groupBySuit[s] = g;
            // Every hand tile here shows value v
            rec(s + 1, jokersUsed + js, gain + u * (TILE_WEIGHT + v), runPts + inSlots * v);
            groupTiles.length = groupStart;
            groupBySuit[s] = 0;
          }
        }
      }
    }
    newSlots[s * 2] = a;
    newSlots[s * 2 + 1] = b;
    slotTiles[s * 2] = null;
    slotTiles[s * 2 + 1] = null;
    slotJoker[s * 2] = false;
    slotJoker[s * 2 + 1] = false;
  };

  const finishValue = (jokersUsed: number, gain: number, runPts: number) => {
    const realG = groupTiles.length;
    let maxSuit = groupBySuit[0];
    for (let k = 1; k < 4; k += 1) if (groupBySuit[k] > maxSuit) maxSuit = groupBySuit[k];
    const jAvail = jokerTotal - jokersUsed;
    for (let jg = 0; jg <= jAvail; jg += 1) {
      const total = realG + jg;
      if (total === 0) {
        if (jg > 0) break;
        emit(jokersUsed, gain, runPts, 0);
        continue;
      }
      if (realG === 0) break; // a group needs a real tile
      const k = Math.max(maxSuit, Math.ceil(total / 4));
      if (3 * k > total || k > realG) continue;
      emit(jokersUsed + jg, gain, runPts + total * v, jg);
    }
  };

  const emit = (jokersUsed: number, gain: number, pts: number, groupJokers: number) => {
    work.tried += 1;
    const cappedPts = minPoints > 0 ? Math.min(minPoints, node.pts + pts) : 0;
    const score = node.score + gain;
    const key = stateKey(newSlots, jokersUsed, cappedPts);
    const prev = out.get(key);
    if (prev && prev.score >= score) return;
    out.set(key, {
      slots: newSlots.slice(),
      jokersUsed,
      pts: cappedPts,
      score,
      parent: node,
      act: {
        slots: slotTiles.slice(),
        slotJoker: slotJoker.slice(),
        groupTiles: groupTiles.slice(),
        groupJokers,
      },
    });
  };

  rec(0, node.jokersUsed, 0, 0);
}

function rebuild(best: DpNode, mandJokers: Tile[], optJokers: Tile[], optional: Tile[]): SolveResult | null {
  const chain: DpNode[] = [];
  for (let n: DpNode | null = best; n && n.act; n = n.parent) chain.push(n);
  chain.reverse();

  const jokerQueue = [...mandJokers, ...optJokers];
  const takeJoker = () => jokerQueue.shift()!;
  const runs: Tile[][] = [[], [], [], [], [], [], [], []];
  const melds: Tile[][] = [];

  const closeSlot = (i: number) => {
    if (runs[i].length > 0) {
      melds.push(runs[i]);
      runs[i] = [];
    }
  };

  chain.forEach((node) => {
    const act = node.act!;
    for (let i = 0; i < 8; i += 1) {
      const tile = act.slots[i] ?? (act.slotJoker[i] ? takeJoker() : null);
      if (tile) runs[i].push(tile);
      else closeSlot(i);
    }
    // Groups at this value: spread suits over k groups, then fill with jokers
    const real = act.groupTiles;
    if (real.length > 0) {
      const bySuit = new Map<string, Tile[]>();
      for (const t of real) {
        const list = bySuit.get(t.suit);
        if (list) list.push(t);
        else bySuit.set(t.suit, [t]);
      }
      const total = real.length + act.groupJokers;
      const maxSuit = Math.max(...Array.from(bySuit.values()).map((l) => l.length));
      const k = Math.max(maxSuit, Math.ceil(total / 4));
      const groups: Tile[][] = Array.from({ length: k }, () => []);
      const suitLists = Array.from(bySuit.values()).sort((x, y) => y.length - x.length);
      for (const list of suitLists) {
        const order = groups
          .map((g, idx) => ({ idx, len: g.length }))
          .sort((x, y) => x.len - y.len)
          .map((o) => o.idx);
        list.forEach((t, i) => groups[order[i]].push(t));
      }
      for (let j = 0; j < act.groupJokers; j += 1) {
        const target = groups.reduce((m, g, idx) => (g.length < groups[m].length ? idx : m), 0);
        groups[target].push(takeJoker());
      }
      melds.push(...groups);
    }
  });
  for (let i = 0; i < 8; i += 1) closeSlot(i);

  for (const m of melds) {
    if (!evaluateMeld(m).valid) return null;
  }
  const optIds = new Set(optional.map((t) => t.id));
  const usedOptional = melds.flat().filter((t) => optIds.has(t.id));
  const points = melds.reduce((s, m) => s + evaluateMeld(m).points, 0);
  return { melds, usedOptional, score: best.score, points };
}

/* ==========================================================================
   The AI's move: the most tiles it can play, disturbing as little of the table as it can
   ========================================================================== */

export interface BestPlay {
  kind: 'play' | 'none';
  /** Rack tiles this play puts down */
  played: Tile[];
  /** The table after the play, in reading order: a surviving meld keeps its place */
  nextTable: Meld[];
  nextRack: Tile[];
  /** Melds on the current table that the play takes apart or changes */
  touchedMeldIds: string[];
  /** Points the new melds are worth (what counts toward the ice break) */
  points: number;
  /** The work budget ran out before the best play was found (the caller should fall back) */
  exhausted?: boolean;
}

/** Tiles that could plausibly end up in one meld together */
function related(a: Tile, b: Tile): boolean {
  if (a.isJoker || b.isJoker) return true;
  if (a.value === b.value) return true;
  return a.suit === b.suit && Math.abs(a.value - b.value) <= 2;
}

function solveWith(melds: Meld[], rack: Tile[], budget?: SolveBudget): SolveResult | null {
  return solveMelds({ mandatory: melds.flatMap((m) => m.tiles), optional: rack, budget });
}

const tilesUsed = (r: SolveResult | null) => (r ? r.usedOptional.length : 0);

/**
 * Lay the solved melds back into the table's order with as little change as possible:
 * each new meld takes over the old meld it shares the most tiles with (same id, same place),
 * a meld split off an old one follows it straight after, and melds made only from the hand
 * go at the end, where the next row has room.
 */
function placeSolution(table: Meld[], touchedIds: Set<string>, solved: Tile[][]): Meld[] {
  const touched = table.filter((m) => touchedIds.has(m.id));
  const claims: Array<{ newIdx: number; oldIdx: number; overlap: number }> = [];
  solved.forEach((tiles, ni) => {
    const ids = new Set(tiles.map((t) => t.id));
    touched.forEach((m, oi) => {
      const overlap = m.tiles.filter((t) => ids.has(t.id)).length;
      if (overlap > 0) claims.push({ newIdx: ni, oldIdx: oi, overlap });
    });
  });
  claims.sort((x, y) => y.overlap - x.overlap);
  const oldToNew = new Map<number, number>();
  const newTaken = new Set<number>();
  for (const c of claims) {
    if (newTaken.has(c.newIdx) || oldToNew.has(c.oldIdx)) continue;
    oldToNew.set(c.oldIdx, c.newIdx);
    newTaken.add(c.newIdx);
  }

  // Unclaimed new melds follow the old meld they took the most tiles from, or go at the end
  const follow = new Map<number, Tile[][]>();
  const tail: Tile[][] = [];
  solved.forEach((tiles, ni) => {
    if (newTaken.has(ni)) return;
    const best = claims.find((c) => c.newIdx === ni);
    if (!best) {
      tail.push(tiles);
      return;
    }
    const list = follow.get(best.oldIdx);
    if (list) list.push(tiles);
    else follow.set(best.oldIdx, [tiles]);
  });

  const out: Meld[] = [];
  for (const m of table) {
    if (!touchedIds.has(m.id)) {
      out.push(m);
      continue;
    }
    const oi = touched.indexOf(m);
    const ni = oldToNew.get(oi);
    const pieces: Meld[] = [];
    if (ni !== undefined) pieces.push({ id: m.id, tiles: solved[ni] });
    for (const tiles of follow.get(oi) ?? []) pieces.push({ id: makeMeldId(), tiles });
    // Pieces of one old meld keep its left-to-right order (紅 3–5 before 紅 5–7)
    const firstAt = (p: Meld) => {
      const idx = p.tiles.map((t) => m.tiles.findIndex((x) => x.id === t.id)).filter((i) => i >= 0);
      return idx.length > 0 ? Math.min(...idx) : Number.MAX_SAFE_INTEGER;
    };
    pieces.sort((a, b) => firstAt(a) - firstAt(b));
    out.push(...pieces);
  }
  for (const tiles of tail) out.push({ id: makeMeldId(), tiles });
  return out;
}

/**
 * The best play from the start of the turn: before the ice break, only melds from the rack
 * worth 30+; afterwards, anything the whole table allows, disturbing as few melds as possible.
 */
export function findBestPlay(params: {
  table: Meld[];
  rack: Tile[];
  hasBrokenIce: boolean;
  iceBreakPoints: number;
  /** Work cap for the whole turn (DP states); unlimited when left out */
  budget?: number;
}): BestPlay {
  const { table, rack, hasBrokenIce, iceBreakPoints } = params;
  const budget: SolveBudget | undefined =
    params.budget === undefined ? undefined : { left: params.budget, exhausted: false };
  const none = (kind: BestPlay['kind'], points = 0): BestPlay => ({
    kind,
    played: [],
    nextTable: table,
    nextRack: rack,
    touchedMeldIds: [],
    points,
  });

  if (!hasBrokenIce && iceBreakPoints > 0) {
    const res = solveMelds({ mandatory: [], optional: rack, minPoints: iceBreakPoints, budget });
    if (budget?.exhausted) return { ...none('none'), exhausted: true };
    if (!res || res.usedOptional.length === 0) return none('none');
    const usedIds = new Set(res.usedOptional.map((t) => t.id));
    const nextTable = placeSolution(table, new Set(), res.melds);
    return {
      kind: 'play',
      played: res.usedOptional,
      nextTable,
      nextRack: rack.filter((t) => !usedIds.has(t.id)),
      touchedMeldIds: [],
      points: res.points,
    };
  }

  // Grow the set of melds the play may change outward from the hand, one hop at a time: melds
  // sharing a number, or a nearby number in the same colour, with anything already in play (a
  // joker relates to everything). The last hop is closed under that relation, and melds outside
  // it can't trade a tile with anything inside, so its answer is the true best play. Each hop's
  // answer is a legal play too, so if the budget runs out the best one found so far stands.
  const rackRelated = (m: Meld, pool: Tile[]) => m.tiles.some((t) => pool.some((p) => related(t, p)));
  let chosen = new Set<string>();
  let frontier: Tile[] = rack.slice();
  let best: SolveResult | null = null;
  let bestChosen = new Set<string>();
  for (;;) {
    let added = 0;
    for (const m of table) {
      if (!chosen.has(m.id) && rackRelated(m, frontier)) {
        chosen.add(m.id);
        added += 1;
      }
    }
    if (added === 0 && best) break;
    const subset = table.filter((m) => chosen.has(m.id));
    const res = solveWith(subset, rack, budget);
    if (budget?.exhausted) break;
    if (res && tilesUsed(res) > tilesUsed(best)) {
      best = res;
      bestChosen = new Set(chosen);
    } else if (!best && res) {
      best = res;
      bestChosen = new Set(chosen);
    }
    if (chosen.size === table.length || added === 0) break;
    frontier = subset.flatMap((m) => m.tiles);
  }
  const target = tilesUsed(best);
  if (!best || target === 0) {
    return budget?.exhausted ? { ...none('none'), exhausted: true } : none('none');
  }
  chosen = bestChosen;

  // Shrink. A meld the solution rebuilds exactly as it was is free to drop (the rest of the
  // solution stays valid without it); every other meld costs one re-solve to test.
  let solution: Tile[][] = best.melds;
  const dropUnchanged = () => {
    const keyOf = (tiles: Tile[]) => tiles.map((t) => t.id).sort().join('|');
    const solvedByKey = new Map<string, number>();
    solution.forEach((ms, i) => solvedByKey.set(keyOf(ms), i));
    const dropIdx = new Set<number>();
    for (const m of table) {
      if (!chosen.has(m.id)) continue;
      const i = solvedByKey.get(keyOf(m.tiles));
      if (i === undefined || dropIdx.has(i)) continue;
      dropIdx.add(i);
      chosen.delete(m.id);
    }
    solution = solution.filter((_, i) => !dropIdx.has(i));
  };
  dropUnchanged();
  const tried = new Set<string>();
  // Out of budget: settle for the play as found, with every unchanged meld left alone
  for (;;) {
    if (budget?.exhausted) break;
    const candidate = table
      .filter((m) => chosen.has(m.id) && !tried.has(m.id))
      .sort((x, y) => x.tiles.length - y.tiles.length)[0];
    if (!candidate) break;
    tried.add(candidate.id);
    chosen.delete(candidate.id);
    const trial = solveWith(
      table.filter((t) => chosen.has(t.id)),
      rack,
      budget
    );
    if (tilesUsed(trial) >= target) {
      best = trial!;
      solution = trial!.melds;
      dropUnchanged();
    } else {
      chosen.add(candidate.id);
    }
  }

  const touched = table.filter((m) => chosen.has(m.id));
  const nextTable = placeSolution(table, chosen, solution);
  const usedIds = new Set(best.usedOptional.map((t) => t.id));
  return {
    kind: 'play',
    played: best.usedOptional,
    nextTable,
    nextRack: rack.filter((t) => !usedIds.has(t.id)),
    touchedMeldIds: touched.map((m) => m.id),
    points: best.points,
  };
}
