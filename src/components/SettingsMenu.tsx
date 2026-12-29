import { useEffect, useId, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { GearSix } from '@phosphor-icons/react';
import { captureElementRect, computeRelativeOrigin } from '../lib/origin-anim';
import { soundEngine } from '../lib/sound';

interface SettingsMenuProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  /** Only in game: the denser table layout */
  compactTable?: boolean;
  onToggleCompactTable?: () => void;
}

function Switch({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: () => void;
}) {
  const id = useId();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-describedby={hint ? `${id}-hint` : undefined}
      onClick={onChange}
      className="flex min-h-[48px] w-full items-center justify-between gap-4 rounded-[8px] px-3 text-left transition-colors hover:bg-[var(--surface-felt)]"
    >
      <span className="flex min-w-0 flex-col">
        <span className="text-[14px] font-semibold text-[var(--ink-1)]">{label}</span>
        {hint && (
          <span id={`${id}-hint`} className="text-[12px] text-[var(--ink-3)]">
            {hint}
          </span>
        )}
      </span>
      {/* 凹槽裡的瓷鈕：位置本身就是狀態；開的時候槽填胭脂 */}
      <span
        aria-hidden
        className={`relative inline-flex h-[28px] w-[46px] shrink-0 items-center rounded-[14px] border p-[3px] transition-colors ${
          checked
            ? 'border-[var(--rose-brand)] bg-[var(--rose-brand)]'
            : 'border-[var(--border-strong)] bg-[var(--surface-felt)] shadow-[inset_0_1px_2px_oklch(0.3_0.03_12_/_0.12)]'
        }`}
      >
        <motion.span
          layout
          transition={{ type: 'spring', stiffness: 520, damping: 36 }}
          className={`block h-[20px] w-[20px] rounded-[10px] bg-[var(--surface-tile)] shadow-[0_1px_0_var(--surface-tile-edge)] ${
            checked ? 'ml-auto' : ''
          }`}
        />
      </span>
    </button>
  );
}

/**
 * 不常改、但要隨手找得到的設定。開關立刻生效（design-check 6.3），
 * 按鈕上的字不跟著狀態變，狀態交給開關的位置。
 */
export function SettingsMenu({
  theme,
  onToggleTheme,
  compactTable,
  onToggleCompactTable,
}: SettingsMenuProps) {
  const [open, setOpen] = useState(false);
  const [soundOn, setSoundOn] = useState(() => soundEngine.isEnabled());
  const [origin, setOrigin] = useState('100% 0%');
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    setOrigin(
      computeRelativeOrigin(captureElementRect(btnRef.current), captureElementRect(panelRef.current))
    );
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="relative">
      <button
        ref={btnRef}
        type="button"
        aria-label="設定"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className={`btn btn-icon btn-utility ${open ? 'text-[var(--rose-brand)]' : ''}`}
      >
        <GearSix size={18} weight="bold" />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            ref={panelRef}
            id={panelId}
            role="group"
            aria-label="設定"
            initial={{ opacity: 0, scale: 0.94, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: -4 }}
            transition={{ type: 'spring', stiffness: 460, damping: 34 }}
            style={{ transformOrigin: origin }}
            className="bezel-ctrl-outer bezel-float absolute right-0 top-[calc(100%+6px)] z-40 w-[17rem]"
          >
            <div className="bezel-ctrl-inner flex flex-col gap-0.5 bg-[var(--surface-card)] p-1">
              <Switch
                label="瓷牌音效"
                checked={soundOn}
                onChange={() => {
                  const next = !soundOn;
                  setSoundOn(next);
                  soundEngine.setEnabled(next);
                  if (next) soundEngine.playTileTap(1);
                }}
              />
              <Switch label="深色模式" checked={theme === 'dark'} onChange={onToggleTheme} />
              {onToggleCompactTable && (
                <Switch
                  label="精簡牌面"
                  hint="牌組縮小一號，整桌一次看完"
                  checked={Boolean(compactTable)}
                  onChange={onToggleCompactTable}
                />
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
