import React, { useRef } from 'react';

export interface SegmentOption<T extends string | number> {
  value: T;
  label: React.ReactNode;
  /** Spoken name when the visible label is a glyph such as 789 */
  ariaLabel?: string;
}

interface SegmentedControlProps<T extends string | number> {
  /** What is being switched; spoken for the group, shown when showLabel */
  label: string;
  showLabel?: boolean;
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (next: T) => void;
  className?: string;
  /** Override the item height (default 40px → outer 48px with the 4px tray) */
  itemClassName?: string;
}

/**
 * 換一種看法、一次只能一個（design-check 6.1）：一個托盤，選中的那段像瓷片浮起。
 * 選了立刻生效；Tab 進整組、方向鍵在組內移動（radiogroup 語意）。
 */
export function SegmentedControl<T extends string | number>({
  label,
  showLabel = false,
  options,
  value,
  onChange,
  className = '',
  itemClassName = '',
}: SegmentedControlProps<T>) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const selectedIndex = Math.max(
    0,
    options.findIndex((o) => o.value === value)
  );

  const move = (delta: number) => {
    const next = (selectedIndex + delta + options.length) % options.length;
    onChange(options[next].value);
    refs.current[next]?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      move(1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      move(-1);
    }
  };

  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      {showLabel && <span className="field-label">{label}</span>}
      <div role="radiogroup" aria-label={label} className="seg" onKeyDown={onKeyDown}>
        {options.map((opt, i) => {
          const checked = i === selectedIndex;
          return (
            <button
              key={String(opt.value)}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={opt.ariaLabel}
              tabIndex={checked ? 0 : -1}
              onClick={() => onChange(opt.value)}
              className={`seg-item tabular-nums ${itemClassName}`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
