(() => {
  'use strict';

  const REPO_SLUG = 'Banisher2005/BandwidthX';
  const REPO_URL_PREFIX = `https://github.com/${REPO_SLUG}/`;
  const FALLBACK_VERSION = 'v1.0.0';
  const THEME_STORAGE_KEY = 'bandwidthx:theme';

  const REDUCED_MOTION =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const COARSE_POINTER =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(pointer: coarse)').matches;

  const SVG_NS = 'http://www.w3.org/2000/svg';

  const layoutRefreshes = [];
  function registerRefresh(fn) {
    if (typeof fn === 'function') layoutRefreshes.push(fn);
  }
  function runAllRefreshes() {
    layoutRefreshes.forEach((fn) => fn());
  }

  function pulseShader(amount = 0.5) {
    if (window.__bxShader && typeof window.__bxShader.pulse === 'function') {
      window.__bxShader.pulse(amount);
    }
  }

  // Graceful SVG fallback for any brand PNG icon
  document.querySelectorAll('[data-brand-img]').forEach((img) => {
    img.addEventListener('error', () => {
      if (!img.dataset.fallbackApplied) {
        img.dataset.fallbackApplied = '1';
        img.src = '/assets/bandwidthx-icon.svg';
      }
    });
  });

  // =========================================================================
  // UNIFIED LIVE STATE (3D CONSOLE + WFP PACKET ENGINE + SHADER)
  // =========================================================================
  const APP_IDS = ['valorant', 'chrome', 'discord', 'winupdate', 'onedrive'];

  const STATE = {
    siteTheme: 'dark',
    consoleTheme: 'dark',
    workspace: 'monitor',
    exclusive: false,
    focusTarget: 'valorant',
    sessionGb: 14.82,
    peakDown: 164.2,
    peakUp: 41.0,
    liveDown: 118.4,
    liveUp: 24.8,
    pingMs: 18.4,
    jitterMs: 2.1,
    lossPct: 0.0,
    dnsMs: 4.8,
    apps: {
      valorant: {
        id: 'valorant',
        name: 'Valorant',
        baseDown: 14.2,
        baseUp: 4.1,
        focusDown: 146.0,
        focusUp: 18.5,
        down: 14.2,
        up: 4.1,
        blocked: false,
        exempt: false,
      },
      chrome: {
        id: 'chrome',
        name: 'Google Chrome',
        baseDown: 42.6,
        baseUp: 3.4,
        focusDown: 318.0,
        focusUp: 26.0,
        down: 42.6,
        up: 3.4,
        blocked: false,
        exempt: false,
      },
      discord: {
        id: 'discord',
        name: 'Discord',
        baseDown: 6.8,
        baseUp: 5.2,
        focusDown: 44.0,
        focusUp: 32.0,
        down: 6.8,
        up: 5.2,
        blocked: false,
        exempt: true,
      },
      winupdate: {
        id: 'winupdate',
        name: 'Windows Update',
        baseDown: 38.4,
        baseUp: 1.8,
        focusDown: 382.0,
        focusUp: 5.4,
        down: 38.4,
        up: 1.8,
        blocked: false,
        exempt: false,
      },
      onedrive: {
        id: 'onedrive',
        name: 'OneDrive',
        baseDown: 16.4,
        baseUp: 10.3,
        focusDown: 214.0,
        focusUp: 96.0,
        down: 16.4,
        up: 10.3,
        blocked: false,
        exempt: false,
      },
    },
    speedTest: {
      running: false,
      phase: 'idle',
      displayVal: 482,
      displayUnit: 'Mbps',
      gaugeRatio: 0.56,
      resPing: 11.2,
      resDown: 482.6,
      resUp: 148.4,
      boostDown: 0,
      boostUp: 0,
    },
  };

  function getAppStatus(id) {
    const app = STATE.apps[id];
    if (!app) return 'blocked';
    if (STATE.exclusive) {
      if (id === STATE.focusTarget) return 'focused';
      if (app.exempt && !app.blocked) return 'exempt';
      return 'blocked';
    }
    return app.blocked ? 'blocked' : 'active';
  }

  function formatRate(mbps) {
    if (mbps <= 0.01) return '0 B/s';
    if (mbps < 1) return `${Math.round(mbps * 1000)} Kbps`;
    return `${mbps.toFixed(1)} Mbps`;
  }

  // =========================================================================
  // GENERIC ANIMATED SLIDING-PILL HELPER
  // =========================================================================
  function createSlidingPillController(container, indicator, getActiveEl) {
    if (!container || !indicator) return () => {};

    const position = () => {
      const active = getActiveEl();
      if (!active || active.offsetWidth === 0) return;
      indicator.style.width = `${active.offsetWidth}px`;
      indicator.style.height = `${active.offsetHeight}px`;
      indicator.style.transform = `translate3d(${active.offsetLeft}px, ${active.offsetTop}px, 0)`;
      indicator.classList.add('is-ready');
    };

    position();
    window.addEventListener('resize', position, { passive: true });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(position);
    }
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(position);
      ro.observe(container);
    }
    registerRefresh(position);
    return position;
  }

  // =========================================================================
  // SCROLL PROGRESS BAR
  // =========================================================================
  function initScrollProgress() {
    const bar = document.querySelector('[data-scroll-progress]');
    if (!bar) return;

    const update = () => {
      const range = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      const ratio = Math.max(0, Math.min(1, window.scrollY / range));
      bar.style.transform = `scaleX(${ratio.toFixed(4)})`;
    };

    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update, { passive: true });
  }

  // =========================================================================
  // SITE-WIDE THEME + BIDIRECTIONAL CONSOLE PREVIEW THEME
  // =========================================================================
  let applyConsoleTheme = () => {};

  function initThemeControllers() {
    const siteBtn = document.querySelector('[data-site-theme-toggle]');
    const consoleShell = document.querySelector('[data-bx-shell]');
    const consoleThemeBtns = Array.from(document.querySelectorAll('[data-console-theme-toggle]'));
    const consoleThemeLabel = document.querySelector('[data-console-theme-label]');
    const themeMeta = document.querySelector('meta[name="theme-color"]');

    applyConsoleTheme = (theme) => {
      const next = theme === 'light' ? 'light' : 'dark';
      STATE.consoleTheme = next;
      if (consoleShell) {
        consoleShell.setAttribute('data-bx-theme', next);
      }
      const isLight = next === 'light';
      consoleThemeBtns.forEach((btn) => {
        btn.setAttribute('aria-pressed', String(isLight));
      });
      if (consoleThemeLabel) {
        consoleThemeLabel.textContent = isLight ? 'Dark Preview' : 'Light Preview';
      }
    };

    function applySiteTheme(theme, persist = true) {
      const next = theme === 'light' ? 'light' : 'dark';
      STATE.siteTheme = next;
      document.documentElement.setAttribute('data-theme', next);
      if (themeMeta) {
        themeMeta.setAttribute('content', next === 'light' ? '#fbf8f8' : '#090607');
      }
      if (siteBtn) {
        const isLight = next === 'light';
        siteBtn.setAttribute('aria-pressed', String(isLight));
        siteBtn.setAttribute(
          'aria-label',
          isLight ? 'Switch to Crimson-Obsidian Dark Mode' : 'Switch to Alabaster-Rose Light Mode',
        );
      }
      if (window.__bxShader && typeof window.__bxShader.setTheme === 'function') {
        window.__bxShader.setTheme(next);
      }
      applyConsoleTheme(next);
      if (persist) {
        try {
          window.localStorage.setItem(THEME_STORAGE_KEY, next);
        } catch {
          // Ignore storage restrictions
        }
      }
    }

    let saved = 'dark';
    try {
      const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (stored === 'light' || stored === 'dark') saved = stored;
    } catch {
      saved = 'dark';
    }
    applySiteTheme(saved, false);

    if (siteBtn) {
      siteBtn.addEventListener('click', () => {
        applySiteTheme(STATE.siteTheme === 'dark' ? 'light' : 'dark', true);
        pulseShader(0.45);
      });
    }

    consoleThemeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = STATE.consoleTheme === 'dark' ? 'light' : 'dark';
        applyConsoleTheme(next);
        showConsoleToast(next === 'light' ? 'Console switched to Alabaster-Rose Light' : 'Console switched to Crimson-Obsidian Dark');
        pulseShader(0.35);
      });
    });
  }

  // =========================================================================
  // NAVBAR: SLIDING PILL + INTERSECTION OBSERVER + MOBILE DRAWER
  // =========================================================================
  function initNavbar() {
    const topbar = document.querySelector('[data-topbar]');
    if (topbar) {
      const syncScroll = () => topbar.classList.toggle('is-scrolled', window.scrollY > 14);
      syncScroll();
      window.addEventListener('scroll', syncScroll, { passive: true });
    }

    const mainNav = document.querySelector('[data-main-nav]');
    const navPill = mainNav ? mainNav.querySelector('[data-nav-pill]') : null;
    const navLinks = mainNav ? Array.from(mainNav.querySelectorAll('[data-nav-target]')) : [];

    if (mainNav && navPill && navLinks.length) {
      let currentId = navLinks[0].getAttribute('data-nav-target') || 'overview';
      let clickLockUntil = 0;

      const positionPill = createSlidingPillController(mainNav, navPill, () => {
        return navLinks.find((el) => el.classList.contains('is-active')) || navLinks[0];
      });

      const setActiveNav = (id) => {
        if (!id) return;
        currentId = id;
        navLinks.forEach((link) => {
          const match = link.getAttribute('data-nav-target') === id;
          link.classList.toggle('is-active', match);
          if (match) {
            link.setAttribute('aria-current', 'location');
          } else {
            link.removeAttribute('aria-current');
          }
        });
        positionPill();
      };

      navLinks.forEach((link) => {
        link.addEventListener('click', () => {
          const id = link.getAttribute('data-nav-target');
          if (!id) return;
          clickLockUntil = performance.now() + 720;
          setActiveNav(id);
          pulseShader(0.35);
        });
      });

      const sectionEls = navLinks
        .map((link) => document.getElementById(link.getAttribute('data-nav-target') || ''))
        .filter(Boolean);

      if (sectionEls.length && typeof IntersectionObserver !== 'undefined') {
        const ratios = new Map();
        const observer = new IntersectionObserver(
          (entries) => {
            entries.forEach((entry) => {
              ratios.set(entry.target.id, entry.isIntersecting ? entry.intersectionRatio : 0);
            });
            if (performance.now() < clickLockUntil) return;

            let bestId = '';
            let bestRatio = 0;
            sectionEls.forEach((sec) => {
              const r = ratios.get(sec.id) || 0;
              if (r > bestRatio) {
                bestRatio = r;
                bestId = sec.id;
              }
            });
            if (bestId && bestId !== currentId) {
              setActiveNav(bestId);
            }
          },
          { rootMargin: '-18% 0px -42% 0px', threshold: [0, 0.15, 0.35, 0.6, 0.85] },
        );

        sectionEls.forEach((sec) => observer.observe(sec));
      }

      window.addEventListener(
        'scroll',
        () => {
          if (performance.now() < clickLockUntil) return;
          if (window.scrollY < 110) {
            if (currentId !== 'overview') setActiveNav('overview');
          } else if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 40) {
            if (currentId !== 'download') setActiveNav('download');
          }
        },
        { passive: true },
      );

      setActiveNav('overview');
    }

    const toggleBtn = document.querySelector('[data-mobile-toggle]');
    const drawer = document.getElementById('mobile-nav-drawer');
    if (toggleBtn && drawer) {
      const setOpen = (open) => {
        toggleBtn.setAttribute('aria-expanded', String(open));
        drawer.hidden = !open;
      };
      toggleBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        setOpen(drawer.hidden);
      });
      drawer.querySelectorAll('[data-mobile-link]').forEach((link) => {
        link.addEventListener('click', () => setOpen(false));
      });
      document.addEventListener('click', (ev) => {
        if (!drawer.hidden && !drawer.contains(ev.target) && !toggleBtn.contains(ev.target)) {
          setOpen(false);
        }
      });
      document.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape' && !drawer.hidden) setOpen(false);
      });
      window.addEventListener('resize', () => {
        if (!drawer.hidden && window.innerWidth >= 980) {
          setOpen(false);
        }
      });
    }
  }

  // =========================================================================
  // MAGNETIC BUTTONS & RADIAL GLOW CARDS
  // =========================================================================
  function initTactilePhysics() {
    if (REDUCED_MOTION || COARSE_POINTER) return;

    document.querySelectorAll('[data-magnetic]').forEach((el) => {
      el.addEventListener('pointermove', (ev) => {
        const rect = el.getBoundingClientRect();
        const dx = (ev.clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
        const dy = (ev.clientY - (rect.top + rect.height / 2)) / (rect.height / 2);
        el.style.transform = `translate3d(${(dx * 5).toFixed(2)}px, ${(dy * 3.5).toFixed(2)}px, 0)`;
      });
      el.addEventListener('pointerleave', () => {
        el.style.transform = '';
      });
    });

    document.querySelectorAll('[data-glow-card]').forEach((card) => {
      card.addEventListener('pointermove', (ev) => {
        const rect = card.getBoundingClientRect();
        const x = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 100;
        const y = ((ev.clientY - rect.top) / Math.max(1, rect.height)) * 100;
        card.style.setProperty('--gx', `${x.toFixed(1)}%`);
        card.style.setProperty('--gy', `${y.toFixed(1)}%`);
        card.style.setProperty('--glow-alpha', '1');
      });
      card.addEventListener('pointerleave', () => {
        card.style.setProperty('--glow-alpha', '0');
      });
    });
  }

  // =========================================================================
  // DAMPED SPRING 3D-TILTING STAGE FRAME (AUTO-FLATTENS ON INTERACTION)
  // =========================================================================
  function init3DStageTilt() {
    const wrap = document.querySelector('[data-stage-3d-wrap]');
    const frame = document.querySelector('[data-stage-3d-frame]');
    if (!wrap || !frame || REDUCED_MOTION || COARSE_POINTER) return;

    let rx = 0;
    let ry = 0;
    let targetRx = 0;
    let targetRy = 0;
    let rafId = 0;

    function animate() {
      rx += (targetRx - rx) * 0.1;
      ry += (targetRy - ry) * 0.1;

      if (Math.abs(rx) < 0.01 && Math.abs(ry) < 0.01 && targetRx === 0 && targetRy === 0) {
        frame.style.transform = '';
        frame.classList.remove('is-tilting');
        rafId = 0;
        return;
      }

      frame.style.transform = `rotateX(${rx.toFixed(3)}deg) rotateY(${ry.toFixed(3)}deg)`;
      rafId = requestAnimationFrame(animate);
    }

    function ensureLoop() {
      if (!rafId) rafId = requestAnimationFrame(animate);
    }

    wrap.addEventListener('pointermove', (ev) => {
      const interactive = ev.target && ev.target.closest('button, input, label, select, a, canvas');
      const rect = frame.getBoundingClientRect();
      const nx = (ev.clientX - rect.left) / Math.max(1, rect.width);
      const ny = (ev.clientY - rect.top) / Math.max(1, rect.height);

      frame.style.setProperty('--sx', `${(nx * 100).toFixed(1)}%`);
      frame.style.setProperty('--sy', `${(ny * 100).toFixed(1)}%`);

      if (interactive) {
        targetRx = 0;
        targetRy = 0;
        frame.classList.remove('is-tilting');
      } else {
        targetRy = (nx - 0.5) * 6.5;
        targetRx = (0.5 - ny) * 5.2;
        frame.classList.add('is-tilting');
      }
      ensureLoop();
    });

    wrap.addEventListener('pointerleave', () => {
      targetRx = 0;
      targetRy = 0;
      frame.classList.remove('is-tilting');
      ensureLoop();
    });
  }

  // =========================================================================
  // IN-APP TOAST NOTIFICATION
  // =========================================================================
  let toastTimer = null;
  function showConsoleToast(msg) {
    const toast = document.querySelector('[data-bx-toast]');
    const text = document.querySelector('[data-bx-toast-text]');
    if (!toast || !text) return;
    text.textContent = msg;
    toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, 2800);
  }

  // =========================================================================
  // WORKSPACE SWITCHER + CALLOUT BAR + SPOTLIGHT
  // =========================================================================
  const CALLOUTS = [
    {
      index: '01',
      title: 'Live Per-App Telemetry',
      tag: 'Monitor',
      workspace: 'monitor',
      spotlight: 'monitor',
      desc: 'Watch real-time incoming and outgoing throughput on a 10 Hz ETW stream with zero polling overhead.',
    },
    {
      index: '02',
      title: 'Live Net Checker & Speed Test',
      tag: 'Net Checker',
      workspace: 'monitor',
      spotlight: 'net-checker',
      desc: 'Probe ICMP latency, jitter, packet loss, and run a multi-stream radial speed test straight from the console.',
    },
    {
      index: '03',
      title: 'WFP Exclusive Focus Lockdown',
      tag: 'Focus Lockdown',
      workspace: 'exclusive',
      spotlight: 'exclusive',
      desc: 'Dedicate your entire NIC to one app while keeping Discord or essential tools on your Allow-List.',
    },
  ];

  let setWorkspace = () => {};
  let spotlightTimer = null;

  function triggerSpotlight(key) {
    document.querySelectorAll('[data-spotlight]').forEach((el) => {
      el.classList.remove('is-spotlighted');
    });
    const targets = document.querySelectorAll(`[data-spotlight="${key}"]`);
    targets.forEach((el) => el.classList.add('is-spotlighted'));
    if (spotlightTimer) clearTimeout(spotlightTimer);
    spotlightTimer = setTimeout(() => {
      targets.forEach((el) => el.classList.remove('is-spotlighted'));
    }, 1800);
  }

  function initWorkspaceAndCallouts() {
    const tabsWrap = document.querySelector('[data-showcase-tabs]');
    const pill = document.querySelector('[data-showcase-pill]');
    const outerTabs = Array.from(document.querySelectorAll('[data-workspace]'));
    const innerTabs = Array.from(document.querySelectorAll('[data-bx-tab]'));
    const views = Array.from(document.querySelectorAll('[data-bx-view]'));
    const viewport = document.querySelector('[data-stage-viewport]');

    const calloutBtns = Array.from(document.querySelectorAll('[data-callout-select]'));
    const calloutIndex = document.querySelector('[data-callout-index]');
    const calloutTitle = document.querySelector('[data-callout-title]');
    const calloutTag = document.querySelector('[data-callout-tag]');
    const calloutDesc = document.querySelector('[data-callout-desc]');

    const positionShowcasePill = createSlidingPillController(tabsWrap, pill, () => {
      return outerTabs.find((el) => el.classList.contains('is-active')) || outerTabs[0];
    });

    function selectCalloutVisual(idx) {
      const cfg = CALLOUTS[idx] || CALLOUTS[0];
      if (calloutIndex) calloutIndex.textContent = cfg.index;
      if (calloutTitle) calloutTitle.textContent = cfg.title;
      if (calloutTag) calloutTag.textContent = cfg.tag;
      if (calloutDesc) calloutDesc.textContent = cfg.desc;
      calloutBtns.forEach((btn, i) => {
        const active = i === idx;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    }

    setWorkspace = (ws) => {
      if (!['monitor', 'apps', 'exclusive'].includes(ws)) return;
      STATE.workspace = ws;

      outerTabs.forEach((btn) => {
        const active = btn.getAttribute('data-workspace') === ws;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
        if (active && viewport) {
          viewport.setAttribute('aria-labelledby', btn.id);
        }
      });

      innerTabs.forEach((btn) => {
        const active = btn.getAttribute('data-bx-tab') === ws;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
      });

      views.forEach((view) => {
        view.classList.toggle('is-active', view.getAttribute('data-bx-view') === ws);
      });

      if (ws === 'exclusive') {
        selectCalloutVisual(2);
      } else if (ws === 'monitor') {
        selectCalloutVisual(0);
      }

      positionShowcasePill();
      pulseShader(0.32);
    };

    outerTabs.forEach((btn) => {
      btn.addEventListener('click', () => {
        setWorkspace(btn.getAttribute('data-workspace'));
      });
    });

    innerTabs.forEach((btn) => {
      btn.addEventListener('click', () => {
        setWorkspace(btn.getAttribute('data-bx-tab'));
      });
    });

    calloutBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-callout-select') || '0');
        const cfg = CALLOUTS[idx] || CALLOUTS[0];
        setWorkspace(cfg.workspace);
        selectCalloutVisual(idx);
        triggerSpotlight(cfg.spotlight);
      });
    });

    selectCalloutVisual(0);
    setWorkspace('monitor');
  }

  // =========================================================================
  // LIVE SCROLLING WAVEFORM CHART (CANVAS 2D, 60FPS SMOOTH TELEMETRY)
  // =========================================================================
  const HISTORY_LEN = 64;
  const downHistory = new Array(HISTORY_LEN).fill(115);
  const upHistory = new Array(HISTORY_LEN).fill(24);
  for (let i = 0; i < HISTORY_LEN; i++) {
    downHistory[i] = 96 + Math.sin(i * 0.28) * 18 + Math.cos(i * 0.13) * 12;
    upHistory[i] = 20 + Math.sin(i * 0.22 + 1) * 6 + Math.cos(i * 0.11) * 4;
  }

  function renderLiveChart() {
    const canvas = document.getElementById('bx-live-chart');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.floor(rect.width);
    const h = Math.floor(rect.height);
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const isLight = STATE.consoleTheme === 'light';
    const padL = 8;
    const padR = 46;
    const padT = 12;
    const padB = 14;
    const plotW = Math.max(40, w - padL - padR);
    const plotH = Math.max(40, h - padT - padB);

    const maxSeries = Math.max(...downHistory, ...upHistory, 80);
    const maxScale = Math.ceil(maxSeries / 50) * 50 + 30;

    // Horizontal gridlines & axis labels
    ctx.font = '500 10px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const gridSteps = 4;
    for (let i = 0; i <= gridSteps; i++) {
      const y = padT + (plotH / gridSteps) * i;
      const val = Math.round(maxScale * (1 - i / gridSteps));
      ctx.strokeStyle = isLight ? 'rgba(118, 44, 62, 0.1)' : 'rgba(250, 224, 230, 0.08)';
      ctx.lineWidth = 1;
      ctx.setLineDash(i === gridSteps ? [] : [3, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.fillStyle = isLight ? '#6e5a60' : '#967f86';
      ctx.fillText(`${val}`, w - 4, y);
    }

    function drawSeries(data, strokeColor, fillTop, fillBottom) {
      const pts = data.map((v, idx) => ({
        x: padL + (idx / (HISTORY_LEN - 1)) * plotW,
        y: padT + plotH - (Math.max(0, v) / maxScale) * plotH,
      }));

      // Area fill
      ctx.beginPath();
      ctx.moveTo(pts[0].x, padT + plotH);
      ctx.lineTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        const prev = pts[i - 1];
        const curr = pts[i];
        const cx = (prev.x + curr.x) * 0.5;
        ctx.quadraticCurveTo(prev.x, prev.y, cx, (prev.y + curr.y) * 0.5);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last.x, last.y);
      ctx.lineTo(last.x, padT + plotH);
      ctx.closePath();

      const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
      grad.addColorStop(0, fillTop);
      grad.addColorStop(1, fillBottom);
      ctx.fillStyle = grad;
      ctx.fill();

      // Crisp spline stroke
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        const prev = pts[i - 1];
        const curr = pts[i];
        const cx = (prev.x + curr.x) * 0.5;
        ctx.quadraticCurveTo(prev.x, prev.y, cx, (prev.y + curr.y) * 0.5);
      }
      ctx.lineTo(last.x, last.y);
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 2.1;
      ctx.stroke();

      // Active endpoint dot
      ctx.beginPath();
      ctx.arc(last.x, last.y, 3.4, 0, Math.PI * 2);
      ctx.fillStyle = strokeColor;
      ctx.fill();
    }

    // Upload series (Molten Amber-Coral)
    drawSeries(
      upHistory,
      isLight ? '#c25e0a' : '#fb923c',
      isLight ? 'rgba(194, 94, 10, 0.22)' : 'rgba(251, 146, 60, 0.24)',
      'rgba(251, 146, 60, 0.0)',
    );

    // Download series (Crimson-Scarlet)
    drawSeries(
      downHistory,
      isLight ? '#c81e35' : '#f43f5e',
      isLight ? 'rgba(200, 30, 53, 0.26)' : 'rgba(244, 63, 94, 0.34)',
      'rgba(225, 29, 72, 0.0)',
    );
  }

  // =========================================================================
  // WFP PACKET FLOW SVG CABLE GRAPH (BI-DIRECTIONALLY SYNCED)
  // =========================================================================
  function renderPacketDiagramCables() {
    const stage = document.querySelector('[data-packet-stage]');
    const svg = document.querySelector('[data-packet-svg]');
    const pathsGroup = document.querySelector('[data-packet-paths]');
    if (!stage || !svg || !pathsGroup) return;

    const stageRect = stage.getBoundingClientRect();
    if (stageRect.width < 100 || window.innerWidth <= 980) {
      pathsGroup.textContent = '';
      return;
    }

    svg.setAttribute('viewBox', `0 0 ${stageRect.width} ${stageRect.height}`);
    pathsGroup.textContent = '';

    const hubEl = stage.querySelector('[data-pkt-node="hub-wfp"]');
    const nicEl = stage.querySelector('[data-pkt-node="nic-out"]');
    if (!hubEl || !nicEl) return;

    const hubRect = hubEl.getBoundingClientRect();
    const nicRect = nicEl.getBoundingClientRect();

    const hubLeftX = hubRect.left - stageRect.left;
    const hubRightX = hubRect.right - stageRect.left;
    const hubCenterY = hubRect.top - stageRect.top + hubRect.height * 0.5;

    const nicLeftX = nicRect.left - stageRect.left;
    const nicCenterY = nicRect.top - stageRect.top + nicRect.height * 0.5;

    function createPath(d, cls, strokeAttr) {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      p.setAttribute('class', cls);
      if (strokeAttr) p.setAttribute('stroke', strokeAttr);
      return p;
    }

    let anyFlowing = false;

    APP_IDS.forEach((id, idx) => {
      const nodeEl = stage.querySelector(`[data-pkt-node="${id}"]`);
      if (!nodeEl) return;

      const r = nodeEl.getBoundingClientRect();
      const x1 = r.right - stageRect.left;
      const y1 = r.top - stageRect.top + r.height * 0.5;
      const x2 = hubLeftX;
      const y2 = hubCenterY + (idx - 2) * 8;
      const dx = Math.max(40, (x2 - x1) * 0.52);
      const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;

      const status = getAppStatus(id);

      // Base hairline rail
      pathsGroup.appendChild(createPath(d, 'pkt-cable-base'));

      if (status === 'blocked') {
        pathsGroup.appendChild(createPath(d, 'pkt-cable-blocked'));
        // Midpoint BLOCKED badge
        const mx = (x1 + x2) * 0.5;
        const my = (y1 + y2) * 0.5 - 5;
        const label = document.createElementNS(SVG_NS, 'text');
        label.setAttribute('x', mx.toFixed(1));
        label.setAttribute('y', my.toFixed(1));
        label.setAttribute('text-anchor', 'middle');
        label.setAttribute('class', 'pkt-sever-badge');
        label.textContent = 'BLOCKED';
        pathsGroup.appendChild(label);
      } else if (status === 'focused') {
        anyFlowing = true;
        pathsGroup.appendChild(createPath(d, 'pkt-cable-active is-focused', 'url(#pkt-grad-focus)'));
        if (!REDUCED_MOTION) {
          pathsGroup.appendChild(createPath(d, 'pkt-cable-pulse is-focused', 'url(#pkt-grad-focus)'));
        }
      } else if (status === 'exempt') {
        anyFlowing = true;
        pathsGroup.appendChild(createPath(d, 'pkt-cable-active', 'url(#pkt-grad-mint)'));
        if (!REDUCED_MOTION) {
          pathsGroup.appendChild(createPath(d, 'pkt-cable-pulse is-exempt', 'url(#pkt-grad-mint)'));
        }
      } else {
        anyFlowing = true;
        pathsGroup.appendChild(createPath(d, 'pkt-cable-active', 'url(#pkt-grad-crimson)'));
        if (!REDUCED_MOTION) {
          pathsGroup.appendChild(createPath(d, 'pkt-cable-pulse', 'url(#pkt-grad-crimson)'));
        }
      }
    });

    // Hub -> Physical NIC trunk cable
    const trunkDx = Math.max(40, (nicLeftX - hubRightX) * 0.5);
    const trunkD = `M ${hubRightX.toFixed(1)} ${hubCenterY.toFixed(1)} C ${(hubRightX + trunkDx).toFixed(1)} ${hubCenterY.toFixed(1)}, ${(nicLeftX - trunkDx).toFixed(1)} ${nicCenterY.toFixed(1)}, ${nicLeftX.toFixed(1)} ${nicCenterY.toFixed(1)}`;

    pathsGroup.appendChild(createPath(trunkD, 'pkt-cable-base'));
    if (anyFlowing) {
      const grad = STATE.exclusive ? 'url(#pkt-grad-focus)' : 'url(#pkt-grad-crimson)';
      const focusCls = STATE.exclusive ? ' is-focused' : '';
      pathsGroup.appendChild(createPath(trunkD, `pkt-cable-active${focusCls}`, grad));
      if (!REDUCED_MOTION) {
        pathsGroup.appendChild(createPath(trunkD, `pkt-cable-pulse${focusCls}`, grad));
      }
    }
  }

  registerRefresh(renderPacketDiagramCables);
  window.addEventListener('resize', renderPacketDiagramCables, { passive: true });

  // =========================================================================
  // FULL UI SYNCHRONIZATION (3D CONSOLE + PACKET ENGINE + SHADER)
  // =========================================================================
  function syncAllUI() {
    const focusApp = STATE.apps[STATE.focusTarget];
    const activeCount = APP_IDS.filter((id) => getAppStatus(id) !== 'blocked').length;
    const blockedCount = APP_IDS.length - activeCount;

    // 1. Console Topbar badges & quick exclusive toggle
    const activeBadge = document.querySelector('[data-bx-active-apps-badge]');
    if (activeBadge) activeBadge.textContent = String(activeCount);

    const lockPill = document.querySelector('[data-bx-lock-pill]');
    const lockText = document.querySelector('[data-bx-lock-text]');
    if (lockPill) lockPill.hidden = !STATE.exclusive;
    if (lockText && focusApp) lockText.textContent = `LOCKED: ${focusApp.name}`;

    const quickBtn = document.querySelector('[data-bx-quick-exclusive]');
    const quickLabel = document.querySelector('[data-bx-quick-exclusive-label]');
    if (quickBtn) {
      quickBtn.classList.toggle('is-engaged', STATE.exclusive);
      quickBtn.setAttribute('aria-pressed', String(STATE.exclusive));
    }
    if (quickLabel) {
      quickLabel.textContent = STATE.exclusive ? 'Exclusive On' : 'Exclusive Off';
    }

    // 2. KPI Cards
    const kpiDown = document.querySelector('[data-kpi-down]');
    const kpiDownSub = document.querySelector('[data-kpi-down-sub]');
    const kpiUp = document.querySelector('[data-kpi-up]');
    const kpiUpSub = document.querySelector('[data-kpi-up-sub]');
    const kpiPing = document.querySelector('[data-kpi-ping]');
    const kpiPingSub = document.querySelector('[data-kpi-ping-sub]');
    const kpiMode = document.querySelector('[data-kpi-mode]');
    const kpiModeSub = document.querySelector('[data-kpi-mode-sub]');
    const sessionEl = document.querySelector('[data-session-total]');
    const chartNote = document.querySelector('[data-chart-state-note]');

    if (kpiDown) kpiDown.textContent = formatRate(STATE.liveDown);
    if (kpiDownSub) kpiDownSub.textContent = `Peak ${STATE.peakDown.toFixed(1)} Mbps · Realtek 2.5GbE`;
    if (kpiUp) kpiUp.textContent = formatRate(STATE.liveUp);
    if (kpiUpSub) kpiUpSub.textContent = `Peak ${STATE.peakUp.toFixed(1)} Mbps · Full Duplex`;
    if (kpiPing) kpiPing.textContent = `${STATE.pingMs.toFixed(1)} ms`;
    if (kpiPingSub) kpiPingSub.textContent = `Jitter ${STATE.jitterMs.toFixed(1)} ms · ${STATE.lossPct.toFixed(1)}% Loss`;
    if (kpiMode) kpiMode.textContent = STATE.exclusive ? `Locked (${focusApp.name})` : 'Open';
    if (kpiModeSub) kpiModeSub.textContent = `${activeCount} active · ${blockedCount} blocked`;
    if (sessionEl) sessionEl.textContent = `${STATE.sessionGb.toFixed(2)} GB`;
    if (chartNote) {
      chartNote.textContent = STATE.exclusive
        ? `WFP Exclusive: ${focusApp.name} dedicated`
        : blockedCount > 0
          ? `${blockedCount} app(s) blocked via WFP`
          : 'All processes monitored';
    }

    // 3. Net Checker panel
    const netPing = document.querySelector('[data-net-ping]');
    const netJitter = document.querySelector('[data-net-jitter]');
    const netLoss = document.querySelector('[data-net-loss]');
    const netDns = document.querySelector('[data-net-dns]');
    const netHealth = document.querySelector('[data-net-health]');

    if (netPing) netPing.textContent = `${STATE.pingMs.toFixed(1)} ms`;
    if (netJitter) netJitter.textContent = `${STATE.jitterMs.toFixed(1)} ms`;
    if (netLoss) netLoss.textContent = `${STATE.lossPct.toFixed(1)}%`;
    if (netDns) netDns.textContent = `${STATE.dnsMs.toFixed(1)} ms`;
    if (netHealth) netHealth.textContent = STATE.exclusive ? 'Optimal (Locked)' : 'Healthy';

    // 4. Applications view rows + Packet Engine left nodes
    const maxAppRate = Math.max(
      1,
      ...APP_IDS.map((id) => STATE.apps[id].down + STATE.apps[id].up),
    );

    APP_IDS.forEach((id) => {
      const app = STATE.apps[id];
      const status = getAppStatus(id);
      const isBlocked = status === 'blocked';
      const isFocused = status === 'focused';
      const isExempt = status === 'exempt';

      // Console Application row
      const row = document.querySelector(`[data-app-row="${id}"]`);
      if (row) {
        row.classList.toggle('is-focused', isFocused);
        row.classList.toggle('is-blocked', isBlocked);
      }

      const badge = document.querySelector(`[data-app-badge="${id}"]`);
      if (badge) {
        badge.textContent = isFocused ? 'FOCUSED' : isBlocked ? 'BLOCKED' : isExempt ? 'ALLOW-LIST' : 'ACTIVE';
      }

      const downEl = document.querySelector(`[data-app-down="${id}"]`);
      const upEl = document.querySelector(`[data-app-up="${id}"]`);
      if (downEl) downEl.textContent = `↓ ${formatRate(app.down)}`;
      if (upEl) upEl.textContent = `↑ ${formatRate(app.up)}`;

      const bar = document.querySelector(`[data-app-bar="${id}"]`);
      if (bar) {
        const pct = isBlocked ? 0 : Math.max(6, Math.min(100, ((app.down + app.up) / maxAppRate) * 100));
        bar.style.width = `${pct.toFixed(1)}%`;
      }

      const blockBtn = document.querySelector(`[data-app-block="${id}"]`);
      if (blockBtn) {
        blockBtn.setAttribute('aria-pressed', String(app.blocked || isBlocked));
        blockBtn.textContent = app.blocked ? 'Unblock' : isBlocked ? 'Locked Out' : 'Block';
      }

      const focusBtn = document.querySelector(`[data-app-focus="${id}"]`);
      if (focusBtn) {
        focusBtn.textContent = isFocused ? 'Focused' : 'Focus';
      }

      // Packet Flow left node
      const pktNode = document.querySelector(`[data-pkt-node="${id}"]`);
      if (pktNode) {
        pktNode.classList.toggle('is-focused', isFocused);
        pktNode.classList.toggle('is-exempt', isExempt);
        pktNode.classList.toggle('is-blocked', isBlocked);
        pktNode.classList.toggle('is-flowing', !isBlocked);
        pktNode.setAttribute('aria-pressed', String(!isBlocked));
      }

      const pktRate = document.querySelector(`[data-pkt-rate="${id}"]`);
      if (pktRate) {
        pktRate.textContent = isBlocked
          ? '0 B/s · WFP Drop'
          : `${app.down.toFixed(1)} ↓ · ${app.up.toFixed(1)} ↑ Mbps`;
      }

      const pktState = document.querySelector(`[data-pkt-state="${id}"]`);
      if (pktState) {
        pktState.textContent = isFocused ? 'FOCUS' : isExempt ? 'ALLOW' : isBlocked ? 'BLOCK' : 'LIVE';
      }
    });

    const appsSummary = document.querySelector('[data-apps-summary]');
    if (appsSummary) {
      appsSummary.textContent = STATE.exclusive
        ? `Exclusive Mode locked to ${focusApp.name} · ${blockedCount} background apps zeroed`
        : `${activeCount} live processes · Click Focus to dedicate your connection`;
    }

    // 5. Exclusive Mode view
    const exclSublayer = document.querySelector('[data-excl-sublayer-status]');
    const exclPill = document.querySelector('[data-excl-state-pill]');
    const exclBox = document.querySelector('[data-excl-engage-box]');
    const exclTitle = document.querySelector('[data-excl-engage-title]');
    const exclMeta = document.querySelector('[data-excl-engage-meta]');
    const exclBtn = document.querySelector('[data-excl-toggle-btn]');
    const exclBtnLabel = document.querySelector('[data-excl-toggle-label]');
    const exclFocusedSpeed = document.querySelector('[data-excl-focused-speed]');
    const exclBgNoise = document.querySelector('[data-excl-bg-noise]');
    const exclPingImpact = document.querySelector('[data-excl-ping-impact]');

    if (exclSublayer) {
      exclSublayer.textContent = STATE.exclusive
        ? `WFP Sublayer ENGAGED · Only ${focusApp.name} + Allow-List permitted`
        : 'Sublayer standby · All apps permitted';
    }
    if (exclPill) {
      exclPill.textContent = STATE.exclusive ? 'ENGAGED' : 'STANDBY';
      exclPill.classList.toggle('is-live', STATE.exclusive);
    }
    if (exclBox) exclBox.classList.toggle('is-engaged', STATE.exclusive);
    if (exclTitle) {
      exclTitle.textContent = STATE.exclusive
        ? `${focusApp.name} has dedicated priority`
        : `Ready to focus ${focusApp.name}`;
    }
    if (exclMeta) {
      exclMeta.textContent = STATE.exclusive
        ? `${blockedCount} background apps dropped to 0 B/s · Dynamic session active`
        : 'Cuts background traffic to 0 B/s · Auto-restores on exit';
    }
    if (exclBtn) {
      exclBtn.classList.toggle('is-engaged', STATE.exclusive);
      exclBtn.setAttribute('aria-pressed', String(STATE.exclusive));
    }
    if (exclBtnLabel) {
      exclBtnLabel.textContent = STATE.exclusive ? 'Disengage Exclusive Mode' : 'Engage Exclusive Mode';
    }

    let bgNoiseMbps = 0;
    APP_IDS.forEach((id) => {
      if (id !== STATE.focusTarget) {
        bgNoiseMbps += STATE.apps[id].down + STATE.apps[id].up;
      }
    });
    if (exclFocusedSpeed) exclFocusedSpeed.textContent = formatRate(focusApp.down + focusApp.up);
    if (exclBgNoise) exclBgNoise.textContent = STATE.exclusive && bgNoiseMbps < 0.1 ? '0 B/s' : formatRate(bgNoiseMbps);
    if (exclPingImpact) {
      exclPingImpact.textContent = STATE.exclusive
        ? `${STATE.pingMs.toFixed(1)} ms (-7.6 ms)`
        : `${STATE.pingMs.toFixed(1)} ms`;
    }

    document.querySelectorAll('[data-excl-target]').forEach((chip) => {
      const match = chip.getAttribute('data-excl-target') === STATE.focusTarget;
      chip.classList.toggle('is-selected', match);
      chip.setAttribute('aria-checked', String(match));
    });

    APP_IDS.forEach((id) => {
      const row = document.querySelector(`[data-allow-row="${id}"]`);
      const input = document.querySelector(`[data-allow-toggle="${id}"]`);
      const isTarget = id === STATE.focusTarget;
      if (row) row.classList.toggle('is-target-locked', isTarget);
      if (input) {
        input.checked = isTarget ? true : STATE.apps[id].exempt;
        input.disabled = isTarget;
      }
    });

    // 6. Packet Engine header, hub, NIC readouts & caption
    const pktLed = document.querySelector('[data-packet-led]');
    const pktModePill = document.querySelector('[data-packet-mode-pill]');
    const pktExclBtn = document.querySelector('[data-packet-exclusive-btn]');
    const pktExclLabel = document.querySelector('[data-packet-exclusive-label]');
    const pktHub = document.querySelector('[data-pkt-node="hub-wfp"]');
    const pktHubMeta = document.querySelector('[data-pkt-hub-meta]');
    const pktCaption = document.querySelector('[data-packet-caption]');
    const nicDown = document.querySelector('[data-nic-down]');
    const nicUp = document.querySelector('[data-nic-up]');
    const nicPing = document.querySelector('[data-nic-ping]');

    if (pktLed) pktLed.classList.toggle('is-exclusive', STATE.exclusive);
    if (pktModePill) {
      pktModePill.classList.toggle('is-exclusive', STATE.exclusive);
      pktModePill.textContent = STATE.exclusive
        ? `Exclusive Lockdown · ${focusApp.name} prioritized`
        : `Normal Routing · ${activeCount} apps flowing`;
    }
    if (pktExclBtn) {
      pktExclBtn.classList.toggle('is-engaged', STATE.exclusive);
      pktExclBtn.setAttribute('aria-pressed', String(STATE.exclusive));
    }
    if (pktExclLabel) {
      pktExclLabel.textContent = STATE.exclusive ? 'Disengage Exclusive' : 'Engage Exclusive Mode';
    }
    if (pktHub) {
      pktHub.classList.toggle('is-exclusive', STATE.exclusive);
      pktHub.setAttribute('aria-pressed', String(STATE.exclusive));
    }
    if (pktHubMeta) {
      pktHubMeta.textContent = STATE.exclusive
        ? `ALE BLOCK active · ${blockedCount} severed`
        : 'Kernel Sublayer · ETW Telemetry';
    }
    if (nicDown) nicDown.textContent = formatRate(STATE.liveDown);
    if (nicUp) nicUp.textContent = formatRate(STATE.liveUp);
    if (nicPing) nicPing.textContent = `${STATE.pingMs.toFixed(1)} ms`;

    if (pktCaption) {
      if (STATE.exclusive) {
        const exemptNames = APP_IDS.filter((id) => getAppStatus(id) === 'exempt').map((id) => STATE.apps[id].name);
        const allowStr = exemptNames.length ? ` (+ Allow-List: ${exemptNames.join(', ')})` : '';
        pktCaption.textContent = `WFP Exclusive Mode is engaged: ${focusApp.name}${allowStr} gets a dedicated high-velocity lane while ${blockedCount} background apps are severed to 0 B/s.`;
      } else {
        pktCaption.textContent =
          blockedCount > 0
            ? `${activeCount} processes flowing through the NIC while ${blockedCount} app(s) are manually blocked at the WFP sublayer.`
            : `All ${activeCount} processes share the physical NIC. Engage Exclusive Mode to sever background noise and dedicate full bandwidth to ${focusApp.name}.`;
      }
    }

    // 7. Notify reactive WebGL shader
    if (window.__bxShader) {
      window.__bxShader.setExclusive(STATE.exclusive);
      const normEnergy = Math.min(1.2, 0.18 + (STATE.liveDown / 420) * 0.65);
      window.__bxShader.setEnergy(normEnergy);
    }

    renderPacketDiagramCables();
  }

  // =========================================================================
  // INTERACTIVE ACTIONS (FOCUS, BLOCK, EXCLUSIVE MODE, ALLOW-LIST, SPEED TEST)
  // =========================================================================
  function toggleExclusiveMode(forceVal) {
    const next = typeof forceVal === 'boolean' ? forceVal : !STATE.exclusive;
    STATE.exclusive = next;
    const focusName = STATE.apps[STATE.focusTarget].name;
    showConsoleToast(
      next
        ? `WFP Exclusive Mode engaged — focusing ${focusName}`
        : 'Exclusive Mode disengaged — all Windows apps restored',
    );
    stepTelemetryOnce();
    syncAllUI();
    renderLiveChart();
  }

  function focusAppAndEngage(appId, switchToExclusiveTab = true) {
    if (!STATE.apps[appId]) return;
    STATE.focusTarget = appId;
    STATE.apps[appId].blocked = false;
    STATE.exclusive = true;
    if (switchToExclusiveTab) {
      setWorkspace('exclusive');
    }
    showConsoleToast(`Focused ${STATE.apps[appId].name} — background noise cut to 0 B/s`);
    stepTelemetryOnce();
    syncAllUI();
    renderLiveChart();
  }

  function initConsoleAndPacketActions() {
    // Topbar quick exclusive toggle
    const quickExclBtn = document.querySelector('[data-bx-quick-exclusive]');
    if (quickExclBtn) {
      quickExclBtn.addEventListener('click', () => toggleExclusiveMode());
    }

    // Exclusive Mode view engage button
    const exclBtn = document.querySelector('[data-excl-toggle-btn]');
    if (exclBtn) {
      exclBtn.addEventListener('click', () => toggleExclusiveMode());
    }

    // Packet Engine header engage button & center hub
    const pktExclBtn = document.querySelector('[data-packet-exclusive-btn]');
    if (pktExclBtn) {
      pktExclBtn.addEventListener('click', () => toggleExclusiveMode());
    }
    const pktHub = document.querySelector('[data-pkt-node="hub-wfp"]');
    if (pktHub) {
      pktHub.addEventListener('click', () => toggleExclusiveMode());
    }

    // Target app picker chips inside Exclusive Mode
    document.querySelectorAll('[data-excl-target]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const id = chip.getAttribute('data-excl-target');
        if (!STATE.apps[id]) return;
        STATE.focusTarget = id;
        STATE.apps[id].blocked = false;
        showConsoleToast(`Exclusive target set to ${STATE.apps[id].name}`);
        pulseShader(0.45);
        stepTelemetryOnce();
        syncAllUI();
        renderLiveChart();
      });
    });

    // Allow-list toggles
    document.querySelectorAll('[data-allow-toggle]').forEach((input) => {
      input.addEventListener('change', () => {
        const id = input.getAttribute('data-allow-toggle');
        if (!STATE.apps[id] || id === STATE.focusTarget) return;
        STATE.apps[id].exempt = input.checked;
        if (input.checked) STATE.apps[id].blocked = false;
        showConsoleToast(
          input.checked
            ? `${STATE.apps[id].name} added to Exclusive Allow-List`
            : `${STATE.apps[id].name} removed from Allow-List`,
        );
        pulseShader(0.35);
        stepTelemetryOnce();
        syncAllUI();
        renderLiveChart();
      });
    });

    // Applications view: Focus & Block buttons
    document.querySelectorAll('[data-app-focus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-app-focus');
        focusAppAndEngage(id, true);
      });
    });

    document.querySelectorAll('[data-app-block]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-app-block');
        const app = STATE.apps[id];
        if (!app) return;
        if (STATE.exclusive && id === STATE.focusTarget) {
          STATE.exclusive = false;
          app.blocked = true;
          showConsoleToast(`Blocked ${app.name} and disengaged Exclusive Mode`);
        } else {
          app.blocked = !app.blocked;
          showConsoleToast(app.blocked ? `Blocked ${app.name} via WFP ALE` : `Unblocked ${app.name}`);
        }
        pulseShader(0.42);
        stepTelemetryOnce();
        syncAllUI();
        renderLiveChart();
      });
    });

    const unblockAllBtn = document.querySelector('[data-apps-unblock-all]');
    if (unblockAllBtn) {
      unblockAllBtn.addEventListener('click', () => {
        STATE.exclusive = false;
        APP_IDS.forEach((id) => {
          STATE.apps[id].blocked = false;
        });
        showConsoleToast('All applications restored to normal routing');
        pulseShader(0.35);
        stepTelemetryOnce();
        syncAllUI();
        renderLiveChart();
      });
    }

    // Packet Engine interactive left app nodes
    APP_IDS.forEach((id) => {
      const node = document.querySelector(`[data-pkt-node="${id}"]`);
      if (!node) return;
      node.addEventListener('click', () => {
        const app = STATE.apps[id];
        if (!app) return;
        if (STATE.exclusive) {
          if (STATE.focusTarget !== id) {
            STATE.focusTarget = id;
            app.blocked = false;
            showConsoleToast(`Exclusive target switched to ${app.name}`);
          } else {
            toggleExclusiveMode(false);
            return;
          }
        } else {
          app.blocked = !app.blocked;
          showConsoleToast(app.blocked ? `Severed ${app.name} via WFP sublayer` : `Restored ${app.name} traffic`);
        }
        pulseShader(0.5);
        stepTelemetryOnce();
        syncAllUI();
        renderLiveChart();
      });
    });

    // Net Checker ICMP Probe button
    const probeBtn = document.querySelector('[data-net-ping-btn]');
    if (probeBtn) {
      probeBtn.addEventListener('click', () => {
        const basePing = STATE.exclusive ? 10.6 : 17.8;
        STATE.pingMs = +(basePing + (Math.random() - 0.5) * 1.4).toFixed(1);
        STATE.jitterMs = +(STATE.exclusive ? 0.5 + Math.random() * 0.3 : 1.7 + Math.random() * 0.9).toFixed(1);
        STATE.dnsMs = +(3.9 + Math.random() * 1.1).toFixed(1);
        showConsoleToast(`ICMP probe complete: ${STATE.pingMs.toFixed(1)} ms · 0.0% loss`);
        pulseShader(0.4);
        syncAllUI();
      });
    }

    // Working Multi-Stage Radial Speed Test
    initSpeedTest();
  }

  function initSpeedTest() {
    const runBtn = document.querySelector('[data-run-speed-test]');
    const btnLabel = document.querySelector('[data-speed-btn-label]');
    const phaseEl = document.querySelector('[data-speed-phase]');
    const arcEl = document.querySelector('[data-speed-arc]');
    const gaugeValEl = document.querySelector('[data-speed-gauge-val]');
    const gaugeUnitEl = document.querySelector('[data-speed-gauge-unit]');
    const resPingEl = document.querySelector('[data-speed-res-ping]');
    const resDownEl = document.querySelector('[data-speed-res-down]');
    const resUpEl = document.querySelector('[data-speed-res-up]');

    const ARC_LENGTH = 212;

    function updateGaugeVisual(val, unit, ratio) {
      if (gaugeValEl) gaugeValEl.textContent = String(val);
      if (gaugeUnitEl) gaugeUnitEl.textContent = unit;
      if (arcEl) {
        const clamped = Math.max(0.03, Math.min(1, ratio));
        arcEl.style.strokeDashoffset = String((ARC_LENGTH * (1 - clamped)).toFixed(1));
      }
    }

    updateGaugeVisual(482, 'Mbps', 0.64);

    if (!runBtn) return;

    runBtn.addEventListener('click', () => {
      if (STATE.speedTest.running) return;
      STATE.speedTest.running = true;
      runBtn.disabled = true;
      if (btnLabel) btnLabel.textContent = 'Testing...';

      const targetPing = STATE.exclusive ? 10.4 : 14.8;
      const targetDown = STATE.exclusive ? 618.4 : 492.6;
      const targetUp = STATE.exclusive ? 194.2 : 152.8;

      const start = performance.now();
      const D_LAT = 1050;
      const D_DOWN = 2250;
      const D_UP = 1850;
      const TOTAL = D_LAT + D_DOWN + D_UP;

      if (window.__bxShader) {
        window.__bxShader.setSpeedTest(true, 0.92);
      }

      function frame(now) {
        const elapsed = now - start;

        if (elapsed < D_LAT) {
          const p = elapsed / D_LAT;
          const pingNow = targetPing + (1 - p) * 6.5 + Math.sin(elapsed * 0.025) * 0.8;
          STATE.speedTest.phase = 'latency';
          STATE.speedTest.boostDown = 0;
          STATE.speedTest.boostUp = 0;
          if (phaseEl) phaseEl.textContent = 'Phase 1/3 · Probing ICMP Latency';
          updateGaugeVisual(pingNow.toFixed(1), 'ms', 0.18 + p * 0.14);
          if (resPingEl) resPingEl.textContent = `${pingNow.toFixed(1)} ms`;
        } else if (elapsed < D_LAT + D_DOWN) {
          const p = (elapsed - D_LAT) / D_DOWN;
          const eased = 1 - Math.pow(1 - p, 2.3);
          const downNow = targetDown * eased + Math.sin(elapsed * 0.018) * 14 * (1 - p * 0.6);
          STATE.speedTest.phase = 'download';
          STATE.speedTest.boostDown = Math.max(0, downNow * 0.68);
          STATE.speedTest.boostUp = 8;
          if (phaseEl) phaseEl.textContent = 'Phase 2/3 · Multi-Stream Download';
          updateGaugeVisual(Math.round(downNow), 'Mbps', Math.min(1, downNow / 720));
          if (resPingEl) resPingEl.textContent = `${targetPing.toFixed(1)} ms`;
          if (resDownEl) resDownEl.textContent = `${downNow.toFixed(1)} Mbps`;
        } else if (elapsed < TOTAL) {
          const p = (elapsed - D_LAT - D_DOWN) / D_UP;
          const eased = 1 - Math.pow(1 - p, 2.2);
          const upNow = targetUp * eased + Math.cos(elapsed * 0.02) * 7 * (1 - p * 0.5);
          STATE.speedTest.phase = 'upload';
          STATE.speedTest.boostDown = 18;
          STATE.speedTest.boostUp = Math.max(0, upNow * 0.72);
          if (phaseEl) phaseEl.textContent = 'Phase 3/3 · Multi-Stream Upload';
          updateGaugeVisual(Math.round(upNow), 'Mbps', Math.min(1, upNow / 260));
          if (resDownEl) resDownEl.textContent = `${targetDown.toFixed(1)} Mbps`;
          if (resUpEl) resUpEl.textContent = `${upNow.toFixed(1)} Mbps`;
        } else {
          STATE.speedTest.running = false;
          STATE.speedTest.phase = 'done';
          STATE.speedTest.boostDown = 0;
          STATE.speedTest.boostUp = 0;
          runBtn.disabled = false;
          if (btnLabel) btnLabel.textContent = 'Run Speed Test';
          if (phaseEl) phaseEl.textContent = 'Complete · Multi-Stream';
          if (resPingEl) resPingEl.textContent = `${targetPing.toFixed(1)} ms`;
          if (resDownEl) resDownEl.textContent = `${targetDown.toFixed(1)} Mbps`;
          if (resUpEl) resUpEl.textContent = `${targetUp.toFixed(1)} Mbps`;
          updateGaugeVisual(Math.round(targetDown), 'Mbps', Math.min(1, targetDown / 720));
          if (window.__bxShader) {
            window.__bxShader.setSpeedTest(false, 0);
          }
          showConsoleToast(`Speed Test: ${targetDown.toFixed(1)} Mbps ↓ / ${targetUp.toFixed(1)} Mbps ↑ (${targetPing.toFixed(1)} ms)`);
          return;
        }

        requestAnimationFrame(frame);
      }

      requestAnimationFrame(frame);
    });
  }

  // =========================================================================
  // TELEMETRY TICKER (REAL-TIME LIVE SIMULATOR)
  // =========================================================================
  let tickCount = 0;

  function stepTelemetryOnce() {
    tickCount += 1;
    let totalDown = 0;
    let totalUp = 0;
    let bgHeavyActive = false;

    APP_IDS.forEach((id, idx) => {
      const app = STATE.apps[id];
      const status = getAppStatus(id);

      if (status === 'blocked') {
        app.down = 0;
        app.up = 0;
        return;
      }

      const wave = Math.sin(tickCount * 0.45 + idx * 1.7) * 0.14 + (Math.random() - 0.5) * 0.12;
      if (status === 'focused') {
        app.down = Math.max(8, app.focusDown * (1 + wave));
        app.up = Math.max(2, app.focusUp * (1 + wave * 0.8));
      } else {
        app.down = Math.max(0.4, app.baseDown * (1 + wave));
        app.up = Math.max(0.2, app.baseUp * (1 + wave * 0.8));
        if (id === 'winupdate' || id === 'onedrive' || id === 'chrome') {
          bgHeavyActive = true;
        }
      }

      totalDown += app.down;
      totalUp += app.up;
    });

    totalDown += STATE.speedTest.boostDown;
    totalUp += STATE.speedTest.boostUp;

    STATE.liveDown = totalDown;
    STATE.liveUp = totalUp;
    STATE.peakDown = Math.max(STATE.peakDown, totalDown);
    STATE.peakUp = Math.max(STATE.peakUp, totalUp);
    STATE.sessionGb += (totalDown + totalUp) * 0.00008;

    const targetPing = STATE.exclusive ? 10.8 : bgHeavyActive ? 18.6 : 13.4;
    const targetJitter = STATE.exclusive ? 0.6 : bgHeavyActive ? 2.2 : 1.1;
    STATE.pingMs += (targetPing + (Math.random() - 0.5) * 1.1 - STATE.pingMs) * 0.35;
    STATE.jitterMs += (targetJitter + (Math.random() - 0.5) * 0.3 - STATE.jitterMs) * 0.35;
    STATE.dnsMs = Math.max(3.6, Math.min(6.2, STATE.dnsMs + (Math.random() - 0.5) * 0.25));

    downHistory.push(totalDown);
    if (downHistory.length > HISTORY_LEN) downHistory.shift();
    upHistory.push(totalUp);
    if (upHistory.length > HISTORY_LEN) upHistory.shift();
  }

  function startTelemetryLoop() {
    stepTelemetryOnce();
    syncAllUI();
    renderLiveChart();

    if (REDUCED_MOTION) return;

    setInterval(() => {
      if (document.hidden) return;
      stepTelemetryOnce();
      syncAllUI();
      renderLiveChart();
    }, 650);
  }

  // =========================================================================
  // DYNAMIC GITHUB RELEASES FETCHER (STRICT URL VALIDATION + GRACEFUL FALLBACK)
  // =========================================================================
  function isSafeRepoUrl(url) {
    return typeof url === 'string' && url.startsWith(REPO_URL_PREFIX);
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    const mb = bytes / (1024 * 1024);
    return `${mb.toFixed(1)} MB`;
  }

  async function initGitHubReleaseSync() {
    const endpoint = `https://api.github.com/repos/${REPO_SLUG}/releases/latest`;
    try {
      const resp = await fetch(endpoint, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!resp.ok) return;

      const data = await resp.json();
      if (!data || typeof data !== 'object') return;

      const tag = typeof data.tag_name === 'string' && data.tag_name.trim() ? data.tag_name.trim() : FALLBACK_VERSION;
      const assets = Array.isArray(data.assets) ? data.assets : [];

      const exeAsset = assets.find(
        (a) =>
          a &&
          typeof a.name === 'string' &&
          /\.exe$/i.test(a.name) &&
          isSafeRepoUrl(a.browser_download_url),
      );
      const zipAsset = assets.find(
        (a) =>
          a &&
          typeof a.name === 'string' &&
          /\.zip$/i.test(a.name) &&
          isSafeRepoUrl(a.browser_download_url),
      );
      const sumsAsset = assets.find(
        (a) =>
          a &&
          typeof a.name === 'string' &&
          /sha256|sums/i.test(a.name) &&
          isSafeRepoUrl(a.browser_download_url),
      );
      const htmlUrl = isSafeRepoUrl(data.html_url) ? data.html_url : `${REPO_URL_PREFIX}releases/latest`;

      document.querySelectorAll('[data-release-tag]').forEach((el) => {
        el.textContent = tag;
      });

      const primaryUrl = exeAsset ? exeAsset.browser_download_url : htmlUrl;
      document.querySelectorAll('[data-installer-link]').forEach((link) => {
        link.setAttribute('href', primaryUrl);
      });

      const heroLabel = document.querySelector('[data-hero-cta-label]');
      if (heroLabel) {
        heroLabel.textContent = `Download BandwidthX ${tag}`;
      }

      const dlTitle = document.querySelector('[data-download-title]');
      if (dlTitle) {
        dlTitle.textContent = `BandwidthX ${tag} for Windows`;
      }

      const installerLabel = document.querySelector('[data-installer-btn-label]');
      if (installerLabel && exeAsset) {
        const sizeStr = formatBytes(exeAsset.size);
        installerLabel.textContent = sizeStr ? `Download Installer (${sizeStr})` : 'Download Installer (.exe)';
      }

      const portableLink = document.querySelector('[data-portable-link]');
      const portableLabel = document.querySelector('[data-portable-btn-label]');
      if (portableLink && zipAsset) {
        portableLink.setAttribute('href', zipAsset.browser_download_url);
        if (portableLabel) {
          const sizeStr = formatBytes(zipAsset.size);
          portableLabel.textContent = sizeStr ? `Portable ZIP (${sizeStr})` : 'Download Portable ZIP';
        }
      }

      const sumsLink = document.querySelector('[data-sums-link]');
      if (sumsLink && sumsAsset) {
        sumsLink.setAttribute('href', sumsAsset.browser_download_url);
      }

      const metaEl = document.querySelector('[data-download-meta]');
      if (metaEl) {
        const assetName = exeAsset ? exeAsset.name : `BandwidthX ${tag}`;
        metaEl.textContent = `${assetName} · Windows 10 / 11 64-bit · Native WFP + ETW`;
      }
    } catch {
      // Graceful fallback: keep static GitHub Releases links intact
    }
  }

  // =========================================================================
  // SCROLL REVEAL & BOTTOM-RIGHT QUICK ACTION PILL
  // =========================================================================
  function initScrollReveal() {
    const items = Array.from(document.querySelectorAll('.reveal-item'));
    if (!items.length) return;
    if (REDUCED_MOTION || typeof IntersectionObserver === 'undefined') {
      items.forEach((el) => el.classList.add('is-visible'));
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12 },
    );

    items.forEach((el) => observer.observe(el));
  }

  function initCornerActions() {
    const copyBtn = document.querySelector('[data-copy-link]');
    const copyLabel = document.querySelector('[data-copy-link-label]');
    const toast = document.querySelector('[data-corner-toast]');
    const topBtn = document.querySelector('[data-scroll-top]');

    let hideTimer = null;
    function flashCornerToast(msg) {
      if (!toast) return;
      toast.textContent = msg;
      toast.hidden = false;
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        toast.hidden = true;
      }, 2000);
    }

    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        const url = window.location.href;
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(url);
          } else {
            const ta = document.createElement('textarea');
            ta.value = url;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
          }
          if (copyLabel) copyLabel.textContent = 'Copied';
          flashCornerToast('Link copied');
          setTimeout(() => {
            if (copyLabel) copyLabel.textContent = 'Copy link';
          }, 1800);
        } catch {
          flashCornerToast('Copy failed');
        }
      });
    }

    if (topBtn) {
      topBtn.addEventListener('click', () => {
        window.scrollTo({ top: 0, behavior: REDUCED_MOTION ? 'auto' : 'smooth' });
        pulseShader(0.35);
      });
    }
  }

  // =========================================================================
  // BOOTSTRAP
  // =========================================================================
  initScrollProgress();
  initThemeControllers();
  initNavbar();
  initTactilePhysics();
  init3DStageTilt();
  initWorkspaceAndCallouts();
  initConsoleAndPacketActions();
  initScrollReveal();
  initCornerActions();
  initGitHubReleaseSync();
  startTelemetryLoop();

  window.addEventListener('bandwidthx:revealed', () => {
    runAllRefreshes();
    renderLiveChart();
  });

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      runAllRefreshes();
      renderLiveChart();
    });
  }
})();
