import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeBotMove } from '../bot';
import { BOT_PACE, BOT_THINK_DELAY_MS } from '../constants';
import { meldName } from '../describe';
import { assignPersonas, preferredPersona, PERSONA_IDS } from '../personas';
import { isRunLike, removeTileFromTable } from '../table-layout';
import { GameClientStore } from '../../lib/game-client';
import type { Meld, Tile } from '../types';

const t = (suit: Tile['suit'], value: number, copy = 'a'): Tile => ({
  id: suit === 'joker' ? `joker-${copy}` : `${suit}-${value}-${copy}`,
  suit,
  value: suit === 'joker' ? 0 : value,
  isJoker: suit === 'joker',
});

const ids = (tiles: Tile[]) => tiles.map((x) => x.id);

describe('Pulling a tile out of the middle of a run splits it in two', () => {
  const run: Meld = {
    id: 'm-run',
    tiles: [t('blue', 3), t('blue', 4), t('blue', 5), t('blue', 6), t('blue', 7)],
    row: 0,
    x: 0,
  };

  it('leaves 3-4 and 6-7, the right half straight after the left in the table order', () => {
    const res = removeTileFromTable([run], 'blue-5-a');
    expect(res.tile?.id).toBe('blue-5-a');
    expect(res.table).toHaveLength(2);
    const left = res.table.find((m) => m.id === 'm-run')!;
    const right = res.table.find((m) => m.id === res.splitRightId)!;
    expect(ids(left.tiles)).toEqual(['blue-3-a', 'blue-4-a']);
    expect(ids(right.tiles)).toEqual(['blue-6-a', 'blue-7-a']);
    expect(res.table.map((m) => m.id)).toEqual(['m-run', res.splitRightId]);
  });

  it('only trims the end of a run, and never splits a group', () => {
    const end = removeTileFromTable([run], 'blue-7-a');
    expect(end.table).toHaveLength(1);
    expect(end.splitRightId).toBeNull();
    expect(ids(end.table[0].tiles)).toEqual(['blue-3-a', 'blue-4-a', 'blue-5-a', 'blue-6-a']);

    const group: Meld = {
      id: 'm-group',
      tiles: [t('red', 8), t('blue', 8), t('amber', 8), t('black', 8)],
      row: 0,
      x: 0,
    };
    const g = removeTileFromTable([group], 'blue-8-a');
    expect(g.table).toHaveLength(1);
    expect(g.table[0].tiles).toHaveLength(3);
  });

  it('treats a same-suit run still being built as a run, and a joker in the middle too', () => {
    expect(isRunLike([t('red', 2), t('red', 3), t('red', 5)])).toBe(true);
    expect(isRunLike([t('red', 2), t('blue', 3), t('red', 4)])).toBe(false);

    const withJoker: Meld = {
      id: 'm-j',
      tiles: [t('amber', 9), t('joker', 0), t('amber', 11), t('amber', 12)],
      row: 1,
      x: 2,
    };
    const res = removeTileFromTable([withJoker], 'joker-a');
    expect(res.table).toHaveLength(2);
    expect(ids(res.table.find((m) => m.id === 'm-j')!.tiles)).toEqual(['amber-9-a']);
  });

  it('the store splits the run when a table tile is dragged out of the middle', () => {
    const store = new GameClientStore();
    store.startLocalSolo({ botCount: 1, turnSeconds: 0, iceBreakPoints: 30 });
    // Put a broken-ice run on the felt as if it had been there all along
    const snap = store.getSnapshot();
    (snap.room!.players[0] as { hasBrokenIce: boolean }).hasBrokenIce = true;
    const table = [run];
    // @ts-expect-error reach into the store for a focused test
    // An empty hand: a dealt tile can share an id with the test's run (ids are suit-value-copy)
    store.snapshot = { ...snap, draftTable: table, turnStartTable: table, draftRack: [], turnStartRack: [] };

    store.dropTileOnTable('blue-5-a', { sourceMeldId: 'm-run', dropPoint: { row: 2, x: 0 } });
    const after = store.getSnapshot().draftTable;
    const lengths = after.map((m) => m.tiles.length).sort();
    expect(lengths).toEqual([1, 2, 2]);
    store.disconnect();
  });
});

describe("Bots play their turn one tile at a time, at a person's pace", () => {
  it('lays each tile down on its own, and the last step is the final table', () => {
    const move = computeBotMove({
      table: [],
      rack: [
        t('red', 10),
        t('red', 11),
        t('red', 12),
        t('blue', 9),
        t('amber', 9),
        t('black', 9),
        t('amber', 2),
      ],
      hasBrokenIce: false,
      iceBreakPoints: 30,
    });
    expect(move.action).toBe('commit');
    expect(move.steps.length).toBe(6);
    expect(move.steps.every((s) => s.kind === 'place' && s.fromRack)).toBe(true);
    move.steps.forEach((s, i) => expect(s.rackCount).toBe(7 - (i + 1)));
    expect(move.steps[move.steps.length - 1].table).toEqual(move.nextTable);
    const texts = move.steps.map((s) => s.text);
    expect(texts).toEqual(expect.arrayContaining(['接上 紅 12，湊成 紅 10–12']));
    expect(texts.filter((x) => x.startsWith('放下'))).toHaveLength(2);
    expect(texts.some((x) => x.endsWith('湊成 三張 9'))).toBe(true);
    // The step that finishes the first set also holds a beat longer while the bot looks for the next
    const finishFirst = move.steps[2];
    expect(finishFirst.holdMs).toBeGreaterThanOrEqual(BOT_PACE.place + BOT_PACE.completeBeat - 100);
  });

  it('describes extending a meld on the table', () => {
    const table: Meld[] = [{ id: 'm-1', tiles: [t('red', 3), t('red', 4), t('red', 5)] }];
    const move = computeBotMove({
      table,
      rack: [t('red', 6), t('black', 1)],
      hasBrokenIce: true,
      iceBreakPoints: 30,
    });
    expect(move.action).toBe('commit');
    expect(move.steps).toHaveLength(1);
    expect(move.steps[0]).toMatchObject({ kind: 'extend', text: '把 紅 6 接到 紅 3–5' });
    expect(move.steps[0].placedTileIds).toEqual(['red-6-a']);
  });

  it('names melds in short words', () => {
    expect(meldName([t('red', 3), t('joker', 0), t('red', 5)])).toBe('紅 3–5（含百搭）');
    expect(meldName([t('red', 7), t('blue', 7), t('black', 7), t('amber', 7)])).toBe('四張 7');
  });

  describe('solo playback timing', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('shows one tile per step and keeps the move off the real table until the last one', () => {
      const store = new GameClientStore();
      store.startLocalSolo({ botCount: 1, turnSeconds: 0, iceBreakPoints: 30 });
      // Give the bot a hand it can open with, then hand it the turn
      // @ts-expect-error private seat access for a focused test
      const bot = store.localSeats[1];
      bot.rack = [t('red', 10), t('red', 11), t('red', 12), t('blue', 9), t('amber', 9), t('black', 9), t('amber', 2)];
      store.drawOrPassTurn();
      expect(store.getSnapshot().room!.currentTurnIndex).toBe(1);

      // Thinking, then the first tile goes down on its own
      vi.advanceTimersByTime(BOT_THINK_DELAY_MS + 600);
      const first = store.getSnapshot();
      expect(first.botPlayback?.step).toBe(1);
      expect(first.botPlayback?.total).toBe(6);
      expect(first.remoteDraftTable).toHaveLength(1);
      expect(first.remoteDraftTable![0].tiles).toHaveLength(1);
      expect(first.room!.table).toHaveLength(0);

      let elapsed = 0;
      let lastStep = 1;
      while (store.getSnapshot().botPlayback && elapsed < 60_000) {
        vi.advanceTimersByTime(50);
        elapsed += 50;
        const now = store.getSnapshot();
        if (!now.botPlayback) break;
        expect(now.botPlayback.step).toBeGreaterThanOrEqual(lastStep);
        lastStep = now.botPlayback.step;
        expect(now.room!.table).toHaveLength(0);
      }
      // Six tiles at a person's pace: well over five seconds
      expect(elapsed).toBeGreaterThan(5 * BOT_PACE.placeNext);
      const done = store.getSnapshot();
      expect(done.botPlayback).toBeNull();
      expect(done.room!.table).toHaveLength(2);
      expect(done.room!.currentTurnIndex).toBe(0);
      store.disconnect();
    });
  });
});

describe('Drawing never reshuffles the rack', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const startArranged = () => {
    const store = new GameClientStore();
    store.startLocalSolo({ botCount: 1, turnSeconds: 0, iceBreakPoints: 30 });
    const rack = store.getSnapshot().draftRack;
    // Arrange it by hand: last tile to the front, the first to the back
    store.reorderRackTile(rack[rack.length - 1].id, 0);
    store.reorderRackTile(store.getSnapshot().draftRack[1].id, 99);
    return store;
  };

  it('a drawn tile slots in and every other tile keeps its place', () => {
    const store = startArranged();
    const before = ids(store.getSnapshot().draftRack);
    store.drawOrPassTurn();
    const after = store.getSnapshot().draftRack;
    expect(after).toHaveLength(before.length + 1);
    const drawn = after.find((x) => !before.includes(x.id))!;
    expect(ids(after).filter((id) => id !== drawn.id)).toEqual(before);
    store.disconnect();
  });

  it('tiles laid out this turn come back to the spots they left, then the draw slots in', () => {
    const store = startArranged();
    const before = ids(store.getSnapshot().draftRack);
    // Lay two tiles out on the felt, then give up and draw instead
    store.dropTileOnTable(before[3], {});
    store.dropTileOnTable(before[7], {});
    expect(store.getSnapshot().draftRack).toHaveLength(before.length - 2);
    store.drawOrPassTurn();
    const after = ids(store.getSnapshot().draftRack);
    expect(after.filter((id) => before.includes(id))).toEqual(before);
    store.disconnect();
  });

  it('taking it all back (還原) keeps the order I gave the rack this turn', () => {
    const store = startArranged();
    const before = ids(store.getSnapshot().draftRack);
    store.dropTileOnTable(before[2], {});
    store.revertTurnDraft();
    expect(ids(store.getSnapshot().draftRack)).toEqual(before);
    store.disconnect();
  });
});

describe('Picking your own face', () => {
  it('a face picked by hand wins over one derived from a name, and nobody shares a face', () => {
    const derived = preferredPersona('阿福');
    const faces = assignPersonas([
      { name: '阿福' },
      { name: '我', persona: derived },
      { name: '小白' },
    ]);
    expect(faces[1]).toBe(derived);
    expect(faces[0]).not.toBe(derived);
    expect(new Set(faces).size).toBe(3);
  });

  it('between two people who picked the same face, the earlier seat keeps it', () => {
    const faces = assignPersonas([
      { name: 'A', persona: 'beret' },
      { name: 'B', persona: 'beret' },
    ]);
    expect(faces[0]).toBe('beret');
    expect(faces[1]).not.toBe('beret');
    expect(PERSONA_IDS).toContain(faces[1]);
  });

  it('the store puts my pick on my seat in a solo game', () => {
    const store = new GameClientStore();
    store.startLocalSolo({ botCount: 2, turnSeconds: 0, iceBreakPoints: 30 });
    store.setPlayerPersona('glasses');
    const room = store.getSnapshot().room!;
    expect(room.players[0].persona).toBe('glasses');
    expect(store.getSnapshot().myPersonaPick).toBe('glasses');
    store.disconnect();
  });
});
