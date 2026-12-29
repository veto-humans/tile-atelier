import type { RoomConfig, Suit } from './types';

export const SUITS: readonly Suit[] = ['red', 'blue', 'amber', 'black'] as const;

export const SUIT_META: Record<
  Suit | 'joker',
  {
    label: string;
    symbol: string;
    order: number;
  }
> = {
  red: { label: '朱砂紅', symbol: '●', order: 0 },
  blue: { label: '青花藍', symbol: '◆', order: 1 },
  amber: { label: '赭石金', symbol: '▲', order: 2 },
  black: { label: '松煙墨', symbol: '■', order: 3 },
  joker: { label: '百搭星', symbol: '★', order: 4 },
};

export const INITIAL_HAND_SIZE = 14;
export const ICE_BREAK_DEFAULT = 30;
export const JOKER_PENALTY_POINTS = 30;
export const MAX_PLAYERS = 4;
export const ROOM_IDLE_TTL_MS = 60 * 60 * 1000;
export const TURN_GRACE_MS = 2000;
/** A bot looks at its hand about as long as a person would before moving (plus up to 0.6 s of jitter) */
export const BOT_THINK_DELAY_MS = 900;
/**
 * A person's pace for each move a bot makes, one tile at a time (ms the step stays on screen).
 * Long turns speed up a little so a whole rearrangement still plays back in about half a minute.
 */
export const BOT_PACE = {
  /** Put a tile from the hand on the felt: a new meld, or a set it extends */
  place: 950,
  /** The next tile into the meld just started: the hand is already there */
  placeNext: 760,
  /** Pick a tile up off the felt and carry it to another meld */
  move: 1150,
  /** Pull a run apart */
  split: 1000,
  /** A beat to see a set come together */
  completeBeat: 260,
  /** Looking for the next play before starting on it */
  lookBeat: 480,
  /** Never faster than this per move */
  floor: 520,
  /** A whole turn's playback stays under this */
  maxTurn: 32000,
} as const;

export const DEFAULT_ROOM_CONFIG: RoomConfig = {
  turnSeconds: 60,
  iceBreakPoints: 30,
  botCount: 0,
};

/** Unambiguous 32-char alphabet (excludes 0, O, 1, I) */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const CURATED_ALIASES: readonly string[] = [
  '霧玫瑰茶客',
  '半夜砌牌手',
  '破冰精算師',
  '天青摸牌人',
  '百搭收藏家',
  '順子拆解師',
  '靜謐觀察者',
  '瓷牌聽聲客',
  '微光對局者',
  '尾張清手家',
  '慢火泡茶人',
  '晨露執牌手',
];

export const BOT_NAMES: readonly string[] = ['沈茶 · AI', '霧嵐 · AI', '青瓷 · AI'];

export interface TempoPreset {
  id: string;
  label: string;
  detail: string;
  turnSeconds: 40 | 60 | 90 | 0;
  iceBreakPoints: 30;
}

/**
 * 每回合時限。破冰固定 30 點，所以不再每一項重寫一次（design-check 2.5）；
 * 依秒數由短到長排，「不限時」放最後。
 */
export const TEMPO_PRESETS: readonly TempoPreset[] = [
  {
    id: 'brisk',
    label: '輕快 · 每回合 40 秒',
    detail: '朋友聚會，一輪一輪很快',
    turnSeconds: 40,
    iceBreakPoints: 30,
  },
  {
    id: 'standard',
    label: '標準 · 每回合 60 秒',
    detail: '正式規則的節奏',
    turnSeconds: 60,
    iceBreakPoints: 30,
  },
  {
    id: 'contemplative',
    label: '長考 · 每回合 90 秒',
    detail: '整桌拆開重組也來得及',
    turnSeconds: 90,
    iceBreakPoints: 30,
  },
  {
    id: 'unlimited',
    label: '不限時',
    detail: '不倒數，想多久都可以',
    turnSeconds: 0,
    iceBreakPoints: 30,
  },
];
