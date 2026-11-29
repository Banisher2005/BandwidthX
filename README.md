# BandwidthX

**Windows Traffic Monitor, App Firewall & Exclusive Mode Utility**

BandwidthX is a lightweight Windows desktop network monitor and application-level WFP firewall built with **Tauri 2 (Rust)**, **React 18 + TypeScript + Tailwind CSS**, and a privileged **`LocalSystem` Windows service** (`bandwidthx-service.exe`).

> **Scope Notice**: BandwidthX focuses on **real-time traffic monitoring, per-application identification, application-level blocking (App Firewall), and Exclusive Bandwidth Mode** (blocking background applications at the WFP ALE layer while keeping a prioritized app and core OS services connected). Per-application rate limiting / QoS bandwidth throttling is **not implemented in user-mode WFP ALE filters** and remains on the future kernel callout driver roadmap only.

---

## Key Features

### 1. Real-Time Network Telemetry (ETW + IP Helper)
- **Kernel ETW Per-Process Counters**: `bandwidthx-service.exe` captures real-time `Microsoft-Windows-Kernel-Network` ETW events for TCP and UDP across IPv4 and IPv6, aggregated per PID with `GetPerTcpConnectionEStats` / `GetPerTcp6ConnectionEStats` fallback when ETW is unavailable.
- **Centralized 1-Second Event Pipeline**: A single `CentralizedTelemetryManager` samples adapter counters once per second (slowing to 5 seconds when hidden/minimized), computes rates using monotonic elapsed time deltas, smooths headline numbers via EMA (`alpha = 0.3`) with ±15% unit auto-scaling hysteresis, and pushes batched `telemetry://snapshot` events to the UI.
- **Smart Adapter Selection**: Automatically filters out loopback, disconnected, and virtual adapters (Hyper-V, WSL, VPN TAP) by default, with a persistent adapter picker in Settings.
- **On-Demand Speed Test**: Multi-connection HTTP throughput and latency/jitter diagnostics initiated strictly by user action.

### 2. Deep Windows Application Identity
- **Human-Readable Metadata**: Resolves full image paths via `QueryFullProcessImageNameW` and reads Win32 Version Resources (`FileDescription`, `ProductName`, `CompanyName`), cached PNG icons (`SHGetFileInfoW`), and Authenticode trust badges (`Microsoft`, `Signed`, `Unsigned`).
- **Service & Package Resolution**: Resolves `svchost.exe` instances to hosted Windows Service display names via the Service Control Manager (`EnumServicesStatusExW`) and resolves packaged UWP/Microsoft Store apps via `GetPackageFullName` + `AppxManifest.xml`.
- **Grouped Application View**: Combines multi-process applications (e.g., browser worker processes) into expandable rows with live search, sorting, *"Network active only"* filter, and scroll virtualization.

### 3. Application Firewall & Exclusive Mode
- **WFP ALE App Blocking**: Block or allow individual applications cleanly through Windows Filtering Platform filters.
- **Exclusive Bandwidth Mode**: Select a priority app (game, stream, upload, or call) and optionally add custom allow-list executables. Other non-essential applications are blocked at the WFP ALE layer and existing background IPv4 TCP connections are torn down (`SetTcpEntry`) with an explicit confirmation summary and report.
- **Fail-Safe Dynamic Session**: All filters are attached to `FWPM_SESSION_FLAG_DYNAMIC` handles and guarded by startup/shutdown `emergency_restore()`, one-click **Emergency Restore**, and mandatory system exemptions (DNS, DHCPv4/v6, loopback, `svchost.exe`, `lsass.exe`, `services.exe`).

### 4. Windows 11 Fluent Design & Least-Privilege Split
- **Native Windows Look & Feel**: Follows Windows Light/Dark mode automatically, uses Fluent Blue (`#0078D4` / `#60CDFF`), and renders native Windows 11 Mica backdrop with solid-surface fallback on Windows 10.
- **Option B Privilege Split (`asInvoker` UI)**: Launch BandwidthX normally without a UAC prompt to monitor traffic, inspect processes, and view ETW metrics over the read-only pipe (`\\.\pipe\BandwidthX_Telemetry_RO`). Mutating controls (blocking apps, Exclusive Mode, terminating processes, managing Windows services) remain isolated behind the elevated admin pipe (`\\.\pipe\BandwidthX_IPC`) and one-click **Elevate Session** UAC relaunch.

---

## Known Limitations

- **IPv6 Exclusive Mode Teardown**: Windows `iphlpapi` (`SetTcpEntry`) only supports terminating active IPv4 TCP sockets. Existing long-lived IPv6 TCP connections from background apps cannot be reset via `SetTcpEntry`, though new IPv6 outbound connections are still blocked by ALE WFP filters. Exclusive Mode surfaces this count transparently in the teardown report.
- **Unsigned Open-Source Releases**: Release installers are currently unsigned; Windows Defender SmartScreen may warn on first execution. Verify published SHA-256 checksums (`SHA256SUMS.txt`). See [SECURITY.md](SECURITY.md) for details.

---

## Development & Building from Source

### Prerequisites
- Windows 10 / Windows 11 (x64)
- [Rust](https://rustup.rs/) (stable MSVC toolchain with `rustfmt` and `clippy`)
- [Node.js](https://nodejs.org/) v20+ & npm

### Build & Verification Commands
```powershell
# 1. Install frontend dependencies
npm ci

# 2. Lint, typecheck, bundle & test frontend
npm run lint
npm run build
npm test

# 3. Check Rust formatting, Clippy & tests
cargo fmt --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --exclude bandwidthx-service
cargo test -p bandwidthx-service --bin bandwidthx-service

# 4. Build privileged service & NSIS installer
cargo build --release -p bandwidthx-service
New-Item -ItemType Directory -Force src-tauri/resources | Out-Null
Copy-Item target/release/bandwidthx-service.exe src-tauri/resources/bandwidthx-service.exe -Force
npx tauri build --bundles nsis
```

> **Note**: Windows SCM & live WFP integration tests (`cargo test -p bandwidthx-service --test real_windows_scm_integration`) modify the host Service Control Manager and must be run in an elevated shell on Windows.

---

## GitHub Repository Metadata

- **Suggested Description**: `Lightweight Windows network traffic monitor, WFP application firewall, and Exclusive Mode utility powered by kernel ETW, Tauri 2, and Rust.`
- **Suggested Topics**: `windows`, `rust`, `tauri`, `wfp`, `etw`, `network-monitor`, `firewall`, `bandwidth`, `fluent-design`, `typescript`

---

MIT License. See [LICENSE](LICENSE) for details.
