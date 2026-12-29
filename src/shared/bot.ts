import { BOT_PACE, SUITS } from './constants';
import {
  evaluateMeld,
  makeMeldId,
  smartArrangeMeld,
  validateTurnCommit,
} from './engine';
import { meldName, tileName } from './describe';
import { findBestPlay } from './solver';
import type { BotStep, Meld, Tile } from './types';

interface CandidateMeld {
  tiles: Tile[];
  points: number;
}

/**
 * Generates candidate valid 3+ tile melds solely from the given rack.
 */
function generateHandCandidateMelds(rack: Tile[]): CandidateMeld[] {
  const candidates: CandidateMeld[] = [];
  const jokers = rack.filter((t) => t.isJoker);
  const nonJokers = rack.filter((t) => !t.isJoker);

  // 1. Groups (same value, distinct suits, 3-4 tiles, optionally using 1 joker)
  for (let val = 1; val <= 13; val += 1) {
    const bySuit = new Map<string, Tile>();
    for (const t of nonJokers) {
      if (t.value === val && !bySuit.has(t.suit)) {
        bySuit.set(t.suit, t);
      }
    }
    const available = Array.from(bySuit.values());
    if (available.length >= 3) {
      if (available.length === 4) {
        candidates.push({ tiles: available.slice(), points: val * 4 });
        // Also add all 3-card subsets for combinability
        for (let skip = 0; skip < 4; skip += 1) {
          const subset = available.filter((_, idx) => idx !== skip);
          candidates.push({ tiles: subset, points: val * 3 });
        }
      } else {
        candidates.push({ tiles: available.slice(), points: val * 3 });
      }
    } else if (available.length === 2 && jokers.length >= 1) {
      candidates.push({ tiles: [...available, jokers[0]], points: val * 3 });
    }
  }

  // 2. Runs (same suit, consecutive values 3..13, optionally bridging 1 gap or extending with joker)
  for (const suit of SUITS) {
    const suitTiles = nonJokers
      .filter((t) => t.suit === suit)
      .sort((a, b) => a.value - b.value);

    // Deduplicate values keeping first copy
    const byVal = new Map<number, Tile>();
    for (const t of suitTiles) {
      if (!byVal.has(t.value)) byVal.set(t.value, t);
    }

    // Pure runs without jokers
    for (let start = 1; start <= 11; start += 1) {
      const run: Tile[] = [];
      for (let v = start; v <= 13; v += 1) {
        const t = byVal.get(v);
        if (!t) break;
        run.push(t);
        if (run.length >= 3) {
          const pts = run.reduce((s, x) => s + x.value, 0);
          candidates.push({ tiles: run.slice(), points: pts });
        }
      }
    }

    // Runs using 1 joker
    if (jokers.length >= 1) {
      const joker = jokers[0];
      for (let start = 1; start <= 11; start += 1) {
        for (let len = 3; len <= Math.min(7, 14 - start); len += 1) {
          const missingVals: number[] = [];
          const present: Tile[] = [];
          for (let v = start; v < start + len; v += 1) {
            const t = byVal.get(v);
            if (t) present.push(t);
            else missingVals.push(v);
          }
          if (missingVals.length === 1 && present.length >= 2) {
            const raw = smartArrangeMeld([...present, joker]);
            const ev = evaluateMeld(raw);
            if (ev.valid) {
              candidates.push({ tiles: raw, points: ev.points });
            }
          }
        }
      }
    }
  }

  return candidates;
}

/**
 * Picks a maximal disjoint subset of candidate melds (greedy + bounded DFS for small hand sizes).
 */
function pickDisjointMelds(candidates: CandidateMeld[], optimizeForPoints: boolean): CandidateMeld[] {
  // Sort best first
  const sorted = candidates.slice().sort((a, b) => {
    if (optimizeForPoints) return b.points - a.points;
    if (b.tiles.length !== a.tiles.length) return b.tiles.length - a.tiles.length;
    return b.points - a.points;
  });

  // Deduplicate exact same tile sets
  const seenKey = new Set<string>();
  const unique: CandidateMeld[] = [];
  for (const c of sorted) {
    const key = c.tiles
      .map((t) => t.id)
      .sort()
      .join('|');
    if (!seenKey.has(key)) {
      seenKey.add(key);
      unique.push(c);
    }
  }

  let bestSelection: CandidateMeld[] = [];
  let bestScore = 0;

  // Bounded search over top 24 candidates keeps solve < 2ms on mobile & Workers
  const pool = unique.slice(0, 24);

  function dfs(idx: number, usedIds: Set<string>, current: CandidateMeld[], score: number) {
    if (score > bestScore) {
      bestScore = score;
      bestSelection = current.slice();
    }
    if (idx >= pool.length) return;

    // Upper-bound prune
    let potential = score;
    for (let k = idx; k < pool.length && k < idx + 6; k += 1) {
      potential += optimizeForPoints ? pool[k].points : pool[k].tiles.length * 100 + pool[k].points;
    }
    if (potential <= bestScore) return;

    for (let i = idx; i < pool.length; i += 1) {
      const cand = pool[i];
      let conflict = false;
      for (const t of cand.tiles) {
        if (usedIds.has(t.id)) {
          conflict = true;
          break;
        }
      }
      if (conflict) continue;

      for (const t of cand.tiles) usedIds.add(t.id);
      current.push(cand);
      const gain = optimizeForPoints ? cand.points : cand.tiles.length * 100 + cand.points;
      dfs(i + 1, usedIds, current, score + gain);
      current.pop();
      for (const t of cand.tiles) usedIds.delete(t.id);
    }
  }

  dfs(0, new Set(), [], 0);
  return bestSelection;
}

export interface BotMoveResult {
  action: 'commit' | 'draw';
  nextTable: Meld[];
  nextRack: Tile[];
  /** On commit: what the bot did, one tile at a time at a person's pace. The last step's table is nextTable. */
  steps: BotStep[];
}

function cloneTable(table: Meld[]): Meld[] {
  return table.map((m) => ({ id: m.id, tiles: m.tiles.slice(), row: m.row, x: m.x }));
}

/**
 * Work caps for one AI turn, in solver transitions (about a microsecond each). Online rooms
 * compute bot moves inside a Durable Object, where CPU per request is capped (10 ms on the free
 * plan), so the server's cap keeps the slowest turn around 6 ms; solo play runs in the browser
 * and can afford a full search on nearly every turn. When the cap is hit, the best play found so
 * far stands; with none found yet, the quick heuristic below plays instead.
 */
export const BOT_SEARCH_BUDGET = 6_000;
export const BOT_SEARCH_BUDGET_LOCAL = 40_000;

/**
 * The AI's turn: the exact search finds the most tiles it can play (rearranging the table
 * when that plays more), and the change is told one tile at a time, at a person's pace.
 */
export function computeBotMove(params: {
  table: Meld[];
  rack: Tile[];
  hasBrokenIce: boolean;
  iceBreakPoints: number;
  /** Override the work cap (tests) */
  budget?: number;
}): BotMoveResult {
  const { table, rack, hasBrokenIce, iceBreakPoints } = params;
  const draw: BotMoveResult = { action: 'draw', nextTable: table, nextRack: rack, steps: [] };
  const best = findBestPlay({
    table,
    rack,
    hasBrokenIce,
    iceBreakPoints,
    budget: params.budget ?? BOT_SEARCH_BUDGET,
  });
  if (best.exhausted) return computeHeuristicMove(params);
  if (best.kind !== 'play') return draw;

  const check = validateTurnCommit({
    turnStartTable: table,
    turnStartRack: rack,
    nextTable: best.nextTable,
    nextRack: best.nextRack,
    hasBrokenIce,
    iceBreakPoints,
  });
  if (!check.valid) return computeHeuristicMove(params);
  return {
    action: 'commit',
    nextTable: best.nextTable,
    nextRack: best.nextRack,
    steps: describeTurn(table, best.nextTable, rack),
  };
}

const tileKey = (tiles: Tile[]) =>
  tiles
    .map((t) => t.id)
    .sort()
    .join('|');

/** How long a turn's playback takes */
export function playbackMs(steps: BotStep[]): number {
  return steps.reduce((sum, s) => sum + s.holdMs, 0);
}

/** A little unevenness per tile (±80 ms), the same on every screen, so moves don't tick like a clock */
function jitter(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) | 0;
  return ((Math.abs(h) % 9) - 4) * 20;
}

/**
 * Tells a turn the way a person plays it by hand, one tile at a time: each tile picked up from
 * the hand or off the felt is its own step, a run pulled apart is one step, and every step
 * holds for as long as that move takes a person. The bot's own new sets go down first, then
 * extensions, then the work on the table; within a piece of work the melds that already exist
 * are reshaped before new ones are built. The last step's table is exactly `end`.
 */
export function describeTurn(start: Meld[], end: Meld[], rack: Tile[]): BotStep[] {
  const startById = new Map(start.map((m) => [m.id, m]));
  const endById = new Map(end.map((m) => [m.id, m]));
  const endIndex = new Map(end.map((m, i) => [m.id, i]));
  const targetOf = new Map<string, string>();
  for (const m of end) for (const t of m.tiles) targetOf.set(t.id, m.id);

  // Pieces of work: old and new melds that trade tiles belong together
  const touchedOld = start.filter((m) => {
    const after = endById.get(m.id);
    return !after || tileKey(after.tiles) !== tileKey(m.tiles);
  });
  const changedNew = end.filter((m) => {
    const before = startById.get(m.id);
    return !before || tileKey(before.tiles) !== tileKey(m.tiles);
  });
  const oldOfTile = new Map<string, number>();
  touchedOld.forEach((m, i) => m.tiles.forEach((t) => oldOfTile.set(t.id, i)));
  const parent = changedNew.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const newOfOld = new Map<number, number>();
  changedNew.forEach((m, ni) => {
    for (const t of m.tiles) {
      const oi = oldOfTile.get(t.id);
      if (oi === undefined) continue;
      const other = newOfOld.get(oi);
      if (other === undefined) newOfOld.set(oi, ni);
      else parent[find(ni)] = find(other);
    }
  });
  const clusters = new Map<number, { news: Meld[]; olds: Meld[] }>();
  changedNew.forEach((m, ni) => {
    const root = find(ni);
    if (!clusters.has(root)) clusters.set(root, { news: [], olds: [] });
    clusters.get(root)!.news.push(m);
  });
  newOfOld.forEach((ni, oi) => clusters.get(find(ni))!.olds.push(touchedOld[oi]));
  const work = Array.from(clusters.values())
    .map((c) => {
      const keepsAll = c.olds.length === 1 && c.olds[0].tiles.every((t) => targetOf.get(t.id) === c.olds[0].id);
      const rank = c.olds.length === 0 ? 0 : c.news.length === 1 && keepsAll ? 1 : 2;
      const pos = Math.min(...c.news.map((m) => endIndex.get(m.id) ?? 0));
      // Melds already on the felt are reshaped first, then the new ones are built
      const order = c.news
        .slice()
        .sort(
          (a, b) =>
            Number(!startById.has(a.id)) - Number(!startById.has(b.id)) ||
            (endIndex.get(a.id) ?? 0) - (endIndex.get(b.id) ?? 0)
        );
      return { rank, pos, order };
    })
    .sort((a, b) => a.rank - b.rank || a.pos - b.pos);

  // The felt as the bot works on it
  let felt: Meld[] = start.map((m) => ({ id: m.id, tiles: m.tiles.slice() }));
  const where = new Map<string, string | null>();
  for (const m of felt) for (const t of m.tiles) where.set(t.id, m.id);
  for (const t of rack) where.set(t.id, null);
  let left = rack.length;
  let lastTarget: string | null = null;
  const steps: BotStep[] = [];

  const meldOf = (id: string) => felt.find((m) => m.id === id);
  // A meld shows the tiles that stay in it in their final order, any still on their way out after
  const arrange = (id: string, tiles: Tile[]): Tile[] => {
    const fin = endById.get(id);
    if (!fin) return tiles;
    const at = new Map(fin.tiles.map((t, i) => [t.id, i]));
    const staying = tiles.filter((t) => at.has(t.id)).sort((a, b) => at.get(a.id)! - at.get(b.id)!);
    return [...staying, ...tiles.filter((t) => !at.has(t.id))];
  };
  // A meld that isn't on the felt yet goes where it will sit in the final order
  const createMeld = (id: string, tiles: Tile[]) => {
    const ei = endIndex.get(id) ?? Number.MAX_SAFE_INTEGER;
    let at = -1;
    felt.forEach((m, i) => {
      const mi = endIndex.get(m.id);
      if (mi !== undefined && mi < ei) at = i;
    });
    if (at === -1) {
      const firstAfter = felt.findIndex((m) => (endIndex.get(m.id) ?? -1) > ei);
      at = firstAfter === -1 ? felt.length : firstAfter;
    } else {
      at += 1;
    }
    felt.splice(at, 0, { id, tiles: arrange(id, tiles) });
  };
  const record = (kind: BotStep['kind'], text: string, moved: Tile[], fromRack: boolean, ms: number) => {
    steps.push({
      kind,
      text,
      table: felt.map((m) => ({ id: m.id, tiles: m.tiles.slice() })),
      placedTileIds: moved.map((t) => t.id),
      fromRack,
      rackCount: left,
      holdMs: ms + jitter(moved[0]?.id ?? text),
    });
  };

  /** Carry one tile to the meld it ends in, and say it the way a person would */
  const moveTile = (t: Tile) => {
    const to = targetOf.get(t.id);
    if (!to) return;
    const fromId = where.get(t.id) ?? null;
    const fromMeld = fromId ? meldOf(fromId) : undefined;
    const fromBefore = fromMeld ? fromMeld.tiles.slice() : [];
    if (fromMeld) {
      fromMeld.tiles = arrange(fromMeld.id, fromMeld.tiles.filter((x) => x.id !== t.id));
      if (fromMeld.tiles.length === 0) felt = felt.filter((m) => m !== fromMeld);
    } else {
      left -= 1;
    }
    let toMeld = meldOf(to);
    const toBefore = toMeld ? toMeld.tiles.slice() : [];
    const wasValid = toBefore.length >= 3 && evaluateMeld(toBefore).valid;
    if (toMeld) toMeld.tiles = arrange(to, [...toMeld.tiles, t]);
    else {
      createMeld(to, [t]);
      toMeld = meldOf(to)!;
    }
    where.set(t.id, to);
    const completes = !wasValid && toMeld.tiles.length >= 3 && evaluateMeld(toMeld.tiles).valid;
    const done = completes ? `，湊成 ${meldName(toMeld.tiles)}` : '';
    const name = tileName(t);

    let kind: BotStep['kind'];
    let text: string;
    let ms: number;
    if (!fromMeld) {
      if (toBefore.length === 0) {
        kind = 'place';
        text = `放下 ${name}${done}`;
        ms = BOT_PACE.place;
      } else if (wasValid) {
        kind = 'extend';
        // A joker in that set is about to come off: the tile goes in for it
        const swapping = toBefore.some((x) => x.isJoker && targetOf.get(x.id) !== to);
        text = swapping ? `把 ${name} 放進 ${meldName(toBefore)}` : `把 ${name} 接到 ${meldName(toBefore)}`;
        ms = BOT_PACE.place;
      } else {
        kind = 'place';
        text = `接上 ${name}${done}`;
        ms = lastTarget === to ? BOT_PACE.placeNext : BOT_PACE.place;
      }
    } else if (t.isJoker) {
      kind = 'joker';
      text = toBefore.length === 0 ? '換下百搭' : `把百搭移到 ${meldName(toBefore)}${done}`;
      ms = BOT_PACE.move;
    } else {
      kind = 'move';
      text =
        toBefore.length === 0
          ? `把 ${name} 從 ${meldName(fromBefore)} 拿出來`
          : `把桌上的 ${name} 移到 ${meldName(toBefore)}${done}`;
      ms = BOT_PACE.move;
    }
    if (completes) ms += BOT_PACE.completeBeat;
    lastTarget = to;
    record(kind, text, [t], !fromMeld, ms);
  };

  /** A run pulled apart: the end block that goes to one new meld moves as one action */
  const splitEnds = (meld: Meld, self: string) => {
    for (let guard = 0; guard < 2; guard += 1) {
      const tiles = meld.tiles;
      let did = false;
      for (const side of ['tail', 'head'] as const) {
        const seq = side === 'tail' ? tiles.slice().reverse() : tiles;
        const dest = targetOf.get(seq[0]?.id ?? '');
        if (!dest || dest === self || meldOf(dest)) continue;
        let n = 0;
        while (n < seq.length && targetOf.get(seq[n].id) === dest) n += 1;
        if (n < 2 || n >= tiles.length) continue;
        const block = side === 'tail' ? tiles.slice(tiles.length - n) : tiles.slice(0, n);
        const before = tiles.slice();
        const ids = new Set(block.map((t) => t.id));
        meld.tiles = tiles.filter((t) => !ids.has(t.id));
        createMeld(dest, block);
        for (const t of block) where.set(t.id, dest);
        lastTarget = dest;
        record('split', `拆開 ${meldName(before)}`, block, false, BOT_PACE.split);
        did = true;
        break;
      }
      if (!did) break;
    }
  };

  work.forEach((piece, wi) => {
    // Before the next piece of work, a moment to look for it
    if (wi > 0 && steps.length > 0) steps[steps.length - 1].holdMs += BOT_PACE.lookBeat;
    for (const target of piece.order) {
      const existing = meldOf(target.id);
      if (existing && startById.has(target.id)) splitEnds(existing, target.id);
      // In come the tiles that end here: off the felt first, then from the hand, in their final order
      const missing = target.tiles.filter((t) => where.get(t.id) !== target.id);
      const offFelt = missing.filter((t) => where.get(t.id) != null);
      const fromHand = missing.filter((t) => where.get(t.id) == null);
      for (const t of [...offFelt, ...fromHand]) moveTile(t);
      // Out go the ones that end elsewhere, straight to where they end up
      const now = meldOf(target.id);
      if (now) for (const t of now.tiles.filter((x) => targetOf.get(x.id) !== target.id)) moveTile(t);
    }
  });
  // Anything left over (a meld that only gave tiles away) finds its place too
  for (const [tileId, meldId] of where) {
    if (meldId !== targetOf.get(tileId) && targetOf.has(tileId)) {
      const tile = felt.flatMap((m) => m.tiles).find((x) => x.id === tileId) ?? rack.find((x) => x.id === tileId);
      if (tile) moveTile(tile);
    }
  }

  if (steps.length > 0) steps[steps.length - 1].table = cloneTable(end);
  // A long rearrangement speeds up a little so the whole turn stays watchable
  const total = playbackMs(steps);
  if (total > BOT_PACE.maxTurn) {
    const k = BOT_PACE.maxTurn / total;
    for (const s of steps) s.holdMs = Math.max(BOT_PACE.floor, Math.round(s.holdMs * k));
  }
  return steps;
}

/**
 * Deterministic fast AI (<5ms), the fallback when the exact search runs out of budget.
 * Handles initial 30-pt ice break, pure hand melds, table extensions, run splits, and Joker steals.
 * The finished move is told tile by tile like the search's (describeTurn).
 */
export function computeHeuristicMove(params: {
  table: Meld[];
  rack: Tile[];
  hasBrokenIce: boolean;
  iceBreakPoints: number;
}): BotMoveResult {
  const { table, rack, hasBrokenIce, iceBreakPoints } = params;
  const needIceBreak = !hasBrokenIce && iceBreakPoints > 0;
  const draw: BotMoveResult = { action: 'draw', nextTable: table, nextRack: rack, steps: [] };

  let workingTable: Meld[] = cloneTable(table);
  let workingRack: Tile[] = rack.slice();
  let changed = false;

  const playNewMeld = (tiles: Tile[]) => {
    const used = new Set(tiles.map((t) => t.id));
    workingTable.push({ id: makeMeldId(), tiles });
    workingRack = workingRack.filter((t) => !used.has(t.id));
    changed = true;
  };
  const commit = (): BotMoveResult | null => {
    const check = validateTurnCommit({
      turnStartTable: table,
      turnStartRack: rack,
      nextTable: workingTable,
      nextRack: workingRack,
      hasBrokenIce,
      iceBreakPoints,
    });
    if (!check.valid) return null;
    return {
      action: 'commit',
      nextTable: workingTable,
      nextRack: workingRack,
      steps: describeTurn(table, workingTable, rack),
    };
  };

  // Step 1: Try playing disjoint hand melds
  const candidates = generateHandCandidateMelds(workingRack);
  const chosen = pickDisjointMelds(candidates, needIceBreak);
  const chosenPoints = chosen.reduce((s, c) => s + c.points, 0);

  if (needIceBreak) {
    if (chosen.length === 0 || chosenPoints < iceBreakPoints) return draw;
    for (const c of chosen) playNewMeld(c.tiles);
    return commit() ?? draw;
  }

  // Already broken ice: first add valid hand melds
  for (const c of chosen) playNewMeld(c.tiles);

  // Step 2: Extend existing table melds iteratively from remaining rack
  let progress = true;
  while (progress && workingRack.length > 0) {
    progress = false;
    for (let rIdx = 0; rIdx < workingRack.length; rIdx += 1) {
      const tile = workingRack[rIdx];
      if (tile.isJoker && workingRack.length > 1) continue; // Prefer saving Joker unless last tile

      for (let mIdx = 0; mIdx < workingTable.length; mIdx += 1) {
        const meld = workingTable[mIdx];
        const combined = smartArrangeMeld([...meld.tiles, tile]);
        if (evaluateMeld(combined).valid) {
          workingTable[mIdx] = { ...meld, tiles: combined };
          workingRack.splice(rIdx, 1);
          changed = true;
          progress = true;
          break;
        }
      }
      if (progress) break;
    }
  }

  // Step 3: Split long runs (>=5 tiles) to insert a matching middle tile from rack
  if (workingRack.length > 0) {
    for (let rIdx = workingRack.length - 1; rIdx >= 0; rIdx -= 1) {
      const tile = workingRack[rIdx];
      if (tile.isJoker) continue;

      let inserted = false;
      for (let mIdx = 0; mIdx < workingTable.length; mIdx += 1) {
        const meld = workingTable[mIdx];
        const ev = evaluateMeld(meld.tiles);
        if (!ev.valid || ev.kind !== 'run' || meld.tiles.length < 5) continue;

        const targetSuit = meld.tiles.find((t) => !t.isJoker)?.suit;
        if (tile.suit !== targetSuit) continue;

        // A duplicate of a middle value splits the run in two, each half keeping 3+ tiles:
        // [3,4,5,6,7] + rack 5 → [3,4,5(rack)] and [5(table),6,7].
        for (let splitAt = 2; splitAt <= meld.tiles.length - 3; splitAt += 1) {
          const leftCandidate = smartArrangeMeld([...meld.tiles.slice(0, splitAt), tile]);
          const rightCandidate = meld.tiles.slice(splitAt);
          if (
            leftCandidate.length >= 3 &&
            rightCandidate.length >= 3 &&
            evaluateMeld(leftCandidate).valid &&
            evaluateMeld(rightCandidate).valid
          ) {
            workingTable[mIdx] = { id: meld.id, tiles: leftCandidate };
            // The right half follows the left in the table's order
            workingTable.splice(mIdx + 1, 0, { id: makeMeldId(), tiles: rightCandidate });
            workingRack.splice(rIdx, 1);
            changed = true;
            inserted = true;
            break;
          }
        }
        if (inserted) break;
      }
    }
  }

  // Step 4: Swap a rack tile into a table meld with a Joker to free the Joker + form a new meld with 2+ rack tiles
  if (workingRack.length >= 2) {
    for (let mIdx = 0; mIdx < workingTable.length; mIdx += 1) {
      const meld = workingTable[mIdx];
      const jokerIdx = meld.tiles.findIndex((t) => t.isJoker);
      if (jokerIdx === -1) continue;

      const ev = evaluateMeld(meld.tiles);
      if (!ev.valid) continue;

      const neededVal = ev.resolvedValues[jokerIdx];
      let replacementIdx = -1;

      if (ev.kind === 'run') {
        const suit = meld.tiles.find((t) => !t.isJoker)?.suit;
        replacementIdx = workingRack.findIndex((t) => !t.isJoker && t.suit === suit && t.value === neededVal);
      } else if (ev.kind === 'group') {
        const usedSuits = new Set(meld.tiles.filter((t) => !t.isJoker).map((t) => t.suit));
        replacementIdx = workingRack.findIndex(
          (t) => !t.isJoker && t.value === neededVal && !usedSuits.has(t.suit)
        );
      }

      if (replacementIdx !== -1) {
        const replacementTile = workingRack[replacementIdx];
        const freedJoker = meld.tiles[jokerIdx];
        const remainingRack = workingRack.filter((_, idx) => idx !== replacementIdx);
        const newMeldWithJoker = pickDisjointMelds(
          generateHandCandidateMelds([...remainingRack, freedJoker]),
          false
        );

        // Must actually use the freed Joker (conservation law)
        const usesFreedJoker = newMeldWithJoker.some((c) =>
          c.tiles.some((t) => t.id === freedJoker.id)
        );
        if (usesFreedJoker) {
          const updatedTableMeld = meld.tiles.slice();
          updatedTableMeld[jokerIdx] = replacementTile;
          workingTable[mIdx] = { id: meld.id, tiles: smartArrangeMeld(updatedTableMeld) };
          workingRack = [...remainingRack, freedJoker];
          changed = true;
          for (const c of newMeldWithJoker) playNewMeld(c.tiles);
          break;
        }
      }
    }
  }

  // Final verification through authoritative validator
  if (changed && workingRack.length < rack.length) return commit() ?? draw;
  return draw;
}
