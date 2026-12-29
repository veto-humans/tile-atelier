import { DurableObject } from 'cloudflare:workers';
import { computeBotMove, playbackMs } from '../src/shared/bot';
import {
  BOT_NAMES,
  BOT_THINK_DELAY_MS,
  DEFAULT_ROOM_CONFIG,
  INITIAL_HAND_SIZE,
  MAX_PLAYERS,
  ROOM_IDLE_TTL_MS,
  TURN_GRACE_MS,
} from '../src/shared/constants';
import {
  createDeck,
  scoreRound,
  shuffleDeck,
  sortRackRuns,
  validateTurnCommit,
} from '../src/shared/engine';
import { isPersonaId } from '../src/shared/personas';
import type {
  AuthoritativeRoomState,
  ClientMessage,
  ClientRoomState,
  PlayerSeat,
  RoomConfig,
  ServerMessage,
} from '../src/shared/types';

interface SocketAttachment {
  playerId: string;
  token: string;
}

interface Env {
  TILE_ROOM: DurableObjectNamespace<TileRoom>;
  ASSETS: Fetcher;
}

export class TileRoom extends DurableObject<Env> {
  private room: AuthoritativeRoomState | null = null;
  private tokenMap: Record<string, string> = {};
  /** Ephemeral last-broadcast table draft timestamp per room to throttle drafts */
  private lastDraftAt = 0;

  private async ensureLoaded(): Promise<AuthoritativeRoomState | null> {
    if (this.room) return this.room;
    const stored = await this.ctx.storage.get<AuthoritativeRoomState>('room');
    const tokens = await this.ctx.storage.get<Record<string, string>>('tokens');
    if (stored) {
      this.room = stored;
      this.tokenMap = tokens ?? {};
    }
    return this.room;
  }

  private async persist(): Promise<void> {
    if (!this.room) return;
    this.room.lastActivityAt = Date.now();
    await this.ctx.storage.put({
      room: this.room,
      tokens: this.tokenMap,
    });
  }

  private createFreshRoom(roomCode: string, config?: Partial<RoomConfig>): AuthoritativeRoomState {
    return {
      roomCode,
      version: 1,
      phase: 'lobby',
      config: {
        ...DEFAULT_ROOM_CONFIG,
        ...config,
        iceBreakPoints: 30,
      },
      players: [],
      currentTurnIndex: 0,
      pool: [],
      table: [],
      turnEndsAt: null,
      winnerId: null,
      roundSummary: null,
      consecutivePasses: 0,
      lastActivityAt: Date.now(),
    };
  }

  private buildClientState(room: AuthoritativeRoomState, viewerId: string): ClientRoomState {
    const me = room.players.find((p) => p.id === viewerId);
    return {
      roomCode: room.roomCode,
      version: room.version,
      phase: room.phase,
      config: room.config,
      players: room.players.map((p) => ({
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
      myPlayerId: viewerId,
      myRack: me ? me.rack : [],
      currentTurnIndex: room.currentTurnIndex,
      poolCount: room.pool.length,
      table: room.table,
      turnEndsAt: room.turnEndsAt,
      winnerId: room.winnerId,
      roundSummary: room.roundSummary,
    };
  }

  private broadcastState(mutationIdByPlayer?: { playerId: string; mutationId: string }): void {
    if (!this.room) return;
    const sockets = this.ctx.getWebSockets();
    for (const ws of sockets) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att) continue;
      const msg: ServerMessage = {
        type: 'SERVER_STATE',
        state: this.buildClientState(this.room, att.playerId),
        mutationId:
          mutationIdByPlayer && mutationIdByPlayer.playerId === att.playerId
            ? mutationIdByPlayer.mutationId
            : undefined,
      };
      try {
        ws.send(JSON.stringify(msg));
      } catch {
        // Ignore broken sockets; webSocketClose cleans them up
      }
    }
  }

  private sendToSocket(ws: WebSocket, msg: ServerMessage): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // Ignore broken socket
    }
  }

  private async scheduleNextAlarm(): Promise<void> {
    if (!this.room) return;
    if (this.room.phase === 'playing') {
      const activePlayer = this.room.players[this.room.currentTurnIndex];
      if (activePlayer?.isBot) {
        const pending = this.room.pendingBotMove;
        await this.ctx.storage.setAlarm(
          pending && pending.playerId === activePlayer.id
            ? pending.applyAt
            : Date.now() + BOT_THINK_DELAY_MS + Math.round(Math.random() * 600)
        );
        return;
      }
      if (this.room.turnEndsAt !== null) {
        await this.ctx.storage.setAlarm(this.room.turnEndsAt + TURN_GRACE_MS);
        return;
      }
    }
    // Otherwise schedule idle room cleanup
    await this.ctx.storage.setAlarm(Date.now() + ROOM_IDLE_TTL_MS);
  }

  private syncBotsInLobby(room: AuthoritativeRoomState): void {
    if (room.phase !== 'lobby') return;
    const humans = room.players.filter((p) => !p.isBot);
    const maxBotsAllowed = Math.max(0, MAX_PLAYERS - humans.length);
    const targetBots = Math.min(room.config.botCount, maxBotsAllowed);
    const existingBots = room.players.filter((p) => p.isBot);

    const nextBots: PlayerSeat[] = [];
    for (let i = 0; i < targetBots; i += 1) {
      if (existingBots[i]) {
        nextBots.push(existingBots[i]);
      } else {
        nextBots.push({
          id: `bot-${i + 1}`,
          name: BOT_NAMES[i % BOT_NAMES.length],
          isBot: true,
          isHost: false,
          connected: true,
          hasBrokenIce: false,
          score: 0,
          rack: [],
        });
      }
    }
    room.players = [...humans, ...nextBots];
  }

  private startNewRound(room: AuthoritativeRoomState): void {
    const deck = shuffleDeck(createDeck());
    let cursor = 0;
    for (const p of room.players) {
      const hand = deck.slice(cursor, cursor + INITIAL_HAND_SIZE);
      cursor += INITIAL_HAND_SIZE;
      p.rack = p.isBot ? hand : sortRackRuns(hand);
      p.hasBrokenIce = false;
    }
    room.pool = deck.slice(cursor);
    room.table = [];
    room.phase = 'playing';
    room.currentTurnIndex = 0;
    room.winnerId = null;
    room.roundSummary = null;
    room.consecutivePasses = 0;
    room.pendingBotMove = null;
    room.turnEndsAt =
      room.config.turnSeconds > 0 ? Date.now() + room.config.turnSeconds * 1000 : null;
    room.version += 1;
  }

  private finishRound(room: AuthoritativeRoomState, explicitWinnerId: string | null): void {
    const { winnerId, rows } = scoreRound(room.players, explicitWinnerId);
    for (const row of rows) {
      const seat = room.players.find((p) => p.id === row.playerId);
      if (seat) seat.score = row.totalScore;
    }
    room.phase = 'finished';
    room.winnerId = winnerId;
    room.roundSummary = rows;
    room.turnEndsAt = null;
    room.pendingBotMove = null;
    room.version += 1;
  }

  private advanceTurn(room: AuthoritativeRoomState): void {
    room.pendingBotMove = null;
    room.currentTurnIndex = (room.currentTurnIndex + 1) % room.players.length;
    room.turnEndsAt =
      room.config.turnSeconds > 0 ? Date.now() + room.config.turnSeconds * 1000 : null;
    room.version += 1;
  }

  private drawOrPassForSeat(room: AuthoritativeRoomState, seat: PlayerSeat): void {
    if (room.pool.length > 0) {
      const drawn = room.pool.shift()!;
      seat.rack = [...seat.rack, drawn];
      room.consecutivePasses = 0;
      this.advanceTurn(room);
      return;
    }

    // Pool is empty: pass turn and check stalemate
    room.consecutivePasses += 1;
    if (room.consecutivePasses >= room.players.length) {
      this.finishRound(room, null);
    } else {
      this.advanceTurn(room);
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get('Upgrade') === 'websocket') {
      const roomCode = (url.searchParams.get('code') ?? 'ROOM').toUpperCase();
      let room = await this.ensureLoaded();
      if (!room) {
        room = this.createFreshRoom(roomCode);
        this.room = room;
        await this.persist();
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname.endsWith('/init') && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as {
        roomCode?: string;
        config?: Partial<RoomConfig>;
      };
      const code = (body.roomCode ?? 'ROOM').toUpperCase();
      let room = await this.ensureLoaded();
      if (!room) {
        room = this.createFreshRoom(code, body.config);
        this.syncBotsInLobby(room);
        this.room = room;
        await this.persist();
        await this.scheduleNextAlarm();
      }
      return Response.json({
        roomCode: room.roomCode,
        phase: room.phase,
        playerCount: room.players.length,
        config: room.config,
      });
    }

    if (url.pathname.endsWith('/info') && request.method === 'GET') {
      const room = await this.ensureLoaded();
      if (!room) {
        return Response.json({ exists: false }, { status: 404 });
      }
      // Lets an invite link take someone who already has a seat straight back to it
      const pid = url.searchParams.get('pid');
      const seated = Boolean(pid && room.players.some((p) => !p.isBot && p.id === pid));
      return Response.json({
        exists: true,
        roomCode: room.roomCode,
        phase: room.phase,
        playerCount: room.players.length,
        config: room.config,
        seated,
      });
    }

    return new Response('Not found', { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, rawMessage: string | ArrayBuffer): Promise<void> {
    const room = await this.ensureLoaded();
    if (!room) return;

    let msg: ClientMessage;
    try {
      const text =
        typeof rawMessage === 'string' ? rawMessage : new TextDecoder().decode(rawMessage);
      msg = JSON.parse(text) as ClientMessage;
    } catch {
      this.sendToSocket(ws, { type: 'SERVER_ERROR', message: '封包格式無法辨識' });
      return;
    }

    if (msg.type === 'CLIENT_HELLO') {
      const cleanName = msg.name.trim().slice(0, 18) || '無名牌友';
      const existing = room.players.find((p) => p.id === msg.playerId);

      if (existing) {
        // Verify anonymous client token to prevent seat hijacking
        const savedToken = this.tokenMap[msg.playerId];
        if (savedToken && savedToken !== msg.token) {
          this.sendToSocket(ws, { type: 'SERVER_ERROR', message: '座位驗證不符，請建立新座位' });
          return;
        }
        this.tokenMap[msg.playerId] = msg.token;
        existing.connected = true;
        if (room.phase === 'lobby') existing.name = cleanName;
        if (isPersonaId(msg.persona)) existing.persona = msg.persona;
      } else {
        if (room.phase !== 'lobby') {
          this.sendToSocket(ws, { type: 'SERVER_ERROR', message: '此牌局已開局，無法中途入座' });
          return;
        }
        // Make room if bots occupied slots
        const humanCount = room.players.filter((p) => !p.isBot).length;
        if (humanCount >= MAX_PLAYERS) {
          this.sendToSocket(ws, { type: 'SERVER_ERROR', message: '此牌桌已滿 4 位真人玩家' });
          return;
        }

        this.tokenMap[msg.playerId] = msg.token;
        const isFirstHuman = humanCount === 0;
        room.players.push({
          id: msg.playerId,
          name: cleanName,
          persona: isPersonaId(msg.persona) ? msg.persona : null,
          isBot: false,
          isHost: isFirstHuman,
          connected: true,
          hasBrokenIce: false,
          score: 0,
          rack: [],
        });
        this.syncBotsInLobby(room);
      }

      ws.serializeAttachment({ playerId: msg.playerId, token: msg.token } satisfies SocketAttachment);
      room.version += 1;
      await this.persist();
      await this.scheduleNextAlarm();
      this.broadcastState();
      return;
    }

    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att) {
      this.sendToSocket(ws, { type: 'SERVER_ERROR', message: '請先完成入座驗證' });
      return;
    }

    const sender = room.players.find((p) => p.id === att.playerId);
    if (!sender) {
      this.sendToSocket(ws, { type: 'SERVER_ERROR', message: '找不到您的座位資料' });
      return;
    }

    switch (msg.type) {
      case 'UPDATE_NAME': {
        const cleanName = msg.name.trim().slice(0, 18) || '無名牌友';
        sender.name = cleanName;
        room.version += 1;
        await this.persist();
        this.broadcastState({ playerId: sender.id, mutationId: msg.mutationId });
        return;
      }

      case 'UPDATE_PERSONA': {
        if (!isPersonaId(msg.persona)) return;
        sender.persona = msg.persona;
        room.version += 1;
        await this.persist();
        this.broadcastState({ playerId: sender.id, mutationId: msg.mutationId });
        return;
      }

      case 'UPDATE_CONFIG': {
        if (!sender.isHost || room.phase !== 'lobby') {
          this.sendToSocket(ws, {
            type: 'SERVER_ERROR',
            message: '僅房主可在開局前調整規則',
            mutationId: msg.mutationId,
            state: this.buildClientState(room, sender.id),
          });
          return;
        }
        room.config = {
          ...room.config,
          ...msg.config,
          iceBreakPoints: 30,
        };
        this.syncBotsInLobby(room);
        room.version += 1;
        await this.persist();
        this.broadcastState({ playerId: sender.id, mutationId: msg.mutationId });
        return;
      }

      case 'START_GAME': {
        if (!sender.isHost || room.phase !== 'lobby') {
          this.sendToSocket(ws, {
            type: 'SERVER_ERROR',
            message: '目前無法開局',
            mutationId: msg.mutationId,
            state: this.buildClientState(room, sender.id),
          });
          return;
        }
        if (room.players.length < 2) {
          this.sendToSocket(ws, {
            type: 'SERVER_ERROR',
            message: '至少需要 2 位玩家（或加入 AI 牌友）才能開局',
            mutationId: msg.mutationId,
            state: this.buildClientState(room, sender.id),
          });
          return;
        }
        this.startNewRound(room);
        await this.persist();
        await this.scheduleNextAlarm();
        this.broadcastState({ playerId: sender.id, mutationId: msg.mutationId });
        return;
      }

      case 'TABLE_DRAFT': {
        // Ephemeral in-memory fan-out only: zero disk write!
        if (room.phase !== 'playing') return;
        const active = room.players[room.currentTurnIndex];
        if (!active || active.id !== sender.id) return;

        const now = Date.now();
        if (now - this.lastDraftAt < 250) return;
        this.lastDraftAt = now;

        const draftMsg: ServerMessage = {
          type: 'SERVER_DRAFT',
          playerId: sender.id,
          table: msg.table,
          rackCount: msg.rackCount,
        };
        const payload = JSON.stringify(draftMsg);
        for (const peer of this.ctx.getWebSockets()) {
          if (peer === ws) continue;
          try {
            peer.send(payload);
          } catch {
            // ignore
          }
        }
        return;
      }

      case 'COMMIT_TURN': {
        if (room.phase !== 'playing') return;
        const active = room.players[room.currentTurnIndex];
        if (!active || active.id !== sender.id) {
          this.sendToSocket(ws, {
            type: 'SERVER_ERROR',
            message: '尚未輪到您的回合',
            mutationId: msg.mutationId,
            state: this.buildClientState(room, sender.id),
          });
          return;
        }

        const validation = validateTurnCommit({
          turnStartTable: room.table,
          turnStartRack: sender.rack,
          nextTable: msg.table,
          nextRack: msg.rack,
          hasBrokenIce: sender.hasBrokenIce,
          iceBreakPoints: room.config.iceBreakPoints,
        });

        if (!validation.valid) {
          this.sendToSocket(ws, {
            type: 'SERVER_ERROR',
            message: validation.reason ?? '出牌不符合規則',
            mutationId: msg.mutationId,
            state: this.buildClientState(room, sender.id),
          });
          return;
        }

        room.table = msg.table.filter((m) => m.tiles.length > 0);
        sender.rack = msg.rack;
        sender.hasBrokenIce = validation.newHasBrokenIce;
        room.consecutivePasses = 0;

        if (sender.rack.length === 0) {
          this.finishRound(room, sender.id);
        } else {
          this.advanceTurn(room);
        }

        await this.persist();
        await this.scheduleNextAlarm();
        this.broadcastState({ playerId: sender.id, mutationId: msg.mutationId });
        return;
      }

      case 'DRAW_TILE':
      case 'PASS_TURN': {
        if (room.phase !== 'playing') return;
        const active = room.players[room.currentTurnIndex];
        if (!active || active.id !== sender.id) {
          this.sendToSocket(ws, {
            type: 'SERVER_ERROR',
            message: '尚未輪到您的回合',
            mutationId: msg.mutationId,
            state: this.buildClientState(room, sender.id),
          });
          return;
        }
        this.drawOrPassForSeat(room, sender);
        await this.persist();
        await this.scheduleNextAlarm();
        this.broadcastState({ playerId: sender.id, mutationId: msg.mutationId });
        return;
      }

      case 'REMATCH': {
        if (room.phase !== 'finished') return;
        if (!sender.isHost) {
          this.sendToSocket(ws, {
            type: 'SERVER_ERROR',
            message: '僅房主可發起下一局',
            mutationId: msg.mutationId,
          });
          return;
        }
        this.startNewRound(room);
        await this.persist();
        await this.scheduleNextAlarm();
        this.broadcastState({ playerId: sender.id, mutationId: msg.mutationId });
        return;
      }
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att) return;
    const room = await this.ensureLoaded();
    if (!room) return;

    const seat = room.players.find((p) => p.id === att.playerId);
    if (seat) {
      // Check if player still has another open socket
      const stillOpen = this.ctx.getWebSockets().some((peer) => {
        if (peer === ws) return false;
        const peerAtt = peer.deserializeAttachment() as SocketAttachment | null;
        return peerAtt?.playerId === att.playerId;
      });
      if (!stillOpen) {
        seat.connected = false;
        room.version += 1;
        await this.persist();
        this.broadcastState();
      }
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  async alarm(): Promise<void> {
    const room = await this.ensureLoaded();
    if (!room) return;

    if (room.phase === 'playing') {
      const active = room.players[room.currentTurnIndex];
      if (!active) return;

      if (active.isBot) {
        // Phase 2: the playback has run its course, so the move now counts
        const pending = room.pendingBotMove;
        if (pending && pending.playerId === active.id) {
          if (Date.now() < pending.applyAt - 50) {
            await this.ctx.storage.setAlarm(pending.applyAt);
            return;
          }
          room.pendingBotMove = null;
          room.table = pending.nextTable.filter((m) => m.tiles.length > 0);
          active.rack = pending.nextRack;
          active.hasBrokenIce = true;
          room.consecutivePasses = 0;
          if (active.rack.length === 0) {
            this.finishRound(room, active.id);
          } else {
            this.advanceTurn(room);
          }
          await this.persist();
          await this.scheduleNextAlarm();
          this.broadcastState();
          return;
        }

        const botMove = computeBotMove({
          table: room.table,
          rack: active.rack,
          hasBrokenIce: active.hasBrokenIce,
          iceBreakPoints: room.config.iceBreakPoints,
        });

        if (botMove.action === 'commit' && botMove.steps.length > 0) {
          // Phase 1: show every action at a person's pace, apply the move after the last one
          room.pendingBotMove = {
            playerId: active.id,
            nextTable: botMove.nextTable,
            nextRack: botMove.nextRack,
            applyAt: Date.now() + playbackMs(botMove.steps),
          };
          await this.persist();
          const payload = JSON.stringify({
            type: 'SERVER_BOT_STEPS',
            playerId: active.id,
            steps: botMove.steps,
          } satisfies ServerMessage);
          for (const peer of this.ctx.getWebSockets()) {
            try {
              peer.send(payload);
            } catch {
              // ignore
            }
          }
          await this.ctx.storage.setAlarm(room.pendingBotMove.applyAt);
          return;
        }

        this.drawOrPassForSeat(room, active);
        await this.persist();
        await this.scheduleNextAlarm();
        this.broadcastState();
        return;
      }

      // Human turn timeout fallback
      if (room.turnEndsAt !== null && Date.now() >= room.turnEndsAt) {
        this.drawOrPassForSeat(room, active);
        await this.persist();
        await this.scheduleNextAlarm();
        this.broadcastState();
        return;
      }

      await this.scheduleNextAlarm();
      return;
    }

    // Idle room cleanup
    if (Date.now() - room.lastActivityAt >= ROOM_IDLE_TTL_MS - 1000) {
      await this.ctx.storage.deleteAll();
      this.room = null;
      this.tokenMap = {};
    } else {
      await this.scheduleNextAlarm();
    }
  }
}
