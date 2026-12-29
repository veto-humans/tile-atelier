import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { captureElementRect, computeRelativeOrigin, type OriginRect } from '../lib/origin-anim';

interface LeaveConfirmProps {
  open: boolean;
  triggerRect: OriginRect | null;
  /** 'SOLO' for local practice, otherwise the six-character room code */
  roomCode: string;
  /** 0 = 不限時 */
  turnSeconds: number;
  onStay: () => void;
  onLeave: () => void;
}

/**
 * 離開牌局前的確認。說清楚離開後會發生什麼（單人不存檔；連線座位保留、怎麼回來），
 * 按鈕寫出動作，不寫「確定／取消」（design-check 6.4、ux.md 第 7 節）。
 * 預設聚焦在「留下來繼續」，誤按 Enter 也不會丟掉牌局。
 */
export function LeaveConfirm({
  open,
  triggerRect,
  roomCode,
  turnSeconds,
  onStay,
  onLeave,
}: LeaveConfirmProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const stayRef = useRef<HTMLButtonElement>(null);
  const [origin, setOrigin] = useState('100% 0%');
  // Parents pass inline handlers and re-render every 250ms (turn clock); keep the
  // effect to one run per opening so focus is not stolen back each tick.
  const onStayRef = useRef(onStay);
  onStayRef.current = onStay;

  useEffect(() => {
    if (!open) return;
    setOrigin(computeRelativeOrigin(triggerRect, captureElementRect(dialogRef.current)));
    const returnTo = document.activeElement as HTMLElement | null;
    stayRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onStayRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      returnTo?.focus?.({ preventScroll: true });
    };
  }, [open, triggerRect]);

  const isSolo = roomCode === 'SOLO';

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onClick={onStay}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[oklch(0.18_0.02_10_/_0.42)] p-4 backdrop-blur-sm"
        >
          <motion.div
            ref={dialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="leave-title"
            aria-describedby="leave-desc"
            initial={{ opacity: 0, scale: 0.92, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 6 }}
            transition={{ type: 'spring', stiffness: 440, damping: 32 }}
            style={{ transformOrigin: origin }}
            onClick={(e) => e.stopPropagation()}
            className="bezel-card-outer bezel-float w-full max-w-[24rem]"
          >
            <div className="bezel-card-inner p-6">
              <h2
                id="leave-title"
                className="heading-balance text-[19px] font-bold tracking-[var(--tracking-cjk-title)] text-[var(--ink-1)]"
              >
                要離開這一局嗎
              </h2>

              <div id="leave-desc" className="prose-cjk mt-2 space-y-2 text-[14px] text-[var(--ink-2)]">
                {isSolo ? (
                  <p>單人練牌不會存檔，離開後這一局就沒了。</p>
                ) : (
                  <>
                    <p>
                      你的座位會保留。之後點同一個邀請連結，或在「朋友給的房號」輸入{' '}
                      <span className="font-mono-code whitespace-nowrap font-bold tracking-[var(--tracking-room-code)] text-[var(--ink-1)]">
                        {roomCode}
                      </span>{' '}
                      就能回到這一桌。
                    </p>
                    <p>
                      {turnSeconds > 0
                        ? '你不在的時候輪到你，時間到會自動幫你摸一張。'
                        : '這一桌不限時，你不在的時候，輪到你就得等你回來。'}
                    </p>
                  </>
                )}
              </div>

              <div className="mt-6 flex flex-col gap-2.5 sm:flex-row-reverse">
                <button type="button" onClick={onLeave} className="btn btn-md btn-primary flex-1">
                  離開牌局
                </button>
                <button
                  ref={stayRef}
                  type="button"
                  onClick={onStay}
                  className="btn btn-md btn-secondary flex-1"
                >
                  留下來繼續
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
