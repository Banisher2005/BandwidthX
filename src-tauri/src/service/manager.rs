use crate::service::ServiceClient;
use bandwidthx_common::HardenedWfpEngine;
use serde::{Deserialize, Serialize};
use std::ffi::c_void;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;
use windows_sys::Win32::System::Services::{
    CloseServiceHandle, ControlService, EnumServicesStatusExW, OpenSCManagerW, OpenServiceW,
    QueryServiceConfigW, QueryServiceStatus, StartServiceW, ENUM_SERVICE_STATUS_PROCESSW,
    QUERY_SERVICE_CONFIGW, SC_ENUM_PROCESS_INFO, SC_MANAGER_CONNECT, SC_MANAGER_ENUMERATE_SERVICE,
    SERVICE_CONTROL_STOP, SERVICE_PAUSED, SERVICE_QUERY_CONFIG, SERVICE_QUERY_STATUS,
    SERVICE_RUNNING, SERVICE_START, SERVICE_START_PENDING, SERVICE_STATE_ALL, SERVICE_STATUS,
    SERVICE_STOP, SERVICE_STOPPED, SERVICE_STOP_PENDING, SERVICE_WIN32,
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum ServiceSafetyClassification {
    Protected, // Core OS / Security / Network infrastructure (Cannot stop/terminate)
    System,    // Windows system service (Warn before stopping)
    User,      // Non-Microsoft / third-party application service
    Unknown,   // Unclassified
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowsServiceInfo {
    pub service_name: String,
    pub display_name: String,
    pub pid: Option<u32>,
    pub exe_path: Option<String>,
    pub status: String,
    pub startup_type: String,
    pub description: String,
    pub classification: ServiceSafetyClassification,
    pub can_stop: bool,
    pub can_start: bool,
    pub can_restart: bool,
}

pub struct WindowsServiceManager;

impl Default for WindowsServiceManager {
    fn default() -> Self {
        Self::new()
    }
}

impl WindowsServiceManager {
    pub fn new() -> Self {
        Self
    }

    /// Determines the safety classification for a Windows service.
    /// Never allows termination or stopping of critical security or networking infrastructure.
    pub fn classify_service(name: &str, exe_path: Option<&str>) -> ServiceSafetyClassification {
        let lower_name = name.to_ascii_lowercase();

        // 1. Critical Protected Windows Infrastructure
        // These services are fundamental to OS stability, security, or WFP filtering.
        let protected_services = [
            "rpcss",
            "dcomlaunch",
            "lsaps",
            "rpceptmapper",
            "samss",
            "eventlog",
            "plugplay",
            "lanmanworkstation",
            "lanmanserver",
            "dhcp",
            "dnscache",
            "wfpl2svc",
            "bfe",
            "mpssvc",
            "windefend",
            "securityhealthservice",
            "sppsvc",
            "cryptsvc",
            "trustedinstaller",
            "netprofm",
            "nlasvc",
            "bandwidthx", // BandwidthX itself
        ];

        if protected_services.contains(&lower_name.as_str()) {
            return ServiceSafetyClassification::Protected;
        }

        // 2. Classify based on binary path
        if let Some(path) = exe_path {
            let lower_path = path.to_ascii_lowercase();
            if lower_path.contains(r"\windows\system32\")
                || lower_path.contains(r"\windows\syswow64\")
            {
                return ServiceSafetyClassification::System;
            }
            if lower_path.contains(r"\program files") || lower_path.contains(r"\appdata\") {
                return ServiceSafetyClassification::User;
            }
        }

        ServiceSafetyClassification::Unknown
    }

    /// Enumerates all Windows services using native Win32 EnumServicesStatusExW
    pub fn list_services(&self) -> Result<Vec<WindowsServiceInfo>, String> {
        let mut services = Vec::new();

        unsafe {
            let scm = OpenSCManagerW(
                std::ptr::null(),
                std::ptr::null(),
                SC_MANAGER_ENUMERATE_SERVICE | SC_MANAGER_CONNECT,
            );

            if scm.is_null() {
                return Err(format!(
                    "OpenSCManager failed: {}",
                    std::io::Error::last_os_error()
                ));
            }

            let mut bytes_needed: u32 = 0;
            let mut services_returned: u32 = 0;
            let mut resume_handle: u32 = 0;

            // First call to determine buffer size
            let _ = EnumServicesStatusExW(
                scm,
                SC_ENUM_PROCESS_INFO,
                SERVICE_WIN32,
                SERVICE_STATE_ALL,
                std::ptr::null_mut(),
                0,
                &mut bytes_needed,
                &mut services_returned,
                &mut resume_handle,
                std::ptr::null(),
            );

            if bytes_needed == 0 {
                CloseServiceHandle(scm);
                return Ok(services);
            }

            let mut buffer: Vec<u8> = vec![0u8; bytes_needed as usize];

            let res = EnumServicesStatusExW(
                scm,
                SC_ENUM_PROCESS_INFO,
                SERVICE_WIN32,
                SERVICE_STATE_ALL,
                buffer.as_mut_ptr(),
                bytes_needed,
                &mut bytes_needed,
                &mut services_returned,
                &mut resume_handle,
                std::ptr::null(),
            );

            if res == 0 {
                let err = std::io::Error::last_os_error();
                CloseServiceHandle(scm);
                return Err(format!("EnumServicesStatusExW failed: {}", err));
            }

            let ptr = buffer.as_ptr() as *const ENUM_SERVICE_STATUS_PROCESSW;
            let entries = std::slice::from_raw_parts(ptr, services_returned as usize);

            for entry in entries {
                let name = wide_ptr_to_string(entry.lpServiceName);
                let display = wide_ptr_to_string(entry.lpDisplayName);

                let status_raw = entry.ServiceStatusProcess.dwCurrentState;
                let (status_str, can_start, can_stop, can_restart) = match status_raw {
                    SERVICE_RUNNING => ("Running".to_string(), false, true, true),
                    SERVICE_STOPPED => ("Stopped".to_string(), true, false, false),
                    SERVICE_PAUSED => ("Paused".to_string(), true, true, false),
                    SERVICE_START_PENDING => ("Starting...".to_string(), false, false, false),
                    SERVICE_STOP_PENDING => ("Stopping...".to_string(), false, false, false),
                    _ => ("Unknown".to_string(), false, false, false),
                };

                let pid = if entry.ServiceStatusProcess.dwProcessId != 0 {
                    Some(entry.ServiceStatusProcess.dwProcessId)
                } else {
                    None
                };

                // Query service binary path and startup type
                let (exe_path, startup_type) = query_service_details(scm, &name);

                let classification = Self::classify_service(&name, exe_path.as_deref());

                // Protected services CANNOT be stopped or restarted from the UI
                let is_protected = classification == ServiceSafetyClassification::Protected;

                services.push(WindowsServiceInfo {
                    service_name: name,
                    display_name: display,
                    pid,
                    exe_path,
                    status: status_str,
                    startup_type,
                    description: String::new(),
                    can_stop: can_stop && !is_protected,
                    can_start: can_start && !is_protected,
                    can_restart: can_restart && !is_protected,
                    classification,
                });
            }

            CloseServiceHandle(scm);
        }

        // Sort: Running services first, then alphabetical by display name
        services.sort_by(|a, b| {
            if a.status == "Running" && b.status != "Running" {
                std::cmp::Ordering::Less
            } else if a.status != "Running" && b.status == "Running" {
                std::cmp::Ordering::Greater
            } else {
                a.display_name
                    .to_lowercase()
                    .cmp(&b.display_name.to_lowercase())
            }
        });

        Ok(services)
    }

    /// Starts an authorized Windows service
    pub fn start_service(&self, service_name: &str) -> Result<bool, String> {
        let classification = Self::classify_service(service_name, None);
        if classification == ServiceSafetyClassification::Protected
            && service_name.to_lowercase() != "bandwidthx"
        {
            return Err("Cannot modify protected core Windows service".to_string());
        }

        let service_wide: Vec<u16> = service_name
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();

        unsafe {
            let scm = OpenSCManagerW(std::ptr::null(), std::ptr::null(), SC_MANAGER_CONNECT);
            if scm.is_null() {
                return Err("Failed to open Service Control Manager".to_string());
            }

            let service = OpenServiceW(scm, service_wide.as_ptr(), SERVICE_START);
            if service.is_null() {
                CloseServiceHandle(scm);
                return Err(format!(
                    "Access denied or service '{}' not found",
                    service_name
                ));
            }

            let res = StartServiceW(service, 0, std::ptr::null_mut());
            let err = std::io::Error::last_os_error();
            CloseServiceHandle(service);
            CloseServiceHandle(scm);

            if res != 0 || err.raw_os_error() == Some(1056) {
                Ok(true)
            } else {
                Err(format!("StartService failed: {}", err))
            }
        }
    }

    /// Stops an authorized Windows service. Strictly rejects protected services!
    pub fn stop_service(&self, service_name: &str) -> Result<bool, String> {
        let classification = Self::classify_service(service_name, None);
        if classification == ServiceSafetyClassification::Protected {
            return Err(format!(
                "Action blocked: '{}' is a protected Windows core service",
                service_name
            ));
        }

        let service_wide: Vec<u16> = service_name
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();

        unsafe {
            let scm = OpenSCManagerW(std::ptr::null(), std::ptr::null(), SC_MANAGER_CONNECT);
            if scm.is_null() {
                return Err("Failed to open Service Control Manager".to_string());
            }

            let service = OpenServiceW(scm, service_wide.as_ptr(), SERVICE_STOP);
            if service.is_null() {
                CloseServiceHandle(scm);
                return Err(format!(
                    "Access denied or service '{}' not found",
                    service_name
                ));
            }

            let mut status: SERVICE_STATUS = std::mem::zeroed();
            let res = ControlService(service, SERVICE_CONTROL_STOP, &mut status);
            let err = std::io::Error::last_os_error();
            CloseServiceHandle(service);
            CloseServiceHandle(scm);

            if res != 0 || err.raw_os_error() == Some(1062) {
                Ok(true)
            } else {
                Err(format!("StopService failed: {}", err))
            }
        }
    }

    /// Restarts an authorized Windows service
    pub fn restart_service(&self, service_name: &str) -> Result<bool, String> {
        let _ = self.stop_service(service_name)?;
        std::thread::sleep(std::time::Duration::from_millis(500));
        self.start_service(service_name)
    }
}

unsafe fn wide_ptr_to_string(ptr: *const u16) -> String {
    if ptr.is_null() {
        return String::new();
    }
    let mut len = 0;
    while *ptr.add(len) != 0 {
        len += 1;
    }
    let slice = std::slice::from_raw_parts(ptr, len);
    String::from_utf16_lossy(slice)
}

unsafe fn query_service_details(scm: *mut c_void, service_name: &str) -> (Option<String>, String) {
    let name_wide: Vec<u16> = service_name
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let service = OpenServiceW(scm as _, name_wide.as_ptr(), SERVICE_QUERY_CONFIG);
    if service.is_null() {
        return (None, "Unknown".to_string());
    }

    let mut bytes_needed = 0u32;
    let _ = QueryServiceConfigW(service, std::ptr::null_mut(), 0, &mut bytes_needed);
    if bytes_needed == 0 {
        CloseServiceHandle(service);
        return (None, "Unknown".to_string());
    }

    let mut buf = vec![0u8; bytes_needed as usize];
    let res = QueryServiceConfigW(
        service,
        buf.as_mut_ptr() as *mut QUERY_SERVICE_CONFIGW,
        bytes_needed,
        &mut bytes_needed,
    );
    CloseServiceHandle(service);

    if res == 0 {
        return (None, "Unknown".to_string());
    }

    let config = &*(buf.as_ptr() as *const QUERY_SERVICE_CONFIGW);
    let path = wide_ptr_to_string(config.lpBinaryPathName);
    let startup_type = match config.dwStartType {
        2 => "Automatic",
        3 => "Manual",
        4 => "Disabled",
        _ => "Unknown",
    }
    .to_string();

    let clean_path = if !path.is_empty() {
        let trimmed = path.trim_matches('"').to_string();
        Some(trimmed)
    } else {
        None
    };

    (clean_path, startup_type)
}

/// Checks whether a Windows service is registered in SCM and returns its current state (`SERVICE_RUNNING`, `SERVICE_STOPPED`, etc.).
/// Returns `None` if the service does not exist in SCM.
pub fn query_service_state(service_name: &str) -> Option<u32> {
    let service_wide: Vec<u16> = service_name
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        let scm = OpenSCManagerW(std::ptr::null(), std::ptr::null(), SC_MANAGER_CONNECT);
        if scm.is_null() {
            return None;
        }

        let service = OpenServiceW(scm, service_wide.as_ptr(), SERVICE_QUERY_STATUS);
        if service.is_null() {
            CloseServiceHandle(scm);
            return None;
        }

        let mut status: SERVICE_STATUS = std::mem::zeroed();
        let ok = QueryServiceStatus(service, &mut status);
        CloseServiceHandle(service);
        CloseServiceHandle(scm);

        if ok != 0 {
            Some(status.dwCurrentState)
        } else {
            None
        }
    }
}

/// Locates a valid, non-empty `bandwidthx-service.exe` binary relative to the running executable or dev build output.
pub fn locate_service_binary() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.join("bandwidthx-service.exe"));
            candidates.push(exe_dir.join("resources").join("bandwidthx-service.exe"));
            if let Some(parent) = exe_dir.parent() {
                candidates.push(parent.join("resources").join("bandwidthx-service.exe"));
                candidates.push(parent.join("bandwidthx-service.exe"));
            }

            // Walk ancestors for workspace dev builds (target/release and target/debug)
            for ancestor in exe_dir.ancestors().take(5) {
                candidates.push(
                    ancestor
                        .join("target")
                        .join("release")
                        .join("bandwidthx-service.exe"),
                );
                candidates.push(
                    ancestor
                        .join("target")
                        .join("debug")
                        .join("bandwidthx-service.exe"),
                );
            }
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(
            cwd.join("target")
                .join("release")
                .join("bandwidthx-service.exe"),
        );
        candidates.push(
            cwd.join("target")
                .join("debug")
                .join("bandwidthx-service.exe"),
        );
        candidates.push(
            cwd.join("src-tauri")
                .join("resources")
                .join("bandwidthx-service.exe"),
        );
    }

    // Require size > 1024 bytes so a 0-byte build.rs placeholder is skipped in favor of a real executable
    candidates.into_iter().find(|p| {
        p.is_file()
            && std::fs::metadata(p)
                .map(|m| m.len() > 1024)
                .unwrap_or(false)
    })
}

fn shell_execute_elevated(file: &str, params: &str) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;

    let verb_w: Vec<u16> = "runas\0".encode_utf16().collect();
    let file_w: Vec<u16> = file.encode_utf16().chain(std::iter::once(0)).collect();
    let params_w: Vec<u16> = params.encode_utf16().chain(std::iter::once(0)).collect();

    let res = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb_w.as_ptr(),
            file_w.as_ptr(),
            params_w.as_ptr(),
            std::ptr::null(),
            SW_HIDE,
        )
    } as isize;

    if res > 32 {
        Ok(())
    } else {
        Err(format!(
            "Elevated operation cancelled or failed (ShellExecuteW code {}). Approve the UAC prompt to install/start the BandwidthX Service.",
            res
        ))
    }
}

/// Ensures the BandwidthX Windows Service is installed, started, and answering IPC requests.
pub async fn install_or_start_bandwidthx_service(
    service_client: &ServiceClient,
) -> Result<bool, String> {
    // 1. Fast path: already running and responsive over IPC
    if service_client.ping().await {
        return Ok(true);
    }
    let status = service_client.get_service_status().await;
    if status.is_running && status.is_service_connected {
        return Ok(true);
    }

    let is_admin = HardenedWfpEngine::is_admin();
    let scm_state = query_service_state("BandwidthX");

    match scm_state {
        Some(SERVICE_RUNNING) | Some(SERVICE_START_PENDING) => {
            // Service is already starting or running; wait briefly for pipes to come online
        }
        Some(_) => {
            // Service is registered in SCM but stopped/paused -> start it
            if is_admin {
                let mgr = WindowsServiceManager::new();
                mgr.start_service("BandwidthX")?;
            } else {
                shell_execute_elevated("sc.exe", "start BandwidthX")?;
            }
        }
        None => {
            // Service is not installed yet -> locate binary and run --install then --start
            let service_bin = locate_service_binary().ok_or_else(|| {
                "Could not locate bandwidthx-service.exe next to BandwidthX. Please build the workspace (`cargo build --release -p bandwidthx-service`) or reinstall BandwidthX.".to_string()
            })?;

            if is_admin {
                let install_out = Command::new(&service_bin)
                    .arg("--install")
                    .output()
                    .map_err(|e| {
                        format!("Failed to launch bandwidthx-service.exe --install: {}", e)
                    })?;
                if !install_out.status.success() {
                    let stderr = String::from_utf8_lossy(&install_out.stderr);
                    let stdout = String::from_utf8_lossy(&install_out.stdout);
                    return Err(format!(
                        "Failed to install BandwidthX Service: {}{}",
                        stderr.trim(),
                        if stderr.trim().is_empty() {
                            stdout.trim()
                        } else {
                            ""
                        }
                    ));
                }

                let start_out =
                    Command::new(&service_bin)
                        .arg("--start")
                        .output()
                        .map_err(|e| {
                            format!("Failed to launch bandwidthx-service.exe --start: {}", e)
                        })?;
                if !start_out.status.success() {
                    let stderr = String::from_utf8_lossy(&start_out.stderr);
                    let stdout = String::from_utf8_lossy(&start_out.stdout);
                    return Err(format!(
                        "BandwidthX Service installed but failed to start: {}{}",
                        stderr.trim(),
                        if stderr.trim().is_empty() {
                            stdout.trim()
                        } else {
                            ""
                        }
                    ));
                }
            } else {
                let bin_str = service_bin.to_string_lossy();
                let cmd_args = format!(
                    "/C \"\"{}\" --install && \"{}\" --start\"",
                    bin_str, bin_str
                );
                shell_execute_elevated("cmd.exe", &cmd_args)?;
            }
        }
    }

    // Poll up to 5 seconds (20 x 250ms) until the service responds over IPC
    for _ in 0..20 {
        tokio::time::sleep(Duration::from_millis(250)).await;
        if service_client.ping().await {
            return Ok(true);
        }
    }

    // Final check via GetServiceStatus
    if service_client.get_service_status().await.is_running {
        return Ok(true);
    }

    Err(
        "BandwidthX Service did not respond over IPC within 5 seconds. Verify the Windows Service 'BandwidthX' is running in services.msc or approve the UAC prompt."
            .to_string(),
    )
}
