/**
 * 牌友頭像（Personas）
 *
 * 每位牌友是一張「瓷牌小臉」：臉就是牌面，底下帶著和真牌一樣的倒角。
 * 六種頭飾取自牌室與茶席的日常（茶芽、髮髻、圓框眼鏡、瀏海、貝雷帽、雙丸子），
 * 只用墨色與牌面色，不借用四花色，以免和牌的資料色混在一起。
 *
 * 點小臉可以自己挑一張；沒挑的話由暱稱決定。同一桌若有人撞臉，自己挑的優先，
 * 其餘依座位順序往後讓一格，確保一桌四人長得都不一樣。
 */

export type PersonaId = 'sprout' | 'bun' | 'glasses' | 'fringe' | 'beret' | 'twin';

export const PERSONA_IDS: readonly PersonaId[] = [
  'sprout',
  'bun',
  'glasses',
  'fringe',
  'beret',
  'twin',
] as const;

/** 表情跟著牌局狀態走：平常、思考中（輪到他）、離線、清光手牌 */
export type PersonaMood = 'calm' | 'thinking' | 'away' | 'happy';

/** FNV-1a 32-bit over UTF-16 code units: stable across browsers and the worker. */
function hashName(name: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i += 1) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** The persona a name prefers before any same-table collision is resolved. */
export function preferredPersona(name: string): PersonaId {
  const clean = name.trim();
  return PERSONA_IDS[hashName(clean) % PERSONA_IDS.length];
}

export function isPersonaId(value: unknown): value is PersonaId {
  return typeof value === 'string' && (PERSONA_IDS as readonly string[]).includes(value);
}

/** What a seat brings to the table: its name, and the face it picked (if any). */
export interface PersonaSeed {
  name: string;
  persona?: PersonaId | null;
}

/**
 * Resolve personas for one table so that no two seats share a face.
 * A face someone picked by hand wins over one derived from a name; between two
 * people who picked the same face, the earlier seat keeps it. Everyone else gets
 * their name's face, or the next free one after it.
 * Returns one PersonaId per input entry, in the same order.
 */
export function assignPersonas(seeds: readonly (PersonaSeed | string)[]): PersonaId[] {
  const list = seeds.map((s) => (typeof s === 'string' ? { name: s } : s));
  const taken = new Set<PersonaId>();
  const result: (PersonaId | null)[] = list.map(() => null);

  list.forEach((seed, i) => {
    if (seed.persona && isPersonaId(seed.persona) && !taken.has(seed.persona)) {
      taken.add(seed.persona);
      result[i] = seed.persona;
    }
  });

  list.forEach((seed, i) => {
    if (result[i]) return;
    const wanted = seed.persona && isPersonaId(seed.persona) ? seed.persona : preferredPersona(seed.name);
    const start = PERSONA_IDS.indexOf(wanted);
    for (let step = 0; step < PERSONA_IDS.length; step += 1) {
      const candidate = PERSONA_IDS[(start + step) % PERSONA_IDS.length];
      if (!taken.has(candidate)) {
        taken.add(candidate);
        result[i] = candidate;
        return;
      }
    }
    result[i] = wanted;
  });

  return result as PersonaId[];
}

/** Convenience: map player id → persona for a seated table. */
export function personaMap(
  players: readonly { id: string; name: string; persona?: PersonaId | null }[]
): Map<string, PersonaId> {
  const ids = assignPersonas(players.map((p) => ({ name: p.name, persona: p.persona })));
  return new Map(players.map((p, i) => [p.id, ids[i]]));
}

/** Short names for the picker and screen readers. */
export const PERSONA_LABELS: Record<PersonaId, string> = {
  sprout: '茶芽',
  bun: '髮髻',
  glasses: '圓框眼鏡',
  fringe: '瀏海',
  beret: '貝雷帽',
  twin: '雙丸子',
};
