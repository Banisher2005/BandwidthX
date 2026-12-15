use crate::network::{CentralizedTelemetryManager, SpeedTestEngine, SpeedTestProgress};
use crate::process::ProcessManager;
use crate::service::{ServiceClient, WindowsServiceInfo, WindowsServiceManager};
use crate::storage::Database;
use bandwidthx_common::{
    ExclusiveModeState, GlobalNetworkStats, HardenedWfpEngine, NetworkAdapterInfo, NetworkRule,
    ProcessNetworkInfo, RuleType, ServiceStatus, TelemetrySnapshotPayload,
};

fn require_admin_privileges(action: &str) -> Result<(), String> {
    if HardenedWfpEngine::is_admin() {
        Ok(())
    } else {
        Err(format!(
            "Administrator privileges are required to {}. Click 'Elevate Session' to approve UAC.",
            action
        ))
    }
}
use parking_lot::RwLock;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use tauri::State;

pub struct AppState {
    pub centralized_telemetry: Arc<CentralizedTelemetryManager>,
    pub process_mgr: Arc<ProcessManager>,
    pub speedtest: Arc<SpeedTestEngine>,
    pub windows_services: Arc<WindowsServiceManager>,
    pub service: ServiceClient,
    pub db: Database,
    pub window_visible: AtomicBool,
    pub frontend_subscribed: AtomicBool,
    pub mica_active: AtomicBool,
    pub monitoring_interval_ms: AtomicU64,
    pub cached_rules: RwLock<Vec<NetworkRule>>,
}

impl AppState {
    pub fn refresh_rules_cache(&self) -> Vec<NetworkRule> {
        let rules = self.db.get_rules().unwrap_or_default();
        *self.cached_rules.write() = rules.clone();
        rules
    }

    pub fn build_snapshot_payload(&self) -> TelemetrySnapshotPayload {
        let exclusive_state = self.service.get_exclusive_mode_state();
        let service_status = self.service.get_service_status();
        let rules = self.cached_rules.read().clone();
        let blocked_paths: Vec<String> = rules
            .iter()
            .filter(|r| r.enabled && r.rule_type == RuleType::Block)
            .map(|r| r.executable_path.clone())
            .collect();

        let etw_data = if service_status.is_running {
            self.service.get_process_telemetry()
        } else {
            None
        };

        let snapshot = self.centralized_telemetry.get_snapshot_with_etw(
            exclusive_state.target_exe_path.as_deref(),
            &blocked_paths,
            etw_data,
        );

        TelemetrySnapshotPayload {
            stats: snapshot.global_stats,
            smoothed_download_bps: snapshot.smoothed_download_bps,
            smoothed_upload_bps: snapshot.smoothed_upload_bps,
            processes: snapshot.processes,
            exclusive_state,
            service_status,
            rules,
            telemetry_source: snapshot.telemetry_source,
        }
    }

    pub fn read_settings_json(&self) -> serde_json::Value {
        let map = self.db.get_all_settings().unwrap_or_default();
        let parse_bool = |k: &str, default: bool| -> bool {
            map.get(k)
                .and_then(|v| v.parse::<bool>().ok())
                .unwrap_or(default)
        };
        let parse_u64 = |k: &str, default: u64| -> u64 {
            map.get(k)
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(default)
        };
        let get_str = |k: &str, default: &str| -> String {
            map.get(k).cloned().unwrap_or_else(|| default.to_string())
        };

        let exemptions: Vec<String> = map
            .get("exclusive_exemptions")
            .and_then(|s| serde_json::from_str::<Vec<String>>(s).ok())
            .unwrap_or_default();

        serde_json::json!({
            "start_with_windows": parse_bool("start_with_windows", false),
            "start_minimized": parse_bool("start_minimized", false),
            "monitoring_interval_ms": parse_u64("monitoring_interval_ms", 1000),
            "speed_test_endpoint": get_str("speed_test_endpoint", "https://speed.cloudflare.com"),
            "data_retention_days": parse_u64("data_retention_days", 30),
            "selected_adapter": get_str("selected_adapter", "Auto-detect active"),
            "notifications_enabled": parse_bool("notifications_enabled", true),
            "theme": get_str("theme", "system"),
            "fail_safe_timeout_seconds": parse_u64("fail_safe_timeout_seconds", 30),
            "exclusive_exemptions": exemptions,
        })
    }
}

#[tauri::command]
pub fn get_telemetry_snapshot(state: State<'_, AppState>) -> TelemetrySnapshotPayload {
    state.build_snapshot_payload()
}

#[tauri::command]
pub fn set_telemetry_subscription(
    state: State<'_, AppState>,
    subscribed: bool,
    visible: bool,
) -> bool {
    state
        .frontend_subscribed
        .store(subscribed, Ordering::SeqCst);
    state.window_visible.store(visible, Ordering::SeqCst);
    true
}

#[tauri::command]
pub fn list_network_adapters(state: State<'_, AppState>) -> Vec<NetworkAdapterInfo> {
    state.centralized_telemetry.engine().list_adapters()
}

#[tauri::command]
pub fn get_global_network_stats(state: State<'_, AppState>) -> GlobalNetworkStats {
    state.build_snapshot_payload().stats
}

#[tauri::command]
pub fn get_process_network_list(state: State<'_, AppState>) -> Vec<ProcessNetworkInfo> {
    state.build_snapshot_payload().processes
}

#[tauri::command]
pub fn terminate_process(
    state: State<'_, AppState>,
    pid: u32,
    claimed_creation_time: Option<u64>,
) -> Result<bool, String> {
    require_admin_privileges("terminate processes")?;
    state
        .process_mgr
        .terminate_process(pid, claimed_creation_time.unwrap_or(0))
}

#[tauri::command]
pub async fn start_speed_test(
    state: State<'_, AppState>,
    custom_endpoint: Option<String>,
) -> Result<SpeedTestProgress, String> {
    let speedtest = Arc::clone(&state.speedtest);
    speedtest.run_test(custom_endpoint).await
}

#[tauri::command]
pub fn get_speed_test_progress(state: State<'_, AppState>) -> SpeedTestProgress {
    state.speedtest.get_progress()
}

#[tauri::command]
pub fn cancel_speed_test(state: State<'_, AppState>) -> bool {
    state.speedtest.cancel()
}

#[tauri::command]
pub fn get_windows_services_list(
    state: State<'_, AppState>,
) -> Result<Vec<WindowsServiceInfo>, String> {
    state.windows_services.list_services()
}

#[tauri::command]
pub fn start_windows_service(
    state: State<'_, AppState>,
    service_name: String,
) -> Result<bool, String> {
    require_admin_privileges("start Windows services")?;
    state.windows_services.start_service(&service_name)
}

#[tauri::command]
pub fn stop_windows_service(
    state: State<'_, AppState>,
    service_name: String,
) -> Result<bool, String> {
    require_admin_privileges("stop Windows services")?;
    state.windows_services.stop_service(&service_name)
}

#[tauri::command]
pub fn restart_windows_service(
    state: State<'_, AppState>,
    service_name: String,
) -> Result<bool, String> {
    require_admin_privileges("restart Windows services")?;
    state.windows_services.restart_service(&service_name)
}

#[tauri::command]
pub fn get_exclusive_mode_state(state: State<'_, AppState>) -> ExclusiveModeState {
    state.service.get_exclusive_mode_state()
}

#[tauri::command]
pub fn enable_exclusive_mode(
    state: State<'_, AppState>,
    target_pid: u32,
    target_creation_time: Option<u64>,
    exe_path: String,
    app_name: String,
    exemptions: Option<Vec<String>>,
) -> Result<ExclusiveModeState, String> {
    require_admin_privileges("enable Exclusive Mode")?;
    state.service.enable_exclusive_mode(
        target_pid,
        target_creation_time.unwrap_or(0),
        &exe_path,
        &app_name,
        exemptions.unwrap_or_default(),
    )
}

#[tauri::command]
pub fn get_mica_active(state: State<'_, AppState>) -> bool {
    state.mica_active.load(Ordering::SeqCst)
}

#[tauri::command]
pub fn set_app_theme(app: tauri::AppHandle, theme: String) -> bool {
    use tauri::{Manager, Theme};
    if let Some(window) = app.get_webview_window("main") {
        let t = match theme.as_str() {
            "light" => Some(Theme::Light),
            "dark" => Some(Theme::Dark),
            _ => None,
        };
        let _ = window.set_theme(t);
    }
    true
}

#[tauri::command]
pub fn disable_exclusive_mode(state: State<'_, AppState>) -> Result<ExclusiveModeState, String> {
    require_admin_privileges("disable Exclusive Mode")?;
    state.service.disable_exclusive_mode()
}

#[tauri::command]
pub fn get_rules(state: State<'_, AppState>) -> Vec<NetworkRule> {
    state.cached_rules.read().clone()
}

#[tauri::command]
pub fn save_rule(state: State<'_, AppState>, rule: NetworkRule) -> Result<NetworkRule, String> {
    if rule.enabled && rule.rule_type == RuleType::Block {
        require_admin_privileges("enforce application firewall blocks")?;
        let _ = state
            .service
            .block_application(&rule.executable_path, &rule.app_name);
    }
    state.db.save_rule(&rule).map_err(|e| e.to_string())?;
    state.refresh_rules_cache();
    Ok(rule)
}

#[tauri::command]
pub fn delete_rule(
    state: State<'_, AppState>,
    rule_id: String,
    _exe_path: String,
) -> Result<bool, String> {
    let deleted = state.db.delete_rule(&rule_id).map_err(|e| e.to_string())?;
    state.refresh_rules_cache();
    Ok(deleted)
}

#[tauri::command]
pub fn emergency_restore(state: State<'_, AppState>) -> Result<bool, String> {
    require_admin_privileges("execute Emergency Restore")?;
    state.service.emergency_restore();
    Ok(true)
}

#[tauri::command]
pub fn get_service_status(state: State<'_, AppState>) -> ServiceStatus {
    state.service.get_service_status()
}

#[tauri::command]
pub fn start_bandwidthx_service(state: State<'_, AppState>) -> Result<bool, String> {
    require_admin_privileges("start the BandwidthX Service")?;
    state.windows_services.start_service("BandwidthX")
}

#[tauri::command]
pub fn repair_bandwidthx_service(state: State<'_, AppState>) -> Result<bool, String> {
    require_admin_privileges("restart or repair the BandwidthX Service")?;
    state.windows_services.repair_bandwidthx_service()
}

#[tauri::command]
pub fn relaunch_elevated(app: tauri::AppHandle) -> Result<bool, String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let exe_path = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe_wide: Vec<u16> = exe_path
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let verb_wide: Vec<u16> = "runas\0".encode_utf16().collect();

    // Release mutex so the elevated instance becomes the sole foreground owner
    crate::release_single_instance_mutex();

    let res = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb_wide.as_ptr(),
            exe_wide.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    } as isize;

    if res > 32 {
        app.exit(0);
        Ok(true)
    } else {
        // Re-acquire single-instance lock if the user declined UAC
        let _ = crate::acquire_single_instance_or_focus_existing();
        Err("UAC elevation was cancelled or failed".to_string())
    }
}

#[tauri::command]
pub fn get_analytics(
    state: State<'_, AppState>,
    range: String,
) -> Result<Vec<serde_json::Value>, String> {
    state.db.get_analytics(&range).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn export_analytics_csv(state: State<'_, AppState>, _range: String) -> Result<String, String> {
    state.db.export_csv().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> serde_json::Value {
    state.read_settings_json()
}

#[tauri::command]
pub fn save_settings(state: State<'_, AppState>, settings: serde_json::Value) -> bool {
    let Some(obj) = settings.as_object() else {
        return false;
    };
    for (k, v) in obj {
        let val_str = match v {
            serde_json::Value::String(s) => s.clone(),
            serde_json::Value::Bool(b) => b.to_string(),
            serde_json::Value::Number(n) => n.to_string(),
            serde_json::Value::Array(_) => v.to_string(),
            _ => continue,
        };
        let _ = state.db.set_setting(k, &val_str);
    }
    if let Some(adapter) = obj.get("selected_adapter").and_then(|v| v.as_str()) {
        state
            .centralized_telemetry
            .engine()
            .set_selected_adapter(adapter);
    }
    if let Some(interval) = obj.get("monitoring_interval_ms").and_then(|v| v.as_u64()) {
        let clamped = interval.clamp(500, 10000);
        state
            .monitoring_interval_ms
            .store(clamped, Ordering::SeqCst);
    }
    true
}
