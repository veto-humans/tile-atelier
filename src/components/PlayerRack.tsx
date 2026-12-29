import React, { useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { Tile } from '../shared/types';
import { TileView } from './TileView';

interface PlayerRackProps {
  rack: Tile[];
  /**
   * How many tiles to make room for. During my turn this is the larger of what I hold now and
   * what I held when the turn began, so laying tiles down and taking them back never changes
   * the rack's height (and with it the felt's size).
   */
  reserveCount?: number;
  selectedIds: Set<string>;
  recentlyDrawnIds: Set<string>;
  drawOriginOffset: { x: number; y: number } | null;
  isInitialDeal: boolean;
  draggingTileId: string | null;
  isDropHighlighted: boolean;
  onToggleSelect: (tile: Tile) => void;
  onDragStartPointer: (tile: Tile, e: React.PointerEvent<HTMLButtonElement>) => void;
}

/** The rack grows a row at a time up to this many (only a huge hand gets past it) */
const MAX_RACK_ROWS = 4;
/** A classic rack row: seven tiles, so a 14-tile hand sits on two rows */
const RACK_ROW = 7;
/** Rack tiles may shrink this far to keep seven on a row (a 360px phone needs 0.95x) */
const MIN_FIT_SCALE = 0.85;

/**
 * Tile size, rows and side padding for this rack width.
 *
 * The size depends only on the width, never on how many tiles are held, and the rows fill
 * from the left like a real rack inside a grid centred on the rack. So drawing a tile only
 * nudges the tiles after the spot it goes into: nothing resizes, nothing re-centres, nothing
 * shuffles between rows. Tiles shrink a little (never below 0.85x) when that keeps seven on
 * a row; otherwise they stay full size. Whole pixels, so tiles that fit on paper fit on
 * screen. Never a hidden scroll for a normal hand, whether the rack sits under the felt or
 * beside it.
 */
function rackFit(
  count: number,
  box: { width: number; gap: number; baseW: number }
): { scale: number; rows: number; padX: number } {
  const n = Math.max(1, count);
  const perRowAt = (tileW: number) =>
    Math.max(1, Math.floor((box.width - 1 + box.gap) / (tileW + box.gap)));
  let tileW = box.baseW;
  if (perRowAt(tileW) < RACK_ROW) {
    const fit = Math.floor((box.width - 1 - (RACK_ROW - 1) * box.gap) / RACK_ROW);
    if (fit >= Math.ceil(box.baseW * MIN_FIT_SCALE)) tileW = fit;
  }
  // A hand too big for the rack even so: one size smaller rather than a hidden scroll
  if (Math.ceil(n / perRowAt(tileW)) > MAX_RACK_ROWS) {
    tileW = Math.min(tileW, Math.floor(box.baseW * 0.86));
  }
  const perRow = perRowAt(tileW);
  const used = perRow * tileW + (perRow - 1) * box.gap;
  return {
    scale: tileW / box.baseW,
    rows: Math.min(MAX_RACK_ROWS, Math.ceil(n / perRow)),
    padX: Math.max(0, Math.floor((box.width - used) / 2) - 1),
  };
}

function scaledTileVars(scale: number): React.CSSProperties {
  if (scale >= 1) return {};
  const f = Math.max(0.88, scale);
  return {
    '--tile-w': `calc(var(--rack-tile-w, 40px) * ${scale})`,
    '--tile-h': `calc(var(--rack-tile-h, 54px) * ${scale})`,
    '--tile-font': `calc(var(--rack-tile-font, 19px) * ${f})`,
    '--tile-pip': `calc(var(--rack-tile-pip, 10px) * ${f})`,
  } as React.CSSProperties;
}

export function PlayerRack({
  rack,
  reserveCount,
  selectedIds,
  recentlyDrawnIds,
  drawOriginOffset,
  isInitialDeal,
  draggingTileId,
  isDropHighlighted,
  onToggleSelect,
  onDragStartPointer,
}: PlayerRackProps) {
  const reserve = Math.max(rack.length, reserveCount ?? 0);

  // The rack's inner width, its gaps and the full tile size here. None of them depend on the
  // tiles' own size, so scaling the tiles can't feed back into the measurement.
  const rowRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 7 * 40 + 6 * 6, gap: 6, rowGap: 6, baseW: 40 });
  useLayoutEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    const measure = () => {
      const cs = window.getComputedStyle(el);
      const gap = parseFloat(cs.columnGap) || 6;
      const rowGap = parseFloat(cs.rowGap) || gap;
      const baseW = parseFloat(cs.getPropertyValue('--rack-tile-w')) || 40;
      const width = el.clientWidth;
      if (width <= 0) return;
      setBox((prev) =>
        prev.width === width && prev.gap === gap && prev.rowGap === rowGap && prev.baseW === baseW
          ? prev
          : { width, gap, rowGap, baseW }
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [rack.length > 0]);

  const fit = rackFit(reserve, box);
  const rowGap = box.rowGap;
  const neededRows = fit.rows;

  return (
    <div
      data-drop-rack="true"
      className={`bezel-rack-outer transition-all ${
        isDropHighlighted ? 'ring-2 ring-[var(--rose-brand)]' : ''
      }`}
    >
      <div className="bezel-rack-inner px-2 py-2.5 sm:px-3 sm:py-3">
        {rack.length === 0 ? (
          <div className="flex h-[var(--tile-h)] items-center justify-center text-[13px] font-medium text-[var(--ink-3)]">
            手牌已清光
          </div>
        ) : (
          // layoutRoot: when the rack itself moves (it grows a row, the dock reflows) the tiles
          // move with it at once; only a tile's move inside the rack (a draw making room, a
          // re-sort) animates, so tiles never lag behind their tray.
          <motion.div
            layout
            layoutRoot
            ref={rowRef}
            className="flex flex-wrap content-start items-center justify-start gap-1.5 sm:gap-2 overflow-y-auto subtle-scroll py-1"
            style={{
              ...scaledTileVars(fit.scale),
              paddingInline: `${fit.padX}px`,
              maxHeight: `calc(${MAX_RACK_ROWS} * var(--tile-h) + ${MAX_RACK_ROWS - 1} * ${rowGap}px + 8px)`,
              minHeight: `calc(${neededRows} * var(--tile-h) + ${neededRows - 1} * ${rowGap}px + 8px)`,
            }}
            aria-label="我的手牌架"
          >
            <AnimatePresence initial={false}>
              {rack.map((tile, idx) => (
                <TileView
                  key={tile.id}
                  tile={tile}
                  selected={selectedIds.has(tile.id)}
                  dealIndex={idx}
                  isInitialDeal={isInitialDeal}
                  drawOriginOffset={recentlyDrawnIds.has(tile.id) ? drawOriginOffset : null}
                  isDraggingSource={draggingTileId === tile.id}
                  onTap={onToggleSelect}
                  onDragStartPointer={onDragStartPointer}
                />
              ))}
            </AnimatePresence>
          </motion.div>
        )}
      </div>
    </div>
  );
}
