# BandwidthX 3.0 — System Diagnosis (Section 0)

**Date:** 2026-11-29  
**Baseline:** `main` (BandwidthX 3.0.0)  
**Scope:** Read-only audit of telemetry, process identification, UI/UX rendering, IPC, and live runtime resource usage.

---

## (a) How Telemetry Is Sampled and How It Reaches the UI (Poll vs Event)

- **Transport Model:** Pure **polling** via Tauri `invoke()` commands (`src/App.tsx:98-144`, `src/services/api.ts:22-36`). No Tauri push events (`app_handle.emit(...)`) exist.
- **Polling Cadence:** `App.tsx:135-144` runs a `setInterval` every `settings.monitoring_interval_ms || 1000` ms (**1,000 ms** default).
- **Per-Tick IPC Fan-Out:** Each tick fires **5 concurrent `invoke()` calls** via `Promise.all` (`src/App.tsx:100-106`):
  1. `get_global_network_stats`
  2. `get_process_network_list`
  3. `get_exclusive_mode_state` (opens a Named Pipe connection to `\\.\pipe\BandwidthX_IPC` via `tokio::task::block_in_place` + `block_on`)
  4. `get_service_status` (opens a second Named Pipe connection every tick)
  5. `get_rules` (queries SQLite every tick, even though rules only change on user mutation)
- **Cache Miss & Redundant Work:**
  - `CentralizedTelemetryManager::get_snapshot` (`src-tauri/src/network/telemetry.rs:34-53`) caches a `TelemetrySnapshot` for **800 ms** (`Duration::from_millis(800)`). Because the UI polls every `1000 ms`, the cache is expired on virtually every tick.
  - Worse, `get_snapshot` uses `RwLock::read()` without serializing `sample_fresh()`. When `get_global_network_stats` and `get_process_network_list` arrive concurrently in `Promise.all` on an expired cache, **both** can enter `sample_fresh()` simultaneously, racing on `NetworkTelemetryEngine` mutexes.
  - Inside `sample_fresh()` (`telemetry.rs:62-64`), `poll_global_stats()` calls `get_active_socket_counts()` → `get_sockets_by_pid()` (`iphelper.rs:196, 560`), and then `sample_fresh()` calls `get_sockets_by_pid()` a **second time** (`telemetry.rs:63`), in addition to `sample_estats_traffic()` already scanning IPv4/IPv6 TCP tables (`iphelper.rs:228-415`).
  - `get_process_network_list` (`commands/mod.rs:51-56`) writes up to 3 `INSERT INTO analytics` rows to SQLite on **every 1-second poll**.

---

## (b) What Happens When the Window Is Hidden or Minimized

- **No throttling or pause occurs.**
- Neither `src/App.tsx` (no `document.visibilitychange`, `blur`, or Tauri window event listeners) nor `src-tauri/src/lib.rs` monitors visibility, minimize, or tray state.
- The 1-second `Promise.all` polling loop, Named Pipe queries, SQLite writes, React state updates, and Recharts SVG re-renders continue at full cadence even while minimized or covered.
- Additionally, `src-tauri/Cargo.toml` enables the `tray-icon` feature and `SettingsPage.tsx:173` exposes a *"Start Minimized to System Tray"* checkbox, but no system tray is wired in `lib.rs`, and `get_settings` / `save_settings` in `commands/mod.rs:171-188` are hardcoded stubs that do not persist to the SQLite `settings` table.

---

## (c) How Process Names and Identities Are Resolved

- **Process Enumeration (`src-tauri/src/process/manager.rs:44-71`):** Uses `CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)` + `Process32FirstW`/`Process32NextW`, reading only `PROCESSENTRY32W::szExeFile` (raw executable filename such as `chrome.exe`, `svchost.exe`, `ApplicationFrameHost.exe`).
- **Path & Creation Time (`manager.rs:160-201`):** Opens each process with `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)` and calls `QueryFullProcessImageNameW` + `GetProcessTimes`.
- **Identified Gaps:**
  1. **Wasted handles per tick:** `get_processes_with_network()` calls `get_process_identity(pid)` for **every** OS process in the snapshot *before* checking `socket_count == 0 && !is_exclusive && !is_blocked` (`manager.rs:84-92`), opening/closing handles for hundreds of idle processes every second.
  2. **Fabricated fallback path:** When `OpenProcess` fails (protected/PPL processes, anti-cheat, `audiodg.exe`), `manager.rs:172` synthesizes `C:\Windows\System32\process_{pid}.exe`, which looks like a real System32 binary even though the path is unknown.
  3. **No rich metadata:** No `GetFileVersionInfoW` (`FileDescription`, `ProductName`, `CompanyName`), no icon extraction (`SHGetFileInfoW`/`ExtractIconExW` — `ProcessNetworkInfo` in `crates/common/src/lib.rs` lacks an `icon` field), no `svchost.exe` hosted-service resolution via SCM (`EnumServicesStatusExW`), no UWP/Store package resolution (`GetPackageFullName`), no Authenticode signature verification (`WinVerifyTrust`), and no multi-process application grouping (e.g., all `chrome.exe` processes render as flat per-PID rows).

---

## (d) What Causes Noisy / Jumping Speed Values

1. **Unfiltered Adapter Summation (`iphelper.rs:144-164`):** `poll_global_stats()` sums `InOctets` and `OutOctets` across **all** `MIB_IF_TABLE2` entries with `Type != 24` (not loopback) and `OperStatus == 1` (Up). Virtual interfaces (Hyper-V `vEthernet`, WSL, VPN TAP/TUN, VMware/VirtualBox, filter/QoS pseudo-adapters) are summed alongside the physical NIC, causing double-counting and noisy spikes.
2. **Arbitrary Adapter Name Selection (`iphelper.rs:155`):** The adapter display name picks whichever `Up` non-loopback row appears first in `GetIfTable2`, not the default-route physical adapter, and `selected_adapter` in `SettingsPage` is not wired to the backend.
3. **Raw Unsmoothed Instantaneous Deltas (`iphelper.rs:182-187`):** `down_bps` and `up_bps` divide raw octet deltas by `elapsed` without smoothing (EMA) or fixed-tick discipline.
4. **Concurrent Cache-Miss Race (`telemetry.rs:42-53`):** Two parallel `invoke` calls missing the 800 ms cache can trigger back-to-back `poll_global_stats()` calls separated by milliseconds (`elapsed` just above `0.05s`), producing erratic spikes or zeroed intervals.
5. **Unit Flipping Without Hysteresis (`src/utils/format.ts:12-21`):** `formatSpeed()` uses `Math.floor(Math.log(bytesPerSec) / Math.log(1024))` on every tick, causing readouts near unit boundaries (e.g., ~1 MB/s) to oscillate between `KB/s` and `MB/s`.
6. **Non-Tabular Numerals in Hero Display (`NetworkPage.tsx:135`):** Large speed readouts use default proportional font metrics without `tabular-nums`, causing horizontal digit jitter.
7. **Per-Process EStats & Accounting Gaps (`iphelper.rs:252-415`, `manager.rs:124-125`):**
   - `SetPerTcpConnectionEStats` requires Administrator privileges and is re-invoked on every established TCP socket on every tick.
   - Only `ESTABLISHED` TCP sockets (`state == 5`) are measured; short-lived connections that close between 1 s ticks lose their final byte delta, and **all UDP/QUIC traffic (HTTP/3, streaming, voice, games)** reports `0 B/s` per process while still counting toward interface totals.
   - `manager.rs:124-125` adds `down_sec` (a per-second *rate*) directly to `tracked.total_download += down_sec`, which assumes `dt == 1.0s` and drifts whenever sampling intervals vary.

---

## (e) Idle CPU & RAM Baseline (Measured on Live BandwidthX 3.0.0)

Measured on the live installed **BandwidthX 3.0.0** process tree (`Windows 11`, 12 logical processors) using `Win32_PerfFormattedData_PerfProc_Process` across 3 consecutive 1-second samples (plus an initial point-in-time snapshot):

| Process | PID | Idle CPU (% System) | Working Set (MB) | Private WS (MB) |
| :--- | ---: | ---: | ---: | ---: |
| `BandwidthX.exe` (Tauri host) | 1116 | ~0.42% | 36.98 MB | 5.91 MB |
| `bandwidthx-service.exe` (SCM service) | 5356 | 0.00% | 7.20 MB | 1.12 MB |
| `msedgewebview2.exe` (6 WebView2 processes) | 16588, 19672, 19580, 20264, 15804, 20492 | ~0.42% – 2.66% | ~460.59 MB | ~184.08 MB |
| **Total Process Tree (3-sample range)** | 8 processes | **0.83% – 1.67%** (mean **~1.25%**; initial spike **3.08%**) | **497.74 – 498.79 MB** | **183.77 – 184.88 MB** |

**Primary Idle Overhead Drivers:**
1. Continuous CSS `backdrop-filter: blur(16px/24px)` (`src/index.css:17,30`), `animate-pulse` / `animate-ping` indicators (`Header.tsx`, `StatusBar.tsx`, `NetworkPage.tsx`), and radial blur glow layers keeping WebView2's GPU/renderer processes (~1.33% each on active frames) awake.
2. Unconditional 1-second React state updates across 5 IPC endpoints + Recharts SVG `<AreaChart>` re-renders even when idle or hidden.
3. Full-OS `OpenProcess` handle churn and double `get_sockets_by_pid()` table scans on every 1-second sample.

---

## Additional Known Weaknesses & Security/Structural Observations

- **Hardcoded Service Version Mismatch:** `windows-service/src/main.rs:737` reports `version: "2.3.0"` instead of `"3.0.0"` in `IpcResponse::Status`.
- **Unenforced Rate Limits & Hidden Rules UI:** `RulesPage.tsx` exists with `LIMIT PROFILE (UNENFORCED)` badges, `crates/common` retains `DownloadLimit`/`UploadLimit`/`BidirectionalLimit`, and `Sidebar.tsx` routes `rules` to `ApplicationsPage`, making `RulesPage` unreachable from navigation.
- **Settings Not Persisted:** `get_settings` / `save_settings` in `src-tauri/src/commands/mod.rs:171-188` are stubs despite the SQLite `settings` table existing in `db.rs`.
- **UI Privilege vs Threat Model:** `src-tauri/windows/app.manifest` currently sets `requestedExecutionLevel level="requireAdministrator"`, and `windows-service/src/main.rs` requires `BUILTIN\Administrators` + `TokenElevation != 0` on `\\.\pipe\BandwidthX_IPC`. Moving to an unprivileged UI requires deciding the IPC/elevation boundary carefully without weakening pipe security.
- **shadcn/ui Scaffolding Missing:** `tsconfig.json` lacks `@/*` path aliases, `src/components/ui` does not exist, and `clsx` / `tailwind-merge` are not yet installed (`framer-motion` `^12.4.7` and `lucide-react` `^1.16.0` are installed).
