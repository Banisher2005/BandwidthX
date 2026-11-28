# BandwidthX 3.x Overhaul Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transform BandwidthX 3.0 into a low-overhead, accurate, native-feeling Windows 11 network monitor, app firewall, and Exclusive Mode utility across six incremental phases (P1–P6).

**Architecture:** Push-based single-tick telemetry from a serialized `CentralizedTelemetryManager` (1 s visible / 5 s hidden or paused) over Tauri events (`telemetry://snapshot`), rich Windows process metadata + cached PNG icons in `process/identity.rs`, a Fluent Windows 11 UI (Follow System light/dark, `#0078D4`/`#60CDFF` accent, native Mica with solid fallback), real-time `Microsoft-Windows-Kernel-Network` ETW per-PID TCP+UDP counters hosted in `bandwidthx-service.exe` with EStats fallback, removal of unenforced rate-limit claims, and an optional P6 privilege split preserving the elevated Named Pipe DACL.

**Tech Stack:** Rust (`tauri` 2, `windows-sys` 0.59, `tokio`, `rusqlite`, `parking_lot`), TypeScript (strict), React 18, Tailwind CSS 3, `lucide-react`, `recharts`.

**Spec:** [docs/DIAGNOSIS.md](file:///C:/Users/tanu/BandwidthX/docs/DIAGNOSIS.md) + user decisions from 2026-11-29 brainstorming session.

## Global Constraints

- Preserve all existing kernel safety guarantees: `FWPM_SESSION_FLAG_DYNAMIC`, protected Windows services (`RpcSs`, `DcomLaunch`, `BFE`, `mpssvc`, `WinDefend`, `LanmanServer`, `Dnscache`, `Dhcp`, `bandwidthx`, etc.), DNS/DHCP/loopback exemptions, Emergency Restore, and authenticated Named Pipe IPC (`D:(A;;GA;;;BA)(A;;GA;;;SY)` + impersonation + `TokenElevation`).
- TypeScript `strict: true` with zero `any`; Rust `cargo clippy --workspace --all-targets -- -D warnings` clean; zero new external network/analytics calls.
- Keep installer compact; justify any new dependency.
- Do not break existing IPC schema without versioning/additive backward compatibility.
- Omit `AetherFlowHero` and any particle/canvas background effects; document in `docs/COMPONENT_NOTES.md`.
- Design system: Follow System light/dark theme, single Fluent Blue accent (`#0078D4` light / `#60CDFF` dark), native Mica on Windows 11 with solid-surface fallback on Windows 10, `Segoe UI Variable` + `tabular-nums`.
- Reposition product accurately as **Traffic Monitor + App Firewall + Exclusive Mode** (Windows QoS listed as roadmap item only).

## Review Focus

- **Adapter counter wrap, reset, or interface switch:** When `MIB_IF_ROW2::InOctets`/`OutOctets` decreases or selected adapter changes, clamp delta to `0` and rebase baseline so multi-GB/s spikes never appear.
- **Concurrent cache miss / near-zero elapsed clock:** Serialize `sample_fresh()` with a sampling mutex and enforce a minimum `dt >= 0.25s` floor using `Instant` monotonic time.
- **Inaccessible / protected PIDs (`OpenProcess` returns `NULL`):** Never fabricate `C:\Windows\System32\process_{pid}.exe`; surface empty `exe_path` + protected badge and disable Block/Terminate safely.
- **Stale named ETW trace session on service crash/restart:** Explicitly invoke `ControlTraceW(..., EVENT_TRACE_CONTROL_STOP)` on `"BandwidthX_Kernel_Network"` at service startup and clean exit before calling `StartTraceW`.
- **Service offline or unprivileged UI mutating action:** Never fail silently; expose `"Service Offline"` banner with a `"Start Service"` action, and never weaken the mutating Named Pipe DACL.

---

## Phase 1 (P1): Telemetry Stability, Event Push, Visibility Throttling & Idle CPU/RAM Reduction

### Task 1.1: Virtual Adapter Filtering, Adapter Selection, Monotonic Delta Math & Cumulative Byte Fix

**Files:**
- Modify: `crates/common/src/lib.rs`
- Modify: `src-tauri/src/network/iphelper.rs`
- Modify: `src-tauri/src/process/manager.rs`
- Test: `src-tauri/src/network/iphelper.rs` (inline `#[cfg(test)]`) & `src-tauri/tests/backend_tests.rs`

**Interfaces:**
- Produces `NetworkAdapterInfo { pub luid: u64, pub alias: String, pub description: String, pub adapter_type: String, pub is_virtual: bool, pub is_connected: bool, pub in_octets: u64, pub out_octets: u64 }` in `crates/common/src/lib.rs`.
- Produces `is_virtual_adapter(if_type: u32, alias: &str, description: &str) -> bool`
- Produces `compute_rate_bps(prev_bytes: u64, curr_bytes: u64, elapsed_secs: f64) -> Option<u64>`
- Produces `compute_ema(prev_ema: f64, raw_bps: u64, alpha: f64) -> u64`
- Produces `NetworkTelemetryEngine::list_adapters(&self) -> Vec<NetworkAdapterInfo>`
- Produces `NetworkTelemetryEngine::set_selected_adapter(&self, adapter: &str)`
- Produces `NetworkTelemetryEngine::poll_global_stats_with_sockets(&self) -> (GlobalNetworkStats, HashMap<u32, Vec<SocketInfo>>, HashMap<u32, PidTrafficSample>)` where `PidTrafficSample { pub down_bps: u64, pub up_bps: u64, pub down_delta_bytes: u64, pub up_delta_bytes: u64 }`.

- [ ] **Step 1: Write failing unit tests for delta math, EMA smoothing, and virtual adapter detection**
  Add tests in `src-tauri/src/network/iphelper.rs` (`mod tests`):
  - `test_compute_rate_bps_normal_wrap_and_short_dt`: assert `compute_rate_bps(1000, 3000, 1.0) == Some(2000)`, `compute_rate_bps(5000, 100, 1.0) == Some(0)` (wrap/reset clamps to 0), `compute_rate_bps(100, 200, 0.05) == None` (too short dt ignored).
  - `test_compute_ema_smoothing`: assert `compute_ema(1000.0, 2000, 0.3) == 1300`.
  - `test_is_virtual_adapter_filters_hyperv_wsl_vpn`: assert `is_virtual_adapter(6, "vEthernet (WSL)", "Hyper-V Virtual Ethernet Adapter") == true`, `is_virtual_adapter(131, "Local Area Connection", "Tunnel") == true`, `is_virtual_adapter(71, "Wi-Fi", "Intel(R) Wi-Fi 6E AX211") == false`.

- [ ] **Step 2: Run tests to verify they fail**
  Run: `cargo test -p bandwidthx-app --lib iphelper::tests`
  Expected: FAIL (functions not defined).

- [ ] **Step 3: Implement `NetworkAdapterInfo` and `iphelper.rs` / `manager.rs` refactoring**
  - Add `NetworkAdapterInfo` to `crates/common/src/lib.rs`.
  - Implement `is_virtual_adapter`, `compute_rate_bps`, `compute_ema`, `list_adapters`, `set_selected_adapter` (rebasing `last_in_bytes`, `last_out_bytes`, `last_sample_time` when the active adapter LUID changes!), and single-pass `poll_global_stats_with_sockets` (eliminating the duplicate `get_sockets_by_pid` call and avoiding redundant `SetPerTcpConnectionEStats` calls for sockets already in `socket_estats_cache`).
  - Update `ProcessManager::get_processes_with_network` to add `down_delta_bytes` / `up_delta_bytes` (actual bytes transferred, NOT `bytes/sec`) to `tracked.total_download` / `tracked.total_upload`, and skip `get_process_identity(pid)` for zero-socket PIDs (`socket_count == 0 && !is_exclusive && !is_blocked`).

- [ ] **Step 4: Run tests to verify they pass**
  Run: `cargo test -p bandwidthx-app --lib iphelper::tests`
  Expected: PASS.

- [ ] **Step 5: Commit**
  `git commit -m "perf(telemetry): filter virtual adapters, fix cumulative byte math, and serialize socket scans"`

### Task 1.2: Single-Flight Sampling, Background Event Pusher, Visibility Throttling & Batched SQLite Writes

**Files:**
- Modify: `crates/common/src/lib.rs`
- Modify: `src-tauri/src/network/telemetry.rs`
- Modify: `src-tauri/src/storage/db.rs`
- Modify: `src-tauri/src/commands/mod.rs`
- Modify: `src-tauri/src/lib.rs`

**Interfaces:**
- Produces `TelemetrySnapshotPayload` (serializable struct emitted via Tauri event `"telemetry://snapshot"`): `{ pub stats: GlobalNetworkStats, pub smoothed_download_bps: u64, pub smoothed_upload_bps: u64, pub processes: Vec<ProcessNetworkInfo>, pub exclusive_state: ExclusiveModeState, pub service_status: ServiceStatus, pub rules: Vec<NetworkRule>, pub telemetry_source: String }`.
- Produces Tauri commands: `get_telemetry_snapshot`, `set_telemetry_subscription(subscribed: bool, visible: bool)`, `list_network_adapters`, `get_settings`, `save_settings`.
- Produces `Database::get_all_settings(&self) -> Result<HashMap<String, String>>`, `Database::set_setting(&self, key: &str, value: &str) -> Result<()>`, `Database::log_analytics_batch(&self, entries: &[(String, String, u64, u64)]) -> Result<()>`.

- [ ] **Step 1: Write failing tests for SQLite settings persistence and batched analytics writes**
  Add tests in `src-tauri/tests/backend_tests.rs`:
  - `test_sqlite_settings_persistence`: save `selected_adapter = "Wi-Fi"`, `monitoring_interval_ms = "1000"`, `theme = "system"` and assert roundtrip retrieval.
  - `test_sqlite_analytics_batch`: insert 3 entries in one transaction via `log_analytics_batch` and assert `get_analytics("hourly")` returns aggregated totals.

- [ ] **Step 2: Run test to verify it fails**
  Run: `cargo test -p bandwidthx-app --test backend_tests test_sqlite_settings_persistence`
  Expected: FAIL.

- [ ] **Step 3: Implement `Database` batch/settings methods, `CentralizedTelemetryManager` sampling mutex + EMA smoothing, and background event loop**
  - Add `sampling_lock: Mutex<()>` + EMA state (`ema_down: Mutex<f64>`, `ema_up: Mutex<f64>`) in `CentralizedTelemetryManager` (`telemetry.rs`). Compute `smoothed_download_bps` / `smoothed_upload_bps` with `alpha = 0.3`; keep raw rates in `stats` for the chart.
  - Implement `Database::get_all_settings`, `set_setting`, and transactional `log_analytics_batch` (`db.rs`).
  - Wire real `get_settings` and `save_settings` in `commands/mod.rs` (propagating `selected_adapter` to `telemetry_engine.set_selected_adapter`).
  - Spawn a single Tokio telemetry loop in `lib.rs::setup()` that:
    - Sleeps `1000 ms` when `window_visible && frontend_subscribed`, or `5000 ms` when hidden/minimized (and pauses UI emits when `!frontend_subscribed`).
    - Buffers top process byte deltas in memory and flushes to SQLite via `log_analytics_batch` once every 60 seconds (and on `RunEvent::Exit`).
    - Emits `"telemetry://snapshot"` only when `frontend_subscribed && window_visible`.
    - Updates `window_visible` on `WindowEvent::Focused` / `Moved` / `Resized` / `set_telemetry_subscription`.

- [ ] **Step 4: Run tests and verify compilation**
  Run: `cargo test --workspace --exclude bandwidthx-service`
  Expected: PASS.

- [ ] **Step 5: Commit**
  `git commit -m "perf(backend): push single-flight telemetry events, throttle hidden ticks, and batch SQLite analytics"`

### Task 1.3: Frontend Event Subscription, Unit Hysteresis, Tabular Numerals & Removal of Heavy Blur/Pulse

**Files:**
- Modify: `src/utils/format.ts`
- Modify: `src/index.css`
- Modify: `src/types/index.ts`
- Modify: `src/services/api.ts`
- Modify: `src/App.tsx`
- Modify: `src/components/layout/Header.tsx`
- Modify: `src/components/layout/Sidebar.tsx`
- Modify: `src/components/layout/StatusBar.tsx`
- Modify: `src/components/dashboard/NetworkPage.tsx`
- Modify: `src/components/applications/ApplicationsPage.tsx`
- Modify: `src/components/settings/SettingsPage.tsx`

**Interfaces:**
- Produces `formatSpeedWithHysteresis(bytesPerSec: number, prevUnitIndex: number, decimals?: number): { text: string; value: string; unit: string; unitIndex: number }` in `src/utils/format.ts` (15% hysteresis band: only step down when `< 0.85 * 1024^i`, step up when `>= 1.15 * 1024^(i+1)`).
- Consumes `"telemetry://snapshot"` Tauri event in `App.tsx`, with `document.visibilitychange` calling `api.setTelemetrySubscription`.

- [ ] **Step 1: Add unit hysteresis & tabular utilities and verify TS compilation**
  - Implement `formatSpeedWithHysteresis` in `src/utils/format.ts`.
  - Add `tabular-nums` helper styling and strip `backdrop-filter: blur(...)` from `src/index.css`; remove `animate-pulse`, `animate-ping`, and `animate-bounce` classes across `StatusBar.tsx`, `Header.tsx`, `Sidebar.tsx`, `NetworkPage.tsx`, `ApplicationsPage.tsx`, `WindowsServicesPage.tsx`, `App.tsx`.
  - Replace `App.tsx` 5-call `setInterval` polling with a single `listen('telemetry://snapshot', ...)` subscription + initial `api.getTelemetrySnapshot()` + `visibilitychange` hook (keeping browser preview interval fallback only when `!isTauri`).
  - Display `smoothed_download_bps` / `smoothed_upload_bps` with hysteresis for headline numbers, and pass raw `stats.download_speed_bps` / `stats.upload_speed_bps` to the 60 s chart.
  - Add adapter selector dropdown in `SettingsPage.tsx` backed by `api.listNetworkAdapters()`.
  - Memoize process rows in `ApplicationsPage.tsx` (`React.memo`).

- [ ] **Step 2: Build frontend & backend and run tests**
  Run: `npm run build && cargo test --workspace --exclude bandwidthx-service`
  Expected: `tsc` and `vite build` exit 0; all Rust tests PASS.

- [ ] **Step 3: Build release installer/binaries & re-measure idle CPU/RAM**
  Run release binaries and measure live idle CPU/RAM across 3+ samples with `Win32_PerfFormattedData_PerfProc_Process` to compare against Section 0 baseline (`0.83%–1.67%` CPU, `~498 MB` WS).

- [ ] **Step 4: Commit**
  `git commit -m "perf(ui): subscribe to pushed telemetry events, add unit hysteresis, and eliminate blur/pulse idle overhead"`

---

## Phase 2 (P2): Process Identification, Icons, Grouping & Filtering

### Task 2.1: Create `src-tauri/src/process/identity.rs` (Version Info, Icons, SCM Services, UWP, Authenticode)

**Files:**
- Create: `src-tauri/src/process/identity.rs`
- Modify: `src-tauri/Cargo.toml` (add `Win32_Storage_FileSystem` version APIs / `Win32_Security_WinTrust` / `Win32_Graphics_Gdi` features; tiny `png` crate if needed for icon PNG encoding)
- Modify: `crates/common/src/lib.rs` (add `SignatureStatus` + additive fields on `ProcessNetworkInfo`)
- Modify: `src-tauri/src/process/mod.rs` & `src-tauri/src/process/manager.rs`

**Interfaces:**
- Produces `SignatureStatus` enum (`Microsoft`, `Signed`, `Unsigned`, `Unknown`).
- Produces `ResolvedProcessIdentity { pub display_name: String, pub publisher: Option<String>, pub signature_status: SignatureStatus, pub icon_data_url: Option<String>, pub hosted_services: Vec<String>, pub package_name: Option<String>, pub is_protected: bool }`.
- Produces `ProcessIdentityResolver::resolve(&self, pid: u32, exe_path: &str, raw_name: &str) -> ResolvedProcessIdentity`.

- [ ] **Step 1: Write failing unit tests for `ProcessIdentityResolver` (version parsing, `svchost` label formatting, protected-process detection, no fake paths)**
- [ ] **Step 2: Run test to verify failure** (`cargo test -p bandwidthx-app --lib identity::tests`).
- [ ] **Step 3: Implement `identity.rs` and update `manager.rs`**
  - Remove `format!("C:\\Windows\\System32\\process_{}.exe", pid)` fallback in `manager.rs` (use `""` and mark `is_protected = true`).
  - Implement `GetFileVersionInfoW` / `VerQueryValueW` (`FileDescription`, `ProductName`, `CompanyName`).
  - Implement `SHGetFileInfoW` / `ExtractIconExW` -> 32x32 PNG data URL cached in memory and `%LOCALAPPDATA%\BandwidthX\icon-cache\` by `(exe_path, mtime)`.
  - Implement `svchost.exe` hosted-service lookup via `EnumServicesStatusExW` (10 s TTL cache).
  - Implement UWP package resolution (`GetPackageFullName` + `PackageIdFromFullName` / `ApplicationFrameHost` fallback).
  - Implement `WinVerifyTrust` Authenticode check (`Microsoft` vs `Signed` vs `Unsigned`).
- [ ] **Step 4: Run tests + verify against 20 live running Windows processes** (`cargo test -p bandwidthx-app`).
- [ ] **Step 5: Commit** (`git commit -m "feat(process): add rich Windows process identity, icon cache, svchost services, UWP, and signature status"`).

### Task 2.2: Application Grouping, Virtualized/Memoized Table, Search, Sort & Filter

**Files:**
- Modify: `src/types/index.ts`
- Modify: `src/components/applications/ApplicationsPage.tsx`
- Modify: `src/components/dashboard/OverviewPage.tsx` (if retained) / `NetworkPage.tsx`

- [ ] **Step 1: Add pure `groupProcessesByApp` utility + unit/type checks** (group multi-process apps by normalized `exe_path` or `package_name`, keeping distinct `svchost` service hosts distinct; aggregate speeds, totals, socket counts).
- [ ] **Step 2: Render expandable grouped rows with PNG icon (fallback generic icon), publisher/signature badge, protected indicator (disabled Block/Terminate), path tooltip on hover, search, sort (`speed`, `total`, `name`, `connections`), `"Network active only"` filter, and windowed/virtualized rendering for >50 rows.**
- [ ] **Step 3: Build & verify (`npm run build && cargo test --workspace --exclude bandwidthx-service`).**
- [ ] **Step 4: Commit** (`git commit -m "feat(ui): group multi-process apps with icons, signature badges, and active filtering"`).

---

## Phase 3 (P3): Native Windows 11 / Fluent Redesign & Exclusive Mode UX

### Task 3.1: Fluent Design Tokens, Follow-System Light/Dark & Native Mica Window Effect

**Files:**
- Modify: `tailwind.config.js`, `src/index.css`, `index.html`
- Modify: `src-tauri/tauri.conf.json`, `src-tauri/src/lib.rs`
- Modify: `src/components/layout/{Header,Sidebar,StatusBar}.tsx`
- Modify: `src/components/settings/SettingsPage.tsx`

- [ ] **Step 1: Define CSS variables for Light (`#F3F3F3`/`#FFFFFF`, accent `#0078D4`) and Dark (`#202020`/`#2B2B2B`, accent `#60CDFF`), semantic status colors (`success`, `warning`, `danger`), 4/8 px spacing, `Segoe UI Variable`, and `prefers-reduced-motion` rules.**
- [ ] **Step 2: Wire Tauri 2 native `Effect::Mica` on Windows 11 with solid-surface fallback on Windows 10, plus `"system" | "light" | "dark"` theme selector in `SettingsPage` and `App.tsx`.**
- [ ] **Step 3: Refactor `Header`, `Sidebar`, and `StatusBar` to dense, clean Fluent layout with consistent `lucide-react` stroke icons, `aria-label`s, visible `focus-visible` rings, and zero gradients/blobs/marketing copy.**
- [ ] **Step 4: Build & verify (`npm run build && cargo clippy --workspace --all-targets`).**
- [ ] **Step 5: Commit** (`git commit -m "style(ui): apply Windows 11 Fluent design tokens, light/dark system theme, and Mica effect"`).

### Task 3.2: Fluent Page Layouts & Exclusive Mode Confirmation + Allow-List UX

**Files:**
- Modify: `src/components/dashboard/NetworkPage.tsx`
- Modify: `src/components/applications/ApplicationsPage.tsx`
- Modify: `src/components/services/WindowsServicesPage.tsx`
- Modify: `src/components/exclusive/ExclusiveModePage.tsx`
- Modify: `crates/common/src/wfp.rs` (honor custom user exemptions passed in `exemptions: &[String]`)

- [ ] **Step 1: Update `HardenedWfpEngine::enable_exclusive_mode` to add `FWPM_CONDITION_ALE_APP_ID` permit filters (Weight 12) and exempt PIDs for user-configured `exemptions` paths, with a unit test validating exemption parsing.**
- [ ] **Step 2: Redesign `NetworkPage`, `ApplicationsPage`, `WindowsServicesPage`, and `ExclusiveModePage` with dense Fluent tables, plain labels, useful empty states, and keyboard navigation.**
- [ ] **Step 3: Add Exclusive Mode pre-activation confirmation modal (plain-language Allowed vs Blocked summary), editable custom allow-list (persisted in settings), warning banner for VPNs/cloud sync/RDP/anti-cheat, always-visible Emergency Restore button, and IPv6 teardown notice.**
- [ ] **Step 4: Build & test (`npm run build && cargo test --workspace --exclude bandwidthx-service`).**
- [ ] **Step 5: Commit** (`git commit -m "feat(exclusive): add Fluent page layouts, editable allow-list, and confirmation dialog"`).

---

## Phase 4 (P4): ETW Per-Process Telemetry (`Microsoft-Windows-Kernel-Network`)

### Task 4.1: ETW Kernel Network Session in `windows-service`

**Files:**
- Create: `windows-service/src/etw.rs`
- Modify: `windows-service/Cargo.toml` (enable `Win32_System_Diagnostics_Etw` in `windows-sys`)
- Modify: `windows-service/src/main.rs`

**Interfaces:**
- Produces `EtwNetworkCollector::start() -> Result<Arc<Self>, String>`
- Produces `EtwNetworkCollector::stop(&self)`
- Produces `EtwNetworkCollector::snapshot_and_reset_rates(&self) -> HashMap<u32, (u64, u64)>` (cumulative bytes per PID)
- Produces `parse_kernel_network_event(event_id: u16, user_data: &[u8]) -> Option<(u32, u64, bool)>` (returns `(pid, size_bytes, is_inbound)`).

- [ ] **Step 1: Write failing unit tests for `parse_kernel_network_event` (TCPv4/TCPv6/UDPv4/UDPv6 send/recv event layouts).**
- [ ] **Step 2: Run test to verify failure** (`cargo test -p bandwidthx-service --bin bandwidthx-service etw::tests`).
- [ ] **Step 3: Implement `EtwNetworkCollector` using `ControlTraceW` (`EVENT_TRACE_CONTROL_STOP` on `"BandwidthX_Kernel_Network"` at startup & exit), `StartTraceW`, `EnableTraceEx2` (`{7DD42A49-5329-4832-8DFD-43D979153A88}`), `OpenTraceW`, and `ProcessTrace` on a dedicated thread.**
- [ ] **Step 4: Run tests (`cargo test -p bandwidthx-service --bin bandwidthx-service`).**
- [ ] **Step 5: Commit** (`git commit -m "feat(service): add real-time Microsoft-Windows-Kernel-Network ETW collector"`).

### Task 4.2: Wire ETW Counters Over Named Pipe with Automatic EStats Fallback

**Files:**
- Modify: `crates/common/src/lib.rs` (add `PidByteCounter`, `IpcRequest::GetProcessTelemetry`, `IpcResponse::ProcessTelemetry`)
- Modify: `windows-service/src/main.rs`
- Modify: `src-tauri/src/service/client.rs`
- Modify: `src-tauri/src/network/telemetry.rs`
- Modify: `src/components/applications/ApplicationsPage.tsx` (show `"ETW Kernel (TCP+UDP)"` vs `"TCP EStats (UDP unmeasured)"` badge)

- [ ] **Step 1: Add IPC message variants & serialization roundtrip test in `crates/common/src/ipc.rs`.**
- [ ] **Step 2: Handle `GetProcessTelemetry` in `windows-service/src/main.rs` and query via `ServiceClient` in `CentralizedTelemetryManager` with automatic delta-rate calculation and EStats fallback when offline/ETW inactive.**
- [ ] **Step 3: Build workspace & run tests (`cargo test --workspace --exclude bandwidthx-service && cargo test -p bandwidthx-service --bin bandwidthx-service`).**
- [ ] **Step 4: Commit** (`git commit -m "feat(telemetry): integrate ETW per-PID TCP+UDP counters with EStats fallback"`).

---

## Phase 5 (P5): Weakness Cleanup, Edge Cases, Integration Tests, CI & Documentation

### Task 5.1: Remove Unenforced Rate-Limit UI & Handle Edge Cases

**Files:**
- Remove/Refactor: `src/components/rules/RulesPage.tsx` (remove rate-limit options or replace with clean Block/Allow summary)
- Modify: `src/types/index.ts`, `crates/common/src/lib.rs`, `src-tauri/src/storage/db.rs`
- Modify: `src-tauri/src/lib.rs`, `src-tauri/src/commands/mod.rs`
- Modify: `src/components/layout/Header.tsx`, `src/components/exclusive/ExclusiveModePage.tsx`

- [ ] **Step 1: Remove unenforced rate-limit UI/options (retain safe deserialization fallback in `db.rs` for legacy rows).**
- [ ] **Step 2: Add Windows single-instance mutex (`Local\BandwidthX_SingleInstance`) in `lib.rs` that focuses the existing window on duplicate launch.**
- [ ] **Step 3: Add `start_bandwidthx_service` command and `"Start Service"` banner button when `!serviceStatus.is_running`, plus startup stale-WFP verification.**
- [ ] **Step 4: Build & verify (`npm run build && cargo test --workspace --exclude bandwidthx-service`).**
- [ ] **Step 5: Commit** (`git commit -m "chore: remove unenforced rate-limit UI and handle single-instance / offline service edge cases"`).

### Task 5.2: Comprehensive Integration Tests & GitHub Actions CI

**Files:**
- Modify: `crates/common/src/ipc.rs`, `crates/common/src/wfp.rs`
- Modify: `src-tauri/tests/backend_tests.rs`
- Create: `.github/workflows/ci.yml`
- Modify: `.github/workflows/release-windows.yml`
- Create/Update: `.eslintrc.cjs` or `eslint.config.js` + `package.json` lint script

- [ ] **Step 1: Add integration/unit tests covering IPC framing bounds, WFP filter add/remove & `emergency_restore`, service `Protected` classification invariants, delta/EMA/hysteresis math, and identity resolution.**
- [ ] **Step 2: Add `ci.yml` running `npm ci`, `npm run lint`, `npx tsc --noEmit`, `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace --exclude bandwidthx-service`, and `cargo test -p bandwidthx-service --bin bandwidthx-service` (plus elevated WFP/SCM smoke test on `windows-latest`).**
- [ ] **Step 3: Run full local verification (`npx tsc --noEmit`, `cargo clippy`, `cargo test`).**
- [ ] **Step 4: Commit** (`git commit -m "test(ci): expand integration test coverage and add lint/clippy/test CI workflow"`).

### Task 5.3: Security, Component Notes, README & Release Notes

**Files:**
- Create: `SECURITY.md`
- Create: `docs/COMPONENT_NOTES.md`
- Modify: `README.md`
- Modify: `RELEASE_NOTES.md`

- [ ] **Step 1: Write `SECURITY.md` (threat model, pipe DACL `D:(A;;GA;;;BA)(A;;GA;;;SY)`, impersonation/elevation checks, WFP dynamic sessions, code-signing / SmartScreen disclosure).**
- [ ] **Step 2: Write `docs/COMPONENT_NOTES.md` documenting why `AetherFlowHero` was omitted per Section 2.5 and user decision.**
- [ ] **Step 3: Update `README.md` & `RELEASE_NOTES.md` (accurate positioning as Traffic Monitor + App Firewall + Exclusive Mode, QoS roadmap note, repo description/topics suggestion).**
- [ ] **Step 4: Commit** (`git commit -m "docs: add SECURITY.md, COMPONENT_NOTES.md, and update README/RELEASE_NOTES"`).

---

## Phase 6 (P6): Privilege Split (Unprivileged UI + Read-Only Telemetry Channel)

### Task 6.1: Split Read-Only Telemetry Pipe & On-Demand UAC Elevation (or Option A Fallback)

**Files:**
- Modify: `windows-service/src/main.rs`
- Modify: `src-tauri/windows/app.manifest` (`asInvoker`)
- Modify: `src-tauri/src/service/client.rs`
- Modify: `src-tauri/src/commands/mod.rs`
- Modify: `SECURITY.md`

- [ ] **Step 1: Add read-only pipe `\\.\pipe\BandwidthX_Telemetry_RO` in `windows-service/src/main.rs` allowing `AU` (`Authenticated Users`) ONLY for `GetStatus`, `GetExclusiveState`, and `GetProcessTelemetry`, rejecting all mutating `IpcRequest` variants with `403`. Keep `\\.\pipe\BandwidthX_IPC` (`BA` + `SY` + `TokenElevation`) untouched.**
- [ ] **Step 2: Update `app.manifest` to `asInvoker`; implement an elevated action runner (`ShellExecuteW` `"runas"` on `bandwidthx-service.exe` / elevated helper action or `relaunch_elevated`) for mutating actions when UI is unelevated, and write pipe-rejection tests verifying an unprivileged client cannot invoke mutating requests on either pipe.**
- [ ] **Step 3: Test live end-to-end (telemetry, Block/Allow, Exclusive Mode, Emergency Restore, Service Control). If UAC friction or Windows privilege boundary prevents seamless enforcement, document and retain Option A (`requireAdministrator` UI) cleanly in `SECURITY.md`.**
- [ ] **Step 4: Final full build, clippy, tsc, test run, and before/after verification report (CPU/RAM, readout stability, 20-process identity test).**
- [ ] **Step 5: Commit** (`git commit -m "feat(security): implement unprivileged UI read-only telemetry channel and elevated mutating boundary"`).
