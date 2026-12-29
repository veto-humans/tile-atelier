import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { PencilSimple } from '@phosphor-icons/react';
import { PERSONA_IDS, PERSONA_LABELS, type PersonaId, type PersonaMood } from '../shared/personas';
import { soundEngine } from '../lib/sound';
import { Avatar } from './Avatar';

interface PersonaPickerProps {
  /** The face showing right now */
  persona: PersonaId;
  mood?: PersonaMood;
  /** Trigger avatar size in px */
  size?: number;
  /** Faces others at this table are wearing: face → their name. Those can't be picked. */
  takenBy?: Partial<Record<PersonaId, string>>;
  onPick: (persona: PersonaId) => void;
  className?: string;
}

const PANEL_W = 236;

/**
 * 點自己的小臉就能換一張。選了立刻生效、面板收起（design-check 6.3），
 * 同桌已有人用的臉淡掉不能選，一桌四張臉不會撞。
 * 面板掛在 body 上，計分抽屜之類會裁切的容器裡也能完整打開。
 */
export function PersonaPicker({
  persona,
  mood = 'calm',
  size = 44,
  takenBy = {},
  onPick,
  className = '',
}: PersonaPickerProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; originX: string }>({
    left: 0,
    top: 0,
    originX: '0%',
  });
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const panelId = useId();

  // Place the panel under the face, kept inside the viewport
  useLayoutEffect(() => {
    if (!open || !btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const left = Math.max(8, Math.min(r.left - 6, vw - PANEL_W - 8));
    const panelH = panelRef.current?.offsetHeight ?? 200;
    const below = r.bottom + 6;
    const top = below + panelH > window.innerHeight - 8 ? Math.max(8, r.top - 6 - panelH) : below;
    const originX = `${Math.round(((r.left + r.width / 2 - left) / PANEL_W) * 100)}%`;
    setPos({ left, top, originX });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // Focus the face that's on now, like a radio group
    const idx = Math.max(0, PERSONA_IDS.indexOf(persona));
    const id = window.requestAnimationFrame(() => itemRefs.current[idx]?.focus());
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    const onScroll = () => setOpen(false);
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onScroll);
    return () => {
      window.cancelAnimationFrame(id);
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onScroll);
    };
  }, [open, persona]);

  const choose = (p: PersonaId) => {
    if (takenBy[p]) return;
    if (p !== persona) {
      onPick(p);
      soundEngine.playTileTap(1);
    }
    setOpen(false);
    btnRef.current?.focus();
  };

  const onItemKey = (e: React.KeyboardEvent, idx: number) => {
    const cols = 3;
    let next = idx;
    if (e.key === 'ArrowRight') next = idx + 1;
    else if (e.key === 'ArrowLeft') next = idx - 1;
    else if (e.key === 'ArrowDown') next = idx + cols;
    else if (e.key === 'ArrowUp') next = idx - cols;
    else return;
    e.preventDefault();
    next = (next + PERSONA_IDS.length) % PERSONA_IDS.length;
    itemRefs.current[next]?.focus();
  };

  const anyTaken = Object.keys(takenBy).length > 0;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        aria-label={`換小臉，現在是${PERSONA_LABELS[persona]}`}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((v) => !v)}
        className={`group relative shrink-0 rounded-[12px] after:absolute after:-inset-1 ${className}`}
      >
        <Avatar persona={persona} mood={mood} size={size} />
        {/* A small pencil says "this face can be changed" without another line of text */}
        <span
          aria-hidden
          className="absolute -bottom-0.5 -right-0.5 flex h-[17px] w-[17px] items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--rose-brand)] transition-transform group-hover:scale-110"
        >
          <PencilSimple size={10} weight="bold" />
        </span>
      </button>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {open && (
              <motion.div
                ref={panelRef}
                id={panelId}
                initial={{ opacity: 0, scale: 0.94, y: -4 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.96, y: -4 }}
                transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                style={{
                  position: 'fixed',
                  left: pos.left,
                  top: pos.top,
                  width: PANEL_W,
                  transformOrigin: `${pos.originX} 0%`,
                }}
                className="bezel-ctrl-outer bezel-float z-[80]"
              >
                <div className="bezel-ctrl-inner bg-[var(--surface-card)] p-2">
                  <p id={`${panelId}-title`} className="px-1 pb-1.5 pt-0.5 text-[12.5px] font-semibold text-[var(--ink-2)]">
                    挑一張小臉
                  </p>
                  <div
                    role="radiogroup"
                    aria-labelledby={`${panelId}-title`}
                    className="grid grid-cols-3 gap-1"
                  >
                    {PERSONA_IDS.map((p, idx) => {
                      const checked = p === persona;
                      const taken = takenBy[p];
                      return (
                        <button
                          key={p}
                          ref={(el) => {
                            itemRefs.current[idx] = el;
                          }}
                          type="button"
                          role="radio"
                          aria-checked={checked}
                          aria-disabled={Boolean(taken)}
                          aria-label={taken ? `${PERSONA_LABELS[p]}，${taken}在用` : PERSONA_LABELS[p]}
                          title={taken ? `${taken}在用` : PERSONA_LABELS[p]}
                          tabIndex={checked ? 0 : -1}
                          onClick={() => choose(p)}
                          onKeyDown={(e) => onItemKey(e, idx)}
                          className={`flex h-[64px] items-center justify-center rounded-[10px] transition-colors ${
                            checked
                              ? 'bg-[var(--rose-soft)] ring-2 ring-inset ring-[var(--rose-brand)]'
                              : taken
                              ? 'cursor-not-allowed opacity-35'
                              : 'hover:bg-[var(--surface-felt)]'
                          }`}
                        >
                          <Avatar persona={p} mood={checked ? 'happy' : 'calm'} size={46} />
                        </button>
                      );
                    })}
                  </div>
                  {anyTaken && (
                    <p className="px-1 pt-1.5 text-[11.5px] text-[var(--ink-3)]">
                      淡掉的是同桌牌友在用的。
                    </p>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </>
  );
}
