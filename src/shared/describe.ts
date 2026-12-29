/**
 * 把牌說成人話：給狀態列與螢幕閱讀器用的短名稱。
 * 花色只用一個字（紅、藍、金、墨），讓「阿福 把 紅 6 接到 紅 3–5」一眼讀完。
 */
import { evaluateMeld } from './engine';
import type { Tile, TileSuit } from './types';

const SUIT_SHORT: Record<TileSuit, string> = {
  red: '紅',
  blue: '藍',
  amber: '金',
  black: '墨',
  joker: '百搭',
};

export function tileName(t: Tile): string {
  return t.isJoker ? '百搭' : `${SUIT_SHORT[t.suit]} ${t.value}`;
}

const COUNT_WORD: Record<number, string> = { 3: '三', 4: '四' };

/** 「紅 3–5」「三張 7」，有百搭就補一句（含百搭）。 */
export function meldName(tiles: Tile[]): string {
  if (tiles.length === 0) return '';
  if (tiles.length === 1) return tileName(tiles[0]);
  const ev = evaluateMeld(tiles);
  const real = tiles.filter((t) => !t.isJoker);
  const jokerNote = tiles.some((t) => t.isJoker) ? '（含百搭）' : '';
  if (ev.kind === 'run' && real.length > 0) {
    const vals = ev.resolvedValues;
    return `${SUIT_SHORT[real[0].suit]} ${vals[0]}–${vals[vals.length - 1]}${jokerNote}`;
  }
  if (ev.kind === 'group' && real.length > 0) {
    return `${COUNT_WORD[tiles.length] ?? tiles.length}張 ${real[0].value}${jokerNote}`;
  }
  return tiles.map(tileName).join('、');
}
