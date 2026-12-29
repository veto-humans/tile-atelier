import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { X } from '@phosphor-icons/react';
import { captureElementRect, computeRelativeOrigin, type OriginRect } from '../lib/origin-anim';
import type { Tile } from '../shared/types';
import { TileView } from './TileView';

interface RulesSheetProps {
  open: boolean;
  triggerRect: OriginRect | null;
  onClose: () => void;
}

const EXAMPLE_RUN: Tile[] = [
  { id: 'rule-r-9', suit: 'red', value: 9, isJoker: false },
  { id: 'rule-j-1', suit: 'joker', value: 0, isJoker: true },
  { id: 'rule-r-11', suit: 'red', value: 11, isJoker: false },
];

const EXAMPLE_GROUP: Tile[] = [
  { id: 'rule-r-7', suit: 'red', value: 7, isJoker: false },
  { id: 'rule-b-7', suit: 'blue', value: 7, isJoker: false },
  { id: 'rule-a-7', suit: 'amber', value: 7, isJoker: false },
  { id: 'rule-k-7', suit: 'black', value: 7, isJoker: false },
];

export function RulesSheet({ open, triggerRect, onClose }: RulesSheetProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [origin, setOrigin] = useState('88% 8%');
  // Parents pass an inline onClose; keep it in a ref so the effect runs once per opening
  // (the game re-renders every 250ms for the timer and must not steal focus each time).
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const rect = captureElementRect(sheetRef.current);
    setOrigin(computeRelativeOrigin(triggerRect, rect));
    const returnTo = document.activeElement as HTMLElement | null;
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      returnTo?.focus?.({ preventScroll: true });
    };
  }, [open, triggerRect]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[oklch(0.18_0.02_10_/_0.42)] p-4 backdrop-blur-sm"
        >
          <motion.div
            ref={sheetRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="rules-title"
            initial={{ opacity: 0, scale: 0.92, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.94, y: 8 }}
            transition={{ type: 'spring', stiffness: 420, damping: 32 }}
            style={{ transformOrigin: origin }}
            onClick={(e) => e.stopPropagation()}
            className="bezel-card-outer bezel-float w-full max-w-[34rem] max-h-[86dvh] flex flex-col"
          >
            <div className="bezel-card-inner flex flex-col overflow-hidden">
              {/* The rule under the header marks where scrolling content slides under it */}
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
                <div>
                  <h2
                    id="rules-title"
                    className="heading-balance text-[18px] font-bold tracking-[var(--tracking-cjk-title)] text-[var(--ink-1)]"
                  >
                    玩法與單手操作
                  </h2>
                  <p className="mt-0.5 text-[12px] text-[var(--ink-3)]">
                    共 106 張牌：四色 1–13 各兩套，加 2 張百搭
                  </p>
                </div>

                <button
                  ref={closeRef}
                  type="button"
                  onClick={onClose}
                  aria-label="關閉規則"
                  className="btn btn-icon btn-text -mr-2"
                >
                  <X size={20} weight="bold" />
                </button>
              </div>

              <div className="subtle-scroll flex-1 overflow-y-auto px-5 py-5 space-y-7">
                <section className="prose-cjk space-y-2">
                  <h3 className="text-[14px] font-bold text-[var(--ink-1)]">
                    桌上每一組都要是順組或刻組，至少 3 張
                  </h3>
                  <p className="text-[14px] text-[var(--ink-2)]">
                    順組是同一花色、數字相連（<span className="tabular-nums whitespace-nowrap">1–13</span>，不能從 <span className="tabular-nums whitespace-nowrap">13</span> 接回 <span className="tabular-nums whitespace-nowrap">1</span>）；刻組是同一數字、花色都不同，<span className="tabular-nums whitespace-nowrap">3–4</span> 張。花色除了顏色，也看牌下方的記號：<span className="whitespace-nowrap">● ◆ ▲ ■</span>。
                  </p>

                  <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-2">
                    <div className="meld-tray flex flex-col items-start gap-2 p-3">
                      <span className="tabular-nums text-[11px] font-semibold text-[var(--ink-2)]">
                        順組 · 9 + 百搭(10) + 11 = 30 點
                      </span>
                      <div className="flex items-center gap-1">
                        {EXAMPLE_RUN.map((tile, i) => (
                          <TileView
                            key={tile.id}
                            tile={tile}
                            compact
                            disabled
                            resolvedJokerValue={i === 1 ? 10 : undefined}
                          />
                        ))}
                      </div>
                    </div>

                    <div className="meld-tray flex flex-col items-start gap-2 p-3">
                      <span className="tabular-nums text-[11px] font-semibold text-[var(--ink-2)]">
                        刻組 · 四種花色的 7 = 28 點
                      </span>
                      <div className="flex items-center gap-1">
                        {EXAMPLE_GROUP.map((tile) => (
                          <TileView key={tile.id} tile={tile} compact disabled />
                        ))}
                      </div>
                    </div>
                  </div>
                </section>

                <section className="prose-cjk space-y-2">
                  <h3 className="text-[14px] font-bold text-[var(--ink-1)]">
                    第一次出牌要湊滿 <span className="tabular-nums whitespace-nowrap">30 點</span>（破冰）
                  </h3>
                  <p className="text-[14px] text-[var(--ink-2)]">
                    第一次出牌只能用自己的手牌，組成一組或幾組，加起來要有 <span className="tabular-nums font-semibold text-[var(--ink-1)]">30 點</span>；百搭依它代表的數字算。破冰之前不能動桌上別人的牌組，破冰之後每一回合都可以拆開、接上、借走百搭，只要回合結束時桌上每一組都成立。
                  </p>
                </section>

                <section className="prose-cjk space-y-2">
                  <h3 className="text-[14px] font-bold text-[var(--ink-1)]">
                    單手怎麼出牌、拆牌
                  </h3>
                  <p className="text-[14px] text-[var(--ink-2)]">
                    點幾張手牌讓它們浮起，上方會算出能組成什麼、值幾點，按「一鍵出組」就整組放上桌。這時桌上接得上的牌組會亮起框線，點它，牌會依大小插進去。也可以直接把牌拖到桌上的空白處，同類的牌會自動湊在一起。
                  </p>
                  <p className="text-[14px] text-[var(--ink-2)]">
                    要把長順組從中間分開，點中間那張，再按「從這裡拆開」。這一回合你放上桌的牌，右上角有一個玫瑰色小點，點兩下就收回手牌。回合中可以先擺著不滿 3 張的牌組慢慢試；改變主意就按「還原」，桌面會回到這一回合開始時的樣子。
                  </p>
                </section>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
