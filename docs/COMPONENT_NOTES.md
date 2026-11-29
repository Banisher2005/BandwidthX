# UI Component & Design Notes

This document records the frontend architecture decisions for the BandwidthX 3.x Windows 11 Fluent redesign.

---

## 1. Intentional Omission of `AetherFlowHero`

Per user design decision and the `<1%` idle CPU budget, `AetherFlowHero` and all decorative canvas/particle/shader/glow animations have been **intentionally omitted**:

- **No continuous `requestAnimationFrame` loops or particle canvases**: Eliminates idle GPU/CPU wakeups when viewing the dashboard.
- **No expensive `backdrop-filter: blur(...)` layers or `animate-pulse` / `animate-ping` animations**: Keeps WebView2 compositing minimal (`0.0%`–`0.5%` CPU at idle) while relying on native OS composition.
- **Utility-first Fluent layout**: Prioritizes crisp `tabular-nums` throughput readouts, dense data tables, and immediate visibility of active adapter metrics.

---

## 2. Architecture Overview

| Concern | Implementation |
| :--- | :--- |
| **Window Surface & Theme** | `src-tauri/tauri.conf.json` enables `"transparent": true`; `src-tauri/src/lib.rs` applies Windows 11 native `Effect::Mica` (`windows_version >= Win11`), exposing `get_mica_active` and `set_app_theme` (`system` / `light` / `dark`). Windows 10 and fallback WebViews render solid Fluent surfaces via `[data-mica="false"]` CSS variables in `src/index.css`. |
| **Color Tokens** | Single Fluent Blue accent (`#0078D4` Light / `#60CDFF` Dark) with semantic status tokens (`success`, `warning`, `danger`) only for real states (Connected, Standard User / Offline, Blocked / Protected). |
| **Data Flow & Hysteresis** | `App.tsx` subscribes to batched `telemetry://snapshot` events pushed at `1 s` when visible (slowed to `5 s` when hidden/minimized). Display unit hysteresis (`formatSpeedWithHysteresis`, ±15% band around `1024` thresholds) is computed in `applySnapshot` callbacks and passed cleanly to `NetworkPage.tsx` so render remains pure. |
| **Props & Component Boundaries** | `NetworkPage`, `ApplicationsPage`, `ExclusiveModePage`, `WindowsServicesPage`, and `SettingsPage` receive state and callbacks as typed React props (`strict: true`, zero `any`). Pure transforms live in `src/utils/format.ts` and `src/utils/grouping.ts`. |
| **Assets & Process Icons** | Navigation and controls use crisp Lucide icons; running apps render native Win32 EXE icons extracted once and cached as PNG data URLs in `%LOCALAPPDATA%\BandwidthX\icon-cache\`. No external font CDNs or network image fetches are used. |
| **Table Virtualization & Responsiveness** | `ApplicationsPage.tsx` groups processes via `groupProcessesByApp`, supports search, sort, and *"Network active only"* filtering, and virtualizes long grouped tables on scroll. Layout adapts cleanly from `1100x760` desktop windows down to narrow split panes. |
