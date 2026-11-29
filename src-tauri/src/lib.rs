pub mod commands;
pub mod network;
pub mod process;
pub mod service;
pub mod storage;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use parking_lot::RwLock;
use tauri::{
    window::{Effect, EffectsBuilder},
    Emitter, Manager, Theme,
};

use commands::AppState;
use network::{CentralizedTelemetryManager, NetworkTelemetryEngine, SpeedTestEngine};
use process::ProcessManager;
use service::{ServiceClient, WindowsServiceManager};
use storage::Database;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let db_path = std::env::current_dir()
        .unwrap_or_else(|_| std::path::PathBuf::from("."))
        .join("bandwidthx.db");

    let db = Database::new(db_path).expect("Failed to initialize SQLite database");
    let initial_rules = db.get_rules().unwrap_or_default();
    let initial_settings = db.get_all_settings().unwrap_or_default();

    let telemetry_engine = Arc::new(NetworkTelemetryEngine::new());
    if let Some(adapter) = initial_settings.get("selected_adapter") {
        telemetry_engine.set_selected_adapter(adapter);
    }

    let initial_interval = initial_settings
        .get("monitoring_interval_ms")
        .and_then(|s| s.parse::<u64>().ok())
        .map(|v| v.clamp(500, 10000))
        .unwrap_or(1000);

    let process_mgr = Arc::new(ProcessManager::new());
    let centralized_telemetry = Arc::new(CentralizedTelemetryManager::new(
        Arc::clone(&telemetry_engine),
        Arc::clone(&process_mgr),
    ));
    let speedtest = Arc::new(SpeedTestEngine::new());
    let windows_services = Arc::new(WindowsServiceManager::new());

    let initial_theme = initial_settings
        .get("theme")
        .cloned()
        .unwrap_or_else(|| "system".to_string());

    let state = AppState {
        centralized_telemetry,
        process_mgr,
        speedtest,
        windows_services,
        service: ServiceClient::new(),
        db,
        window_visible: AtomicBool::new(true),
        frontend_subscribed: AtomicBool::new(false),
        mica_active: AtomicBool::new(false),
        monitoring_interval_ms: AtomicU64::new(initial_interval),
        cached_rules: RwLock::new(initial_rules),
    };

    tauri::Builder::default()
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            commands::get_telemetry_snapshot,
            commands::set_telemetry_subscription,
            commands::list_network_adapters,
            commands::get_mica_active,
            commands::set_app_theme,
            commands::get_global_network_stats,
            commands::get_process_network_list,
            commands::terminate_process,
            commands::start_speed_test,
            commands::get_speed_test_progress,
            commands::cancel_speed_test,
            commands::get_windows_services_list,
            commands::start_windows_service,
            commands::stop_windows_service,
            commands::restart_windows_service,
            commands::get_exclusive_mode_state,
            commands::enable_exclusive_mode,
            commands::disable_exclusive_mode,
            commands::get_rules,
            commands::save_rule,
            commands::delete_rule,
            commands::emergency_restore,
            commands::get_service_status,
            commands::get_analytics,
            commands::export_analytics_csv,
            commands::get_settings,
            commands::save_settings,
        ])
        .setup(move |app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            if let Some(window) = app.get_webview_window("main") {
                let theme_opt = match initial_theme.as_str() {
                    "light" => Some(Theme::Light),
                    "dark" => Some(Theme::Dark),
                    _ => None,
                };
                let _ = window.set_theme(theme_opt);

                // Enable native Windows 11 Mica backdrop; falls back to solid CSS surface on Windows 10
                if window
                    .set_effects(EffectsBuilder::new().effect(Effect::Mica).build())
                    .is_ok()
                {
                    let state = app.state::<AppState>();
                    state.mica_active.store(true, Ordering::SeqCst);
                }
            }

            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut last_analytics_flush = Instant::now();
                loop {
                    let (visible, subscribed, interval_ms) = {
                        let state = app_handle.state::<AppState>();
                        let win_vis = app_handle
                            .get_webview_window("main")
                            .map(|w| {
                                !w.is_minimized().unwrap_or(false)
                                    && w.is_visible().unwrap_or(true)
                            })
                            .unwrap_or(true);
                        let user_vis = state.window_visible.load(Ordering::SeqCst) && win_vis;
                        let sub = state.frontend_subscribed.load(Ordering::SeqCst);
                        let iv = state.monitoring_interval_ms.load(Ordering::SeqCst);
                        (user_vis, sub, iv)
                    };

                    if visible && subscribed {
                        let payload = {
                            let state = app_handle.state::<AppState>();
                            state.build_snapshot_payload()
                        };
                        let _ = app_handle.emit("telemetry://snapshot", &payload);
                    }

                    // Flush buffered analytics deltas to SQLite once per 60 seconds
                    if last_analytics_flush.elapsed() >= Duration::from_secs(60) {
                        let state = app_handle.state::<AppState>();
                        let batch = state.centralized_telemetry.drain_pending_analytics();
                        if !batch.is_empty() {
                            let _ = state.db.log_analytics_batch(&batch);
                        }
                        last_analytics_flush = Instant::now();
                    }

                    // Slow to 5 s when hidden/minimized or unsubscribed to keep idle CPU near 0%
                    let sleep_ms = if visible && subscribed {
                        interval_ms.max(500)
                    } else {
                        5000
                    };
                    tokio::time::sleep(Duration::from_millis(sleep_ms)).await;
                }
            });

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                // Flush remaining analytics and purge all dynamic WFP filters on exit
                if let Some(state) = app_handle.try_state::<AppState>() {
                    let batch = state.centralized_telemetry.drain_pending_analytics();
                    if !batch.is_empty() {
                        let _ = state.db.log_analytics_batch(&batch);
                    }
                    state.service.emergency_restore();
                }
            }
        });
}
