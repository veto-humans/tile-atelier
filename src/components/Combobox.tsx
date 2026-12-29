import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { CaretUpDown, Check, Plus, X } from '@phosphor-icons/react';
import { captureElementRect, computeRelativeOrigin, type OriginRect } from '../lib/origin-anim';

export interface ComboboxOption {
  value: string;
  label: string;
  detail?: string;
  /** Optional leading visual, e.g. the persona face that comes with an alias */
  leading?: React.ReactNode;
}

interface ComboboxProps {
  label: string;
  value: string;
  options: readonly ComboboxOption[];
  onChange: (nextValue: string) => void;
  allowCustom?: boolean;
  placeholder?: string;
  helperText?: string;
  id?: string;
}

export function Combobox({
  label,
  value,
  options,
  onChange,
  allowCustom = false,
  placeholder = '輸入或選擇…',
  helperText,
  id,
}: ComboboxProps) {
  const autoId = useId();
  const inputId = id ?? `cb-input-${autoId}`;
  const listboxId = `cb-list-${autoId}`;

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value),
    [options, value]
  );

  const [isOpen, setIsOpen] = useState(false);
  const [inputText, setInputText] = useState(() =>
    allowCustom ? value : selectedOption?.label ?? value
  );
  const [hasTypedFilter, setHasTypedFilter] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [triggerRect, setTriggerRect] = useState<OriginRect | null>(null);
  const [transformOrigin, setTransformOrigin] = useState('50% 0%');

  const isComposingRef = useRef(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);

  // Sync external value changes when not actively typing a custom string
  useEffect(() => {
    if (!isOpen) {
      setInputText(allowCustom ? value : selectedOption?.label ?? value);
    }
  }, [value, selectedOption?.label, allowCustom, isOpen]);

  const filterQuery = hasTypedFilter ? inputText.trim().toLowerCase() : '';

  const filteredOptions = useMemo(() => {
    if (!filterQuery) return options.slice();
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(filterQuery) ||
        opt.value.toLowerCase().includes(filterQuery) ||
        (opt.detail?.toLowerCase().includes(filterQuery) ?? false)
    );
  }, [options, filterQuery]);

  const trimmedInput = inputText.trim();
  const canCreateCustom =
    allowCustom &&
    hasTypedFilter &&
    trimmedInput.length > 0 &&
    !options.some(
      (opt) =>
        opt.value.toLowerCase() === trimmedInput.toLowerCase() ||
        opt.label.toLowerCase() === trimmedInput.toLowerCase()
    );

  const totalItems = filteredOptions.length + (canCreateCustom ? 1 : 0);

  const openList = () => {
    setTriggerRect(captureElementRect(triggerRef.current));
    if (!allowCustom) {
      setInputText('');
    }
    setHasTypedFilter(false);
    setActiveIndex(0);
    setIsOpen(true);
  };

  const closeList = () => {
    setIsOpen(false);
    setHasTypedFilter(false);
    if (allowCustom) {
      const cleaned = inputText.trim().slice(0, 18);
      if (cleaned.length > 0) {
        setInputText(cleaned);
        if (cleaned !== value) onChange(cleaned);
      } else {
        setInputText(value);
      }
    } else {
      setInputText(selectedOption?.label ?? value);
    }
  };

  const commitValue = (nextVal: string) => {
    const clean = allowCustom ? nextVal.trim().slice(0, 18) : nextVal;
    onChange(clean);
    setIsOpen(false);
    setHasTypedFilter(false);
    const matched = options.find((opt) => opt.value === clean);
    setInputText(allowCustom ? clean : matched?.label ?? clean);
  };

  useEffect(() => {
    if (!isOpen) return;
    const popupRect = captureElementRect(popupRef.current);
    setTransformOrigin(computeRelativeOrigin(triggerRect, popupRect));
  }, [isOpen, triggerRect]);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (e: PointerEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        closeList();
      }
    };
    window.addEventListener('pointerdown', handleOutside);
    return () => window.removeEventListener('pointerdown', handleOutside);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, inputText, value]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Never hijack Enter or Escape while CJK IME composition is active
    if (isComposingRef.current || e.nativeEvent.isComposing) return;

    if (!isOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      openList();
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      closeList();
      return;
    }

    if (!isOpen) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (totalItems === 0 ? 0 : (prev + 1) % totalItems));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (totalItems === 0 ? 0 : (prev - 1 + totalItems) % totalItems));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (allowCustom && hasTypedFilter && trimmedInput.length > 0) {
        commitValue(trimmedInput);
      } else if (activeIndex < filteredOptions.length) {
        commitValue(filteredOptions[activeIndex].value);
      } else if (canCreateCustom) {
        commitValue(trimmedInput);
      }
    }
  };

  const activeDescendantId =
    isOpen && totalItems > 0 ? `${listboxId}-opt-${activeIndex}` : undefined;

  return (
    <div ref={wrapperRef} className="relative flex flex-col gap-1.5">
      <label
        htmlFor={inputId}
        className="field-label"
      >
        {label}
      </label>

      <div
        ref={triggerRef}
        className="input-slot relative flex items-center rounded-[14px]"
      >
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={isOpen}
          aria-controls={listboxId}
          aria-activedescendant={activeDescendantId}
          value={inputText}
          maxLength={allowCustom ? 18 : undefined}
          placeholder={placeholder}
          onFocus={() => {
            if (!isOpen) openList();
          }}
          onCompositionStart={() => {
            isComposingRef.current = true;
          }}
          onCompositionEnd={(e) => {
            isComposingRef.current = false;
            const composed = e.currentTarget.value;
            setInputText(composed);
            setHasTypedFilter(true);
            if (allowCustom) {
              const trimmed = composed.trim().slice(0, 18);
              if (trimmed.length > 0) {
                onChange(trimmed);
              }
            }
          }}
          onChange={(e) => {
            const raw = e.target.value;
            if (!isOpen) openList();
            setInputText(raw);
            setHasTypedFilter(true);
            setActiveIndex(0);
            if (allowCustom && !isComposingRef.current) {
              const trimmed = raw.trim().slice(0, 18);
              if (trimmed.length > 0) {
                onChange(trimmed);
              }
            }
          }}
          onKeyDown={handleKeyDown}
          className={`min-h-[46px] w-full rounded-[13px] bg-transparent px-3.5 text-[15px] font-semibold text-[var(--ink-1)] placeholder:font-medium placeholder:text-[var(--ink-3)] focus:outline-none ${
            allowCustom && inputText.length > 0 ? 'pr-22' : 'pr-11'
          }`}
        />

        {allowCustom && inputText.length > 0 && (
          <button
            type="button"
            tabIndex={-1}
            aria-label={`清除${label}`}
            onClick={() => {
              setInputText('');
              setHasTypedFilter(false);
              if (!isOpen) openList();
              inputRef.current?.focus();
            }}
            className="absolute right-11 flex h-11 w-10 items-center justify-center rounded-[10px] text-[var(--ink-3)] transition-colors hover:text-[var(--rose-brand)]"
          >
            <X size={15} weight="bold" />
          </button>
        )}

        <button
          type="button"
          tabIndex={-1}
          aria-label={`展開${label}選單`}
          onClick={() => {
            if (isOpen) closeList();
            else {
              openList();
              inputRef.current?.focus();
            }
          }}
          className="absolute right-0.5 flex h-11 w-11 items-center justify-center rounded-[12px] text-[var(--ink-2)] transition-colors hover:bg-[var(--surface-card)] hover:text-[var(--rose-brand)]"
        >
          <CaretUpDown size={18} weight="bold" className="optical-center" />
        </button>
      </div>

      {helperText && (
        <p className="text-[12px] leading-[1.55] text-[var(--ink-3)]">{helperText}</p>
      )}

      <AnimatePresence>
        {isOpen && (
          <motion.div
            ref={popupRef}
            id={listboxId}
            role="listbox"
            aria-label={label}
            initial={{ opacity: 0, scale: 0.94, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: -4 }}
            transition={{ type: 'spring', stiffness: 460, damping: 34 }}
            style={{ transformOrigin }}
            className="bezel-ctrl-outer bezel-float absolute left-0 right-0 top-[calc(100%+4px)] z-40 max-h-[300px] overflow-y-auto subtle-scroll"
          >
            <div className="flex flex-col gap-1 rounded-[12px] bg-[var(--surface-card)] p-1">
              {canCreateCustom && (
                <button
                  id={`${listboxId}-opt-${filteredOptions.length}`}
                  type="button"
                  role="option"
                  aria-selected={false}
                  onMouseEnter={() => setActiveIndex(filteredOptions.length)}
                  onClick={() => commitValue(trimmedInput)}
                  className={`flex min-h-[44px] w-full items-center gap-2 rounded-[8px] px-3 py-2 text-left text-[14px] font-semibold text-[var(--rose-brand)] transition-colors ${
                    activeIndex === filteredOptions.length
                      ? 'bg-[var(--rose-soft)]'
                      : 'hover:bg-[var(--surface-felt)]'
                  }`}
                >
                  <Plus size={16} weight="bold" />
                  <span>使用自訂暱稱「{trimmedInput}」</span>
                </button>
              )}

              {filteredOptions.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={opt.value}
                    id={`${listboxId}-opt-${idx}`}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => commitValue(opt.value)}
                    className={`flex min-h-[44px] w-full items-center justify-between gap-3 rounded-[8px] px-3 py-2 text-left transition-colors ${
                      isActive
                        ? 'bg-[var(--rose-soft)] text-[var(--ink-1)]'
                        : 'text-[var(--ink-1)] hover:bg-[var(--surface-felt)]'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {opt.leading}
                      <div className="flex min-w-0 flex-col">
                      <span className="truncate text-[14px] font-medium">{opt.label}</span>
                      {opt.detail && (
                        <span className="truncate text-[12px] text-[var(--ink-3)]">
                          {opt.detail}
                        </span>
                      )}
                      </div>
                    </div>
                    {isSelected && (
                      <Check
                        size={16}
                        weight="bold"
                        className="shrink-0 text-[var(--rose-brand)]"
                      />
                    )}
                  </button>
                );
              })}

              {totalItems === 0 && (
                <div className="px-3 py-3 text-[13px] text-[var(--ink-3)]">
                  找不到符合的項目
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
