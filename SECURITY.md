# Security Architecture & Policy

BandwidthX configures host-level Windows Filtering Platform (WFP) rules and inspects live system network activity. This document describes its privilege boundaries, IPC controls, fail-safe guarantees, and binary distribution posture.

---

## 1. Privilege Split Model (Option B)

BandwidthX separates low-privilege observability from privileged system control:

| Component | Privilege Level | Responsibilities |
| :--- | :--- | :--- |
| **`BandwidthX.exe`** (Desktop UI + Tauri Backend) | **`asInvoker`** (Standard User by default; on-demand UAC elevation) | Renders live charts and process tables, resolves file version metadata/icons/signatures, queries non-privileged IP Helper tables, reads telemetry over the read-only named pipe, and offers one-click UAC elevation (**Elevate Session**) when mutating controls are needed. |
| **`bandwidthx-service.exe`** (Windows Service) | **`LocalSystem`** (`NT AUTHORITY\SYSTEM`) | Runs the `Microsoft-Windows-Kernel-Network` ETW real-time session, manages dynamic WFP sessions (`FWPM_SESSION_FLAG_DYNAMIC`), validates target process identities, performs Exclusive Mode socket teardown, and enforces application block filters. |

---

## 2. Dual Named-Pipe IPC Isolation

All communication between the desktop backend and `bandwidthx-service.exe` uses length-prefixed JSON frames bounded strictly to `MAX_IPC_FRAME_SIZE = 1 MiB` (`1,048,576` bytes). Oversized, truncated, or malformed frames are rejected before deserialization.

### A. Mutating Control Pipe (`\\.\pipe\BandwidthX_IPC`)
- **SDDL ACL**: `D:(A;;GA;;;BA)(A;;GA;;;SY)` — strictly restricted to `BUILTIN\Administrators` (`BA`) and `LocalSystem` (`SY`).
- **Kernel DACL Verification**: On pipe creation, `GetKernelObjectSecurity` inspects every ACE in the effective DACL and **fails closed** if any unexpected or overly permissive SID (including `Everyone` or `Authenticated Users`) is present.
- **Per-Request Client Authorization**:
  1. `GetNamedPipeClientProcessId` identifies the calling PID.
  2. `ImpersonateNamedPipeClient` impersonates the client security context under an RAII `ImpersonationGuard` (guaranteeing `RevertToSelf()` on every return path).
  3. `CheckTokenMembership` verifies `BUILTIN\Administrators` membership.
  4. `OpenProcessToken` + `GetTokenInformation(TokenElevation)` verifies an elevated UAC token.

### B. Read-Only Telemetry Pipe (`\\.\pipe\BandwidthX_Telemetry_RO`)
- **SDDL ACL**: `D:(A;;GRGW;;;AU)(A;;GA;;;BA)(A;;GA;;;SY)` — permits Authenticated Users (`AU`) generic read/write strictly for submitting read-only RPC queries and receiving counters, while rejecting `Everyone` (`WD`) or unknown SIDs.
- **Strict Handler Allow-List**: Only `Ping`, `GetStatus`, `GetExclusiveState`, and `GetProcessTelemetry` are dispatched on this pipe. Every mutating variant (`EnableExclusiveMode`, `DisableExclusiveMode`, `ApplyRule`, `RemoveRule`, `EmergencyRestore`) returns an explicit `403 Forbidden` error without touching engine state.

### C. On-Demand UI Elevation
Mutating commands (`enable_exclusive_mode`, `disable_exclusive_mode`, `save_rule` when enabling `block`, `terminate_process`, `start/stop/restart_windows_service`, `start_bandwidthx_service`, `emergency_restore`) verify client elevation before execution. Choosing **Elevate Session** releases the `Local\BandwidthX_SingleInstance` mutex and launches an elevated instance via Windows `ShellExecuteW("runas")`, closing the standard instance only after UAC approval succeeds.

---

## 3. Process Identity & PID-Reuse Protection

Before applying Exclusive Mode WFP policies or terminating a process:
1. `validate_running_process` opens the target PID with `PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE` (`ValidatedProcess` RAII handle), pinning the kernel `EPROCESS` object so the PID cannot be recycled mid-flight.
2. Creation timestamp (`GetProcessTimes`) and normalized executable path (`QueryFullProcessImageNameW`) must match the caller's claim.
3. Immediately prior to WFP transaction commitment, `WaitForSingleObject(handle, 0)` confirms the process is still alive (`WAIT_TIMEOUT`).

---

## 4. Network Safety & Fail-Safe Guarantees

- **Dynamic WFP Session**: Filters are attached to a `FWPM_SESSION_FLAG_DYNAMIC` engine handle bound to the `BANDWIDTHX_PROVIDER_GUID` / `BANDWIDTHX_SUBLAYER_GUID`. If the service stops or crashes, the Windows Base Filtering Engine (BFE) automatically purges all BandwidthX filters.
- **Startup & Shutdown Scrub**: Both `service_main` startup and bounded graceful shutdown invoke `engine.emergency_restore()`. Elevated desktop instances also invoke `emergency_restore()` on clean window exit.
- **Mandatory System Exemptions**: Loopback (`127.0.0.1` / `::1`), DNS (`UDP/TCP 53`), DHCPv4 (`67/68`), DHCPv6 (`546/547`), and core Windows infrastructure processes (`svchost.exe`, `lsass.exe`, `services.exe`) are preserved so network recovery and OS stability remain intact.
- **Protected Services Guard**: `WindowsServiceManager` permanently blocks stop/restart commands for critical services (`RpcSs`, `DcomLaunch`, `BFE`, `mpssvc`, `Dnscache`, `Dhcp`, `WinDefend`, `BandwidthX`, and others).

---

## 5. Authenticode Code Signing & SmartScreen Notice

Prebuilt open-source release binaries on GitHub are currently **unsigned** (no commercial OV/EV Authenticode certificate is attached). Windows Defender SmartScreen may display an *"Unknown publisher"* warning during installation or elevation.

Always verify the published installer against `SHA256SUMS.txt` or `*.exe.sha256` from the official GitHub Release:
```powershell
Get-FileHash -Path .\BandwidthX_3.0.0_x64-setup.exe -Algorithm SHA256
```

---

## 6. Reporting Security Issues

If you discover a vulnerability (IPC privilege escalation, WFP filter bypass, or crash condition), please open a private security advisory on GitHub at [Banisher2005/BandwidthX/security/advisories](https://github.com/Banisher2005/BandwidthX/security/advisories) rather than filing a public issue with exploit details.
