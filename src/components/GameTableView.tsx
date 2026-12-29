import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useMotionValue } from 'motion/react';
import {
  ArrowCounterClockwise,
  ArrowsLeftRight,
  CaretDown,
  Check,
  Copy,
  PencilSimple,
  Question,
  Rows,
  Scissors,
  SignOut,
  Timer,
  X,
} from '@phosphor-icons/react';
import type { GameSnapshot } from '../lib/game-client';
import { gameStore } from '../lib/game-client';
import { captureElementRect, type OriginRect } from '../lib/origin-anim';
import { soundEngine } from '../lib/sound';
import {
  evaluateMeld,
  previewSelectedMeld,
} from '../shared/engine';
import {
  couldBecomeMeld,
  feltTileLimits,
  fitFelt,
  flowLayout,
  meldPxHeight,
  meldPxWidth,
  partitionTilesIntoMelds,
  planInsert,
  rowPitch,
  stickyFelt,
  stickyLayout,
  tilePitch,
  type DropHint,
  type DropResolution,
  type FeltGeometry,
  type FeltLayout,
  type MeldPlacement,
  type StickyFelt,
} from '../shared/table-layout';
import { meldName, tileName } from '../shared/describe';
import { SUIT_META } from '../shared/constants';
import { personaMap, type PersonaId, type PersonaMood } from '../shared/personas';
import type { Meld, PublicPlayerSeat, RackSortMode, Tile } from '../shared/types';
import { Avatar } from './Avatar';
import { PersonaPicker } from './PersonaPicker';
import { LeaveConfirm } from './LeaveConfirm';
import { MeldGroup } from './MeldGroup';
import { PlayerRack } from './PlayerRack';
import { RulesSheet } from './RulesSheet';
import { SegmentedControl } from './SegmentedControl';
import { SettingsMenu } from './SettingsMenu';
import { TileDragGhost } from './TileView';
import { VictoryModal } from './VictoryModal';

interface GameTableViewProps {
  snapshot: GameSnapshot;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onExit: () => void;
}

type DropTarget =
  | { kind: 'meld'; meldId: string }
  | { kind: 'board'; dropPoint: { row: number; x: number }; preview: DropResolution }
  | { kind: 'rack' }
  | null;

interface ActiveDragState {
  tile: Tile;
  source: 'rack' | 'table';
  sourceMeldId: string | null;
  startX: number;
  startY: number;
  active: boolean;
  dropTarget: DropTarget;
}

export function GameTableView({
  snapshot,
  theme,
  onToggleTheme,
  onExit,
}: GameTableViewProps) {
  const room = snapshot.room!;
  const isMyTurn = gameStore.isMyTurn();
  const me = room.players.find((p) => p.id === room.myPlayerId);
  const activePlayer = room.players[room.currentTurnIndex];

  const [selectedRackIds, setSelectedRackIds] = useState<string[]>([]);
  const [activeTableTileId, setActiveTableTileId] = useState<string | null>(null);
  const sortMode = snapshot.rackSortMode;
  const [compactTable, setCompactTable] = useState(false);
  const [showPlayersSheet, setShowPlayersSheet] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [rulesTriggerRect, setRulesTriggerRect] = useState<OriginRect | null>(null);
  const [copiedRoom, setCopiedRoom] = useState(false);
  const [showLeave, setShowLeave] = useState(false);
  const [leaveRect, setLeaveRect] = useState<OriginRect | null>(null);
  const exitBtnRef = useRef<HTMLButtonElement>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [drawFlightOffset, setDrawFlightOffset] = useState<{ x: number; y: number } | null>(null);
  const [arenaSize, setArenaSize] = useState({ width: 375, height: 340 });
  const [editingMyName, setEditingMyName] = useState(false);
  const [myNameDraft, setMyNameDraft] = useState('');
  const isNameImeRef = useRef(false);

  const drawPileRef = useRef<HTMLSpanElement>(null);
  const rackAreaRef = useRef<HTMLDivElement>(null);
  const rulesBtnRef = useRef<HTMLButtonElement>(null);
  const arenaInnerRef = useRef<HTMLDivElement>(null);
  const boardCanvasRef = useRef<HTMLDivElement>(null);

  // MotionValues for 120fps pointer drag ghost (zero React state updates during pointermove)
  const dragX = useMotionValue(-999);
  const dragY = useMotionValue(-999);
  const [draggingTile, setDraggingTile] = useState<Tile | null>(null);
  const [dropHighlight, setDropHighlight] = useState<DropTarget>(null);
  const dragRef = useRef<ActiveDragState | null>(null);
  const lastDragEndAtRef = useRef(0);

  // The felt's own box. Its size never depends on what's on it (the scrollbar gutter is always
  // reserved), so laying the table out can't feed back into the measurement. One read per frame,
  // and a pixel of wobble is ignored.
  useEffect(() => {
    const el = arenaInnerRef.current;
    if (!el) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const cs = window.getComputedStyle(el);
      const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
      const w = Math.floor(el.clientWidth - padX);
      const h = Math.floor(el.clientHeight - padY);
      if (w <= 0 || h <= 0) return;
      setArenaSize((prev) =>
        Math.abs(prev.width - w) < 2 && Math.abs(prev.height - h) < 2 ? prev : { width: w, height: h }
      );
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(schedule);
      ro.observe(el);
      return () => {
        ro.disconnect();
        if (frame) window.cancelAnimationFrame(frame);
      };
    }
    window.addEventListener('resize', schedule);
    return () => window.removeEventListener('resize', schedule);
  }, []);

  // Sync timer locally without any server traffic
  useEffect(() => {
    if (room.phase !== 'playing' || room.turnEndsAt === null) {
      setSecondsLeft(null);
      return;
    }
    const update = () => {
      const rem = Math.max(0, Math.ceil((room.turnEndsAt! - Date.now()) / 1000));
      setSecondsLeft(rem);
    };
    update();
    const id = window.setInterval(update, 250);
    return () => window.clearInterval(id);
  }, [room.phase, room.turnEndsAt]);

  // Clear selection whenever turn changes or rack changes
  useEffect(() => {
    setSelectedRackIds((prev) => prev.filter((id) => snapshot.draftRack.some((t) => t.id === id)));
  }, [snapshot.draftRack]);

  useEffect(() => {
    if (!isMyTurn) {
      setSelectedRackIds([]);
      setActiveTableTileId(null);
    }
  }, [isMyTurn]);

  // Play victory sound on finish
  useEffect(() => {
    if (room.phase === 'finished') {
      soundEngine.playVictory();
    }
  }, [room.phase]);

  // Displayed tabletop: either our local working draft on our turn, or remote opponent's draft
  const displayedTable = isMyTurn
    ? snapshot.draftTable
    : snapshot.remoteDraftTable ?? room.table;

  // The table in its shared order; this screen lays it out for itself
  const positionedTable = useMemo(
    () => displayedTable.filter((m) => m.tiles.length > 0),
    [displayedTable]
  );

  // ── The felt's layout: tidied once per turn, sticky while a turn is played ──
  // At a turn change (and on 整理牌面, or when the felt changes size) the table is laid out
  // fresh: the tile size is fitted (as large as reads comfortably with the whole table in
  // view, scrolling only past the readable minimum) and the melds flow into rows. While the
  // turn is being played, by me, an AI or another player, nothing re-wraps and nothing
  // rescales: melds stay where they are, new ones go where they were dropped, beside the meld
  // they came out of, or where the flow would put them (see stickyLayout). Only the table and
  // the felt's own size go in, so nothing on screen (a drag preview, a toolbar) can move it.
  /** Room the tidy leaves at a row's end (in tiles), so a meld can grow without changing rows */
  const ROW_SLACK_TILES = 1;
  const [tidyNonce, setTidyNonce] = useState(0);
  // An AI's turn is known in full before its first tile: the felt is laid out once for the
  // whole turn (room made for every meld it will build) and the turn plays into place. Until
  // its plan arrives (it is thinking, or it draws) the felt holds still.
  const turnSeat = room.players[room.currentTurnIndex];
  const botTurn = room.phase === 'playing' && !isMyTurn && Boolean(turnSeat?.isBot);
  const botPlan =
    botTurn && snapshot.botPlayback?.playerId === turnSeat?.id ? snapshot.botPlayback.plan : null;
  const layoutEpoch: string | null = botTurn
    ? botPlan
      ? `${room.phase}:${room.currentTurnIndex}:plan`
      : null
    : `${room.phase}:${room.currentTurnIndex}:${tidyNonce}`;
  /** Where I just let go of tiles on open felt (the next layout puts their meld there) */
  const dropHintRef = useRef<(DropHint & { at: number }) | null>(null);
  const feltStateRef = useRef<{
    epoch: string;
    arenaW: number;
    compact: boolean;
    geometry: FeltGeometry;
    /** The tidy layout this turn started from, and its table: 還原 goes straight back to it */
    anchorSig: string;
    anchor: FeltLayout;
    sticky: StickyFelt;
    /** An AI's whole turn laid out up front (its melds' slots, filled step by step) */
    plan: FeltLayout | null;
  } | null>(null);
  const feltPlan = useMemo(() => {
    const st = feltStateRef.current;
    const epoch = layoutEpoch ?? st?.epoch ?? 'start';
    const sig = positionedTable.map((m) => `${m.id}:${m.tiles.map((t) => t.id).join(',')}`).join('|');
    const widest = positionedTable.reduce((n, m) => Math.max(n, m.tiles.length), 1);
    // The melds on the felt in an AI's planned slots (null if one isn't in the plan)
    const fromPlan = (plan: FeltLayout): FeltLayout | null => {
      const placements = new Map<string, MeldPlacement>();
      for (const m of positionedTable) {
        const p = plan.placements.get(m.id);
        if (!p) return null;
        placements.set(m.id, p);
      }
      return { placements, rows: plan.rows, heightPx: plan.heightPx };
    };
    // A felt that only got shorter or taller (the hand grew a row when I drew) keeps its layout
    // and scrolls if it must; the next tidy fits it again. A new width can't wait: melds
    // would hang off the edge.
    const sameTurn =
      st !== null &&
      st.epoch === epoch &&
      st.arenaW === arenaSize.width &&
      st.compact === compactTable &&
      meldPxWidth(widest, st.geometry) <= st.geometry.widthPx;
    if (sameTurn) {
      const hint = dropHintRef.current;
      const freshHint = hint && performance.now() - hint.at < 1500 ? hint : null;
      const layout =
        (st.plan && fromPlan(st.plan)) ||
        (sig === st.anchorSig ? st.anchor : stickyLayout(positionedTable, st.sticky, st.geometry, freshHint));
      return { epoch, geometry: st.geometry, layout, plan: st.plan, sig, fresh: false };
    }
    const slack = (g: FeltGeometry) => ROW_SLACK_TILES * tilePitch(g);
    if (botPlan && layoutEpoch) {
      // Every meld of the AI's turn at the most tiles it will hold, in the order the turn ends in
      const planned: Meld[] = botPlan.order.map((id) => ({
        id,
        tiles: Array.from({ length: botPlan.sizes[id] ?? 1 }, (_, i) => ({
          id: `${id}#${i}`,
          suit: 'red' as const,
          value: 1,
          isJoker: false,
        })),
      }));
      const geometry = fitFelt(
        planned,
        arenaSize.width,
        arenaSize.height,
        feltTileLimits(arenaSize.width, compactTable),
        st?.geometry.tileW,
        ROW_SLACK_TILES
      );
      const plan = flowLayout(planned, geometry, slack(geometry));
      const layout = fromPlan(plan) ?? flowLayout(positionedTable, geometry, slack(geometry));
      return { epoch, geometry, layout, plan, sig, fresh: true };
    }
    const geometry = fitFelt(
      positionedTable,
      arenaSize.width,
      arenaSize.height,
      feltTileLimits(arenaSize.width, compactTable),
      st?.geometry.tileW,
      ROW_SLACK_TILES
    );
    return {
      epoch,
      geometry,
      layout: flowLayout(positionedTable, geometry, slack(geometry)),
      plan: null,
      sig,
      fresh: true,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positionedTable, arenaSize.width, arenaSize.height, compactTable, layoutEpoch, botPlan]);
  const felt = feltPlan.geometry;
  const feltLayout = feltPlan.layout;
  useLayoutEffect(() => {
    const sticky = stickyFelt(positionedTable, feltPlan.layout);
    if (feltPlan.fresh || !feltStateRef.current) {
      feltStateRef.current = {
        epoch: feltPlan.epoch,
        arenaW: arenaSize.width,
        compact: compactTable,
        geometry: feltPlan.geometry,
        anchorSig: feltPlan.sig,
        anchor: feltPlan.layout,
        sticky,
        plan: feltPlan.plan,
      };
    } else {
      feltStateRef.current = { ...feltStateRef.current, sticky };
    }
    dropHintRef.current = null;
    gameStore.setFelt(feltPlan.geometry, feltPlan.layout.placements);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feltPlan]);
  /** Remember where tiles were let go on open felt, for the layout that follows */
  const noteDropPoint = (tileIds: string[], pt: { row: number; x: number } | null) => {
    dropHintRef.current = pt
      ? { tileIds: new Set(tileIds), row: Math.floor(pt.row), left: pt.x * tilePitch(felt), at: performance.now() }
      : null;
  };
  // A new tile size (or felt width) re-lays the whole table: that render jumps, it doesn't slide
  const feltKey = `${felt.tileW}:${felt.widthPx}`;
  const lastFeltKeyRef = useRef(feltKey);
  const feltRescaled = lastFeltKeyRef.current !== feltKey;
  useEffect(() => {
    lastFeltKeyRef.current = feltKey;
  }, [feltKey]);

  const needIceBreakNow = Boolean(me && !me.hasBrokenIce && room.config.iceBreakPoints > 0);

  // Contextual metadata for a tapped tabletop tile (rendered above rack, zero tabletop reflow)
  const activeTableInfo = useMemo(() => {
    if (!isMyTurn || !activeTableTileId) return null;
    for (const meld of positionedTable) {
      const idx = meld.tiles.findIndex((t) => t.id === activeTableTileId);
      if (idx === -1) continue;
      const ev = evaluateMeld(meld.tiles);
      const canSplitHere = idx > 0 && idx < meld.tiles.length && meld.tiles.length >= 2;
      const canReturn = snapshot.turnOriginRackIds.has(meld.tiles[idx].id);
      const canFlipJoker = Boolean(ev.canFlipJokerEnd);
      // Before the ice break, melds already on the table stay as they are
      const lockedSource =
        needIceBreakNow && snapshot.turnStartTable.some((m) => m.id === meld.id);
      return {
        meldId: meld.id,
        tile: meld.tiles[idx],
        splitIndex: idx,
        canSplitHere: canSplitHere && !lockedSource,
        canReturn,
        canFlipJoker: canFlipJoker && !lockedSource,
        lockedSource,
        meldSize: meld.tiles.length,
      };
    }
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMyTurn, activeTableTileId, positionedTable, snapshot.turnOriginRackIds, snapshot.turnStartTable]);

  const selectedRackTiles = useMemo(() => {
    const set = new Set(selectedRackIds);
    return snapshot.draftRack.filter((t) => set.has(t.id));
  }, [selectedRackIds, snapshot.draftRack]);

  const selectedMeldEval = useMemo(
    () => previewSelectedMeld(selectedRackTiles),
    [selectedRackTiles]
  );

  const selectedPartition = useMemo(
    () => partitionTilesIntoMelds(selectedRackTiles),
    [selectedRackTiles]
  );

  // What's being moved: picked rack tiles, or one table tile tapped to move it elsewhere
  const movingFromTable = selectedRackTiles.length === 0 && activeTableInfo && !activeTableInfo.lockedSource;
  const movingTiles = useMemo(
    () => (selectedRackTiles.length > 0 ? selectedRackTiles : movingFromTable ? [activeTableInfo!.tile] : []),
    [selectedRackTiles, movingFromTable, activeTableInfo]
  );
  // Melds that can take them: a set they extend (a run that already has the number gets split
  // in two), or a meld still being built that they could grow into a set. A joker fits any set,
  // so on its own it only lights the half-built ones, where it is usually headed.
  const acceptingMeldIds = useMemo(() => {
    const ids = new Set<string>();
    if (!isMyTurn || movingTiles.length === 0) return ids;
    const locked = needIceBreakNow ? new Set(snapshot.turnStartTable.map((m) => m.id)) : new Set<string>();
    const onlyJokers = movingTiles.every((x) => x.isJoker);
    const complete: string[] = [];
    const building: string[] = [];
    for (const m of positionedTable) {
      if (locked.has(m.id)) continue;
      if (movingFromTable && m.id === activeTableInfo?.meldId) continue;
      if (!evaluateMeld(m.tiles).valid) {
        if (couldBecomeMeld([...m.tiles, ...movingTiles])) building.push(m.id);
      } else if (!onlyJokers && planInsert(m, movingTiles)) {
        complete.push(m.id);
      }
    }
    // Sets first: the selection's one-tap action prefers finishing over staging
    for (const id of [...complete, ...building]) ids.add(id);
    return ids;
  }, [isMyTurn, movingTiles, movingFromTable, activeTableInfo, positionedTable, needIceBreakNow, snapshot.turnStartTable]);

  const turnValidation = useMemo(
    () => (isMyTurn ? gameStore.getTurnValidation() : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isMyTurn, snapshot.draftTable, snapshot.draftRack, room.version]
  );

  const hasPendingChanges = gameStore.hasPendingTableChanges();

  // Compute live turn-added ice-break points for progress bar
  const iceBreakRequirement = room.config.iceBreakPoints;
  const needIceBreak = Boolean(me && !me.hasBrokenIce && iceBreakRequirement > 0);
  const currentIceProgress = useMemo(() => {
    if (!needIceBreak) return iceBreakRequirement;
    const startIds = new Set(snapshot.turnStartTable.map((m) => m.id));
    let pts = 0;
    for (const m of snapshot.draftTable) {
      if (!startIds.has(m.id)) {
        const ev = evaluateMeld(m.tiles);
        if (ev.valid) pts += ev.points;
      }
    }
    return pts;
  }, [needIceBreak, iceBreakRequirement, snapshot.draftTable, snapshot.turnStartTable]);

  // A point on the felt in layout terms: row k covers its melds and half the gap either side
  const clientToBoardPoint = useCallback(
    (clientX: number, clientY: number): { row: number; x: number } | null => {
      const canvasEl = boardCanvasRef.current;
      if (!canvasEl) return null;
      const rect = canvasEl.getBoundingClientRect();
      const relX = clientX - rect.left;
      const relY = clientY - rect.top;
      return {
        row: Math.max(0, (relY - felt.topPad + felt.rowGap / 2) / rowPitch(felt)),
        x: Math.max(0, relX / tilePitch(felt)),
      };
    },
    [felt]
  );

  // Pointer Drag Engine (Rack <-> 2D Tabletop <-> Smart Empty-Space Merge)
  const detectDropTarget = useCallback(
    (clientX: number, clientY: number, drag: ActiveDragState): DropTarget => {
      const els = document.elementsFromPoint(clientX, clientY);
      for (const el of els) {
        if (el.getAttribute('data-drop-rack') === 'true') {
          return { kind: 'rack' };
        }
        const meldId = el.getAttribute('data-drop-meld-id');
        if (meldId && meldId !== drag.sourceMeldId) {
          const isLocked =
            needIceBreak && snapshot.turnStartTable.some((st) => st.id === meldId);
          if (!isLocked) {
            return { kind: 'meld', meldId };
          }
        }
      }

      for (const el of els) {
        if (el.getAttribute('data-drop-board') === 'true') {
          const dropPoint = clientToBoardPoint(clientX, clientY);
          if (dropPoint) {
            const preview = gameStore.previewTableDrop([drag.tile], {
              sourceMeldId: drag.sourceMeldId,
              dropPoint,
              felt,
            });
            return { kind: 'board', dropPoint, preview };
          }
        }
      }

      return null;
    },
    [clientToBoardPoint, felt, needIceBreak, snapshot.turnStartTable]
  );

  const handleDragStartPointer = useCallback(
    (
      tile: Tile,
      source: 'rack' | 'table',
      e: React.PointerEvent<HTMLButtonElement>,
      sourceMeldId: string | null = null
    ) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (source === 'table' && !isMyTurn) return;

      dragRef.current = {
        tile,
        source,
        sourceMeldId,
        startX: e.clientX,
        startY: e.clientY,
        active: false,
        dropTarget: null,
      };
    },
    [isMyTurn]
  );

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
      if (!drag.active && dist > 8) {
        drag.active = true;
        setDraggingTile(drag.tile);
      }
      if (drag.active) {
        dragX.set(e.clientX - 22);
        dragY.set(e.clientY - 30);
        const target = detectDropTarget(e.clientX, e.clientY, drag);
        drag.dropTarget = target;
        setDropHighlight(target);
      }
    };

    const onUp = (e: PointerEvent) => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (!drag) return;

      if (drag.active) {
        lastDragEndAtRef.current = performance.now();
        setDraggingTile(null);
        setDropHighlight(null);
        const target = detectDropTarget(e.clientX, e.clientY, drag);
        if (target) {
          if (target.kind === 'meld' && isMyTurn) {
            gameStore.dropTileOnTable(drag.tile.id, {
              targetMeldId: target.meldId,
              sourceMeldId: drag.sourceMeldId,
              felt,
            });
            soundEngine.playTileTap(1);
            setSelectedRackIds((prev) => prev.filter((id) => id !== drag.tile.id));
          } else if (target.kind === 'board' && isMyTurn) {
            noteDropPoint([drag.tile.id], target.dropPoint);
            const res = gameStore.dropTileOnTable(drag.tile.id, {
              sourceMeldId: drag.sourceMeldId,
              dropPoint: target.dropPoint,
              felt,
            });
            soundEngine.playTileTap(
              res?.kind === 'merge-complete' ? 3 : res?.kind === 'merge-pair' ? 2 : 1
            );
            setSelectedRackIds((prev) => prev.filter((id) => id !== drag.tile.id));
          } else if (target.kind === 'rack') {
            if (drag.source === 'table' && isMyTurn) {
              const ok = gameStore.returnTileToRack(drag.tile.id);
              if (ok) soundEngine.playTileTap(0);
              else soundEngine.playInvalid();
            } else if (drag.source === 'rack') {
              // Reorder within rack based on horizontal release position
              const rackContainer = rackAreaRef.current?.querySelector('[aria-label="我的手牌架"]');
              if (rackContainer) {
                const buttons = Array.from(rackContainer.querySelectorAll('button'));
                let insertIdx = buttons.length;
                for (let i = 0; i < buttons.length; i += 1) {
                  const r = buttons[i].getBoundingClientRect();
                  if (e.clientY < r.bottom && e.clientX < r.left + r.width / 2) {
                    insertIdx = i;
                    break;
                  }
                }
                gameStore.reorderRackTile(drag.tile.id, insertIdx);
                soundEngine.playTileTap(0);
              }
            }
          }
        }
      }
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [detectDropTarget, dragX, dragY, isMyTurn, felt]);

  const handleToggleRackTile = (tile: Tile) => {
    if (draggingTile || performance.now() - lastDragEndAtRef.current < 180) return;
    soundEngine.playTileTap(selectedRackIds.includes(tile.id) ? 0 : 1);
    setActiveTableTileId(null);
    setSelectedRackIds((prev) =>
      prev.includes(tile.id) ? prev.filter((id) => id !== tile.id) : [...prev, tile.id]
    );
  };

  const handleTapTableTile = (_meldId: string, tile: Tile, index: number) => {
    if (!isMyTurn || performance.now() - lastDragEndAtRef.current < 180) return;
    if (activeTableTileId === tile.id) {
      if (snapshot.turnOriginRackIds.has(tile.id)) {
        const ok = gameStore.returnTileToRack(tile.id);
        if (ok) soundEngine.playTileTap(0);
      }
      setActiveTableTileId(null);
      return;
    }
    if (index === 0 && snapshot.turnOriginRackIds.has(tile.id)) {
      setActiveTableTileId(tile.id);
      soundEngine.playTileTap(1);
      return;
    }
    setActiveTableTileId(tile.id);
    soundEngine.playTileTap(1);
  };

  const handlePlaySelectedToTable = (dropPoint: { row: number; x: number } | null = null) => {
    if (!isMyTurn || selectedRackIds.length === 0) return;
    noteDropPoint(selectedRackIds, dropPoint);
    const res = gameStore.playSelectedToTable(selectedRackIds, dropPoint, felt);
    soundEngine.playTileTap(res?.kind === 'merge-complete' ? 3 : 2);
    setSelectedRackIds([]);
  };

  const handleTapMeldDrop = (meldId: string) => {
    if (!isMyTurn) return;
    if (selectedRackIds.length > 0) {
      gameStore.insertTilesIntoMeld(selectedRackIds, meldId);
      soundEngine.playTileTap(2);
      setSelectedRackIds([]);
      return;
    }
    if (movingFromTable && activeTableInfo) {
      gameStore.dropTileOnTable(activeTableInfo.tile.id, {
        targetMeldId: meldId,
        sourceMeldId: activeTableInfo.meldId,
        felt,
      });
      soundEngine.playTileTap(2);
      setActiveTableTileId(null);
    }
  };

  // The one-tap action for the picked rack tiles, named by what it will do
  const selectionPlan = useMemo(() => {
    if (!isMyTurn || selectedRackTiles.length === 0) return null;
    const preview = gameStore.previewTableDrop(selectedRackTiles, { felt });
    if (preview.kind === 'merge-complete' && preview.targetMeldIds.length > 0) {
      const target = preview.nextTable.find((m) => m.id === preview.targetMeldIds[0]);
      return {
        kind: 'drop' as const,
        label: target ? `湊成 ${meldName(target.tiles)}` : '湊成一組',
      };
    }
    if (selectedMeldEval.valid) {
      return { kind: 'drop' as const, label: `打出 ${meldName(selectedRackTiles)}` };
    }
    // Melds that take the selection, sets before half-built ones (the set's order)
    const firstId = acceptingMeldIds.values().next().value;
    const target = firstId ? positionedTable.find((m) => m.id === firstId) : undefined;
    if (target) {
      return { kind: 'insert' as const, meldId: target.id, label: `接到 ${meldName(target.tiles)}` };
    }
    if (selectedPartition.validMelds.length > 0) {
      return {
        kind: 'drop' as const,
        label:
          preview.kind === 'partition-place'
            ? `分成 ${selectedPartition.validMelds.length + selectedPartition.remainderGroups.length} 組放上桌`
            : '一鍵出組',
      };
    }
    if (preview.kind === 'merge-pair') return { kind: 'drop' as const, label: '湊到同類牌旁' };
    return { kind: 'drop' as const, label: '先放上桌' };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMyTurn, selectedRackTiles, selectedMeldEval, selectedPartition, acceptingMeldIds, positionedTable, felt, snapshot.draftTable]);

  const handleSelectionPrimary = () => {
    if (selectionPlan?.kind === 'insert') handleTapMeldDrop(selectionPlan.meldId);
    else handlePlaySelectedToTable(null);
  };

  const handleDrawTile = () => {
    if (!isMyTurn) return;
    const pileRect = captureElementRect(drawPileRef.current);
    const rackRect = captureElementRect(rackAreaRef.current);
    if (pileRect && rackRect) {
      setDrawFlightOffset({
        x: pileRect.x + pileRect.width / 2 - (rackRect.x + rackRect.width / 2),
        y: pileRect.y - rackRect.y,
      });
    }
    soundEngine.playDrawTile();
    gameStore.drawOrPassTurn();
    setSelectedRackIds([]);
    setActiveTableTileId(null);
  };

  const handleCommitTurn = () => {
    const res = gameStore.commitTurn();
    if (res.valid) {
      soundEngine.playCommit(res.newHasBrokenIce && needIceBreak);
      setSelectedRackIds([]);
      setActiveTableTileId(null);
    } else {
      soundEngine.playInvalid();
    }
  };

  const handleCopyInvite = async () => {
    if (room.roomCode === 'SOLO') return;
    const url = `${window.location.origin}/?room=${room.roomCode}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedRoom(true);
      window.setTimeout(() => setCopiedRoom(false), 1800);
    } catch {
      // Fallback noop
    }
  };

  const applySort = (mode: RackSortMode) => {
    gameStore.sortRack(mode);
    soundEngine.playTileTap(0);
  };

  // Faces for everyone at this table (unique per seat), and the expression each one wears now
  const personas = useMemo(() => personaMap(room.players), [room.players]);
  const botPlayback = snapshot.botPlayback;
  // Faces the others are wearing, so my picker shows them as taken
  const takenByOthers = useMemo(() => {
    const taken: Partial<Record<PersonaId, string>> = {};
    for (const p of room.players) {
      if (p.id === room.myPlayerId) continue;
      const face = personas.get(p.id);
      if (face) taken[face] = p.name;
    }
    return taken;
  }, [room.players, room.myPlayerId, personas]);
  // While a bot lays tiles down, its hand shrinks step by step on screen
  const tileCountOf = (p: PublicPlayerSeat) =>
    botPlayback && botPlayback.playerId === p.id ? botPlayback.rackCount : p.tileCount;
  const moodFor = (p: PublicPlayerSeat, idx: number): PersonaMood => {
    if (!p.connected) return 'away';
    if (room.phase === 'finished' && room.winnerId === p.id) return 'happy';
    if (botPlayback && botPlayback.playerId === p.id) return 'happy';
    if (room.phase === 'playing' && idx === room.currentTurnIndex && p.id !== room.myPlayerId)
      return 'thinking';
    return 'calm';
  };

  const commitMyRename = () => {
    const clean = myNameDraft.trim().slice(0, 18);
    if (clean) gameStore.commitPlayerName(clean);
    setEditingMyName(false);
  };

  const recentlyDrawnSet = useMemo(
    () => new Set(snapshot.recentlyDrawnTileIds),
    [snapshot.recentlyDrawnTileIds]
  );

  // First meld on the felt that isn't a set yet, named so the player can find it
  const firstBrokenMeld = useMemo(
    () => (isMyTurn ? snapshot.draftTable.find((m) => !evaluateMeld(m.tiles).valid) ?? null : null),
    [isMyTurn, snapshot.draftTable]
  );

  // Status text inside fixed 34px bar (zero CLS)
  const statusBanner = useMemo(() => {
    if (room.phase === 'finished') {
      const winner = room.players.find((p) => p.id === room.winnerId);
      return {
        kind: 'ok' as const,
        text: !winner
          ? '這一局結束了'
          : winner.id === room.myPlayerId
          ? '你贏了這一局'
          : `${winner.name} 贏了這一局`,
      };
    }
    if (!isMyTurn && botPlayback && botPlayback.playerId === activePlayer?.id) {
      return { kind: 'info' as const, text: `${activePlayer.name} ${botPlayback.text}` };
    }
    if (snapshot.feedback) return snapshot.feedback;
    if (!isMyTurn) {
      return {
        kind: 'info' as const,
        text: activePlayer?.connected === false
          ? `${activePlayer.name} 暫時離線，等對方回來…`
          : `${activePlayer?.name ?? '牌友'} 正在想下一手…`,
      };
    }
    if (firstBrokenMeld) {
      const n = firstBrokenMeld.tiles.length;
      return {
        kind: 'warn' as const,
        text: `${firstBrokenMeld.tiles.map(tileName).join('、')}${
          n < 3 ? ` 還差 ${3 - n} 張才成組` : ' 湊不成一組'
        }`,
      };
    }
    if (needIceBreak) {
      if (currentIceProgress >= iceBreakRequirement) {
        return {
          kind: 'ok' as const,
          text: `夠破冰了（${currentIceProgress} 點），可以按「確認出牌」`,
        };
      }
      return {
        kind: 'info' as const,
        text:
          currentIceProgress === 0
            ? `第一次出牌要用手牌湊滿 ${iceBreakRequirement} 點`
            : `還差 ${iceBreakRequirement - currentIceProgress} 點就能破冰`,
      };
    }
    if (hasPendingChanges && turnValidation) {
      return turnValidation.valid
        ? { kind: 'ok' as const, text: `打出 ${turnValidation.playedFromRackCount} 張，可以確認出牌` }
        : { kind: 'warn' as const, text: turnValidation.reason ?? '桌上還有沒湊滿的牌組' };
    }
    return {
      kind: 'info' as const,
      text: '把牌拖到桌上空白處會自動湊組；也可以先點選幾張，再點桌面',
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    room.phase,
    room.winnerId,
    firstBrokenMeld,
    snapshot.feedback,
    botPlayback,
    isMyTurn,
    activePlayer?.id,
    activePlayer?.name,
    needIceBreak,
    currentIceProgress,
    iceBreakRequirement,
    hasPendingChanges,
    turnValidation,
  ]);

  const winnerRow = room.roundSummary?.find((r) => r.isWinner);

  const rackSelectionLabel = useMemo(() => {
    if (selectedRackTiles.length === 0) return '';
    if (selectedMeldEval.valid) return ` · ${selectedMeldEval.points} 點`;
    if (selectedPartition.validMelds.length >= 1) {
      return ` · ${selectedPartition.validMelds.length} 組 ${selectedPartition.totalValidPoints} 點`;
    }
    if (acceptingMeldIds.size > 1) return ' · 亮起的牌組都能放';
    return '';
  }, [selectedRackTiles.length, selectedMeldEval, selectedPartition, acceptingMeldIds]);

  // One filled button per screen (design-check 6.4): while a selection toolbar is
  // open, its action is the primary one and the bottom CTA steps back to secondary.
  const tableCtxCanMove = Boolean(movingFromTable && acceptingMeldIds.size > 0);
  const tableCtxHasActions = Boolean(
    activeTableInfo &&
      (activeTableInfo.canSplitHere ||
        activeTableInfo.canReturn ||
        activeTableInfo.canFlipJoker ||
        tableCtxCanMove ||
        (movingFromTable && activeTableInfo.meldSize > 1))
  );
  const contextToolbarOpen = isMyTurn && (selectedRackTiles.length > 0 || tableCtxHasActions);

  const statusTone =
    statusBanner.kind === 'ok'
      ? 'var(--status-ok)'
      : statusBanner.kind === 'warn'
      ? 'var(--status-warn)'
      : statusBanner.kind === 'err'
      ? 'var(--status-err)'
      : null;

  const icePct = Math.min(100, Math.round((currentIceProgress / Math.max(1, iceBreakRequirement)) * 100));

  // A tile a bot takes from its hand travels in from its seat, the way a hand reaches across
  // the table; tiles it moves on the felt slide over by themselves (shared layout ids).
  const arrivalOffsets = useMemo(() => {
    const offsets = new Map<string, { x: number; y: number }>();
    if (isMyTurn || !botPlayback?.fromRack || typeof document === 'undefined') return offsets;
    const seat = document.querySelector(`[data-seat-id="${CSS.escape(botPlayback.playerId)}"]`);
    const canvas = boardCanvasRef.current;
    if (!seat || !canvas) return offsets;
    const s = seat.getBoundingClientRect();
    const c = canvas.getBoundingClientRect();
    const fromX = s.left + Math.min(s.width, 40) / 2;
    const fromY = s.top + s.height / 2;
    const placed = new Set(botPlayback.placedTileIds);
    for (const m of positionedTable) {
      const p = feltLayout.placements.get(m.id);
      if (!p) continue;
      m.tiles.forEach((t, i) => {
        if (!placed.has(t.id)) return;
        const tx = c.left + p.left + 1 + felt.trayPad + i * tilePitch(felt) + felt.tileW / 2;
        const ty = c.top + p.top + 1 + felt.trayPad + felt.tileH / 2;
        offsets.set(t.id, { x: fromX - tx, y: fromY - ty });
      });
    }
    return offsets;
  }, [isMyTurn, botPlayback, positionedTable, feltLayout, felt]);

  return (
    <div className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-[var(--surface-canvas)] safe-top safe-bottom safe-x">
      {/* On short landscape screens the top bar and the players bar share one row */}
      <div className="flex shrink-0 flex-col short:mb-1.5 short:flex-row short:items-center short:gap-2">
      {/* ── Top bar: where you are on the left, rarely-used tools on the right ── */}
      <header className="relative z-30 flex shrink-0 items-center justify-between gap-2 pb-2 short:pb-0">
        <div className="flex min-w-0 items-center gap-2">
          {room.roomCode === 'SOLO' ? (
            <span className="whitespace-nowrap px-1 text-[13px] font-bold text-[var(--ink-2)]">
              單人練牌
            </span>
          ) : (
            <>
              <span className="hidden whitespace-nowrap text-[12px] font-semibold text-[var(--ink-3)] sm:inline">
                牌室
              </span>
              <button
                type="button"
                onClick={handleCopyInvite}
                aria-label={`複製邀請連結，房號 ${room.roomCode}`}
                className="btn btn-icon-text btn-utility font-mono-code gap-1.5 px-3 tracking-[var(--tracking-room-code)] text-[var(--ink-1)]"
              >
                <motion.span layoutId="room-pill" className="font-bold">
                  {room.roomCode}
                </motion.span>
                <Copy size={14} weight="bold" className="text-[var(--ink-3)]" />
              </button>
              <span
                aria-live="polite"
                className="whitespace-nowrap text-[11px] font-semibold text-[var(--status-ok)]"
              >
                {copiedRoom ? '已複製' : ''}
              </span>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isMyTurn && positionedTable.length >= 2 && (
            <button
              type="button"
              onClick={() => {
                gameStore.tidyTable();
                setTidyNonce((n) => n + 1);
                soundEngine.playTileTap(1);
              }}
              aria-label="整理牌面"
              title="把桌上的牌組依花色與數字排好"
              className="btn btn-icon-text btn-utility max-sm:w-11 max-sm:px-0 short:w-11 short:px-0"
            >
              <Rows size={16} weight="bold" />
              <span className="hidden sm:inline short:hidden">整理牌面</span>
            </button>
          )}

          <SettingsMenu
            theme={theme}
            onToggleTheme={onToggleTheme}
            compactTable={compactTable}
            onToggleCompactTable={() => setCompactTable((v) => !v)}
          />

          <button
            ref={rulesBtnRef}
            type="button"
            onClick={() => {
              setRulesTriggerRect(captureElementRect(rulesBtnRef.current));
              setShowRules(true);
            }}
            aria-label="規則"
            className="btn btn-icon-text btn-utility max-sm:w-11 max-sm:px-0 short:w-11 short:px-0"
          >
            <Question size={17} weight="bold" />
            <span className="hidden sm:inline short:hidden">規則</span>
          </button>

          <button
            ref={exitBtnRef}
            type="button"
            onClick={() => {
              // Mid-round, leaving has consequences (solo is lost; online leaves your turn to the clock): confirm.
              // Once the round is over there is nothing to lose, so leave straight away.
              if (room.phase === 'playing') {
                setLeaveRect(captureElementRect(exitBtnRef.current));
                setShowLeave(true);
              } else {
                onExit();
              }
            }}
            aria-label="離開牌局"
            aria-haspopup="dialog"
            className="btn btn-icon-text btn-utility max-sm:w-11 max-sm:px-0 short:w-11 short:px-0 hover:!text-[var(--status-err)]"
          >
            <SignOut size={17} weight="bold" />
            <span className="hidden sm:inline short:hidden">離開</span>
          </button>
        </div>
      </header>

      {/* ── Who is at the table: one button that opens the score table (it drops over the felt,
          so opening it never squeezes the table) ── */}
      <div className="relative z-20 shrink-0 short:min-w-0 short:flex-1">
      <div className="mb-2 flex shrink-0 items-center gap-2 short:mb-0">
        <button
          type="button"
          onClick={() => setShowPlayersSheet((v) => !v)}
          aria-expanded={showPlayersSheet}
          aria-controls="score-drawer"
          className="flex min-h-[44px] min-w-0 flex-1 items-center gap-1 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-card)] py-0.5 pl-1 pr-2 text-left transition-colors hover:border-[var(--border-strong)]"
        >
          <span className="sr-only">牌友與計分：</span>
          <span className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden sm:gap-1.5">
            {room.players.map((p, idx) => {
              const isActive = idx === room.currentTurnIndex && room.phase === 'playing';
              const isMe = p.id === room.myPlayerId;
              return (
                <span key={p.id} data-seat-id={p.id} className="flex shrink-0 items-center gap-1 py-0.5 pr-1.5">
                  <Avatar
                    persona={personas.get(p.id)}
                    mood={moodFor(p, idx)}
                    active={isActive}
                    size={28}
                  />
                  <span
                    aria-hidden
                    className={`hidden max-w-[7.5rem] truncate text-[12px] font-semibold sm:inline ${
                      isActive ? 'text-[var(--ink-1)]' : 'text-[var(--ink-2)]'
                    }`}
                  >
                    {isMe ? '你' : p.name}
                  </span>
                  <span className="sr-only">
                    {isMe ? '你' : p.name}
                    {isActive ? '，輪到這位' : ''}
                    {!p.connected ? '，離線' : ''}，手牌
                  </span>
                  <span className="tabular-nums whitespace-nowrap text-[12px] font-bold text-[var(--ink-1)]">
                    {tileCountOf(p)}
                    <span className="ml-px text-[10px] font-semibold text-[var(--ink-3)]">張</span>
                  </span>
                </span>
              );
            })}
          </span>
          <CaretDown
            size={14}
            weight="bold"
            className={`shrink-0 text-[var(--ink-3)] transition-transform ${
              showPlayersSheet ? 'rotate-180' : ''
            }`}
          />
        </button>

        {/* Pool size is a status, not a second draw button (the CTA below draws) */}
        <span
          ref={drawPileRef}
          className="tabular-nums shrink-0 whitespace-nowrap pr-1 text-[12px] font-semibold text-[var(--ink-3)]"
        >
          <span className="max-[379px]:sr-only">牌庫 </span>
          <span className="text-[13px] font-bold text-[var(--ink-1)]">{room.poolCount}</span>
        </span>
      </div>

      {/* ── Score table (progressive disclosure) ── */}
      <AnimatePresence>
        {showPlayersSheet && (
          <motion.div
            id="score-drawer"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            className="absolute inset-x-0 top-full z-20 overflow-hidden rounded-[var(--r-card-outer)] shadow-[var(--shadow-ambient)]"
          >
            <div className="bezel-card-outer">
              <div className="bezel-card-inner px-3 py-1.5 sm:px-4">
                <table className="w-full max-w-[36rem] text-[13px]">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--ink-3)]">
                      <th scope="col" className="py-2 text-left font-semibold">
                        牌友
                      </th>
                      <th scope="col" className="py-2 pl-3 text-right font-semibold">
                        手牌
                      </th>
                      <th scope="col" className="py-2 pl-3 text-right font-semibold">
                        破冰
                      </th>
                      <th scope="col" className="py-2 pl-3 text-right font-semibold">
                        累計分
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {room.players.map((p, idx) => {
                      const isMe = p.id === room.myPlayerId;
                      return (
                        <tr key={p.id}>
                          <td className="py-1">
                            {isMe && editingMyName ? (
                              <div className="flex items-center gap-1">
                                <input
                                  type="text"
                                  autoFocus
                                  maxLength={18}
                                  value={myNameDraft}
                                  onCompositionStart={() => {
                                    isNameImeRef.current = true;
                                  }}
                                  onCompositionEnd={(e) => {
                                    isNameImeRef.current = false;
                                    setMyNameDraft(e.currentTarget.value);
                                  }}
                                  onChange={(e) => setMyNameDraft(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (isNameImeRef.current || e.nativeEvent.isComposing) return;
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      commitMyRename();
                                    } else if (e.key === 'Escape') {
                                      setEditingMyName(false);
                                    }
                                  }}
                                  aria-label="新暱稱"
                                  className="input-slot min-h-[40px] w-full min-w-0 max-w-[12rem] rounded-[11px] px-2.5 text-[13px] font-semibold"
                                />
                                <button
                                  type="button"
                                  onClick={commitMyRename}
                                  aria-label="儲存暱稱"
                                  className="btn btn-icon btn-primary"
                                >
                                  <Check size={15} weight="bold" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingMyName(false)}
                                  aria-label="不改了"
                                  className="btn btn-icon btn-text"
                                >
                                  <X size={14} weight="bold" />
                                </button>
                              </div>
                            ) : (
                              <div className="flex min-w-0 items-center gap-2">
                                {isMe ? (
                                  <PersonaPicker
                                    persona={personas.get(p.id) ?? 'sprout'}
                                    mood={moodFor(p, idx)}
                                    size={30}
                                    takenBy={takenByOthers}
                                    onPick={(face) => gameStore.setPlayerPersona(face)}
                                  />
                                ) : (
                                  <Avatar
                                    persona={personas.get(p.id)}
                                    mood={moodFor(p, idx)}
                                    size={30}
                                  />
                                )}
                                <span className="flex min-w-0 items-baseline font-semibold text-[var(--ink-1)]">
                                  <span className="truncate">{p.name}</span>
                                  {isMe && <span className="shrink-0 font-medium text-[var(--ink-3)]">（你）</span>}
                                </span>
                                {isMe && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setMyNameDraft(p.name);
                                      setEditingMyName(true);
                                    }}
                                    aria-label="改暱稱"
                                    className="btn btn-icon btn-text -my-1 text-[var(--rose-brand)]"
                                  >
                                    <PencilSimple size={15} weight="bold" />
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="tabular-nums py-1 pl-3 text-right text-[var(--ink-1)]">
                            {tileCountOf(p)}
                          </td>
                          <td className="py-1 pl-3 text-right text-[12px] text-[var(--ink-2)]">
                            {p.hasBrokenIce ? '已破冰' : '還沒'}
                          </td>
                          <td className="tabular-nums py-1 pl-3 text-right font-bold text-[var(--ink-1)]">
                            {p.score}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      </div>
      </div>

      {/* ── Main Workspace: the felt (flow layout, fitted to this screen) + Bottom/Side Rack Dock ── */}
      <div className="flex min-h-0 flex-1 flex-col gap-2 short:flex-row">
        <main className="bezel-rack-outer relative flex min-h-0 flex-1 flex-col overflow-hidden">
          <div
            ref={arenaInnerRef}
            className="bezel-rack-inner subtle-scroll relative flex-1 overflow-y-auto overflow-x-hidden p-1.5 sm:p-2"
            style={{ scrollbarGutter: 'stable' }}
          >
            <div
              ref={boardCanvasRef}
              data-drop-board="true"
              onClick={(e) => {
                if (!isMyTurn) return;
                if (selectedRackIds.length > 0) {
                  const pt = clientToBoardPoint(e.clientX, e.clientY);
                  handlePlaySelectedToTable(pt);
                  return;
                }
                setActiveTableTileId(null);
              }}
              style={
                {
                  // Room below the last row while a toolbar floats over the felt's bottom edge
                  height: `${Math.max(arenaSize.height, feltLayout.heightPx + (contextToolbarOpen ? 64 : 0))}px`,
                  '--tile-w': `${felt.tileW}px`,
                  '--tile-h': `${felt.tileH}px`,
                  '--tile-font': `${felt.font}px`,
                  '--tile-pip': `${felt.pip}px`,
                  '--meld-tile-gap': `${felt.tileGap}px`,
                  '--pad-meld': `${felt.trayPad}px`,
                  '--r-tile': `${felt.radius}px`,
                  '--r-tile-face': `${Math.max(4, felt.radius - 2)}px`,
                  '--r-meld-outer': `${felt.radius + felt.trayPad}px`,
                } as React.CSSProperties
              }
              className={`relative w-full rounded-[12px] transition-colors ${
                isMyTurn && selectedRackTiles.length > 0 ? 'cursor-crosshair' : ''
              }`}
            >
              {positionedTable.length === 0 ? (
                <div
                  data-drop-board="true"
                  className={`flex h-full min-h-[140px] flex-col items-center justify-center rounded-[12px] text-center transition-shadow ${
                    dropHighlight?.kind === 'board' ? 'ring-2 ring-[var(--rose-brand)]' : ''
                  }`}
                >
                  <div className="pointer-events-none max-w-[22rem] space-y-1.5 px-4">
                    <p className="heading-balance text-[15px] font-bold text-[var(--ink-2)]">
                      桌上還沒有牌
                    </p>
                    <p className="prose-cjk text-[13px] text-[var(--ink-3)]">
                      {needIceBreak
                        ? `第一次出牌要用手牌湊滿 ${iceBreakRequirement} 點。把牌拖到這裡，同類的牌會自動湊在一起；或先點選幾張手牌，再點這裡放下。`
                        : '把牌拖到空白處，會自動併進能接的牌組，或開一組新的。'}
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  {positionedTable.map((meld) => {
                    const canAccept = acceptingMeldIds.has(meld.id);
                    const place = feltLayout.placements.get(meld.id);

                    const isDirectMeldHighlight =
                      dropHighlight?.kind === 'meld' && dropHighlight.meldId === meld.id;
                    const boardTargetMatch =
                      dropHighlight?.kind === 'board' &&
                      dropHighlight.preview.targetMeldIds.includes(meld.id);
                    const mergePreviewLabel = boardTargetMatch
                      ? dropHighlight.preview.previewLabel ?? '放開併入'
                      : null;

                    return (
                      <MeldGroup
                        key={meld.id}
                        meld={meld}
                        style={{
                          position: 'absolute',
                          left: `${place?.left ?? 0}px`,
                          top: `${place?.top ?? 0}px`,
                        }}
                        isMyTurn={isMyTurn}
                        turnOriginRackIds={snapshot.turnOriginRackIds}
                        selectedRackTiles={movingTiles}
                        tapTilesToDrop={selectedRackTiles.length > 0}
                        canAcceptSelected={canAccept}
                        mergePreviewLabel={mergePreviewLabel}
                        activeTableTileId={activeTableTileId}
                        draggingTileId={draggingTile?.id ?? null}
                        isDropHighlighted={isDirectMeldHighlight}
                        justPlacedIds={!isMyTurn && botPlayback ? botPlayback.placedTileIds : undefined}
                        arrivalOffsets={arrivalOffsets}
                        snapLayout={feltRescaled}
                        onTapMeldDrop={handleTapMeldDrop}
                        onTapTableTile={handleTapTableTile}
                        onDragStartPointer={(mId, t, e) =>
                          handleDragStartPointer(t, 'table', e, mId)
                        }
                      />
                    );
                  })}

                  {/* Landing slot while dragging over open felt: a dashed outline is the "from here to there" */}
                  {dropHighlight?.kind === 'board' && dropHighlight.preview.landingSlot && (
                    <div
                      style={{
                        position: 'absolute',
                        left: `${dropHighlight.preview.landingSlot.x * tilePitch(felt)}px`,
                        top: `${felt.topPad + dropHighlight.preview.landingSlot.row * rowPitch(felt)}px`,
                        width: `${dropHighlight.preview.landingSlot.widthUnits * tilePitch(felt)}px`,
                        height: `${meldPxHeight(felt)}px`,
                      }}
                      className="pointer-events-none flex items-center justify-center rounded-[var(--r-meld-outer)] border-2 border-dashed border-[var(--rose-brand)]"
                    >
                      <span className="text-[11px] font-bold text-[var(--rose-brand)]">放這裡</span>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </main>

        {/* Bottom dock (portrait, tablet, desktop) / side dock beside the felt (short landscape phones) */}
        <section
          ref={rackAreaRef}
          className="flex shrink-0 flex-col gap-1.5 short:w-[min(46%,420px)] short:justify-end"
        >
          {/* Fixed-height status line: text + one small mark, no box (it is not a button) */}
          <div className="relative flex min-h-[34px] items-center justify-between gap-3 px-1">
              {/* Selection toolbar: floats over the felt's bottom edge (the felt never resizes for it) and holds the one primary action */}
            <AnimatePresence>
              {isMyTurn && selectedRackTiles.length > 0 ? (
                <motion.div
                  key="rack-ctx"
                  initial={{ opacity: 0, y: 6, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 4, scale: 0.96 }}
                  transition={{ type: 'spring', stiffness: 460, damping: 32 }}
                  className="absolute inset-x-0 bottom-[calc(100%+6px)] z-20 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-[16px] bg-[var(--rose-soft)] p-1.5 pl-3 shadow-[var(--shadow-ambient)]"
                >
                  <span className="tabular-nums text-[12.5px] font-semibold text-[var(--ink-1)]">
                    已選 {selectedRackTiles.length} 張{rackSelectionLabel}
                  </span>
                  <div className="ml-auto flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setSelectedRackIds([])}
                      className="btn btn-sm btn-text"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={handleSelectionPrimary}
                      className="btn btn-sm btn-primary"
                    >
                      {selectionPlan?.label ?? '先放上桌'}
                    </button>
                  </div>
                </motion.div>
              ) : activeTableInfo && tableCtxHasActions ? (
                <motion.div
                  key="table-ctx"
                  initial={{ opacity: 0, y: 6, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 4, scale: 0.96 }}
                  transition={{ type: 'spring', stiffness: 460, damping: 32 }}
                  className="absolute inset-x-0 bottom-[calc(100%+6px)] z-20 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-[16px] bg-[var(--rose-soft)] p-1.5 pl-3 shadow-[var(--shadow-ambient)]"
                >
                  <span className="tabular-nums text-[12.5px] font-semibold text-[var(--ink-1)]">
                    {tableCtxCanMove
                      ? `${tileName(activeTableInfo.tile)} · 點亮起的牌組移過去`
                      : `桌上的 ${
                          activeTableInfo.tile.isJoker
                            ? '百搭'
                            : `${SUIT_META[activeTableInfo.tile.suit].label} ${activeTableInfo.tile.value}`
                        }`}
                  </span>
                  <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => setActiveTableTileId(null)}
                      className="btn btn-sm btn-text"
                    >
                      取消
                    </button>
                    {activeTableInfo.canFlipJoker && (
                      <button
                        type="button"
                        onClick={() => {
                          gameStore.flipMeldJoker(activeTableInfo.meldId);
                          soundEngine.playTileTap(1);
                        }}
                        className="btn btn-sm btn-secondary"
                      >
                        <ArrowsLeftRight size={14} weight="bold" />
                        <span>百搭換到另一端</span>
                      </button>
                    )}
                    {movingFromTable && activeTableInfo.meldSize > 1 && !activeTableInfo.canReturn && (
                      <button
                        type="button"
                        onClick={() => {
                          // Lift it out to open felt (or into a half-built meld it completes)
                          gameStore.dropTileOnTable(activeTableInfo.tile.id, {
                            sourceMeldId: activeTableInfo.meldId,
                            felt,
                          });
                          setActiveTableTileId(null);
                          soundEngine.playTileTap(2);
                        }}
                        className="btn btn-sm btn-secondary"
                      >
                        拿出來
                      </button>
                    )}
                    {activeTableInfo.canReturn && (
                      <button
                        type="button"
                        onClick={() => {
                          const ok = gameStore.returnTileToRack(activeTableInfo.tile.id);
                          if (ok) {
                            setActiveTableTileId(null);
                            soundEngine.playTileTap(0);
                          }
                        }}
                        className={`btn btn-sm ${activeTableInfo.canSplitHere ? 'btn-secondary' : 'btn-primary'}`}
                      >
                        收回手牌
                      </button>
                    )}
                    {activeTableInfo.canSplitHere && (
                      <button
                        type="button"
                        onClick={() => {
                          gameStore.splitMeld(activeTableInfo.meldId, activeTableInfo.splitIndex);
                          setActiveTableTileId(null);
                          soundEngine.playTileTap(2);
                        }}
                        className="btn btn-sm btn-primary"
                      >
                        <Scissors size={14} weight="bold" />
                        <span>從這裡拆開</span>
                      </button>
                    )}
                  </div>
                </motion.div>
              ) : null}
            </AnimatePresence>

            <span role="status" aria-live="polite" className="flex min-w-0 items-center gap-2">
              {!isMyTurn && activePlayer && (botPlayback || !snapshot.feedback) ? (
                <Avatar
                  persona={personas.get(activePlayer.id)}
                  mood={moodFor(activePlayer, room.currentTurnIndex)}
                  size={24}
                />
              ) : (
                <span
                  className="status-dot"
                  style={{ background: statusTone ?? 'var(--rose-brand)' }}
                />
              )}
              <span
                className="truncate text-[12.5px] font-semibold"
                style={{ color: statusTone ?? 'var(--ink-2)' }}
              >
                {statusBanner.text}
              </span>
            </span>

            <span className="flex shrink-0 items-center gap-3">
            {isMyTurn && needIceBreak && (
              <span className="flex shrink-0 items-center gap-2">
                <span className="tabular-nums text-[11.5px] font-bold text-[var(--ink-2)]">
                  破冰 {Math.min(currentIceProgress, iceBreakRequirement)}/{iceBreakRequirement}
                </span>
                {/* A range from 0 to 30: a thin line, no rounding (design-check 8) */}
                <span
                  aria-hidden
                  className="relative block h-[3px] w-12 bg-[var(--border-subtle)] sm:w-16"
                >
                  <motion.span
                    className="absolute inset-y-0 left-0 block bg-[var(--rose-brand)]"
                    initial={false}
                    animate={{ width: `${icePct}%` }}
                    transition={{ type: 'spring', stiffness: 300, damping: 34 }}
                  />
                </span>
              </span>
            )}
            {/* Turn clock sits with the turn's status, outside the live region (no per-second announcements) */}
            {secondsLeft !== null && (
              <span
                className={`tabular-nums flex items-center gap-1 text-[12px] font-bold ${
                  secondsLeft <= 10 ? 'text-[var(--status-err)]' : 'text-[var(--ink-2)]'
                }`}
              >
                <Timer size={14} weight="bold" aria-hidden />
                <span>
                  {secondsLeft}
                  <span className="sr-only"> 秒</span>
                </span>
              </span>
            )}
            </span>
          </div>

          {/* Personal Tile Rack */}
          <PlayerRack
            rack={snapshot.draftRack}
            reserveCount={
              isMyTurn
                ? Math.max(snapshot.draftRack.length, snapshot.turnStartRack.length)
                : snapshot.draftRack.length
            }
            selectedIds={new Set(selectedRackIds)}
            recentlyDrawnIds={recentlyDrawnSet}
            drawOriginOffset={drawFlightOffset}
            isInitialDeal={snapshot.isInitialDeal}
            draggingTileId={draggingTile?.id ?? null}
            isDropHighlighted={dropHighlight?.kind === 'rack'}
            onToggleSelect={handleToggleRackTile}
            onDragStartPointer={(t, e) => handleDragStartPointer(t, 'rack', e, null)}
          />

          {/* Bottom dock: sort (a view switch), undo, and the turn's main action */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <SegmentedControl
                label="手牌排序"
                value={sortMode}
                onChange={applySort}
                itemClassName="min-w-[46px] px-2 font-bold"
                options={[
                  { value: 'runs' as RackSortMode, label: '789', ariaLabel: '依順子排' },
                  { value: 'groups' as RackSortMode, label: '777', ariaLabel: '依同數排' },
                ]}
              />

              {isMyTurn && hasPendingChanges && (
                <button
                  type="button"
                  onClick={() => {
                    gameStore.revertTurnDraft();
                    setSelectedRackIds([]);
                    setActiveTableTileId(null);
                    soundEngine.playTileTap(0);
                  }}
                  className="btn btn-md btn-secondary px-3.5"
                >
                  <ArrowCounterClockwise size={16} weight="bold" />
                  <span>還原</span>
                </button>
              )}
            </div>

            <div className="flex flex-1 items-center justify-end">
              {isMyTurn && !hasPendingChanges ? (
                <button
                  type="button"
                  onClick={handleDrawTile}
                  className={`btn btn-md max-w-[220px] flex-1 px-4 ${
                    contextToolbarOpen ? 'btn-secondary' : 'btn-primary'
                  }`}
                >
                  {room.poolCount > 0 ? '摸一張，結束回合' : '牌庫空了，跳過'}
                </button>
              ) : isMyTurn ? (
                <button
                  type="button"
                  onClick={handleCommitTurn}
                  className={`btn btn-md max-w-[220px] flex-1 px-4 ${
                    turnValidation?.valid && !contextToolbarOpen ? 'btn-primary' : 'btn-secondary'
                  }`}
                >
                  <Check size={16} weight="bold" />
                  <span>確認出牌</span>
                </button>
              ) : (
                <p className="text-right text-[12.5px] text-[var(--ink-3)]">
                  還沒輪到你，可以先整理手牌
                </p>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* 120fps Floating Drag Ghost */}
      {draggingTile && (
        <motion.div
          style={{ x: dragX, y: dragY }}
          className="pointer-events-none fixed left-0 top-0 z-50"
        >
          <TileDragGhost tile={draggingTile} />
        </motion.div>
      )}

      <RulesSheet
        open={showRules}
        triggerRect={rulesTriggerRect}
        onClose={() => setShowRules(false)}
      />

      <LeaveConfirm
        open={showLeave && room.phase === 'playing'}
        triggerRect={leaveRect}
        roomCode={room.roomCode}
        turnSeconds={room.config.turnSeconds}
        onStay={() => setShowLeave(false)}
        onLeave={() => {
          setShowLeave(false);
          onExit();
        }}
      />

      <VictoryModal
        open={room.phase === 'finished' && Boolean(room.roundSummary)}
        winnerName={winnerRow?.name ?? ''}
        winnerId={room.winnerId}
        isMeWinner={room.winnerId === room.myPlayerId}
        isHost={Boolean(me?.isHost)}
        rows={room.roundSummary ?? []}
        personas={personas}
        onRematch={() => gameStore.rematch()}
        onExit={onExit}
      />
    </div>
  );
}
