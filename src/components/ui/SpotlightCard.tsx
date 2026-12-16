import React, { useEffect, useRef } from 'react';

// Single shared window-level pointermove proximity bus (260px falloff)
const PROXIMITY_RADIUS = 260;

type CardEntry = {
  el: HTMLDivElement;
};

const registeredCards = new Set<CardEntry>();
let busAttached = false;
let pointerX = -9999;
let pointerY = -9999;
let rafPending = false;

function updateAllCards() {
  rafPending = false;
  registeredCards.forEach(({ el }) => {
    const rect = el.getBoundingClientRect();
    const dx = Math.max(rect.left - pointerX, 0, pointerX - rect.right);
    const dy = Math.max(rect.top - pointerY, 0, pointerY - rect.bottom);
    const dist = Math.hypot(dx, dy);

    if (dist <= PROXIMITY_RADIUS) {
      const intensity = Math.max(0, 1 - dist / PROXIMITY_RADIUS);
      el.style.setProperty('--spot-x', `${pointerX - rect.left}px`);
      el.style.setProperty('--spot-y', `${pointerY - rect.top}px`);
      el.style.setProperty('--spot-alpha', intensity.toFixed(3));
    } else if (el.style.getPropertyValue('--spot-alpha') !== '0') {
      el.style.setProperty('--spot-alpha', '0');
    }
  });
}

function handlePointerMove(e: PointerEvent) {
  pointerX = e.clientX;
  pointerY = e.clientY;
  if (!rafPending) {
    rafPending = true;
    requestAnimationFrame(updateAllCards);
  }
}

function handlePointerLeave() {
  pointerX = -9999;
  pointerY = -9999;
  if (!rafPending) {
    rafPending = true;
    requestAnimationFrame(updateAllCards);
  }
}

function ensureBus() {
  if (busAttached || typeof window === 'undefined') return;
  busAttached = true;
  window.addEventListener('pointermove', handlePointerMove, { passive: true });
  window.addEventListener('pointerleave', handlePointerLeave, { passive: true });
}

interface SpotlightCardProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: 'panel' | 'card' | 'danger';
  children: React.ReactNode;
}

export const SpotlightCard: React.FC<SpotlightCardProps> = ({
  variant = 'card',
  className = '',
  children,
  ...rest
}) => {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    ensureBus();
    const entry: CardEntry = { el };
    registeredCards.add(entry);
    return () => {
      registeredCards.delete(entry);
    };
  }, []);

  const radiusClass = variant === 'panel' ? 'rounded-[18px]' : 'rounded-[14px]';
  const surfaceClass =
    variant === 'danger'
      ? 'bg-accent/10 border-accent/40'
      : variant === 'panel'
      ? 'bg-surface-panel border-border'
      : 'bg-surface border-border';

  return (
    <div
      ref={ref}
      {...rest}
      className={`relative overflow-hidden border backdrop-blur-md transition-colors duration-200 ${radiusClass} ${surfaceClass} ${className}`}
      style={{
        boxShadow:
          variant === 'panel'
            ? 'inset 0 1px 0 var(--specular-rim), var(--shadow-panel)'
            : 'inset 0 1px 0 var(--specular-rim), var(--shadow-card)',
        ...rest.style,
      }}
    >
      {/* Crimson proximity specular rim glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-[inherit] transition-opacity duration-200"
        style={{
          opacity: 'var(--spot-alpha, 0)',
          background:
            'radial-gradient(280px circle at var(--spot-x, -200px) var(--spot-y, -200px), var(--spotlight-glow), transparent 72%)',
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-[inherit]"
        style={{
          opacity: 'var(--spot-alpha, 0)',
          padding: '1px',
          background:
            'radial-gradient(240px circle at var(--spot-x, -200px) var(--spot-y, -200px), var(--spotlight-border), transparent 68%)',
          WebkitMask: 'linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)',
          WebkitMaskComposite: 'xor',
          maskComposite: 'exclude',
        }}
      />
      <div className="relative z-10 h-full">{children}</div>
    </div>
  );
};
