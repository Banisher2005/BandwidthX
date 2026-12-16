import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface SegmentedTabItem<T extends string> {
  id: T;
  label: string;
  icon?: React.ReactNode;
  badge?: number | string;
  pulseDot?: boolean;
}

interface SegmentedTabsProps<T extends string> {
  items: SegmentedTabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel?: string;
  className?: string;
  size?: 'sm' | 'md';
}

export function SegmentedTabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel = 'Primary navigation',
  className = '',
  size = 'md',
}: SegmentedTabsProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [indicator, setIndicator] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  const measure = () => {
    const container = containerRef.current;
    const activeBtn = buttonRefs.current[value];
    if (!container || !activeBtn) return;

    const cRect = container.getBoundingClientRect();
    const bRect = activeBtn.getBoundingClientRect();
    setIndicator({
      left: bRect.left - cRect.left,
      width: bRect.width,
      ready: true,
    });
  };

  useLayoutEffect(() => {
    measure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, items.length]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(container);
    Object.values(buttonRefs.current).forEach((btn) => {
      if (btn) ro.observe(btn);
    });
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, items]);

  const handleKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % items.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + items.length) % items.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = items.length - 1;
    else return;

    e.preventDefault();
    const nextItem = items[nextIdx];
    onChange(nextItem.id);
    buttonRefs.current[nextItem.id]?.focus();
  };

  const padClass = size === 'sm' ? 'px-2.5 py-1 text-[11px]' : 'px-3 py-1.5 text-xs';

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      className={`relative inline-flex items-center p-1 rounded-[10px] border border-border ${className}`}
      style={{
        backgroundColor: 'var(--surface-bezel)',
        boxShadow: 'inset 0 1px 3px rgba(0,0,0,0.38)',
      }}
    >
      {/* Measured sliding frosted pill */}
      {indicator.ready && indicator.width > 0 && (
        <div
          aria-hidden="true"
          className="absolute top-1 bottom-1 rounded-[7px] pointer-events-none border border-border-strong"
          style={{
            transform: `translate3d(${indicator.left - 4}px, 0, 0)`,
            width: `${indicator.width}px`,
            backgroundColor: 'var(--surface-pill-active)',
            boxShadow:
              'inset 0 1px 0 var(--specular-rim), 0 4px 12px -2px rgba(225, 29, 72, 0.22)',
            transition:
              'transform 280ms cubic-bezier(0.22, 1, 0.36, 1), width 280ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        />
      )}

      {items.map((item, idx) => {
        const isActive = item.id === value;
        return (
          <button
            key={item.id}
            ref={(el) => {
              buttonRefs.current[item.id] = el;
            }}
            type="button"
            role="tab"
            aria-selected={isActive}
            tabIndex={isActive ? 0 : -1}
            onClick={() => onChange(item.id)}
            onKeyDown={(e) => handleKeyDown(e, idx)}
            className={`relative z-10 inline-flex items-center gap-1.5 rounded-[7px] font-medium whitespace-nowrap transition-colors duration-150 ${padClass} ${
              isActive
                ? 'text-content-primary font-semibold'
                : 'text-content-secondary hover:text-content-primary'
            }`}
          >
            {item.icon && (
              <span
                className={
                  isActive ? 'text-accent-bright' : 'text-content-muted'
                }
              >
                {item.icon}
              </span>
            )}
            <span>{item.label}</span>
            {item.pulseDot && (
              <span
                className="relative inline-flex w-2 h-2 rounded-full bg-accent-bright text-accent-bright bx-pulse-dot"
                title="Active"
              />
            )}
            {item.badge !== undefined && item.badge !== 0 && (
              <span
                className={`px-1.5 py-0.2 rounded-full font-data text-[10px] leading-4 ${
                  isActive
                    ? 'bg-accent/20 text-accent-bright'
                    : 'bg-surface-hover text-content-muted'
                }`}
              >
                {item.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
