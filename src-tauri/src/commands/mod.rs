use crate::network::{
    CentralizedTelemetryManager, NetHealthMonitor, NetHealthSnapshot, SpeedTestEngine,
    SpeedTestProgress,
};
use crate::process::ProcessManager;
use crate::service::{
    install_or_start_bandwidthx_service, ServiceClient, WindowsServiceInfo, WindowsServiceManager,
};
use crate::storage::Database;
use bandwidthx_common::{
    ExclusiveModeState, GlobalNetworkStats, HardenedWfpEngine, NetworkAdapterInfo, NetworkRule,
    ProcessNetworkInfo, RuleType, ServiceStatus, TelemetrySnapshotPayload,
};
use parking_lot::RwLock;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{Emitter, State};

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

/// Updates `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\BandwidthX` safely without panics.
fn apply_start_with_windows(enable: bool) -> Result<(), String> {
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_SET_VALUE, REG_SZ,
    };

    let subkey: Vec<u16> = r"Software\Microsoft\Windows\CurrentVersion\Run\0"
        .encode_utf16()
        .collect();
    let value_name: Vec<u16> = "BandwidthX\0".encode_utf16().collect();

    unsafe {
        let mut hkey: HKEY = std::ptr::null_mut();
        let open_res = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        );
        if open_res != 0 {
            return Err(format!("Failed to open HKCU Run key (code {})", open_res));
        }

        let result = if enable {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let quoted = format!("\"{}\"", exe.to_string_lossy());
            let data_w: Vec<u16> = quoted.encode_utf16().chain(std::iter::once(0)).collect();
            let byte_len = (data_w.len() * std::mem::size_of::<u16>()) as u32;
            let set_res = RegSetValueExW(
                hkey,
                value_name.as_ptr(),
                0,
                REG_SZ,
                data_w.as_ptr() as *const u8,
                byte_len,
            );
            if set_res == 0 {
                Ok(())
            } else {
                Err(format!("RegSetValueExW failed (code {})", set_res))
            }
        } else {
            let del_res = RegDeleteValueW(hkey, value_name.as_ptr());
            // ERROR_FILE_NOT_FOUND (2) is fine when removing an already absent startup entry
            if del_res == 0 || del_res == 2 {
                Ok(())
            } else {
                Err(format!("RegDeleteValueW failed (code {})", del_res))
            }
        };

        RegCloseKey(hkey);
        result
    }
}

pub struct AppState {
    pub centralized_telemetry: Arc<CentralizedTelemetryManager>,
    pub process_mgr: Arc<ProcessManager>,
    pub speedtest: Arc<SpeedTestEngine>,
    pub net_health: Arc<NetHealthMonitor>,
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

    pub async fn build_snapshot_payload(&self) -> TelemetrySnapshotPayload {
        let (exclusive_state, service_status) = tokio::join!(
            self.service.get_exclusive_mode_state(),
            self.service.get_service_status(),
        );
        let rules = self.cached_rules.read().clone();
        let blocked_paths: Vec<String> = rules
            .iter()
            .filter(|r| r.enabled && r.rule_type == RuleType::Block)
            .map(|r| r.executable_path.clone())
            .collect();

        let etw_data = if service_status.is_running {
            self.service.get_process_telemetry().await
        } else {
            None
        };

        let telemetry_mgr = Arc::clone(&self.centralized_telemetry);
        let target_path = exclusive_state.target_exe_path.clone();
        let snapshot = tokio::task::spawn_blocking(move || {
            telemetry_mgr.get_snapshot_with_etw(target_path.as_deref(), &blocked_paths, etw_data)
        })
        .await
        .unwrap_or_else(|_| {
            self.centralized_telemetry
                .get_snapshot(exclusive_state.target_exe_path.as_deref(), &[])
        });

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
            "theme": get_str("theme", "dark"),
            "fail_safe_timeout_seconds": parse_u64("fail_safe_timeout_seconds", 30),
            "exclusive_exemptions": exemptions,
        })
    }
}

#[tauri::command]
pub async fn get_telemetry_snapshot(
    state: State<'_, AppState>,
) -> Result<TelemetrySnapshotPayload, String> {
    Ok(state.build_snapshot_payload().await)
}

#[tauri::command(rename_all = "snake_case")]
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
pub async fn get_global_network_stats(
    state: State<'_, AppState>,
) -> Result<GlobalNetworkStats, String> {
    Ok(state.build_snapshot_payload().await.stats)
}

#[tauri::command]
pub async fn get_process_network_list(
    state: State<'_, AppState>,
) -> Result<Vec<ProcessNetworkInfo>, String> {
    Ok(state.build_snapshot_payload().await.processes)
}

#[tauri::command(rename_all = "snake_case")]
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

#[tauri::command(rename_all = "snake_case")]
pub async fn start_speed_test(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    custom_endpoint: Option<String>,
) -> Result<SpeedTestProgress, String> {
    let speedtest = Arc::clone(&state.speedtest);
    speedtest.run_test(custom_endpoint, Some(app)).await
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
pub async fn get_net_health(state: State<'_, AppState>) -> Result<NetHealthSnapshot, String> {
    Ok(state.net_health.get_snapshot())
}

#[tauri::command]
pub async fn run_net_health_probe(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<NetHealthSnapshot, String> {
    let snapshot = state.net_health.run_probe().await;
    let _ = app.emit("nethealth://update", &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub fn get_windows_services_list(
    state: State<'_, AppState>,
) -> Result<Vec<WindowsServiceInfo>, String> {
    state.windows_services.list_services()
}

#[tauri::command(rename_all = "snake_case")]
pub fn start_windows_service(
    state: State<'_, AppState>,
    service_name: String,
) -> Result<bool, String> {
    require_admin_privileges("start Windows services")?;
    state.windows_services.start_service(&service_name)
}

#[tauri::command(rename_all = "snake_case")]
pub fn stop_windows_service(
    state: State<'_, AppState>,
    service_name: String,
) -> Result<bool, String> {
    require_admin_privileges("stop Windows services")?;
    state.windows_services.stop_service(&service_name)
}

#[tauri::command(rename_all = "snake_case")]
pub fn restart_windows_service(
    state: State<'_, AppState>,
    service_name: String,
) -> Result<bool, String> {
    require_admin_privileges("restart Windows services")?;
    state.windows_services.restart_service(&service_name)
}

#[tauri::command]
pub async fn get_exclusive_mode_state(
    state: State<'_, AppState>,
) -> Result<ExclusiveModeState, String> {
    Ok(state.service.get_exclusive_mode_state().await)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn enable_exclusive_mode(
    state: State<'_, AppState>,
    target_pid: u32,
    target_creation_time: Option<u64>,
    exe_path: String,
    app_name: String,
    exemptions: Option<Vec<String>>,
) -> Result<ExclusiveModeState, String> {
    require_admin_privileges("enable Exclusive Mode")?;

    // Resolve the exact 64-bit Windows FILETIME directly in Rust so JavaScript 53-bit float
    // precision loss never causes false PID-reuse mismatches in the privileged service.
    let claimed_ts = target_creation_time.unwrap_or(0);
    let (live_ts, live_path) = state.process_mgr.get_process_identity(target_pid);
    let (resolved_pid, resolved_ts, resolved_path) = if live_ts > 0
        && live_path.eq_ignore_ascii_case(&exe_path)
    {
        if claimed_ts > 0 && live_ts.abs_diff(claimed_ts) > 10_000_000 {
            return Err(format!(
                "Process PID {} changed before Exclusive Mode was confirmed. Please re-select {}.",
                target_pid, app_name
            ));
        }
        (target_pid, live_ts, live_path)
    } else {
        // If the selected worker PID just exited (common in multi-process browsers/apps),
        // locate another live sibling process with the exact same executable path.
        let sibling = state
            .process_mgr
            .find_live_process_by_path(&exe_path)
            .ok_or_else(|| {
                format!(
                    "Target application '{}' is no longer running (PID {} exited).",
                    app_name, target_pid
                )
            })?;
        (sibling.0, sibling.1, sibling.2)
    };

    state
        .service
        .enable_exclusive_mode(
            resolved_pid,
            resolved_ts,
            &resolved_path,
            &app_name,
            exemptions.unwrap_or_default(),
        )
        .await
}

#[tauri::command]
pub fn get_mica_active(state: State<'_, AppState>) -> bool {
    state.mica_active.load(Ordering::SeqCst)
}

#[tauri::command(rename_all = "snake_case")]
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
pub async fn disable_exclusive_mode(
    state: State<'_, AppState>,
) -> Result<ExclusiveModeState, String> {
    require_admin_privileges("disable Exclusive Mode")?;
    state.service.disable_exclusive_mode().await
}

#[tauri::command]
pub fn get_rules(state: State<'_, AppState>) -> Vec<NetworkRule> {
    state.cached_rules.read().clone()
}

#[tauri::command(rename_all = "snake_case")]
pub async fn save_rule(
    state: State<'_, AppState>,
    rule: NetworkRule,
) -> Result<NetworkRule, String> {
    if rule.rule_type == RuleType::Block {
        if rule.enabled {
            require_admin_privileges("enforce application firewall blocks")?;
            state
                .service
                .block_application(rule.executable_path.clone(), rule.app_name.clone())
                .await?;
        } else {
            let service_online = state.service.get_service_status().await.is_running;
            if service_online {
                require_admin_privileges("disable an active application firewall block")?;
                state
                    .service
                    .remove_rule_with_id(rule.id.clone(), rule.executable_path.clone())
                    .await?;
            }
        }
    }

    state.db.save_rule(&rule).map_err(|e| e.to_string())?;
    state.refresh_rules_cache();
    Ok(rule)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_rule(
    state: State<'_, AppState>,
    rule_id: String,
    exe_path: String,
) -> Result<bool, String> {
    if !exe_path.trim().is_empty() && state.service.get_service_status().await.is_running {
        require_admin_privileges("remove active WFP firewall rules")?;
        state
            .service
            .remove_rule_with_id(rule_id.clone(), exe_path)
            .await?;
    }
    let deleted = state.db.delete_rule(&rule_id).map_err(|e| e.to_string())?;
    state.refresh_rules_cache();
    Ok(deleted)
}

#[tauri::command]
pub async fn emergency_restore(state: State<'_, AppState>) -> Result<bool, String> {
    require_admin_privileges("execute Emergency Restore")?;
    state.service.emergency_restore().await?;
    Ok(true)
}

#[tauri::command]
pub async fn get_service_status(state: State<'_, AppState>) -> Result<ServiceStatus, String> {
    Ok(state.service.get_service_status().await)
}

#[tauri::command]
pub async fn start_bandwidthx_service(state: State<'_, AppState>) -> Result<bool, String> {
    install_or_start_bandwidthx_service(&state.service).await
}

#[tauri::command]
pub async fn install_or_start_service(state: State<'_, AppState>) -> Result<bool, String> {
    install_or_start_bandwidthx_service(&state.service).await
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

#[tauri::command(rename_all = "snake_case")]
pub fn get_analytics(
    state: State<'_, AppState>,
    range: String,
) -> Result<Vec<serde_json::Value>, String> {
    state.db.get_analytics(&range).map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub fn export_analytics_csv(state: State<'_, AppState>, range: String) -> Result<String, String> {
    state
        .db
        .export_csv_for_range(&range)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn reset_database(state: State<'_, AppState>) -> Result<bool, String> {
    // Discard buffered in-memory deltas so cleared logs aren't re-flushed on the next 60s tick
    let _ = state.centralized_telemetry.drain_pending_analytics();
    state.db.reset_database().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> serde_json::Value {
    state.read_settings_json()
}

#[tauri::command(rename_all = "snake_case")]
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
        state
            .centralized_telemetry
            .set_monitoring_interval_ms(clamped);
    }
    if let Some(start_with_win) = obj.get("start_with_windows").and_then(|v| v.as_bool()) {
        if let Err(e) = apply_start_with_windows(start_with_win) {
            log::warn!("Failed to update HKCU Run startup registry key: {}", e);
        }
    }
    if let Some(retention) = obj.get("data_retention_days").and_then(|v| v.as_u64()) {
        let _ = state
            .db
            .prune_old_analytics(retention.clamp(1, 3650) as u32);
    }
    true
}
