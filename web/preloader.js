(() => {
  'use strict';

  const SESSION_KEY = 'bandwidthx:booted:v1';
  const overlay = document.getElementById('bx-preloader');
  const barsContainer = document.getElementById('preloader-bars');
  const pctEl = document.getElementById('preloader-pct');
  const statusEl = document.getElementById('preloader-status');
  const progressFill = document.getElementById('preloader-progress-fill');
  const iconImg = document.getElementById('preloader-icon-img');

  if (iconImg) {
    iconImg.addEventListener('error', () => {
      if (!iconImg.dataset.fallbackApplied) {
        iconImg.dataset.fallbackApplied = '1';
        iconImg.src = './assets/bandwidthx-icon.svg';
      }
    });
  }

  const REDUCED_MOTION =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let alreadyBooted = false;
  try {
    alreadyBooted = window.sessionStorage.getItem(SESSION_KEY) === '1';
  } catch {
    alreadyBooted = false;
  }

  function revealImmediately() {
    if (overlay) {
      overlay.classList.add('is-hidden');
      overlay.setAttribute('aria-hidden', 'true');
      overlay.remove();
    }
    document.documentElement.classList.remove('is-preloading');
    document.body.classList.add('is-revealed');
    window.dispatchEvent(new CustomEvent('bandwidthx:revealed'));
  }

  const hasHash = typeof window !== 'undefined' && Boolean(window.location.hash);

  if (!overlay || REDUCED_MOTION || alreadyBooted || hasHash) {
    revealImmediately();
    return;
  }

  document.documentElement.classList.add('is-preloading');

  // Build 24 telemetry bars transitioning Crimson (#E11D48) -> Scarlet (#F43F5E) -> Amber-Coral (#FB923C)
  const BAR_COUNT = 24;
  const bars = [];
  if (barsContainer) {
    const frag = document.createDocumentFragment();
    for (let i = 0; i < BAR_COUNT; i++) {
      const t = i / (BAR_COUNT - 1);
      let r;
      let g;
      let b;
      if (t < 0.55) {
        const k = t / 0.55;
        r = Math.round(225 + (244 - 225) * k);
        g = Math.round(29 + (63 - 29) * k);
        b = Math.round(72 + (94 - 72) * k);
      } else {
        const k = (t - 0.55) / 0.45;
        r = Math.round(244 + (251 - 244) * k);
        g = Math.round(63 + (146 - 63) * k);
        b = Math.round(94 + (60 - 94) * k);
      }

      const bar = document.createElement('span');
      bar.className = 'preloader-bar';
      bar.style.setProperty('--bar-color', `rgb(${r}, ${g}, ${b})`);
      bar.style.setProperty('--bar-glow', `rgba(${r}, ${g}, ${b}, 0.52)`);
      frag.appendChild(bar);
      bars.push(bar);
    }
    barsContainer.textContent = '';
    barsContainer.appendChild(frag);
  }

  const MIN_MS = 460;
  const MAX_MS = 950;
  const startTime = performance.now();

  let bgDone = false;
  let fontsDone = false;
  let finishing = false;
  let rafId = 0;

  const bgPromise = window.BandwidthXBgReady instanceof Promise ? window.BandwidthXBgReady : Promise.resolve();
  bgPromise.then(() => {
    bgDone = true;
  });

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      fontsDone = true;
    });
  } else {
    fontsDone = true;
  }

  function updateBars(progress, elapsedSec, locked) {
    if (!bars.length) return;
    for (let i = 0; i < BAR_COUNT; i++) {
      const u = i / (BAR_COUNT - 1);
      const arch = Math.sin(u * Math.PI);
      const env = 0.25 + 0.75 * Math.pow(arch, 0.78);

      let h;
      if (locked) {
        h = 0.36 + 0.56 * env * (0.8 + 0.2 * Math.cos((u - 0.5) * Math.PI * 3));
      } else {
        const w1 = Math.sin(u * Math.PI * 3.8 - elapsedSec * 7.4);
        const w2 = Math.sin(u * Math.PI * 6.5 + elapsedSec * 4.8);
        const w3 = Math.cos(u * Math.PI * 2.1 - elapsedSec * 3.1);
        const combined = 0.5 + 0.28 * w1 + 0.15 * w2 + 0.07 * w3;
        const ramp = 0.42 + 0.58 * Math.min(1, progress * 1.15);
        h = Math.max(0.14, Math.min(1, combined * env * ramp + 0.08));
      }

      const bar = bars[i];
      bar.style.transform = `scaleY(${h.toFixed(3)})`;
      bar.style.opacity = (0.45 + h * 0.55).toFixed(3);
    }
  }

  function finishPreloader() {
    if (finishing) return;
    finishing = true;
    cancelAnimationFrame(rafId);

    try {
      window.sessionStorage.setItem(SESSION_KEY, '1');
    } catch {
      // Ignore private browsing storage errors
    }

    if (pctEl) pctEl.textContent = '100%';
    if (statusEl) statusEl.textContent = 'WFP console ready';
    if (progressFill) progressFill.style.transform = 'scaleX(1)';
    overlay.classList.add('is-locked');
    updateBars(1, (performance.now() - startTime) * 0.001, true);

    setTimeout(() => {
      document.documentElement.classList.remove('is-preloading');
      document.body.classList.add('is-revealed');
      overlay.classList.add('is-lifting');
      overlay.setAttribute('aria-hidden', 'true');
      window.dispatchEvent(new CustomEvent('bandwidthx:revealed'));

      setTimeout(() => {
        if (overlay.parentNode) overlay.remove();
      }, 420);
    }, 80);
  }

  function tick(now) {
    if (finishing) return;
    const elapsed = now - startTime;
    const elapsedSec = elapsed * 0.001;
    const ready = bgDone && fontsDone;

    let progress;
    if (ready) {
      const linear = Math.min(1, elapsed / MIN_MS);
      progress = 1 - Math.pow(1 - linear, 2.25);
    } else {
      const raw = Math.min(1, elapsed / MAX_MS);
      progress = Math.min(0.88, 1 - Math.pow(1 - raw, 2.1));
    }

    const pct = Math.min(99, Math.floor(progress * 100));
    if (pctEl) pctEl.textContent = `${String(pct).padStart(2, '0')}%`;
    if (progressFill) progressFill.style.transform = `scaleX(${Math.max(0.04, progress).toFixed(3)})`;

    if (statusEl) {
      if (progress < 0.38) {
        statusEl.textContent = 'Initializing crimson shader';
      } else if (progress < 0.84) {
        statusEl.textContent = 'Syncing ETW telemetry bus';
      } else {
        statusEl.textContent = 'WFP console ready';
      }
    }

    updateBars(progress, elapsedSec, false);

    if ((ready && elapsed >= MIN_MS) || elapsed >= MAX_MS) {
      finishPreloader();
      return;
    }

    rafId = requestAnimationFrame(tick);
  }

  rafId = requestAnimationFrame(tick);
})();
