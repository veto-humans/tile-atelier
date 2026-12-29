import type { PersonaId } from './personas';

export type Suit = 'red' | 'blue' | 'amber' | 'black';

export type TileSuit = Suit | 'joker';

export interface Tile {
  id: string;
  suit: TileSuit;
  /** 1-13 for numbered tiles, 0 for Joker */
  value: number;
  isJoker: boolean;
}

export type RackSortMode = 'runs' | 'groups';

export interface Meld {
  id: string;
  tiles: Tile[];
  /** 0-based row index on the 2D felt board */
  row?: number;
  /** Horizontal offset in tile-width units (0, 0.25, 0.5...) */
  x?: number;
}

export type TurnSecondsOption = 40 | 60 | 90 | 0;
export type IceBreakOption = 30;
export type BotCountOption = 0 | 1 | 2 | 3;

export interface RoomConfig {
  turnSeconds: TurnSecondsOption;
  iceBreakPoints: IceBreakOption;
  botCount: BotCountOption;
}

export type GamePhase = 'lobby' | 'playing' | 'finished';

export interface PlayerSeat {
  id: string;
  name: string;
  /** The face this player picked by hand (null: derived from the name) */
  persona?: PersonaId | null;
  isBot: boolean;
  isHost: boolean;
  connected: boolean;
  hasBrokenIce: boolean;
  score: number;
  rack: Tile[];
}

export interface PublicPlayerSeat {
  id: string;
  name: string;
  persona?: PersonaId | null;
  isBot: boolean;
  isHost: boolean;
  connected: boolean;
  hasBrokenIce: boolean;
  score: number;
  tileCount: number;
}

export interface RoundScoreRow {
  playerId: string;
  name: string;
  isBot: boolean;
  remainingCount: number;
  remainingPoints: number;
  roundDelta: number;
  totalScore: number;
  isWinner: boolean;
}

export interface AuthoritativeRoomState {
  roomCode: string;
  version: number;
  phase: GamePhase;
  config: RoomConfig;
  players: PlayerSeat[];
  /** Seat index whose turn it currently is */
  currentTurnIndex: number;
  /** Pool of remaining undrawn tiles */
  pool: Tile[];
  /** Current authoritative tabletop melds */
  table: Meld[];
  /** Epoch ms when current turn expires (null if turnSeconds === 0 or not playing) */
  turnEndsAt: number | null;
  /** Winner seat id when phase === 'finished' (null if stalemate) */
  winnerId: string | null;
  /** Last round summary when phase === 'finished' */
  roundSummary: RoundScoreRow[] | null;
  /** Consecutive draws/passes when pool is empty to detect stalemate */
  consecutivePasses: number;
  /** Last activity epoch ms for room TTL cleanup */
  lastActivityAt: number;
  /** A bot's move that is being played back to the table step by step, applied at applyAt */
  pendingBotMove?: {
    playerId: string;
    nextTable: Meld[];
    nextRack: Tile[];
    applyAt: number;
  } | null;
}

export interface ClientRoomState {
  roomCode: string;
  version: number;
  phase: GamePhase;
  config: RoomConfig;
  players: PublicPlayerSeat[];
  myPlayerId: string;
  myRack: Tile[];
  currentTurnIndex: number;
  poolCount: number;
  table: Meld[];
  turnEndsAt: number | null;
  winnerId: string | null;
  roundSummary: RoundScoreRow[] | null;
}

export interface MeldEvaluation {
  valid: boolean;
  kind: 'run' | 'group' | 'invalid';
  points: number;
  reason?: string;
  /** Exact represented value for each tile in tiles order (Joker gets its represented number) */
  resolvedValues: number[];
  /** True if a run has a Joker at the start or end and could be flipped to the opposite end */
  canFlipJokerEnd?: boolean;
}

export interface TurnValidationResult {
  valid: boolean;
  reason?: string;
  playedFromRackCount: number;
  iceBreakPointsEarned: number;
  newHasBrokenIce: boolean;
}

/**
 * One thing a bot does with its hands during a turn, one tile at a time, in the order a person
 * would do it. `table` is the whole tabletop right after this step.
 */
export interface BotStep {
  kind: 'place' | 'extend' | 'move' | 'split' | 'joker';
  /** What the bot did, without its name: 「把 紅 6 接到 紅 3–5」 */
  text: string;
  table: Meld[];
  /** The tile(s) this step moved (they glow for the step) */
  placedTileIds: string[];
  /** True when they came from the bot's hand (they travel in from its seat) */
  fromRack?: boolean;
  /** Tiles left in the bot's rack after this step */
  rackCount: number;
  /** How long this step stays on screen before the next: a person's pace for this move */
  holdMs: number;
}

export type ClientMessage =
  | { type: 'CLIENT_HELLO'; playerId: string; token: string; name: string; persona?: PersonaId | null }
  | { type: 'UPDATE_NAME'; name: string; mutationId: string }
  | { type: 'UPDATE_PERSONA'; persona: PersonaId; mutationId: string }
  | { type: 'UPDATE_CONFIG'; config: Partial<RoomConfig>; mutationId: string }
  | { type: 'START_GAME'; mutationId: string }
  | { type: 'TABLE_DRAFT'; table: Meld[]; rackCount: number }
  | { type: 'COMMIT_TURN'; table: Meld[]; rack: Tile[]; mutationId: string }
  | { type: 'DRAW_TILE'; mutationId: string }
  | { type: 'PASS_TURN'; mutationId: string }
  | { type: 'REMATCH'; mutationId: string };

export type ServerMessage =
  | { type: 'SERVER_STATE'; state: ClientRoomState; mutationId?: string }
  | { type: 'SERVER_DRAFT'; playerId: string; table: Meld[]; rackCount: number }
  | { type: 'SERVER_BOT_STEPS'; playerId: string; steps: BotStep[] }
  | { type: 'SERVER_ACK'; mutationId: string; version: number }
  | { type: 'SERVER_ERROR'; message: string; mutationId?: string; state?: ClientRoomState };
