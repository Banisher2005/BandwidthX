# BandwidthX 3.0.0 — Windows Release Notes

**BandwidthX** is a Windows **Traffic Monitor, Application Firewall, and Exclusive Bandwidth Mode** utility built with Tauri 2 (Rust), React 18 + TypeScript, and a hardened `LocalSystem` Windows service using kernel ETW and the Windows Filtering Platform (WFP).

---

## Highlights & Improvements

### 1. Kernel ETW Per-Process Telemetry & Near-Zero Idle Overhead
- **Real-Time ETW Collector**: `bandwidthx-service.exe` captures `Microsoft-Windows-Kernel-Network` events for TCP and UDP across IPv4 and IPv6 per PID, falling back cleanly to dual-stack TCP EStats when needed.
- **Event-Driven 1-Second Telemetry Loop**: Replaced parallel polling with a single `CentralizedTelemetryManager` pushing batched `telemetry://snapshot` events once per second (automatically throttling to 5 seconds when hidden/minimized) and batching SQLite analytics writes every 60 seconds.
- **Stable Readouts**: Rates derive from monotonic elapsed time deltas smoothed via EMA (`alpha = 0.3`) with ±15% unit-scaling hysteresis and `tabular-nums`, paired with smart virtual-adapter filtering and a persistent adapter selector in Settings.

### 2. Deep Application Identification
- Resolves real Win32 version metadata (`FileDescription`, `ProductName`, `CompanyName`) and caches extracted application PNG icons on disk.
- Resolves `svchost.exe` processes to their hosted Windows service display names (`EnumServicesStatusExW`) and packaged Microsoft Store / UWP apps (`GetPackageFullName` + `AppxManifest.xml`).
- Verifies Authenticode signatures (`Microsoft`, `Signed`, `Unsigned`), flags protected OS/system processes, and groups multi-process apps into expandable rows with search, sorting, *"Network active only"* filtering, and scroll virtualization.

### 3. Windows 11 Fluent Redesign & Exclusive Mode UX
- Follows Windows System Light/Dark mode with Fluent Blue (`#0078D4` / `#60CDFF`), native Windows 11 **Mica** surfaces with Windows 10 solid fallback, and clean dense tables (all decorative particle/blur effects removed).
- Adds an explicit Exclusive Mode confirmation flow warning about background connection drops, showing an editable allow-list (custom exemptions enforced at WFP Weight 12), and surfacing IPv6 teardown notices clearly.
- Removed unimplemented rate-limit/QoS UI to keep controls strictly aligned with real kernel WFP capabilities.

### 4. Privilege Split (Option B Security Model)
- **Standard-User Telemetry (`asInvoker`)**: Launches cleanly without a UAC prompt, reading status, Exclusive Mode state, and ETW process telemetry over `\\.\pipe\BandwidthX_Telemetry_RO` (strictly rejecting mutating requests with `403`).
- **On-Demand Admin Control**: Mutating firewall, service, process termination, and Exclusive Mode actions remain isolated behind `\\.\pipe\BandwidthX_IPC` (`BA` + `SY` + `TokenElevation` checks) with a one-click **Elevate Session** UAC option.

---

## Installation & Verification

1. Download **`BandwidthX_3.0.0_x64-setup.exe`** and **`BandwidthX_3.0.0_x64-setup.exe.sha256`** (or `SHA256SUMS.txt`).
2. Verify the download integrity in PowerShell:
   ```powershell
   Get-FileHash -Path BandwidthX_3.0.0_x64-setup.exe -Algorithm SHA256
   ```
3. Run the NSIS installer (approve UAC once for per-machine setup and Windows Service registration).
4. Note: Prebuilt binaries are currently unsigned; Windows SmartScreen may prompt for confirmation on first run. See [SECURITY.md](SECURITY.md) for full details.
