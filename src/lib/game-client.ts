import { BOT_SEARCH_BUDGET_LOCAL, computeBotMove } from '../shared/bot';
import {
  BOT_NAMES,
  BOT_THINK_DELAY_MS,
  DEFAULT_ROOM_CONFIG,
  INITIAL_HAND_SIZE,
} from '../shared/constants';
import {
  createDeck,
  flipRunJokerEnd,
  insertTilesIntoRack,
  scoreRound,
  shuffleDeck,
  smartArrangeMeld,
  sortRackGroups,
  sortRackRuns,
  splitMeldAt,
  validateTurnCommit,
} from '../shared/engine';
import {
  applyInsertPlan,
  DEFAULT_FELT,
  planInsert,
  removeTileFromTable,
  resolveEmptySpaceDrop,
  tidyTableOrder,
  type DropResolution,
  type FeltGeometry,
  type MeldPlacement,
} from '../shared/table-layout';
import { isPersonaId, type PersonaId } from '../shared/personas';
import { meldName } from '../shared/describe';
import type {
  BotStep,
  ClientMessage,
  ClientRoomState,
  Meld,
  PlayerSeat,
  RackSortMode,
  RoomConfig,
  ServerMessage,
  Tile,
  TurnValidationResult,
} from '../shared/types';

export type ConnectionStatus = 'idle' | 'local' | 'connecting' | 'connected' | 'reconnecting';

export interface GameSnapshot {
  mode: 'none' | 'local' | 'online';
  connectionStatus: ConnectionStatus;
  room: ClientRoomState | null;
  /** Working draft of the tabletop during the active player's turn */
  draftTable: Meld[];
  /** Working draft of my rack during the active turn */
  draftRack: Tile[];
  /** Tile IDs that started in my rack at turn start (allowed to be pulled back from table) */
  turnOriginRackIds: Set<string>;
  /** Turn-start snapshot used for instant 1-tap revert */
  turnStartTable: Meld[];
  turnStartRack: Tile[];
  /** Ephemeral opponent draft table while watching another player think */
  remoteDraftTable: Meld[] | null;
  /** Pending optimistic mutations awaiting server confirmation */
  pendingMutationIds: string[];
  /** Inline feedback message (rendered in fixed-height 34px status bar, zero CLS) */
  feedback: { kind: 'info' | 'ok' | 'warn' | 'err'; text: string } | null;
  /** IDs of newly drawn tiles for origin-aware flight animation */
  recentlyDrawnTileIds: string[];
  /** Whether initial 14-tile deal stagger is active */
  isInitialDeal: boolean;
  /** Active sort rule for the player's rack (runs vs groups) */
  rackSortMode: RackSortMode;
  /** The face I picked by hand (null: my face follows my nickname) */
  myPersonaPick: PersonaId | null;
  /** A bot's turn being shown at a person's pace: what it just did and what's left in its hand */
  botPlayback: {
    playerId: string;
    text: string;
    placedTileIds: string[];
    /** The moved tiles came from the bot's hand (they travel in from its seat) */
    fromRack: boolean;
    rackCount: number;
    step: number;
    total: number;
    /**
     * The whole turn, known before its first tile: every meld it will touch in the order the
     * table ends in (melds it empties stay where they were) and the most tiles each one holds
     * along the way. The felt lays this out once, so the turn plays into place and nothing on
     * it moves until the turn is over.
     */
    plan: BotTurnPlan;
  } | null;
}

export interface BotTurnPlan {
  order: string[];
  sizes: Record<string, number>;
}

function planBotTurn(start: Meld[], steps: BotStep[]): BotTurnPlan {
  const sizes: Record<string, number> = {};
  const note = (table: Meld[]) => {
    for (const m of table) {
      if (m.tiles.length > 0) sizes[m.id] = Math.max(sizes[m.id] ?? 0, m.tiles.length);
    }
  };
  note(start);
  for (const s of steps) note(s.table);
  const end = steps.length > 0 ? steps[steps.length - 1].table : start;
  const order = end.filter((m) => m.tiles.length > 0).map((m) => m.id);
  // A meld the turn empties keeps its place: right after the meld before it at the start
  start.forEach((m, i) => {
    if (m.tiles.length === 0 || order.includes(m.id)) return;
    let j = i - 1;
    while (j >= 0 && !order.includes(start[j].id)) j -= 1;
    order.splice(j < 0 ? 0 : order.indexOf(start[j].id) + 1, 0, m.id);
  });
  for (const id of Object.keys(sizes)) if (!order.includes(id)) order.push(id);
  return { order, sizes };
}

export function getOrCreateIdentity(): { playerId: string; token: string } {
  if (typeof window === 'undefined') {
    return { playerId: 'ssr-player', token: 'ssr-token' };
  }
  let playerId = window.localStorage.getItem('tile_atelier_pid');
  let token = window.localStorage.getItem('tile_atelier_tok');
  if (!playerId) {
    playerId =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? `p-${crypto.randomUUID().slice(0, 12)}`
        : `p-${Math.random().toString(36).slice(2, 14)}`;
    window.localStorage.setItem('tile_atelier_pid', playerId);
  }
  if (!token) {
    token =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    window.localStorage.setItem('tile_atelier_tok', token);
  }
  return { playerId, token };
}

export function loadSavedAlias(): string {
  if (typeof window === 'undefined') return '霧玫瑰茶客';
  return window.localStorage.getItem('tile_atelier_alias') || '霧玫瑰茶客';
}

export function saveAlias(name: string): void {
  if (typeof window !== 'undefined') {
    window.localStorage.setItem('tile_atelier_alias', name);
  }
}

export function loadSavedPersona(): PersonaId | null {
  if (typeof window === 'undefined') return null;
  const saved = window.localStorage.getItem('tile_atelier_persona');
  return isPersonaId(saved) ? saved : null;
}

export function savePersona(persona: PersonaId): void {
  if (typeof window !== 'undefined') {
    window.localStorage.setItem('tile_atelier_persona', persona);
  }
}

/** A person takes a moment before moving: 0.9–1.5 s, so turns don't feel mechanical. */
function humanThinkMs(): number {
  return BOT_THINK_DELAY_MS + Math.round(Math.random() * 600);
}

export function loadSavedSortMode(): RackSortMode {
  if (typeof window === 'undefined') return 'runs';
  const saved = window.localStorage.getItem('tile_atelier_sort_mode');
  return saved === 'groups' ? 'groups' : 'runs';
}

export function saveSortMode(mode: RackSortMode): void {
  if (typeof window !== 'undefined') {
    window.localStorage.setItem('tile_atelier_sort_mode', mode);
  }
}

type Listener = (snapshot: GameSnapshot) => void;

/** What a drop just did, in the past tense (the drag preview says what it *will* do) */
function describeDrop(res: DropResolution): string | null {
  if (res.kind === 'merge-complete') {
    const target = res.nextTable.find((m) => m.id === res.targetMeldIds[0]);
    return target ? `湊成 ${meldName(target.tiles)}` : '湊成一組';
  }
  if (res.kind === 'merge-pair') return '先和同類的牌放在一起';
  if (res.kind === 'partition-place') {
    const n = res.previewLabel?.match(/\d+/)?.[0];
    return n ? `分成 ${n} 組放好了` : '分組放好了';
  }
  return null;
}

export class GameClientStore {
  private snapshot: GameSnapshot = {
    mode: 'none',
    connectionStatus: 'idle',
    room: null,
    draftTable: [],
    draftRack: [],
    turnOriginRackIds: new Set(),
    turnStartTable: [],
    turnStartRack: [],
    remoteDraftTable: null,
    pendingMutationIds: [],
    feedback: null,
    recentlyDrawnTileIds: [],
    isInitialDeal: false,
    rackSortMode: loadSavedSortMode(),
    myPersonaPick: loadSavedPersona(),
    botPlayback: null,
  };

  private listeners = new Set<Listener>();
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private botTimer: ReturnType<typeof setTimeout> | null = null;
  private draftThrottleTimer: ReturnType<typeof setTimeout> | null = null;
  private nameSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private feedbackTimer: ReturnType<typeof setTimeout> | null = null;
  private playbackTimers: ReturnType<typeof setTimeout>[] = [];
  /** This screen's felt layout: drops on open felt are placed and measured against it */
  private felt: FeltGeometry = DEFAULT_FELT;
  /** Where this screen has each meld right now (mid-turn the felt doesn't re-flow) */
  private placements: Map<string, MeldPlacement> | null = null;
  private lastDraftSentAt = 0;
  private mutationSeq = 0;
  private playerName = loadSavedAlias();
  private identity = getOrCreateIdentity();

  // Authoritative local-mode backing state (0 server cost for solo play)
  private localSeats: PlayerSeat[] = [];
  private localPool: Tile[] = [];
  private localConsecutivePasses = 0;

  // Rollback checkpoint for optimistic online actions
  private optimisticRollbackSnapshot: {
    room: ClientRoomState;
    draftTable: Meld[];
    draftRack: Tile[];
  } | null = null;

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): GameSnapshot {
    return this.snapshot;
  }

  private emit(patch: Partial<GameSnapshot>): void {
    const prevFeedback = this.snapshot.feedback;
    this.snapshot = { ...this.snapshot, ...patch };
    if ('feedback' in patch && patch.feedback !== prevFeedback) {
      this.scheduleFeedbackExpiry();
    }
    for (const l of this.listeners) l(this.snapshot);
  }

  /**
   * Status messages are moments, not states: once read they step aside so the status
   * line can go back to saying what to do next. Lobby errors stay until replaced.
   */
  private scheduleFeedbackExpiry(): void {
    if (this.feedbackTimer !== null) {
      globalThis.clearTimeout(this.feedbackTimer);
      this.feedbackTimer = null;
    }
    const fb = this.snapshot.feedback;
    if (!fb) return;
    const inGame = this.snapshot.room !== null && this.snapshot.room.phase !== 'lobby';
    if (fb.kind === 'err' && !inGame) return;
    const ms = fb.kind === 'err' ? 6000 : fb.kind === 'warn' ? 4000 : 2800;
    this.feedbackTimer = globalThis.setTimeout(() => {
      this.feedbackTimer = null;
      if (this.snapshot.feedback === fb) this.emit({ feedback: null });
    }, ms);
  }

  /* ------------------------------------------------------------------------
     Bot playback: show a bot's turn one action at a time, at a person's pace
     ------------------------------------------------------------------------ */
  private clearPlayback(): void {
    for (const t of this.playbackTimers) globalThis.clearTimeout(t);
    this.playbackTimers = [];
  }

  private playBotSteps(playerId: string, steps: BotStep[], onDone?: () => void): void {
    this.clearPlayback();
    const plan = planBotTurn(this.snapshot.room?.table ?? [], steps);
    // Each step shows at once and holds for its own time (a person's pace for that move)
    let at = 0;
    steps.forEach((step, i) => {
      const showAt = at;
      at += step.holdMs;
      const t = globalThis.setTimeout(() => {
        this.emit({
          remoteDraftTable: step.table,
          botPlayback: {
            playerId,
            text: step.text,
            placedTileIds: step.placedTileIds,
            fromRack: Boolean(step.fromRack),
            rackCount: step.rackCount,
            step: i + 1,
            total: steps.length,
            plan,
          },
        });
      }, showAt);
      this.playbackTimers.push(t);
    });
    if (onDone) {
      const t = globalThis.setTimeout(() => {
        this.playbackTimers = [];
        onDone();
      }, at);
      this.playbackTimers.push(t);
    }
  }

  /** The felt as this screen lays it out (set by the table view whenever its fit changes) */
  setFelt(felt: FeltGeometry, placements?: Map<string, MeldPlacement>): void {
    this.felt = felt;
    this.placements = placements ?? null;
  }

  setPlayerPersona(persona: PersonaId): void {
    if (!isPersonaId(persona)) return;
    savePersona(persona);
    this.emit({ myPersonaPick: persona });

    const room = this.snapshot.room;
    if (!room) return;
    if (this.snapshot.mode === 'local' && this.localSeats[0]) {
      this.localSeats[0].persona = persona;
    }
    this.emit({
      room: {
        ...room,
        players: room.players.map((p) => (p.id === room.myPlayerId ? { ...p, persona } : p)),
      },
    });
    if (this.snapshot.mode === 'online') {
      const mutationId = this.nextMutationId();
      this.emit({ pendingMutationIds: [...this.snapshot.pendingMutationIds, mutationId] });
      this.sendRaw({ type: 'UPDATE_PERSONA', persona, mutationId });
    }
  }

  private nextMutationId(): string {
    this.mutationSeq += 1;
    return `mut-${this.mutationSeq}-${Date.now().toString(36)}`;
  }

  private applyPlayerName(name: string, immediate: boolean): void {
    const clean = name.trim().slice(0, 18) || '無名牌友';
    this.playerName = clean;
    saveAlias(clean);

    const room = this.snapshot.room;
    if (this.snapshot.mode === 'local' && room) {
      if (this.localSeats[0]) {
        this.localSeats[0].name = clean;
      }
      this.emit({
        room: {
          ...room,
          players: room.players.map((p) =>
            p.id === room.myPlayerId ? { ...p, name: clean } : p
          ),
        },
      });
      return;
    }

    if (this.snapshot.mode === 'online' && room) {
      this.emit({
        room: {
          ...room,
          players: room.players.map((p) =>
            p.id === room.myPlayerId ? { ...p, name: clean } : p
          ),
        },
      });

      if (this.nameSyncTimer !== null) {
        globalThis.clearTimeout(this.nameSyncTimer);
        this.nameSyncTimer = null;
      }

      const sendUpdate = () => {
        const mutationId = this.nextMutationId();
        this.emit({
          pendingMutationIds: [...this.snapshot.pendingMutationIds, mutationId],
        });
        this.sendRaw({ type: 'UPDATE_NAME', name: clean, mutationId });
      };

      if (immediate) {
        sendUpdate();
      } else {
        this.nameSyncTimer = globalThis.setTimeout(() => {
          this.nameSyncTimer = null;
          sendUpdate();
        }, 180);
      }
    }
  }

  setPlayerName(name: string): void {
    this.applyPlayerName(name, false);
  }

  commitPlayerName(name: string): void {
    this.applyPlayerName(name, true);
  }

  setFeedback(feedback: GameSnapshot['feedback']): void {
    this.emit({ feedback });
  }

  clearRecentlyDrawn(): void {
    if (this.snapshot.recentlyDrawnTileIds.length > 0) {
      this.emit({ recentlyDrawnTileIds: [] });
    }
  }

  disconnect(): void {
    if (this.reconnectTimer !== null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.botTimer !== null) {
      globalThis.clearTimeout(this.botTimer);
      this.botTimer = null;
    }
    if (this.draftThrottleTimer !== null) {
      globalThis.clearTimeout(this.draftThrottleTimer);
      this.draftThrottleTimer = null;
    }
    if (this.nameSyncTimer !== null) {
      globalThis.clearTimeout(this.nameSyncTimer);
      this.nameSyncTimer = null;
    }
    this.clearPlayback();
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.localSeats = [];
    this.localPool = [];
    this.optimisticRollbackSnapshot = null;
    this.emit({
      mode: 'none',
      connectionStatus: 'idle',
      room: null,
      draftTable: [],
      draftRack: [],
      turnOriginRackIds: new Set(),
      turnStartTable: [],
      turnStartRack: [],
      remoteDraftTable: null,
      pendingMutationIds: [],
      feedback: null,
      recentlyDrawnTileIds: [],
      isInitialDeal: false,
      botPlayback: null,
    });
  }

  /* ========================================================================
     1. SOLO LOCAL MODE (100% Client-Side, Zero Worker/DO Usage)
     ======================================================================== */
  startLocalSolo(config: Partial<RoomConfig> = {}): void {
    this.disconnect();

    const mergedConfig: RoomConfig = {
      ...DEFAULT_ROOM_CONFIG,
      botCount: config.botCount && config.botCount > 0 ? config.botCount : 2,
      turnSeconds: config.turnSeconds ?? 60,
      iceBreakPoints: 30,
    };

    const deck = shuffleDeck(createDeck());
    let cursor = 0;

    const rawHumanRack = deck.slice(cursor, cursor + INITIAL_HAND_SIZE);
    const humanRack =
      this.snapshot.rackSortMode === 'groups'
        ? sortRackGroups(rawHumanRack)
        : sortRackRuns(rawHumanRack);
    cursor += INITIAL_HAND_SIZE;

    const seats: PlayerSeat[] = [
      {
        id: this.identity.playerId,
        name: this.playerName,
        persona: this.snapshot.myPersonaPick,
        isBot: false,
        isHost: true,
        connected: true,
        hasBrokenIce: false,
        score: 0,
        rack: humanRack,
      },
    ];

    const bots = Math.max(1, Math.min(3, mergedConfig.botCount));
    for (let i = 0; i < bots; i += 1) {
      const botRack = deck.slice(cursor, cursor + INITIAL_HAND_SIZE);
      cursor += INITIAL_HAND_SIZE;
      seats.push({
        id: `local-bot-${i + 1}`,
        name: BOT_NAMES[i % BOT_NAMES.length],
        isBot: true,
        isHost: false,
        connected: true,
        hasBrokenIce: false,
        score: 0,
        rack: botRack,
      });
    }

    this.localSeats = seats;
    this.localPool = deck.slice(cursor);
    this.localConsecutivePasses = 0;

    const room: ClientRoomState = {
      roomCode: 'SOLO',
      version: 1,
      phase: 'playing',
      config: mergedConfig,
      players: seats.map((p) => ({
        id: p.id,
        name: p.name,
        persona: p.persona ?? null,
        isBot: p.isBot,
        isHost: p.isHost,
        connected: p.connected,
        hasBrokenIce: p.hasBrokenIce,
        score: p.score,
        tileCount: p.rack.length,
      })),
      myPlayerId: this.identity.playerId,
      myRack: humanRack,
      currentTurnIndex: 0,
      poolCount: this.localPool.length,
      table: [],
      turnEndsAt:
        mergedConfig.turnSeconds > 0 ? Date.now() + mergedConfig.turnSeconds * 1000 : null,
      winnerId: null,
      roundSummary: null,
    };

    this.syncAuthoritativeRoom(room, true);
  }

  private syncLocalSeatsIntoClientRoom(
    prevRoom: ClientRoomState,
    table: Meld[],
    nextTurnIndex: number,
    phase: ClientRoomState['phase'],
    winnerId: string | null,
    roundSummary: ClientRoomState['roundSummary'],
    drawnIds: string[] = []
  ): void {
    const me = this.localSeats[0];
    const room: ClientRoomState = {
      ...prevRoom,
      version: prevRoom.version + 1,
      phase,
      players: this.localSeats.map((p) => ({
        id: p.id,
        name: p.name,
        persona: p.persona ?? null,
        isBot: p.isBot,
        isHost: p.isHost,
        connected: p.connected,
        hasBrokenIce: p.hasBrokenIce,
        score: p.score,
        tileCount: p.rack.length,
      })),
      myRack: me.rack,
      currentTurnIndex: nextTurnIndex,
      poolCount: this.localPool.length,
      table,
      turnEndsAt:
        phase === 'playing' && prevRoom.config.turnSeconds > 0
          ? Date.now() + prevRoom.config.turnSeconds * 1000
          : null,
      winnerId,
      roundSummary,
    };

    this.syncAuthoritativeRoom(room, false, drawnIds);

    if (phase === 'playing') {
      const active = this.localSeats[nextTurnIndex];
      if (active?.isBot) {
        this.scheduleLocalBotTurn();
      }
    }
  }

  private scheduleLocalBotTurn(): void {
    if (this.botTimer !== null) {
      globalThis.clearTimeout(this.botTimer);
    }
    this.botTimer = globalThis.setTimeout(() => {
      this.botTimer = null;
      const room = this.snapshot.room;
      if (!room || room.phase !== 'playing') return;
      const active = this.localSeats[room.currentTurnIndex];
      if (!active || !active.isBot) return;

      const move = computeBotMove({
        table: room.table,
        rack: active.rack,
        hasBrokenIce: active.hasBrokenIce,
        iceBreakPoints: room.config.iceBreakPoints,
        budget: BOT_SEARCH_BUDGET_LOCAL,
      });

      if (move.action === 'commit') {
        // Lay the tiles down one action at a time; the move only counts once all are on the felt
        this.playBotSteps(active.id, move.steps, () => {
          const latest = this.snapshot.room;
          if (!latest || latest.phase !== 'playing' || this.localSeats[latest.currentTurnIndex] !== active) {
            return;
          }
          this.applyLocalBotCommit(latest, active, move.nextTable, move.nextRack);
        });
        return;
      }

      if (this.localPool.length > 0) {
        const drawn = this.localPool.shift()!;
        active.rack = [...active.rack, drawn];
        this.localConsecutivePasses = 0;
        const nextIdx = (room.currentTurnIndex + 1) % this.localSeats.length;
        this.syncLocalSeatsIntoClientRoom(room, room.table, nextIdx, 'playing', null, null);
        if (!this.isMyTurn()) {
          this.emit({ feedback: { kind: 'info', text: `${active.name} 摸了一張牌` } });
        }
        return;
      }

      this.localConsecutivePasses += 1;
      if (this.localConsecutivePasses >= this.localSeats.length) {
        const { winnerId, rows } = scoreRound(this.localSeats, null);
        for (const r of rows) {
          const seat = this.localSeats.find((s) => s.id === r.playerId);
          if (seat) seat.score = r.totalScore;
        }
        this.syncLocalSeatsIntoClientRoom(
          room,
          room.table,
          room.currentTurnIndex,
          'finished',
          winnerId,
          rows
        );
      } else {
        const nextIdx = (room.currentTurnIndex + 1) % this.localSeats.length;
        this.syncLocalSeatsIntoClientRoom(room, room.table, nextIdx, 'playing', null, null);
      }
    }, humanThinkMs());
  }

  private applyLocalBotCommit(
    room: ClientRoomState,
    active: PlayerSeat,
    nextTable: Meld[],
    nextRack: Tile[]
  ): void {
    active.rack = nextRack;
    active.hasBrokenIce = true;
    this.localConsecutivePasses = 0;

    if (active.rack.length === 0) {
      const { winnerId, rows } = scoreRound(this.localSeats, active.id);
      for (const r of rows) {
        const seat = this.localSeats.find((s) => s.id === r.playerId);
        if (seat) seat.score = r.totalScore;
      }
      this.syncLocalSeatsIntoClientRoom(room, nextTable, room.currentTurnIndex, 'finished', winnerId, rows);
      return;
    }

    const nextIdx = (room.currentTurnIndex + 1) % this.localSeats.length;
    this.syncLocalSeatsIntoClientRoom(room, nextTable, nextIdx, 'playing', null, null);
  }

  /* ========================================================================
     2. ONLINE EDGE MULTIPLAYER (Cloudflare Workers + Durable Object WS)
     ======================================================================== */
  async createOnlineRoom(config: Partial<RoomConfig> = {}): Promise<string> {
    const res = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config }),
    });
    if (!res.ok) {
      throw new Error('建立牌桌失敗，請稍後再試');
    }
    const data = (await res.json()) as { roomCode: string };
    this.connectOnlineRoom(data.roomCode);
    return data.roomCode;
  }

  async checkRoomExists(roomCode: string): Promise<boolean> {
    const info = await this.fetchRoomInfo(roomCode);
    return Boolean(info?.exists);
  }

  /** Room metadata, plus whether this device already holds a seat there (to come back to it). */
  async fetchRoomInfo(roomCode: string): Promise<{
    exists: boolean;
    roomCode?: string;
    phase?: string;
    playerCount?: number;
    seated?: boolean;
  } | null> {
    const clean = roomCode.trim().toUpperCase();
    if (!/^[A-Z2-9]{6}$/.test(clean)) return null;
    const res = await fetch(`/api/rooms/${clean}?pid=${encodeURIComponent(this.identity.playerId)}`);
    if (!res.ok) {
      return { exists: false };
    }
    return (await res.json()) as {
      exists: boolean;
      roomCode?: string;
      phase?: string;
      playerCount?: number;
      seated?: boolean;
    };
  }

  connectOnlineRoom(roomCode: string): void {
    this.disconnect();
    const cleanCode = roomCode.trim().toUpperCase();
    this.emit({
      mode: 'online',
      connectionStatus: 'connecting',
      feedback: { kind: 'info', text: `正在連接牌室 ${cleanCode}…` },
    });

    const openSocket = (isReconnect = false) => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws/${cleanCode}`;
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.onopen = () => {
        this.emit({
          connectionStatus: 'connected',
          feedback: isReconnect
            ? { kind: 'ok', text: '已重新連回牌桌' }
            : null,
        });
        this.sendRaw({
          type: 'CLIENT_HELLO',
          playerId: this.identity.playerId,
          token: this.identity.token,
          name: this.playerName,
          persona: this.snapshot.myPersonaPick,
        });
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as ServerMessage;
          this.handleServerMessage(msg);
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.emit({ connectionStatus: 'reconnecting' });
        this.reconnectTimer = globalThis.setTimeout(() => {
          openSocket(true);
        }, 1200);
      };
    };

    openSocket(false);
  }

  private sendRaw(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private handleServerMessage(msg: ServerMessage): void {
    if (msg.type === 'SERVER_STATE') {
      const prevIds = new Set(this.snapshot.room?.myRack.map((t) => t.id) ?? []);
      const drawnIds = msg.state.myRack
        .filter((t) => !prevIds.has(t.id))
        .map((t) => t.id);

      const pending = msg.mutationId
        ? this.snapshot.pendingMutationIds.filter((id) => id !== msg.mutationId)
        : this.snapshot.pendingMutationIds;

      if (msg.mutationId) {
        this.optimisticRollbackSnapshot = null;
      }

      const wasLobby = this.snapshot.room?.phase !== 'playing' && msg.state.phase === 'playing';
      this.emit({ pendingMutationIds: pending });
      this.syncAuthoritativeRoom(msg.state, wasLobby, wasLobby ? [] : drawnIds);
      return;
    }

    if (msg.type === 'SERVER_DRAFT') {
      this.emit({ remoteDraftTable: msg.table });
      return;
    }

    if (msg.type === 'SERVER_BOT_STEPS') {
      // The server applies the move after the last step; until then we only show it
      this.playBotSteps(msg.playerId, msg.steps);
      return;
    }

    if (msg.type === 'SERVER_ACK') {
      const pending = this.snapshot.pendingMutationIds.filter((id) => id !== msg.mutationId);
      this.optimisticRollbackSnapshot = null;
      this.emit({ pendingMutationIds: pending });
      return;
    }

    if (msg.type === 'SERVER_ERROR') {
      // Rollback optimistic change cleanly to authoritative state
      const pending = msg.mutationId
        ? this.snapshot.pendingMutationIds.filter((id) => id !== msg.mutationId)
        : this.snapshot.pendingMutationIds;

      if (msg.state) {
        this.emit({ pendingMutationIds: pending });
        this.syncAuthoritativeRoom(msg.state, false);
        this.emit({ feedback: { kind: 'err', text: msg.message } });
      } else if (this.optimisticRollbackSnapshot) {
        const rb = this.optimisticRollbackSnapshot;
        this.optimisticRollbackSnapshot = null;
        this.emit({
          room: rb.room,
          draftTable: rb.draftTable,
          draftRack: rb.draftRack,
          pendingMutationIds: pending,
          feedback: { kind: 'err', text: msg.message },
        });
      } else {
        this.emit({
          pendingMutationIds: pending,
          feedback: { kind: 'err', text: msg.message },
        });
      }
    }
  }

  private syncAuthoritativeRoom(
    room: ClientRoomState,
    isInitialDeal: boolean,
    drawnIds: string[] = []
  ): void {
    const prevRoom = this.snapshot.room;
    const isMyTurn =
      room.phase === 'playing' &&
      room.players[room.currentTurnIndex]?.id === room.myPlayerId;

    const turnChanged =
      !prevRoom ||
      prevRoom.phase !== room.phase ||
      prevRoom.currentTurnIndex !== room.currentTurnIndex ||
      prevRoom.version !== room.version;

    let orderedRack = room.myRack.slice();

    if (isInitialDeal) {
      orderedRack =
        this.snapshot.rackSortMode === 'groups'
          ? sortRackGroups(orderedRack)
          : sortRackRuns(orderedRack);
    } else if (this.snapshot.draftRack.length > 0 && prevRoom?.phase === 'playing') {
      // My rack keeps the order I gave it; a drawn tile slots in without moving the others
      const serverIds = new Set(room.myRack.map((t) => t.id));
      const keptOrder = this.snapshot.draftRack.filter((t) => serverIds.has(t.id));
      const keptIds = new Set(keptOrder.map((t) => t.id));
      const added = room.myRack.filter((t) => !keptIds.has(t.id));
      orderedRack = insertTilesIntoRack(keptOrder, added, this.snapshot.rackSortMode);
    }

    // A bot mid-playback keeps its turn on screen through unrelated updates (someone
    // reconnecting); once the turn moves on, the authoritative table takes over.
    const playback = this.snapshot.botPlayback;
    const playbackContinues =
      playback !== null &&
      room.phase === 'playing' &&
      room.players[room.currentTurnIndex]?.id === playback.playerId &&
      prevRoom?.currentTurnIndex === room.currentTurnIndex;
    if (!playbackContinues) this.clearPlayback();

    // The table's order is what's shared; this screen lays it out for itself
    const cloneTable = room.table
      .filter((m) => m.tiles.length > 0)
      .map((m) => ({ id: m.id, tiles: m.tiles.slice() }));

    this.emit({
      mode: room.roomCode === 'SOLO' ? 'local' : 'online',
      connectionStatus: room.roomCode === 'SOLO' ? 'local' : this.snapshot.connectionStatus,
      room,
      draftTable: cloneTable,
      draftRack: orderedRack,
      turnStartTable: cloneTable,
      turnStartRack: orderedRack.slice(),
      turnOriginRackIds: new Set(orderedRack.map((t) => t.id)),
      recentlyDrawnTileIds: drawnIds,
      isInitialDeal,
      remoteDraftTable: playbackContinues ? this.snapshot.remoteDraftTable : null,
      botPlayback: playbackContinues ? playback : null,
      feedback: turnChanged && isMyTurn ? { kind: 'ok', text: '輪到你出牌' } : this.snapshot.feedback,
    });
  }

  /* ========================================================================
     3. ROOM CONFIG, START & REMATCH ACTIONS (Optimistic)
     ======================================================================== */
  updateConfig(patch: Partial<RoomConfig>): void {
    const room = this.snapshot.room;
    if (!room || room.phase !== 'lobby') return;

    const mutationId = this.nextMutationId();
    this.optimisticRollbackSnapshot = {
      room,
      draftTable: this.snapshot.draftTable,
      draftRack: this.snapshot.draftRack,
    };

    const nextRoom: ClientRoomState = {
      ...room,
      config: { ...room.config, ...patch },
    };
    this.emit({
      room: nextRoom,
      pendingMutationIds: [...this.snapshot.pendingMutationIds, mutationId],
    });

    if (this.snapshot.mode === 'online') {
      this.sendRaw({ type: 'UPDATE_CONFIG', config: patch, mutationId });
    }
  }

  startGame(): void {
    const room = this.snapshot.room;
    if (!room || room.phase !== 'lobby') return;
    if (this.snapshot.mode === 'online') {
      const mutationId = this.nextMutationId();
      this.emit({
        pendingMutationIds: [...this.snapshot.pendingMutationIds, mutationId],
        feedback: { kind: 'info', text: '正在洗牌發牌…' },
      });
      this.sendRaw({ type: 'START_GAME', mutationId });
    }
  }

  rematch(): void {
    const room = this.snapshot.room;
    if (!room || room.phase !== 'finished') return;
    if (this.snapshot.mode === 'local') {
      this.startLocalSolo(room.config);
      return;
    }
    const mutationId = this.nextMutationId();
    this.emit({
      pendingMutationIds: [...this.snapshot.pendingMutationIds, mutationId],
      feedback: { kind: 'info', text: '正在準備下一局…' },
    });
    this.sendRaw({ type: 'REMATCH', mutationId });
  }

  /* ========================================================================
     4. INTERACTIVE TABLE & RACK COMPOSER (100% Optimistic + Throttled Draft Sync)
     ======================================================================== */
  isMyTurn(): boolean {
    const { room } = this.snapshot;
    if (!room || room.phase !== 'playing') return false;
    return room.players[room.currentTurnIndex]?.id === room.myPlayerId;
  }

  private pushDraft(nextTable: Meld[], nextRack: Tile[]): void {
    const cleaned = nextTable.filter((m) => m.tiles.length > 0);
    this.emit({ draftTable: cleaned, draftRack: nextRack, isInitialDeal: false });

    if (this.snapshot.mode === 'online' && this.isMyTurn()) {
      const now = Date.now();
      const sendDraft = () => {
        this.lastDraftSentAt = Date.now();
        this.sendRaw({
          type: 'TABLE_DRAFT',
          table: cleaned,
          rackCount: nextRack.length,
        });
      };

      if (now - this.lastDraftSentAt >= 320) {
        sendDraft();
      } else if (this.draftThrottleTimer === null) {
        this.draftThrottleTimer = globalThis.setTimeout(() => {
          this.draftThrottleTimer = null;
          const latest = this.snapshot;
          this.lastDraftSentAt = Date.now();
          this.sendRaw({
            type: 'TABLE_DRAFT',
            table: latest.draftTable,
            rackCount: latest.draftRack.length,
          });
        }, 320);
      }
    }
  }

  sortRack(mode: RackSortMode): void {
    saveSortMode(mode);
    const sorted =
      mode === 'runs'
        ? sortRackRuns(this.snapshot.draftRack)
        : sortRackGroups(this.snapshot.draftRack);
    this.emit({
      rackSortMode: mode,
      draftRack: sorted,
      isInitialDeal: false,
    });
  }

  reorderRackTile(tileId: string, toIndex: number): void {
    const rack = this.snapshot.draftRack.slice();
    const fromIdx = rack.findIndex((t) => t.id === tileId);
    if (fromIdx === -1) return;
    const [item] = rack.splice(fromIdx, 1);
    const clamped = Math.max(0, Math.min(rack.length, toIndex));
    rack.splice(clamped, 0, item);
    this.emit({
      draftRack: rack,
      isInitialDeal: false,
    });
  }

  private getLockedMeldIds(): Set<string> {
    const room = this.snapshot.room;
    const me = room?.players.find((p) => p.id === room.myPlayerId);
    const needIceBreak = Boolean(me && !me.hasBrokenIce && (room?.config.iceBreakPoints ?? 30) > 0);
    if (!needIceBreak) return new Set<string>();
    return new Set(this.snapshot.turnStartTable.map((m) => m.id));
  }

  /** 整理牌面: reorders the table so it scans easily (runs by colour, then sets by number) */
  tidyTable(): void {
    if (!this.isMyTurn()) return;
    this.pushDraft(tidyTableOrder(this.snapshot.draftTable), this.snapshot.draftRack);
  }

  /**
   * My rack as I have it now, with the tiles I put on the felt this turn back in it: each one
   * goes back beside the tile it sat after at the start of the turn. Nothing else moves.
   */
  private rackWithDraftReturned(): Tile[] {
    const result = this.snapshot.draftRack.slice();
    const start = this.snapshot.turnStartRack;
    const have = new Set(result.map((t) => t.id));
    start.forEach((t, i) => {
      if (have.has(t.id)) return;
      let at = 0;
      for (let k = i - 1; k >= 0; k -= 1) {
        const idx = result.findIndex((x) => x.id === start[k].id);
        if (idx !== -1) {
          at = idx + 1;
          break;
        }
      }
      result.splice(at, 0, t);
      have.add(t.id);
    });
    return result;
  }

  /** Pure live preview of what dropping `droppedTiles` at `dropPoint` will merge or create. */
  previewTableDrop(
    droppedTiles: Tile[],
    opts: {
      sourceMeldId?: string | null;
      dropPoint?: { row: number; x: number } | null;
      felt?: FeltGeometry;
    } = {}
  ): DropResolution {
    const { sourceMeldId = null, dropPoint = null, felt = this.felt } = opts;
    // Lift the dragged tiles off the felt exactly as the drop will (a run pulled apart in the middle splits)
    let tableWithoutDropped = this.snapshot.draftTable;
    const extraSourceMeldIds: string[] = [];
    for (const t of droppedTiles) {
      const removal = removeTileFromTable(tableWithoutDropped, t.id);
      tableWithoutDropped = removal.table;
      if (removal.splitRightId) extraSourceMeldIds.push(removal.splitRightId);
    }

    return resolveEmptySpaceDrop({
      table: tableWithoutDropped,
      droppedTiles,
      sourceMeldId,
      extraSourceMeldIds,
      lockedMeldIds: this.getLockedMeldIds(),
      dropPoint,
      felt,
      placements: felt === this.felt ? this.placements : null,
    });
  }

  /** Plays selected rack tiles onto tabletop (supports auto-merge, multi-meld partition, and 2D open-slot). */
  playSelectedToTable(
    tileIds: string[],
    dropPoint: { row: number; x: number } | null = null,
    felt: FeltGeometry = this.felt
  ): DropResolution | null {
    if (!this.isMyTurn() || tileIds.length === 0) return null;
    const idSet = new Set(tileIds);
    const chosen = this.snapshot.draftRack.filter((t) => idSet.has(t.id));
    if (chosen.length === 0) return null;

    const nextRack = this.snapshot.draftRack.filter((t) => !idSet.has(t.id));
    const resolution = resolveEmptySpaceDrop({
      table: this.snapshot.draftTable,
      droppedTiles: chosen,
      sourceMeldId: null,
      lockedMeldIds: this.getLockedMeldIds(),
      dropPoint,
      felt,
      placements: felt === this.felt ? this.placements : null,
    });

    this.pushDraft(resolution.nextTable, nextRack);
    const done = describeDrop(resolution);
    if (done) this.emit({ feedback: { kind: 'ok', text: done } });
    return resolution;
  }

  /** Legacy alias delegating to playSelectedToTable for backward compatibility in tests. */
  playSelectedAsNewMeld(tileIds: string[]): void {
    this.playSelectedToTable(tileIds, null);
  }

  /** Drops a single tile (from rack or table) onto a specific meld OR anywhere in empty space. */
  dropTileOnTable(
    tileId: string,
    opts: {
      targetMeldId?: string;
      sourceMeldId?: string | null;
      dropPoint?: { row: number; x: number } | null;
      felt?: FeltGeometry;
    } = {}
  ): DropResolution | null {
    if (!this.isMyTurn()) return null;
    const { targetMeldId, sourceMeldId = null, dropPoint = null, felt = this.felt } = opts;

    let movedTile: Tile | null = null;
    const nextRack = this.snapshot.draftRack.slice();
    let nextTable: Meld[] = this.snapshot.draftTable.map((m) => ({ ...m, tiles: m.tiles.slice() }));
    const extraSourceMeldIds: string[] = [];

    const rackIdx = nextRack.findIndex((t) => t.id === tileId);
    if (rackIdx !== -1) {
      [movedTile] = nextRack.splice(rackIdx, 1);
    } else {
      // Taking a tile out of the middle of a run leaves two runs on the felt
      const removal = removeTileFromTable(nextTable, tileId);
      movedTile = removal.tile;
      nextTable = removal.table;
      if (removal.splitRightId) extraSourceMeldIds.push(removal.splitRightId);
    }

    if (!movedTile) return null;
    nextTable = nextTable.filter((m) => m.tiles.length > 0);
    const locked = this.getLockedMeldIds();

    if (targetMeldId && targetMeldId !== sourceMeldId && !locked.has(targetMeldId)) {
      const target = nextTable.find((m) => m.id === targetMeldId);
      if (target) {
        // A number the run already has splits it in two (紅 3–7 + 紅 5 → 紅 3–5、紅 5–7)
        const plan = planInsert(target, [movedTile]);
        let resolved: Meld[];
        if (plan) {
          resolved = applyInsertPlan(nextTable, targetMeldId, plan);
        } else {
          target.tiles = smartArrangeMeld([...target.tiles, movedTile]);
          resolved = nextTable;
        }
        this.pushDraft(resolved, nextRack);
        if (plan && plan.length === 2) {
          this.emit({ feedback: { kind: 'ok', text: '順子裡已經有這個數字，幫你從這裡拆成兩組' } });
        }
        return {
          kind: 'merge-complete',
          targetMeldIds: [targetMeldId],
          nextTable: resolved,
        };
      }
    }

    const resolution = resolveEmptySpaceDrop({
      table: nextTable,
      droppedTiles: [movedTile],
      sourceMeldId,
      extraSourceMeldIds,
      lockedMeldIds: locked,
      dropPoint,
      felt,
      placements: felt === this.felt ? this.placements : null,
    });
    this.pushDraft(resolution.nextTable, nextRack);
    const done = describeDrop(resolution);
    if (done) this.emit({ feedback: { kind: 'ok', text: done } });
    return resolution;
  }

  /** Moves a single tile (from rack or another table meld) into an existing table meld or empty space. */
  moveTileToTable(
    tileId: string,
    targetMeldId: string | 'NEW'
  ): void {
    this.dropTileOnTable(tileId, {
      targetMeldId: targetMeldId === 'NEW' ? undefined : targetMeldId,
    });
  }

  /** Inserts multiple selected rack tiles into an existing table meld. */
  insertTilesIntoMeld(tileIds: string[], targetMeldId: string): void {
    if (!this.isMyTurn() || tileIds.length === 0) return;
    const idSet = new Set(tileIds);
    const chosen = this.snapshot.draftRack.filter((t) => idSet.has(t.id));
    if (chosen.length === 0) return;

    const nextRack = this.snapshot.draftRack.filter((t) => !idSet.has(t.id));
    const target = this.snapshot.draftTable.find((m) => m.id === targetMeldId);
    const plan = target ? planInsert(target, chosen) : null;
    const nextTable = plan
      ? applyInsertPlan(this.snapshot.draftTable, targetMeldId, plan)
      : this.snapshot.draftTable.map((m) =>
          m.id === targetMeldId ? { ...m, tiles: smartArrangeMeld([...m.tiles, ...chosen]) } : m
        );

    this.pushDraft(nextTable, nextRack);
    if (plan && plan.length === 2) {
      this.emit({ feedback: { kind: 'ok', text: '順子裡已經有這個數字，幫你從這裡拆成兩組' } });
    }
  }

  /** Returns a tile that originated from the player's rack this turn back into the rack. */
  returnTileToRack(tileId: string, insertIndex?: number): boolean {
    if (!this.isMyTurn()) return false;
    if (!this.snapshot.turnOriginRackIds.has(tileId)) {
      this.emit({ feedback: { kind: 'warn', text: '桌面上原有的牌不可收回手牌' } });
      return false;
    }

    const removal = removeTileFromTable(this.snapshot.draftTable, tileId);
    const moved = removal.tile;
    const nextTable = removal.table;

    if (!moved) return false;
    let nextRack = this.snapshot.draftRack.slice();
    if (typeof insertIndex === 'number') {
      nextRack.splice(Math.max(0, Math.min(nextRack.length, insertIndex)), 0, moved);
    } else {
      nextRack = insertTilesIntoRack(nextRack, [moved], this.snapshot.rackSortMode);
    }

    this.pushDraft(nextTable, nextRack);
    return true;
  }

  /** Splits a table meld into two melds at `splitIndex`. */
  splitMeld(meldId: string, splitIndex: number): void {
    if (!this.isMyTurn()) return;
    const idx = this.snapshot.draftTable.findIndex((m) => m.id === meldId);
    if (idx === -1) return;
    const result = splitMeldAt(this.snapshot.draftTable[idx], splitIndex);
    if (!result) return;

    const nextTable = this.snapshot.draftTable.slice();
    nextTable.splice(idx, 1, result[0], result[1]);
    this.pushDraft(nextTable, this.snapshot.draftRack);
  }

  /** Flips a single end Joker in a valid run from start to end or vice-versa. */
  flipMeldJoker(meldId: string): void {
    if (!this.isMyTurn()) return;
    const nextTable = this.snapshot.draftTable.map((m) =>
      m.id === meldId
        ? { id: m.id, tiles: flipRunJokerEnd(m.tiles), row: m.row, x: m.x }
        : m
    );
    this.pushDraft(nextTable, this.snapshot.draftRack);
  }

  /** Instantly restores tabletop and rack to the exact snapshot at the start of the turn. */
  revertTurnDraft(): void {
    if (!this.isMyTurn()) return;
    const restoredTable = this.snapshot.turnStartTable.map((m) => ({ ...m, tiles: m.tiles.slice() }));
    this.pushDraft(restoredTable, this.rackWithDraftReturned());
    this.emit({ feedback: { kind: 'info', text: '已還原至回合初桌面' } });
  }

  getTurnValidation(): TurnValidationResult {
    const room = this.snapshot.room;
    const me = room?.players.find((p) => p.id === room.myPlayerId);
    return validateTurnCommit({
      turnStartTable: this.snapshot.turnStartTable,
      turnStartRack: this.snapshot.turnStartRack,
      nextTable: this.snapshot.draftTable,
      nextRack: this.snapshot.draftRack,
      hasBrokenIce: me?.hasBrokenIce ?? false,
      iceBreakPoints: room?.config.iceBreakPoints ?? 30,
    });
  }

  hasPendingTableChanges(): boolean {
    return this.snapshot.draftRack.length !== this.snapshot.turnStartRack.length;
  }

  /** Commits the player's tabletop edits optimistically. */
  commitTurn(): TurnValidationResult {
    const room = this.snapshot.room;
    if (!room || !this.isMyTurn()) {
      return {
        valid: false,
        reason: '尚未輪到您的回合',
        playedFromRackCount: 0,
        iceBreakPointsEarned: 0,
        newHasBrokenIce: false,
      };
    }

    const validation = this.getTurnValidation();
    if (!validation.valid) {
      this.emit({ feedback: { kind: 'warn', text: validation.reason ?? '牌型尚不完整' } });
      return validation;
    }

    const cleanTable = this.snapshot.draftTable.filter((m) => m.tiles.length > 0);
    const nextRack = this.snapshot.draftRack.slice();

    if (this.snapshot.mode === 'local') {
      const meSeat = this.localSeats[0];
      meSeat.rack = nextRack;
      meSeat.hasBrokenIce = validation.newHasBrokenIce;
      this.localConsecutivePasses = 0;

      if (meSeat.rack.length === 0) {
        const { winnerId, rows } = scoreRound(this.localSeats, meSeat.id);
        for (const r of rows) {
          const seat = this.localSeats.find((s) => s.id === r.playerId);
          if (seat) seat.score = r.totalScore;
        }
        this.syncLocalSeatsIntoClientRoom(
          room,
          cleanTable,
          room.currentTurnIndex,
          'finished',
          winnerId,
          rows
        );
      } else {
        const nextIdx = (room.currentTurnIndex + 1) % this.localSeats.length;
        this.syncLocalSeatsIntoClientRoom(room, cleanTable, nextIdx, 'playing', null, null);
      }
      return validation;
    }

    // Online Optimistic Commit
    const mutationId = this.nextMutationId();
    this.optimisticRollbackSnapshot = {
      room,
      draftTable: this.snapshot.draftTable,
      draftRack: this.snapshot.draftRack,
    };

    const nextIdx = (room.currentTurnIndex + 1) % room.players.length;
    const optimisticRoom: ClientRoomState = {
      ...room,
      version: room.version + 1,
      table: cleanTable,
      myRack: nextRack,
      currentTurnIndex: nextRack.length === 0 ? room.currentTurnIndex : nextIdx,
      players: room.players.map((p) =>
        p.id === room.myPlayerId
          ? {
              ...p,
              tileCount: nextRack.length,
              hasBrokenIce: validation.newHasBrokenIce,
            }
          : p
      ),
    };

    this.emit({
      room: optimisticRoom,
      draftTable: cleanTable,
      draftRack: nextRack,
      turnStartTable: cleanTable,
      turnStartRack: nextRack,
      pendingMutationIds: [...this.snapshot.pendingMutationIds, mutationId],
      feedback: { kind: 'ok', text: '已出牌' },
    });

    this.sendRaw({
      type: 'COMMIT_TURN',
      table: cleanTable,
      rack: nextRack,
      mutationId,
    });
    return validation;
  }

  /** Draws 1 tile (or passes if pool empty) and ends turn, reverting any uncommitted draft. */
  drawOrPassTurn(): void {
    const room = this.snapshot.room;
    if (!room || !this.isMyTurn()) return;

    if (this.snapshot.mode === 'local') {
      const meSeat = this.localSeats[0];
      // Tiles I had laid out come back to my rack (in my order) before the draw
      const restoredRack = this.rackWithDraftReturned();
      meSeat.rack = restoredRack;
      this.emit({ draftRack: restoredRack.slice() });

      if (this.localPool.length > 0) {
        const drawn = this.localPool.shift()!;
        meSeat.rack = [...meSeat.rack, drawn];
        this.localConsecutivePasses = 0;
        const nextIdx = (room.currentTurnIndex + 1) % this.localSeats.length;
        this.syncLocalSeatsIntoClientRoom(
          room,
          this.snapshot.turnStartTable,
          nextIdx,
          'playing',
          null,
          null,
          [drawn.id]
        );
      } else {
        this.localConsecutivePasses += 1;
        if (this.localConsecutivePasses >= this.localSeats.length) {
          const { winnerId, rows } = scoreRound(this.localSeats, null);
          for (const r of rows) {
            const seat = this.localSeats.find((s) => s.id === r.playerId);
            if (seat) seat.score = r.totalScore;
          }
          this.syncLocalSeatsIntoClientRoom(
            room,
            this.snapshot.turnStartTable,
            room.currentTurnIndex,
            'finished',
            winnerId,
            rows
          );
        } else {
          const nextIdx = (room.currentTurnIndex + 1) % this.localSeats.length;
          this.syncLocalSeatsIntoClientRoom(
            room,
            this.snapshot.turnStartTable,
            nextIdx,
            'playing',
            null,
            null
          );
        }
      }
      return;
    }

    // Online Optimistic Draw/Pass
    const mutationId = this.nextMutationId();
    this.optimisticRollbackSnapshot = {
      room,
      draftTable: this.snapshot.draftTable,
      draftRack: this.snapshot.draftRack,
    };

    const nextIdx = (room.currentTurnIndex + 1) % room.players.length;
    const restoredTable = this.snapshot.turnStartTable.map((m) => ({ ...m, tiles: m.tiles.slice() }));
    const restoredRack = this.rackWithDraftReturned();

    const optimisticRoom: ClientRoomState = {
      ...room,
      version: room.version + 1,
      table: restoredTable,
      poolCount: Math.max(0, room.poolCount - 1),
      currentTurnIndex: nextIdx,
    };

    this.emit({
      room: optimisticRoom,
      draftTable: restoredTable,
      draftRack: restoredRack,
      pendingMutationIds: [...this.snapshot.pendingMutationIds, mutationId],
      feedback: room.poolCount > 0 ? { kind: 'info', text: '摸牌一張，換下一位' } : { kind: 'info', text: '跳過回合' },
    });

    this.sendRaw({
      type: room.poolCount > 0 ? 'DRAW_TILE' : 'PASS_TURN',
      mutationId,
    });
  }
}

export const gameStore = new GameClientStore();
