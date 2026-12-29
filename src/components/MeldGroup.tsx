import React from 'react';
import { motion } from 'motion/react';
import { evaluateMeld } from '../shared/engine';
import type { Meld, Tile } from '../shared/types';
import { TileView } from './TileView';

interface MeldGroupProps {
  meld: Meld;
  style?: React.CSSProperties;
  isMyTurn: boolean;
  compact?: boolean;
  turnOriginRackIds: Set<string>;
  selectedRackTiles: Tile[];
  /** True when currently selected rack tiles can legally extend this meld */
  canAcceptSelected: boolean;
  /** Tapping a tile of an accepting meld drops the selection there (rack picks); false when
      moving a table tile, so tapping another table tile just picks that one instead */
  tapTilesToDrop?: boolean;
  /** Live smart-merge label when dragging over empty space or directly over this meld */
  mergePreviewLabel?: string | null;
  /** Currently inspected tile ID on the tabletop */
  activeTableTileId: string | null;
  draggingTileId: string | null;
  isDropHighlighted: boolean;
  /** Tiles an opponent just moved (bot playback): they glow for the step */
  justPlacedIds?: string[];
  /** For tiles that just left an opponent's hand: how far away its seat is, so they travel in from there */
  arrivalOffsets?: Map<string, { x: number; y: number }>;
  /**
   * The felt changed its tile size or width this render: every meld and tile takes its new
   * place at once. Sliding there would move them at the old pace while their size has already
   * changed, which reads as the table wobbling.
   */
  snapLayout?: boolean;
  onTapMeldDrop: (meldId: string) => void;
  onTapTableTile: (meldId: string, tile: Tile, index: number) => void;
  onDragStartPointer: (
    meldId: string,
    tile: Tile,
    e: React.PointerEvent<HTMLButtonElement>
  ) => void;
}

/**
 * Fixed-footprint 2D tabletop meld tray.
 * Positioned on the 2D felt board; status and smart-merge badges float outside flow
 * so selecting, merging, or splitting never causes unexpected line wrapping.
 */
export function MeldGroup({
  meld,
  style,
  isMyTurn,
  compact = false,
  turnOriginRackIds,
  selectedRackTiles,
  canAcceptSelected,
  tapTilesToDrop = true,
  mergePreviewLabel = null,
  activeTableTileId,
  draggingTileId,
  isDropHighlighted,
  justPlacedIds,
  arrivalOffsets,
  snapLayout = false,
  onTapMeldDrop,
  onTapTableTile,
  onDragStartPointer,
}: MeldGroupProps) {
  const evalResult = evaluateMeld(meld.tiles);
  // "Not a set yet" is a note on my own draft. Someone else's melds are half-built only while
  // they play them out (an AI placing tile by tile), so off my turn there is nothing to flag.
  const isInvalid = !evalResult.valid && isMyTurn;
  const activeMergeBadge = mergePreviewLabel ?? (isDropHighlighted ? '放開併入' : null);

  // One signal per state (design-check 2.3): a ring for "can take your tiles",
  // a red edge for "not a set yet". Labels are text, not pills, so the only
  // filled shape on a meld is the one you can press (+ 放入).
  const canTakeSelection = canAcceptSelected && isMyTurn;
  const dropping = isDropHighlighted || Boolean(mergePreviewLabel);

  return (
    <motion.div
      layout="position"
      data-drop-meld-id={meld.id}
      style={style}
      transition={snapLayout ? { duration: 0 } : { type: 'spring', stiffness: 420, damping: 34 }}
      onClick={(e) => {
        if (canAcceptSelected && selectedRackTiles.length > 0 && isMyTurn) {
          e.stopPropagation();
          onTapMeldDrop(meld.id);
        }
      }}
      className={`meld-tray inline-flex shrink-0 flex-nowrap items-center gap-1 transition-shadow ${
        dropping
          ? 'ring-2 ring-[var(--rose-brand)] shadow-[0_0_0_5px_var(--rose-glow)]'
          : canTakeSelection
          ? 'cursor-pointer ring-2 ring-[var(--rose-brand)]'
          : isInvalid
          ? 'border-[var(--status-err)]'
          : ''
      }`}
    >
      {/* Status label: plain text on a felt-coloured backing so it stays legible over neighbours */}
      {isInvalid && !activeMergeBadge && !canTakeSelection && (
        <span className="tabular-nums pointer-events-none absolute -top-[7px] left-2 z-10 whitespace-nowrap rounded-[4px] bg-[var(--surface-felt)] px-1 text-[10.5px] font-bold leading-[14px] text-[var(--status-err)]">
          {meld.tiles.length < 3 ? `缺 ${3 - meld.tiles.length} 張` : '不成組'}
        </span>
      )}

      {activeMergeBadge && (
        <span className="tabular-nums pointer-events-none absolute -top-[7px] left-1/2 z-20 -translate-x-1/2 whitespace-nowrap rounded-[4px] bg-[var(--surface-felt)] px-1 text-[10.5px] font-bold leading-[14px] text-[var(--rose-brand)]">
          {activeMergeBadge}
        </span>
      )}

      {/* The one action on a meld: an action-shaped button (24px tall → 7px radius) */}
      {canTakeSelection && !activeMergeBadge && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onTapMeldDrop(meld.id);
          }}
          className="btn btn-xs btn-primary absolute -top-3 right-1.5 z-10 shadow-sm after:absolute after:-inset-2.5"
        >
          放入
        </button>
      )}

      {/* Strictly non-wrapping horizontal tile sequence */}
      <div className="flex flex-nowrap items-center" style={{ gap: 'var(--meld-tile-gap, 4px)' }}>
        {meld.tiles.map((tile, idx) => {
          const isFromMyRack = turnOriginRackIds.has(tile.id);
          const isTileActive = activeTableTileId === tile.id;
          return (
            <TileView
              key={tile.id}
              tile={tile}
              compact={compact}
              selected={isTileActive}
              fromCurrentTurnRack={isFromMyRack}
              disabled={!isMyTurn}
              isDraggingSource={draggingTileId === tile.id}
              justPlaced={Boolean(justPlacedIds?.includes(tile.id))}
              drawOriginOffset={arrivalOffsets?.get(tile.id) ?? null}
              snapLayout={snapLayout}
              resolvedJokerValue={
                tile.isJoker && evalResult.valid ? evalResult.resolvedValues[idx] : undefined
              }
              onTap={(_t, e) => {
                // Keep the tap on this tile: letting it bubble to the board would
                // clear the tile we just picked (or drop the rack selection there).
                e.stopPropagation();
                if (!isMyTurn) return;
                if (tapTilesToDrop && canAcceptSelected && selectedRackTiles.length > 0) {
                  onTapMeldDrop(meld.id);
                } else {
                  onTapTableTile(meld.id, tile, idx);
                }
              }}
              onDragStartPointer={(t, e) => onDragStartPointer(meld.id, t, e)}
            />
          );
        })}
      </div>
    </motion.div>
  );
}
