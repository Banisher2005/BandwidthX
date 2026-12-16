# BandwidthX

**Real-Time Windows Bandwidth Monitor, Live Net Checker & Kernel WFP Exclusive Focus Utility (`v3.1.0`)**

BandwidthX monitors every incoming and outgoing byte across Windows in real time, runs continuous live latency/jitter/packet-loss/DNS diagnostics alongside a multi-connection streaming speed test, and lets you focus your entire connection into **one priority app** via native Windows Filtering Platform (WFP) Exclusive Mode — wrapped in a Crimson-Obsidian precision desktop console built with **Tauri 2 (Rust)**, **React 18 + TypeScript**, and a privileged **`LocalSystem` Windows service** (`bandwidthx-service.exe`).

---

## Key Features (`v3.1.0`)

### 1. Real-Time Incoming & Outgoing Telemetry (Kernel ETW + Win32 EStats)
- **Kernel ETW Per-Process Counters**: `bandwidthx-service.exe` captures `Microsoft-Windows-Kernel-Network` ETW events for TCP & UDP across IPv4 and IPv6 (with loopback filtering and automatic stale-PID pruning) and serves them over a read-only named pipe (`\\.\pipe\BandwidthX_Telemetry_RO`).
- **Fixed Win32 EStats Fallback**: Uses official 96-byte `TCP_ESTATS_DATA_ROD_v0` + `TcpConnectionEstatsData` fallback when ETW isn't active, and accurately surfaces privilege/service requirements if running non-elevated without the service.
- **Smart Physical Adapter Detection**: Filters out virtual adapters (Hyper-V, WSL, VPN TAP) and loopback by default, with live adapter switching and EMA-smoothed headline rates.

### 2. Live Net Checker & Pro Speed Test
- **Continuous Live Net Health Monitor**: Runs lightweight Win32 ICMP Echo (`IcmpSendEcho`) probes (with async TCP fallback) plus real DNS resolution timing every 3 seconds, tracking **Online / Degraded / Offline** status, live **Ping (ms)**, **Jitter (ms)**, **Packet Loss (%)**, **DNS Latency (ms)**, **Uptime (%)**, and a rolling 30-sample latency sparkline.
- **Multi-Connection Streaming Speed Test**: 1-warmup + 8-probe trimmed-median latency phase, 4-stream time-boxed parallel download, and 4-stream chunked streaming upload with strict HTTP status verification, real-time `speedtest://progress` events, radial speedometer gauge, and instant cancellation.

### 3. Single-App Bandwidth Focus (WFP Exclusive Mode) & App Firewall
- **Focus All Bandwidth Into One App**: Select any running application (automatically protecting multi-process siblings and spawned child processes, e.g., browsers, Electron apps, and game launchers) and optionally keep companion apps on your Allow-List (e.g., Discord, Spotify).
- **Hardened Native WFP ALE Sublayer**: Uses official Win32 WFP data types (`FWP_UINT64`, `FWP_UINT32`, `FWP_UINT16`, `FWP_BYTE_BLOB_TYPE`), dynamic `%SystemRoot%` core OS permits (`System` PID 4, `svchost.exe`, `lsass.exe`, `services.exe`, DNS, DHCPv4/v6, loopback), and isolated filter lifecycles so Exclusive Mode never wipes persistent App Firewall block rules.
- **Fail-Safe Dynamic Sessions**: Attached to `FWPM_SESSION_FLAG_DYNAMIC` handles with automatic exit cleanup and one-click **Emergency Restore**.

### 4. Crimson-Obsidian Desktop Console & Vercel Showcase Website (`web/`)
- **Precision Crimson-Obsidian & Alabaster-Rose UI**: Hue-locked carbon-obsidian dark mode + WCAG AA light mode, reactive WebGL backdrop, floating glass topbar with spring-animated `SegmentedTabs`, `SpotlightCard` proximity glow, live Throughput Waveform + Top Consumers, restored SQLite **Analytics** (Hourly/Daily/Weekly/Monthly + CSV export), and Windows Services control with in-app confirmation modals.
- **Vercel-Ready Showcase Site (`web/`)**: Zero-framework static bundle (`web/index.html`, `styles.css`, `app.js`, `shader-bg.js`, `preloader.js`, `vercel.json`) with a 3D-tilting interactive BandwidthX console, bi-directionally synced WFP Packet Flow diagram, and dynamic GitHub Releases download hub. Deploy directly to Vercel by setting **Root Directory** to `web`.

---

## Development & Building from Source

### Prerequisites
- Windows 10 / Windows 11 (x64)
- [Rust](https://rustup.rs/) (stable MSVC toolchain)
- [Node.js](https://nodejs.org/) v20+ & npm

### Build & Verification Commands
```powershell
# 1. Install dependencies & verify frontend
npm ci
npm run lint
npm run build
npm test

# 2. Run Rust test suite (52 tests)
cargo test --workspace --exclude bandwidthx-service
cargo test -p bandwidthx-service --bin bandwidthx-service

# 3. Build release binaries
cargo build --release -p bandwidthx-service
New-Item -ItemType Directory -Force src-tauri/resources | Out-Null
Copy-Item target/release/bandwidthx-service.exe src-tauri/resources/bandwidthx-service.exe -Force
cargo build --release -p bandwidthx-app
# Or build NSIS installer:
npx tauri build --bundles nsis
```

---

## Deploying the Showcase Website to Vercel

1. Import `Banisher2005/BandwidthX` in [Vercel](https://vercel.com/new).
2. Set **Framework Preset** to `Other` and **Root Directory** to `web`.
3. Leave Build Command empty (static zero-build output) and deploy — `web/vercel.json` automatically applies strict CSP, security headers, clean URLs, and asset caching.

---

MIT License. See [LICENSE](LICENSE) for details.
