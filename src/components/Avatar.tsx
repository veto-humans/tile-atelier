import type { PersonaId, PersonaMood } from '../shared/personas';

interface AvatarProps {
  persona?: PersonaId;
  mood?: PersonaMood;
  /** Outer box in CSS px. The face is drawn at ~88% so the turn ring has room. */
  size?: number;
  /** Whose turn it is: a rose ring, the same colour as every other "輪到你" cue. */
  active?: boolean;
  /** An unfilled seat: a dashed tile outline with no face. */
  empty?: boolean;
  /** When the avatar stands alone (no name beside it), give it an accessible name. */
  label?: string;
  className?: string;
}

const HAIR = 'var(--persona-hair)';
const INK = 'var(--persona-ink)';

/** Hair pieces that sit behind the head (drawn first). */
function BackHair({ persona }: { persona: PersonaId }) {
  if (persona === 'bun') return <circle cx="16" cy="4.3" r="3.1" fill={HAIR} />;
  if (persona === 'twin')
    return (
      <>
        <circle cx="8.2" cy="6" r="2.7" fill={HAIR} />
        <circle cx="23.8" cy="6" r="2.7" fill={HAIR} />
      </>
    );
  return null;
}

/** Hair, hats and glasses that sit on top of the face (drawn last). */
function FrontHair({ persona }: { persona: PersonaId }) {
  switch (persona) {
    case 'sprout':
      return (
        <>
          <path d="M16 6.6 V3.4" stroke={HAIR} strokeWidth="1.3" strokeLinecap="round" />
          <path d="M16 3.8 C14.6 1.5 12.2 1.3 11.1 2.5 C12.3 4 14.4 4.5 16 3.8Z" fill={HAIR} />
          <path d="M16 3.8 C17.4 1.5 19.8 1.3 20.9 2.5 C19.7 4 17.6 4.5 16 3.8Z" fill={HAIR} />
        </>
      );
    case 'bun':
    case 'twin':
      return (
        <path
          d="M4 13 V12.6 C4 8.6 7 6 11 6 H21 C25 6 28 8.6 28 12.6 V13 C24.5 10.4 7.5 10.4 4 13Z"
          fill={HAIR}
        />
      );
    case 'glasses':
      return (
        <>
          <path
            d="M4 12 C4 8.4 7 6 11 6 H21 C25 6 28 8.4 28 12 C25 9.4 20 8.6 16 9.4 C12 8.6 7 9.4 4 12Z"
            fill={HAIR}
          />
          <circle cx="12.3" cy="16.6" r="3.3" fill="none" stroke={INK} strokeWidth="1.1" />
          <circle cx="19.7" cy="16.6" r="3.3" fill="none" stroke={INK} strokeWidth="1.1" />
          <path d="M15.6 16.3 H16.4" stroke={INK} strokeWidth="1.1" strokeLinecap="round" />
        </>
      );
    case 'fringe':
      return (
        <path
          d="M4 13.6 V12.4 C4 8.4 7.2 6 11.4 6 H20.6 C24.8 6 28 8.4 28 12.4 V13.6 C26.4 11.6 24.6 13.2 22.6 11.8 C20.8 13.4 18.6 11.6 16 12.6 C13.4 11.6 11.2 13.4 9.4 11.8 C7.4 13.2 5.6 11.6 4 13.6Z"
          fill={HAIR}
        />
      );
    case 'beret':
      return (
        <>
          <path
            d="M4.6 9.2 C5.2 4.6 12.6 2.4 19.4 3.1 C24.6 3.7 27.8 5.8 26.9 8.4 C22.2 7.5 10.8 7.9 4.6 9.2Z"
            fill={HAIR}
          />
          <circle cx="17.4" cy="2.5" r="1.15" fill={HAIR} />
        </>
      );
    default:
      return null;
  }
}

function Face({ mood }: { mood: PersonaMood }) {
  const stroke = { stroke: INK, strokeWidth: 1.35, strokeLinecap: 'round' as const, fill: 'none' };
  switch (mood) {
    case 'thinking':
      // Eyes drift up and to the side; the mouth goes small and unsure.
      return (
        <>
          <circle cx="13.2" cy="15.9" r="1.45" fill={INK} />
          <circle cx="20.5" cy="15.9" r="1.45" fill={INK} />
          <path d="M14.6 21.5 Q16 21 17.4 21.5" {...stroke} />
        </>
      );
    case 'away':
      // Dozing: closed eyes and a small "z" — reads as 離線 without colour.
      return (
        <>
          <path d="M10.9 16.8 Q12.3 17.9 13.7 16.8" {...stroke} />
          <path d="M18.3 16.8 Q19.7 17.9 21.1 16.8" {...stroke} />
          <path d="M15 21.3 H17" {...stroke} />
          {/* The "z" floats off the face, so it uses the page ink and stays visible in dark mode */}
          <path d="M26 0.9 H29 L26 3.9 H29" stroke="var(--ink-2)" strokeWidth="1.1" fill="none" strokeLinejoin="round" />
        </>
      );
    case 'happy':
      return (
        <>
          <path d="M10.9 17.2 Q12.3 15.3 13.7 17.2" {...stroke} />
          <path d="M18.3 17.2 Q19.7 15.3 21.1 17.2" {...stroke} />
          <path d="M13 20.3 Q16 24.6 19 20.3 Z" fill={INK} />
        </>
      );
    case 'calm':
    default:
      return (
        <>
          <circle cx="12.3" cy="16.6" r="1.45" fill={INK} />
          <circle cx="19.7" cy="16.6" r="1.45" fill={INK} />
          <path d="M13.7 20.9 Q16 23 18.3 20.9" {...stroke} />
        </>
      );
  }
}

/**
 * 瓷牌小臉：the head is a porcelain tile face with the same bottom bevel as the
 * game tiles, so a player and the tiles they hold are made of one material.
 */
export function Avatar({
  persona = 'sprout',
  mood = 'calm',
  size = 28,
  active = false,
  empty = false,
  label,
  className = '',
}: AvatarProps) {
  const a11y = label ? { role: 'img' as const, 'aria-label': label } : { 'aria-hidden': true as const };

  return (
    <span
      {...a11y}
      className={`relative inline-flex shrink-0 items-center justify-center ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.34),
        background: active ? 'var(--rose-soft)' : 'transparent',
        boxShadow: active ? '0 0 0 1.5px var(--rose-brand)' : 'none',
      }}
    >
      <svg
        viewBox="0 0 32 32"
        width={Math.round(size * 0.88)}
        height={Math.round(size * 0.88)}
        overflow="visible"
      >
        {empty ? (
          <rect
            x="4.5"
            y="6.5"
            width="23"
            height="22"
            rx="7"
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth="1.3"
            strokeDasharray="3 2.4"
          />
        ) : (
          <>
            <BackHair persona={persona} />
            {/* Bevel edge, then the porcelain face (same recipe as TileView) */}
            <rect x="4" y="7.7" width="24" height="22.3" rx="7" fill="var(--surface-tile-edge)" />
            <rect x="4" y="6" width="24" height="22.3" rx="7" fill="var(--surface-tile)" />
            <circle cx="9.4" cy="20.6" r="2.3" fill="var(--persona-blush)" />
            <circle cx="22.6" cy="20.6" r="2.3" fill="var(--persona-blush)" />
            <Face mood={mood} />
            <FrontHair persona={persona} />
          </>
        )}
      </svg>
    </span>
  );
}
