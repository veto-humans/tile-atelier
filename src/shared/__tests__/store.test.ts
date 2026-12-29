import { describe, expect, it } from 'vitest';
import { GameClientStore } from '../../lib/game-client';
import {
  compareTilesGroups,
  compareTilesRuns,
  evaluateMeld,
  smartArrangeMeld,
} from '../engine';

describe('GameClientStore Optimistic & Solo Flow', () => {
  it('starts a local solo game with 14 tiles, sorts runs/groups, and reverts uncommitted table moves', () => {
    const store = new GameClientStore();
    store.setPlayerName('測試玩家');
    store.startLocalSolo({ botCount: 2, turnSeconds: 60, iceBreakPoints: 30 });

    const snap = store.getSnapshot();
    expect(snap.mode).toBe('local');
    expect(snap.room).not.toBeNull();
    expect(snap.room!.players).toHaveLength(3);
    expect(snap.draftRack).toHaveLength(14);
    expect(snap.room!.poolCount).toBe(106 - 14 * 3);
    expect(store.isMyTurn()).toBe(true);

    // Move first tile optimistically to a new staging meld on tabletop
    const firstTile = snap.draftRack[0];
    store.moveTileToTable(firstTile.id, 'NEW');
    expect(store.getSnapshot().draftRack).toHaveLength(13);
    expect(store.getSnapshot().draftTable).toHaveLength(1);

    // Validation fails because 1 tile < 3 tiles
    const invalidCommit = store.commitTurn();
    expect(invalidCommit.valid).toBe(false);

    // One-tap revert restores exact turnStart state
    store.revertTurnDraft();
    expect(store.getSnapshot().draftRack).toHaveLength(14);
    expect(store.getSnapshot().draftTable).toHaveLength(0);

    // Sort groups works immediately
    store.sortRack('groups');
    expect(store.getSnapshot().draftRack).toHaveLength(14);

    store.disconnect();
  });

  it('draws a tile into the rack following the active sort mode (runs then groups)', () => {
    const store = new GameClientStore();
    store.sortRack('runs');
    store.startLocalSolo({ botCount: 1, turnSeconds: 0, iceBreakPoints: 30 });

    const beforePool = store.getSnapshot().room!.poolCount;
    store.drawOrPassTurn();

    const afterRuns = store.getSnapshot();
    expect(afterRuns.draftRack).toHaveLength(15);
    expect(afterRuns.room!.poolCount).toBe(beforePool - 1);
    expect(afterRuns.room!.currentTurnIndex).toBe(1);
    for (let i = 1; i < afterRuns.draftRack.length; i += 1) {
      expect(compareTilesRuns(afterRuns.draftRack[i - 1], afterRuns.draftRack[i])).toBeLessThanOrEqual(0);
    }

    // Switch to groups mode and start a fresh solo match, then draw
    store.sortRack('groups');
    store.startLocalSolo({ botCount: 1, turnSeconds: 0, iceBreakPoints: 30 });
    store.drawOrPassTurn();
    const afterGroups = store.getSnapshot();
    expect(afterGroups.draftRack).toHaveLength(15);
    for (let i = 1; i < afterGroups.draftRack.length; i += 1) {
      expect(compareTilesGroups(afterGroups.draftRack[i - 1], afterGroups.draftRack[i])).toBeLessThanOrEqual(0);
    }

    store.disconnect();
  });

  it('handles smartArrangeMeld + Joker values consistently', () => {
    const arranged = smartArrangeMeld([
      { id: 'red-12-a', suit: 'red', value: 12, isJoker: false },
      { id: 'joker-1', suit: 'joker', value: 0, isJoker: true },
      { id: 'red-10-a', suit: 'red', value: 10, isJoker: false },
    ]);
    const ev = evaluateMeld(arranged);
    expect(ev.valid).toBe(true);
    expect(ev.points).toBe(33);
  });
});
