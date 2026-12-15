use serde::{Deserialize, Serialize};

pub mod ipc;
pub mod wfp;
pub use wfp::HardenedWfpEngine;

/// Fixed WFP Provider GUID for BandwidthX
/// {87B4699E-5BDF-4CB8-9B88-14F77C862BC1}
pub const BANDWIDTHX_PROVIDER_GUID: &str = "87b4699e-5bdf-4cb8-9b88-14f77c862bc1";

/// Fixed WFP Sublayer GUID for BandwidthX
/// {D0B27163-95D4-4A47-A7EB-29DF34220AA5}
pub const BANDWIDTHX_SUBLAYER_GUID: &str = "d0b27163-95d4-4a47-a7eb-29df34220aa5";

/// Named Pipe address for local secure IPC between elevated UI backend and privileged Windows Service
pub const BANDWIDTHX_IPC_PIPE_NAME: &str = r"\\.\pipe\BandwidthX_IPC";

/// Named Pipe address for read-only telemetry (status, exclusive state, ETW per-PID counters)
/// accessible to unprivileged desktop sessions without elevation.
pub const BANDWIDTHX_READONLY_PIPE_NAME: &str = r"\\.\pipe\BandwidthX_Telemetry_RO";

/// SDDL string for the elevated control pipe (`BUILTIN\Administrators` + `LocalSystem` only)
pub const BANDWIDTHX_ADMIN_PIPE_SDDL: &str = "D:(A;;GA;;;BA)(A;;GA;;;SY)";

/// SDDL string for the unprivileged read-only telemetry pipe (`Authenticated Users` GR/GW + BA + SY)
pub const BANDWIDTHX_READONLY_PIPE_SDDL: &str = "D:(A;;GRGW;;;AU)(A;;GA;;;BA)(A;;GA;;;SY)";

/// IPC protocol version expected by the desktop client and current service binary.
/// Services built before the ETW + Read-Only Pipe overhaul omit this field (deserializing as 0).
pub const EXPECTED_IPC_PROTOCOL_VERSION: u32 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RuleType {
    Allow,
    Block,
    DownloadLimit,
    UploadLimit,
    BidirectionalLimit,
    Priority,
    ExclusiveExemption,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    Inbound,
    Outbound,
    Both,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NetworkRule {
    pub id: String,
    pub app_name: String,
    pub executable_path: String,
    pub rule_type: RuleType,
    pub direction: Direction,
    pub limit_bytes_per_sec: Option<u64>,
    pub enabled: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TeardownReport {
    pub ipv4_terminated: usize,
    pub ipv4_failed: usize,
    pub ipv6_unmanaged: usize,
    pub ipv6_notice: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExclusiveModeState {
    pub is_active: bool,
    pub target_pid: Option<u32>,
    pub target_creation_time: Option<u64>,
    pub target_app_name: Option<String>,
    pub target_exe_path: Option<String>,
    pub allowed_exemptions: Vec<String>,
    pub restricted_apps_count: usize,
    pub allowed_apps_count: usize,
    pub activated_at: Option<String>,
    pub last_error: Option<String>,
    #[serde(default)]
    pub teardown_report: Option<TeardownReport>,
}

impl Default for ExclusiveModeState {
    fn default() -> Self {
        Self {
            is_active: false,
            target_pid: None,
            target_creation_time: None,
            target_app_name: None,
            target_exe_path: None,
            allowed_exemptions: vec![
                "svchost.exe".to_string(),
                "System".to_string(),
                "lsass.exe".to_string(),
                "services.exe".to_string(),
            ],
            restricted_apps_count: 0,
            allowed_apps_count: 0,
            activated_at: None,
            last_error: None,
            teardown_report: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SignatureStatus {
    Microsoft,
    Signed,
    Unsigned,
    #[default]
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProcessNetworkInfo {
    pub pid: u32,
    #[serde(default)]
    pub creation_time: u64,
    pub name: String,
    pub exe_path: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub publisher: Option<String>,
    #[serde(default)]
    pub signature_status: SignatureStatus,
    #[serde(default)]
    pub icon_data_url: Option<String>,
    #[serde(default)]
    pub hosted_services: Vec<String>,
    #[serde(default)]
    pub package_name: Option<String>,
    #[serde(default)]
    pub is_protected: bool,
    pub download_bytes_sec: u64,
    pub upload_bytes_sec: u64,
    pub total_download_bytes: u64,
    pub total_upload_bytes: u64,
    pub connection_count: usize,
    pub is_exclusive_target: bool,
    pub is_blocked: bool,
    pub has_rules: bool,
    pub active_tcp_connections: usize,
    pub active_udp_endpoints: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkAdapterInfo {
    pub luid: u64,
    pub alias: String,
    pub description: String,
    pub adapter_type: String,
    pub is_virtual: bool,
    pub is_connected: bool,
    pub in_octets: u64,
    pub out_octets: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GlobalNetworkStats {
    pub download_speed_bps: u64,
    pub upload_speed_bps: u64,
    #[serde(default)]
    pub app_download_bps: u64,
    #[serde(default)]
    pub app_upload_bps: u64,
    pub total_download_bytes: u64,
    pub total_upload_bytes: u64,
    pub active_connections: usize,
    pub detected_applications: usize,
    pub adapter_name: String,
    pub adapter_type: String,
    pub is_connected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServiceStatus {
    pub is_running: bool,
    pub is_elevated: bool,
    pub is_service_connected: bool,
    pub exclusive_mode_active: bool,
    pub active_filter_count: u32,
    pub version: String,
    #[serde(default)]
    pub protocol_version: u32,
    #[serde(default)]
    pub version_mismatch: bool,
    #[serde(default)]
    pub mismatch_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PidByteCounter {
    pub pid: u32,
    pub rx_bytes: u64,
    pub tx_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelemetrySnapshotPayload {
    pub stats: GlobalNetworkStats,
    pub smoothed_download_bps: u64,
    pub smoothed_upload_bps: u64,
    pub processes: Vec<ProcessNetworkInfo>,
    pub exclusive_state: ExclusiveModeState,
    pub service_status: ServiceStatus,
    pub rules: Vec<NetworkRule>,
    pub telemetry_source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", content = "payload")]
pub enum IpcRequest {
    Ping,
    GetStatus,
    GetExclusiveState,
    EnableExclusiveMode {
        target_pid: u32,
        target_creation_time: u64,
        target_exe_path: String,
        target_app_name: String,
        exemptions: Vec<String>,
    },
    DisableExclusiveMode,
    ApplyRule {
        rule: NetworkRule,
    },
    RemoveRule {
        rule_id: String,
        executable_path: String,
    },
    EmergencyRestore,
    GetActiveFilters,
    GetProcessTelemetry,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", content = "data")]
pub enum IpcResponse {
    Ok {
        message: String,
    },
    Pong,
    Status(ServiceStatus),
    ExclusiveState(ExclusiveModeState),
    FilterCount {
        count: u32,
    },
    ProcessTelemetry {
        etw_active: bool,
        counters: Vec<PidByteCounter>,
    },
    Error {
        code: u32,
        message: String,
    },
}
