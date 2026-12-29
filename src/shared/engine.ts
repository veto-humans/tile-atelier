import {
  ICE_BREAK_DEFAULT,
  JOKER_PENALTY_POINTS,
  ROOM_CODE_ALPHABET,
  SUITS,
  SUIT_META,
} from './constants';
import type {
  Meld,
  MeldEvaluation,
  PlayerSeat,
  RackSortMode,
  RoundScoreRow,
  Suit,
  Tile,
  TurnValidationResult,
} from './types';

/** Creates the 106-tile deck (2 sets of 4 suits x 1..13 + 2 Jokers). */
export function createDeck(): Tile[] {
  const deck: Tile[] = [];
  const copies = ['a', 'b'] as const;

  for (const copy of copies) {
    for (const suit of SUITS) {
      for (let value = 1; value <= 13; value += 1) {
        deck.push({
          id: `${suit}-${value}-${copy}`,
          suit,
          value,
          isJoker: false,
        });
      }
    }
  }

  deck.push({ id: 'joker-1', suit: 'joker', value: 0, isJoker: true });
  deck.push({ id: 'joker-2', suit: 'joker', value: 0, isJoker: true });

  return deck;
}

/** Fisher-Yates shuffle using CSPRNG when available. */
export function shuffleDeck(tiles: Tile[], rng?: () => number): Tile[] {
  const copy = tiles.slice();
  const nextRand =
    rng ??
    (() => {
      if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
        const buf = new Uint32Array(1);
        crypto.getRandomValues(buf);
        return buf[0] / 0x100000000;
      }
      return Math.random();
    });

  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(nextRand() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

export function generateRoomCode(length = 6): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    let idx: number;
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      idx = buf[0] % ROOM_CODE_ALPHABET.length;
    } else {
      idx = Math.floor(Math.random() * ROOM_CODE_ALPHABET.length);
    }
    out += ROOM_CODE_ALPHABET[idx];
  }
  return out;
}

export function makeMeldId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `m-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `m-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Evaluates a meld strictly in its current tile order (for runs) or suit uniqueness (for groups).
 */
export function evaluateMeld(tiles: Tile[]): MeldEvaluation {
  if (tiles.length < 3) {
    return {
      valid: false,
      kind: 'invalid',
      points: 0,
      reason: `還差 ${3 - tiles.length} 張才成組（需至少 3 張）`,
      resolvedValues: tiles.map((t) => t.value),
    };
  }

  const nonJokers = tiles.filter((t) => !t.isJoker);
  if (nonJokers.length === 0) {
    return {
      valid: false,
      kind: 'invalid',
      points: 0,
      reason: '牌組不能全為百搭牌',
      resolvedValues: tiles.map(() => 0),
    };
  }

  // 1. Check Group (刻組): 3-4 tiles, same number, distinct suits
  if (tiles.length <= 4) {
    const targetVal = nonJokers[0].value;
    const sameValue = nonJokers.every((t) => t.value === targetVal);
    const suitSet = new Set(nonJokers.map((t) => t.suit));
    if (sameValue && suitSet.size === nonJokers.length) {
      return {
        valid: true,
        kind: 'group',
        points: targetVal * tiles.length,
        resolvedValues: tiles.map(() => targetVal),
      };
    }
  }

  // 2. Check Run (順組): 3-13 tiles, same suit, strictly ascending consecutive values in 1..13
  if (tiles.length <= 13) {
    const targetSuit = nonJokers[0].suit;
    const sameSuit = nonJokers.every((t) => t.suit === targetSuit);
    if (sameSuit) {
      // Find first non-joker to anchor start value: startValue = firstNonJoker.value - firstNonJokerIndex
      const firstIdx = tiles.findIndex((t) => !t.isJoker);
      const startVal = tiles[firstIdx].value - firstIdx;
      const endVal = startVal + tiles.length - 1;

      if (startVal >= 1 && endVal <= 13) {
        let matches = true;
        const resolvedValues: number[] = [];
        for (let i = 0; i < tiles.length; i += 1) {
          const expected = startVal + i;
          const tile = tiles[i];
          if (!tile.isJoker && tile.value !== expected) {
            matches = false;
            break;
          }
          resolvedValues.push(expected);
        }

        if (matches) {
          const points = resolvedValues.reduce((acc, v) => acc + v, 0);
          const hasLeadingJoker = tiles[0].isJoker && endVal < 13;
          const hasTrailingJoker = tiles[tiles.length - 1].isJoker && startVal > 1;
          const singleEndJoker =
            (tiles[0].isJoker && !tiles[tiles.length - 1].isJoker && endVal < 13) ||
            (tiles[tiles.length - 1].isJoker && !tiles[0].isJoker && startVal > 1);

          return {
            valid: true,
            kind: 'run',
            points,
            resolvedValues,
            canFlipJokerEnd: Boolean(singleEndJoker || (hasLeadingJoker && hasTrailingJoker && false)),
          };
        }
      }
    }
  }

  return {
    valid: false,
    kind: 'invalid',
    points: 0,
    reason: '需為同數字異花色（3–4張）或同花色連續順子（1–13）',
    resolvedValues: tiles.map((t) => t.value),
  };
}

/**
 * Attempts to arrange an unordered bag of tiles into a valid Run or Group.
 * Useful when a player taps multiple tiles in their rack or drops a tile onto an existing meld.
 */
export function smartArrangeMeld(tiles: Tile[]): Tile[] {
  if (tiles.length <= 1) return tiles.slice();

  // If already valid in current order and is a run, preserve user's chosen joker end placement
  const currentEval = evaluateMeld(tiles);
  if (currentEval.valid && currentEval.kind === 'run') {
    return tiles.slice();
  }

  const jokers = tiles.filter((t) => t.isJoker);
  const nonJokers = tiles.filter((t) => !t.isJoker);
  if (nonJokers.length === 0) return tiles.slice();

  // Try Group ordering
  const targetVal = nonJokers[0].value;
  const sameVal = nonJokers.every((t) => t.value === targetVal);
  const distinctSuits = new Set(nonJokers.map((t) => t.suit)).size === nonJokers.length;
  if (tiles.length <= 4 && sameVal && distinctSuits) {
    const sortedNonJokers = nonJokers
      .slice()
      .sort((a, b) => SUIT_META[a.suit].order - SUIT_META[b.suit].order);
    return [...sortedNonJokers, ...jokers];
  }

  // Try Run ordering
  const targetSuit = nonJokers[0].suit;
  const sameSuit = nonJokers.every((t) => t.suit === targetSuit);
  if (sameSuit && tiles.length <= 13) {
    const sorted = nonJokers.slice().sort((a, b) => a.value - b.value);
    // Ensure strictly increasing values
    let strictlyUnique = true;
    for (let i = 1; i < sorted.length; i += 1) {
      if (sorted[i].value === sorted[i - 1].value) {
        strictlyUnique = false;
        break;
      }
    }

    if (strictlyUnique) {
      let remainingJokers = jokers.slice();
      const arranged: Tile[] = [];
      let validRun = true;

      for (let i = 0; i < sorted.length; i += 1) {
        const cur = sorted[i];
        if (i > 0) {
          const gap = cur.value - sorted[i - 1].value - 1;
          if (gap > remainingJokers.length) {
            validRun = false;
            break;
          }
          for (let g = 0; g < gap; g += 1) {
            const jTile = remainingJokers.shift();
            if (jTile) arranged.push(jTile);
          }
        }
        arranged.push(cur);
      }

      if (validRun) {
        // Place extra jokers on high end (<=13) first for higher points, then low end (>=1)
        let highVal = sorted[sorted.length - 1].value;
        let lowVal = sorted[0].value;
        while (remainingJokers.length > 0) {
          const jTile = remainingJokers.shift()!;
          if (highVal < 13) {
            arranged.push(jTile);
            highVal += 1;
          } else if (lowVal > 1) {
            arranged.unshift(jTile);
            lowVal -= 1;
          } else {
            arranged.push(jTile);
          }
        }
        return arranged;
      }
      // For 2-tile runs-in-progress with a gap (e.g. [9●, 7●]), order ascending -> [7●, 9●]
      if (tiles.length === 2 && sorted.length === 2) {
        return sorted;
      }
    }
  }

  return tiles.slice();
}

/**
 * Flips a single end Joker in a valid run from leading to trailing (or vice-versa).
 * E.g. [Joker, 10, 11] <-> [10, 11, Joker]
 */
export function flipRunJokerEnd(tiles: Tile[]): Tile[] {
  const ev = evaluateMeld(tiles);
  if (!ev.valid || ev.kind !== 'run' || !ev.canFlipJokerEnd) return tiles;

  if (tiles[0].isJoker && !tiles[tiles.length - 1].isJoker) {
    return [...tiles.slice(1), tiles[0]];
  }
  if (tiles[tiles.length - 1].isJoker && !tiles[0].isJoker) {
    return [tiles[tiles.length - 1], ...tiles.slice(0, -1)];
  }
  return tiles;
}

/**
 * Splits a meld into two melds at `splitIndex` (tile at splitIndex starts the right meld).
 * Places the right half adjacent on the exact same 2D row.
 */
export function splitMeldAt(meld: Meld, splitIndex: number): [Meld, Meld] | null {
  if (splitIndex <= 0 || splitIndex >= meld.tiles.length) return null;
  const leftTiles = meld.tiles.slice(0, splitIndex);
  const rightTiles = meld.tiles.slice(splitIndex);
  return [
    { id: meld.id, tiles: leftTiles, row: meld.row, x: meld.x },
    {
      id: makeMeldId(),
      tiles: rightTiles,
      row: meld.row,
      x: (meld.x ?? 0) + leftTiles.length + 0.65,
    },
  ];
}

function multisetDiff(after: Tile[], before: Tile[]): { added: Tile[]; removed: Tile[] } {
  const beforeMap = new Map<string, Tile>();
  for (const t of before) beforeMap.set(t.id, t);

  const afterMap = new Map<string, Tile>();
  for (const t of after) afterMap.set(t.id, t);

  const added: Tile[] = [];
  const removed: Tile[] = [];

  for (const t of after) {
    if (!beforeMap.has(t.id)) added.push(t);
  }
  for (const t of before) {
    if (!afterMap.has(t.id)) removed.push(t);
  }

  return { added, removed };
}

function sameTileIdSequence(a: Tile[], b: Tile[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].id !== b[i].id) return false;
  }
  return true;
}

/**
 * Authoritative validator run both optimistically on client and strictly on Durable Object server.
 */
export function validateTurnCommit(params: {
  turnStartTable: Meld[];
  turnStartRack: Tile[];
  nextTable: Meld[];
  nextRack: Tile[];
  hasBrokenIce: boolean;
  iceBreakPoints: number;
}): TurnValidationResult {
  const { turnStartTable, turnStartRack, nextTable, nextRack, hasBrokenIce, iceBreakPoints } = params;

  const nonEmptyNextTable = nextTable.filter((m) => m.tiles.length > 0);
  const startTableTiles = turnStartTable.flatMap((m) => m.tiles);
  const nextTableTiles = nonEmptyNextTable.flatMap((m) => m.tiles);

  // Check duplicate tile IDs across table + rack
  const seenIds = new Set<string>();
  for (const t of [...nextTableTiles, ...nextRack]) {
    if (seenIds.has(t.id)) {
      return {
        valid: false,
        reason: '偵測到重複的牌面識別碼，已拒絕提交',
        playedFromRackCount: 0,
        iceBreakPointsEarned: 0,
        newHasBrokenIce: hasBrokenIce,
      };
    }
    seenIds.add(t.id);
  }

  // Conservation law: total union of tiles must equal turnStartTable + turnStartRack
  const startTotalMap = new Map<string, Tile>();
  for (const t of [...startTableTiles, ...turnStartRack]) startTotalMap.set(t.id, t);

  if (seenIds.size !== startTotalMap.size) {
    return {
      valid: false,
      reason: '牌面總數與回合初不一致',
      playedFromRackCount: 0,
      iceBreakPointsEarned: 0,
      newHasBrokenIce: hasBrokenIce,
    };
  }
  for (const id of seenIds) {
    if (!startTotalMap.has(id)) {
      return {
        valid: false,
        reason: '偵測到不屬於本回合的牌面',
        playedFromRackCount: 0,
        iceBreakPointsEarned: 0,
        newHasBrokenIce: hasBrokenIce,
      };
    }
  }

  // No table tile from turnStartTable may be pulled back into nextRack
  const nextRackIds = new Set(nextRack.map((t) => t.id));
  for (const t of startTableTiles) {
    if (nextRackIds.has(t.id)) {
      return {
        valid: false,
        reason: '桌面上原有的牌不可收回手牌',
        playedFromRackCount: 0,
        iceBreakPointsEarned: 0,
        newHasBrokenIce: hasBrokenIce,
      };
    }
  }

  const { removed: playedFromRack } = multisetDiff(nextRack, turnStartRack);
  if (playedFromRack.length === 0) {
    return {
      valid: false,
      reason: '出牌時至少需從手牌打出 1 張牌（否則請按摸牌）',
      playedFromRackCount: 0,
      iceBreakPointsEarned: 0,
      newHasBrokenIce: hasBrokenIce,
    };
  }

  // Validate every meld on the table
  for (let i = 0; i < nonEmptyNextTable.length; i += 1) {
    const ev = evaluateMeld(nonEmptyNextTable[i].tiles);
    if (!ev.valid) {
      return {
        valid: false,
        reason: `桌面上第 ${i + 1} 組牌不合法：${ev.reason ?? '請檢查牌型'}`,
        playedFromRackCount: playedFromRack.length,
        iceBreakPointsEarned: 0,
        newHasBrokenIce: hasBrokenIce,
      };
    }
  }

  // Initial Meld (破冰) rules when !hasBrokenIce and iceBreakPoints > 0
  if (!hasBrokenIce && iceBreakPoints > 0) {
    // Before breaking ice, player may NOT modify existing table melds
    const startMap = new Map(turnStartTable.map((m) => [m.id, m]));
    const matchedStartIds = new Set<string>();
    let addedPoints = 0;

    for (const meld of nonEmptyNextTable) {
      const prev = startMap.get(meld.id);
      if (prev && sameTileIdSequence(prev.tiles, meld.tiles)) {
        matchedStartIds.add(meld.id);
      } else {
        // Must consist strictly of tiles played from rack this turn
        const hasExistingTableTile = meld.tiles.some((t) =>
          startTableTiles.some((st) => st.id === t.id)
        );
        if (hasExistingTableTile) {
          return {
            valid: false,
            reason: `尚未完成 ${iceBreakPoints} 點破冰，暫時不能拆改或接續桌面既有的牌組`,
            playedFromRackCount: playedFromRack.length,
            iceBreakPointsEarned: 0,
            newHasBrokenIce: false,
          };
        }
        addedPoints += evaluateMeld(meld.tiles).points;
      }
    }

    if (matchedStartIds.size !== turnStartTable.length) {
      return {
        valid: false,
        reason: `尚未完成 ${iceBreakPoints} 點破冰，桌面既有牌組須保持完整`,
        playedFromRackCount: playedFromRack.length,
        iceBreakPointsEarned: 0,
        newHasBrokenIce: false,
      };
    }

    if (addedPoints < iceBreakPoints) {
      return {
        valid: false,
        reason: `還差 ${iceBreakPoints - addedPoints} 點即可破冰（目前 ${addedPoints} / ${iceBreakPoints}）`,
        playedFromRackCount: playedFromRack.length,
        iceBreakPointsEarned: addedPoints,
        newHasBrokenIce: false,
      };
    }

    return {
      valid: true,
      playedFromRackCount: playedFromRack.length,
      iceBreakPointsEarned: addedPoints,
      newHasBrokenIce: true,
    };
  }

  return {
    valid: true,
    playedFromRackCount: playedFromRack.length,
    iceBreakPointsEarned: 0,
    newHasBrokenIce: true,
  };
}

/** Calculates penalty points for remaining tiles in a player's rack. */
export function calculateRackPoints(rack: Tile[]): number {
  return rack.reduce((sum, tile) => sum + (tile.isJoker ? JOKER_PENALTY_POINTS : tile.value), 0);
}

/**
 * End-of-round scoring.
 * If winnerId is null (pool exhausted & everyone passes), lowest remaining points wins.
 */
export function scoreRound(
  players: PlayerSeat[],
  explicitWinnerId: string | null
): { winnerId: string; rows: RoundScoreRow[] } {
  let winnerId = explicitWinnerId;
  if (!winnerId) {
    let best = players[0];
    let bestPts = calculateRackPoints(best.rack);
    for (let i = 1; i < players.length; i += 1) {
      const pts = calculateRackPoints(players[i].rack);
      if (pts < bestPts) {
        best = players[i];
        bestPts = pts;
      }
    }
    winnerId = best.id;
  }

  let penaltySum = 0;
  const penalties = new Map<string, number>();
  for (const p of players) {
    const pts = calculateRackPoints(p.rack);
    penalties.set(p.id, pts);
    if (p.id !== winnerId) {
      penaltySum += pts;
    }
  }

  const winnerPenalty = penalties.get(winnerId) ?? 0;
  const rows: RoundScoreRow[] = players.map((p) => {
    const remainingPoints = penalties.get(p.id) ?? 0;
    const isWinner = p.id === winnerId;
    const roundDelta = isWinner ? penaltySum - winnerPenalty : -remainingPoints;
    const totalScore = p.score + roundDelta;
    return {
      playerId: p.id,
      name: p.name,
      isBot: p.isBot,
      remainingCount: p.rack.length,
      remainingPoints,
      roundDelta,
      totalScore,
      isWinner,
    };
  });

  return { winnerId, rows };
}

export function compareTilesRuns(a: Tile, b: Tile): number {
  const sa = SUIT_META[a.suit].order;
  const sb = SUIT_META[b.suit].order;
  if (sa !== sb) return sa - sb;
  if (a.value !== b.value) return a.value - b.value;
  return a.id.localeCompare(b.id);
}

export function compareTilesGroups(a: Tile, b: Tile): number {
  if (a.isJoker !== b.isJoker) return a.isJoker ? 1 : -1;
  if (a.value !== b.value) return a.value - b.value;
  const sa = SUIT_META[a.suit].order;
  const sb = SUIT_META[b.suit].order;
  if (sa !== sb) return sa - sb;
  return a.id.localeCompare(b.id);
}

/** Sorts rack tiles by Suit then Value (ideal for spotting 7-8-9 runs). */
export function sortRackRuns(tiles: Tile[]): Tile[] {
  return tiles.slice().sort(compareTilesRuns);
}

/** Sorts rack tiles by Value then Suit (ideal for spotting 7-7-7 groups). */
export function sortRackGroups(tiles: Tile[]): Tile[] {
  return tiles.slice().sort(compareTilesGroups);
}

/** True when the rack reads in the order its sort button would give it */
export function isRackSorted(rack: Tile[], mode: RackSortMode): boolean {
  const cmp = mode === 'runs' ? compareTilesRuns : compareTilesGroups;
  for (let i = 1; i < rack.length; i += 1) {
    if (cmp(rack[i - 1], rack[i]) > 0) return false;
  }
  return true;
}

/** Beside the tile's closest partner in a hand-arranged rack, or at the end when none */
function partnerSpot(rack: Tile[], tile: Tile, mode: RackSortMode): number {
  if (tile.isJoker) {
    let last = -1;
    rack.forEach((t, i) => {
      if (t.isJoker) last = i;
    });
    return last === -1 ? rack.length : last + 1;
  }
  const runSpot = () => {
    const below = rack.findIndex((t) => !t.isJoker && t.suit === tile.suit && t.value === tile.value - 1);
    if (below !== -1) return below + 1;
    const above = rack.findIndex((t) => !t.isJoker && t.suit === tile.suit && t.value === tile.value + 1);
    return above;
  };
  const groupSpot = () => {
    let last = -1;
    rack.forEach((t, i) => {
      if (!t.isJoker && t.value === tile.value) last = i;
    });
    return last === -1 ? -1 : last + 1;
  };
  const first = mode === 'runs' ? runSpot() : groupSpot();
  if (first !== -1) return first;
  const second = mode === 'runs' ? groupSpot() : runSpot();
  return second !== -1 ? second : rack.length;
}

/**
 * Puts new tiles (a draw, a tile taken back off the felt) into the rack without moving any
 * other tile. A rack still in sorted order gets each tile at its sorted spot, so it stays
 * sorted; a rack the player arranged by hand gets it beside its closest partner (the next
 * number in its colour, or the same number), or at the end when nothing goes with it.
 */
export function insertTilesIntoRack(rack: Tile[], newTiles: Tile[], mode: RackSortMode): Tile[] {
  const result = rack.slice();
  const sorted = isRackSorted(rack, mode);
  const cmp = mode === 'runs' ? compareTilesRuns : compareTilesGroups;
  for (const tile of newTiles) {
    let idx: number;
    if (sorted) {
      idx = result.findIndex((existing) => cmp(existing, tile) > 0);
      if (idx === -1) idx = result.length;
    } else {
      idx = partnerSpot(result, tile, mode);
    }
    result.splice(idx, 0, tile);
  }
  return result;
}

/**
 * Estimates points of selected rack tiles if they form a valid meld on their own.
 */
export function previewSelectedMeld(tiles: Tile[]): MeldEvaluation {
  if (tiles.length === 0) {
    return { valid: false, kind: 'invalid', points: 0, resolvedValues: [] };
  }
  const arranged = smartArrangeMeld(tiles);
  return evaluateMeld(arranged);
}

/** Checks whether adding `selectedTiles` to `targetMeld` forms a valid meld after smartArrangeMeld. */
export function canInsertIntoMeld(targetMeld: Meld, selectedTiles: Tile[]): MeldEvaluation {
  if (selectedTiles.length === 0) {
    return { valid: false, kind: 'invalid', points: 0, resolvedValues: [] };
  }
  const combined = smartArrangeMeld([...targetMeld.tiles, ...selectedTiles]);
  return evaluateMeld(combined);
}

/** Returns display helper label for ice-break threshold */
export function getEffectiveIceBreak(_configIceBreak?: number): number {
  return ICE_BREAK_DEFAULT;
}

export function isValidSuit(suit: string): suit is Suit {
  return suit === 'red' || suit === 'blue' || suit === 'amber' || suit === 'black';
}
