import React, { useEffect, useState } from 'react';

interface SplashLoaderProps {
  onComplete?: () => void;
}

export const SplashLoader: React.FC<SplashLoaderProps> = ({ onComplete }) => {
  const [phase, setPhase] = useState<'visible' | 'leaving' | 'gone'>(() => {
    if (
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return 'gone';
    }
    return 'visible';
  });
  const [imgSrc, setImgSrc] = useState('/bandwidthx-icon.png');

  useEffect(() => {
    if (phase === 'gone') {
      onComplete?.();
      return;
    }
    const t1 = setTimeout(() => setPhase('leaving'), 480);
    const t2 = setTimeout(() => {
      setPhase('gone');
      onComplete?.();
    }, 760);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [phase, onComplete]);

  if (phase === 'gone') return null;

  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-[#090607]/95 backdrop-blur-2xl transition-all duration-300 ease-out"
      style={{
        opacity: phase === 'leaving' ? 0 : 1,
        transform: phase === 'leaving' ? 'translateY(-12px) scale(1.015)' : 'translateY(0) scale(1)',
        pointerEvents: phase === 'leaving' ? 'none' : 'auto',
      }}
    >
      <div className="relative flex flex-col items-center gap-4">
        <div
          className="w-16 h-16 rounded-[18px] p-1 border border-white/15 bg-[#12070A]"
          style={{
            boxShadow:
              '0 0 42px -6px rgba(225, 29, 72, 0.55), inset 0 1px 0 rgba(255, 228, 232, 0.16)',
          }}
        >
          <img
            src={imgSrc}
            onError={() => setImgSrc('/bandwidthx-icon.svg')}
            alt="BandwidthX"
            className="w-full h-full rounded-[14px] object-cover"
          />
        </div>

        <div className="text-center">
          <div className="font-display text-lg font-bold tracking-tight text-[#FAF6F6]">
            BandwidthX
          </div>
          <div className="text-[11px] font-data text-[#A89599] mt-0.5">
            Initializing packet telemetry
          </div>
        </div>

        {/* Crimson packet telemetry equalizer bars */}
        <div className="flex items-end gap-1.5 h-5 mt-1">
          {[0, 120, 240, 360, 180].map((delay, i) => (
            <span
              key={i}
              className="w-1 rounded-full bx-eq-bar"
              style={{
                height: `${12 + (i % 3) * 4}px`,
                backgroundColor: i === 3 ? '#FB923C' : '#F43F5E',
                animationDelay: `${delay}ms`,
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );
};
