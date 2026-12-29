import React from 'react';
import { motion } from 'motion/react';
import { SUIT_META } from '../shared/constants';
import type { Tile } from '../shared/types';

interface TileViewProps {
  tile: Tile;
  selected?: boolean;
  /** True if this tile originated from player's rack during the current turn (can be pulled back) */
  fromCurrentTurnRack?: boolean;
  /** Stagger index used strictly during initial 14-tile deal */
  dealIndex?: number;
  isInitialDeal?: boolean;
  /** Origin flight offset if freshly drawn from draw pile */
  drawOriginOffset?: { x: number; y: number } | null;
  compact?: boolean;
  disabled?: boolean;
  isDraggingSource?: boolean;
  onTap?: (tile: Tile, e: React.MouseEvent | React.PointerEvent) => void;
  onDragStartPointer?: (tile: Tile, e: React.PointerEvent<HTMLButtonElement>) => void;
  /** Optional label for Joker's currently resolved number on table */
  resolvedJokerValue?: number;
  /** An opponent just moved this: it keeps a soft halo for the step */
  justPlaced?: boolean;
  /** The felt just changed its tile size: jump to the new spot instead of sliding there */
  snapLayout?: boolean;
}

const SUIT_COLOR_VAR: Record<Tile['suit'], string> = {
  red: 'var(--suit-red)',
  blue: 'var(--suit-blue)',
  amber: 'var(--suit-amber)',
  black: 'var(--suit-black)',
  joker: 'var(--suit-joker)',
};

export function TileView({
  tile,
  selected = false,
  fromCurrentTurnRack = false,
  dealIndex = 0,
  isInitialDeal = false,
  drawOriginOffset = null,
  compact = false,
  disabled = false,
  isDraggingSource = false,
  onTap,
  onDragStartPointer,
  resolvedJokerValue,
  justPlaced = false,
  snapLayout = false,
}: TileViewProps) {
  const color = SUIT_COLOR_VAR[tile.suit];
  const suitMeta = SUIT_META[tile.suit];
  const isTwoDigit = !tile.isJoker && tile.value >= 10;

  return (
    <motion.button
      type="button"
      layoutId={tile.id}
      layout="position"
      initial={
        drawOriginOffset
          ? { opacity: 0.7, x: drawOriginOffset.x, y: drawOriginOffset.y, scale: 0.72 }
          : isInitialDeal
          ? { opacity: 0, y: 12, scale: 0.9 }
          : false
      }
      animate={{
        opacity: isDraggingSource ? 0.28 : 1,
        x: 0,
        y: selected ? -6 : 0,
        scale: selected ? 1.04 : 1,
      }}
      exit={{ opacity: 0, scale: 0.88 }}
      transition={{
        layout: snapLayout ? { duration: 0 } : { type: 'spring', stiffness: 460, damping: 34, mass: 0.72 },
        y: { type: 'spring', stiffness: 500, damping: 30 },
        scale: { type: 'spring', stiffness: 500, damping: 30 },
        opacity: { duration: 0.16, delay: isInitialDeal ? dealIndex * 0.026 : 0 },
      }}
      disabled={disabled}
      onClick={(e) => {
        if (onTap) onTap(tile, e);
      }}
      onPointerDown={(e) => {
        if (!disabled && onDragStartPointer) {
          onDragStartPointer(tile, e);
        }
      }}
      aria-label={`${
        tile.isJoker
          ? `百搭牌${resolvedJokerValue ? `（代表 ${resolvedJokerValue}）` : ''}`
          : `${suitMeta.label} ${tile.value}`
      }${fromCurrentTurnRack ? '，這回合打出的，可收回' : ''}${justPlaced ? '，剛放上桌' : ''}`}
      aria-pressed={selected}
      style={{
        width: compact ? 'calc(var(--tile-w) * 0.88)' : 'var(--tile-w)',
        height: compact ? 'calc(var(--tile-h) * 0.88)' : 'var(--tile-h)',
        borderRadius: 'var(--r-tile)',
        padding: 'var(--pad-tile-bevel)',
        boxShadow: selected
          ? '0 0 0 2px var(--rose-brand), var(--shadow-tile-lift)'
          : justPlaced
          ? '0 0 0 3px var(--rose-glow), var(--shadow-tile-lift)'
          : 'var(--shadow-tile)',
        touchAction: 'none',
      }}
      className={`group relative inline-flex shrink-0 select-none flex-col items-center justify-center bg-[var(--surface-tile-edge)] transition-shadow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-brand)] ${
        disabled ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
      }`}
    >
      {/* Concentric inner ceramic face (R_face = R_tile - 2px bevel) */}
      <span
        style={{
          borderRadius: 'var(--r-tile-face)',
          color,
        }}
        className="relative flex h-full w-full flex-col items-center justify-between bg-[var(--surface-tile)] px-0.5 py-[calc(var(--tile-h)*0.1)] shadow-[inset_0_1px_0_oklch(1_0_0_/_0.9)]"
      >
        {/* Rose pin: "you put this down this turn" (explained in the rules sheet and the aria-label) */}
        {fromCurrentTurnRack && (
          <span
            aria-hidden
            className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[var(--rose-brand)]"
          />
        )}

        {/* Numeral with optical center + tabular-nums + tight 2-digit kerning */}
        <span
          style={{
            fontSize: compact ? 'calc(var(--tile-font) * 0.88)' : 'var(--tile-font)',
            lineHeight: 'var(--leading-none)',
          }}
          className={`optical-center tabular-nums font-black tracking-tight ${
            isTwoDigit ? 'tile-numeral-tight' : ''
          }`}
        >
          {tile.isJoker ? '★' : tile.value}
        </span>

        {/* Non-color geometric suit mark + optional Joker resolved value */}
        <span
          style={{
            fontSize: compact ? 'calc(var(--tile-pip) * 0.9)' : 'var(--tile-pip)',
            lineHeight: 'var(--leading-none)',
          }}
          className="tabular-nums flex min-h-[1em] items-center font-extrabold"
        >
          {/* Joker: the ★ is already the numeral, so the pip slot shows what it stands for */}
          {tile.isJoker ? (resolvedJokerValue ? <span className="font-bold">{resolvedJokerValue}</span> : null) : suitMeta.symbol}
        </span>
      </span>
    </motion.button>
  );
}

/** Floating drag ghost rendered at pointer coordinates via transform (zero React layout shifts). */
export function TileDragGhost({ tile }: { tile: Tile }) {
  const color = SUIT_COLOR_VAR[tile.suit];
  const suitMeta = SUIT_META[tile.suit];
  const isTwoDigit = !tile.isJoker && tile.value >= 10;

  return (
    <div
      style={{
        width: 'var(--tile-w)',
        height: 'var(--tile-h)',
        borderRadius: 'var(--r-tile)',
        padding: 'var(--pad-tile-bevel)',
        boxShadow: '0 0 0 2px var(--rose-brand), var(--shadow-tile-lift)',
      }}
      className="pointer-events-none flex select-none flex-col items-center justify-center bg-[var(--surface-tile-edge)]"
    >
      <span
        style={{ borderRadius: 'var(--r-tile-face)', color }}
        className="flex h-full w-full flex-col items-center justify-between bg-[var(--surface-tile)] px-0.5 py-1.5"
      >
        <span
          style={{ fontSize: 'var(--tile-font)', lineHeight: 1 }}
          className={`optical-center tabular-nums font-black ${
            isTwoDigit ? 'tile-numeral-tight' : ''
          }`}
        >
          {tile.isJoker ? '★' : tile.value}
        </span>
        <span style={{ fontSize: 'var(--tile-pip)', lineHeight: 1 }} className="min-h-[1em] font-extrabold">
          {tile.isJoker ? null : suitMeta.symbol}
        </span>
      </span>
    </div>
  );
}
