use bandwidthx_app_lib::network::NetworkTelemetryEngine;
use bandwidthx_app_lib::storage::Database;
use bandwidthx_common::{Direction, NetworkRule, RuleType};

#[test]
fn test_sqlite_rules_and_analytics() {
    let temp_db = std::env::temp_dir().join(format!(
        "test_bandwidthx_{}.db",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let db = Database::new(temp_db.clone()).expect("Init DB");

    // Test saving rule
    let rule = NetworkRule {
        id: "test-rule-1".to_string(),
        app_name: "Spotify".to_string(),
        executable_path: r"C:\Users\Test\AppData\Roaming\Spotify\Spotify.exe".to_string(),
        rule_type: RuleType::Block,
        direction: Direction::Both,
        limit_bytes_per_sec: None,
        enabled: true,
        created_at: "2026-11-14 10:00:00".to_string(),
        updated_at: "2026-11-14 10:00:00".to_string(),
    };

    db.save_rule(&rule).expect("Save rule");
    let rules = db.get_rules().expect("Get rules");
    assert_eq!(rules.len(), 1);
    assert_eq!(rules[0].app_name, "Spotify");
    assert_eq!(rules[0].rule_type, RuleType::Block);

    // Test analytics logging
    db.log_analytics("Spotify", &rule.executable_path, 1048576, 524288)
        .expect("Log analytics");
    let analytics = db.get_analytics("hourly").expect("Get analytics");
    assert_eq!(analytics.len(), 1);

    // Test CSV export
    let csv = db.export_csv().expect("Export CSV");
    assert!(csv.contains("Application,ExecutablePath,BytesDownloaded,BytesUploaded,Timestamp"));
    assert!(csv.contains("Spotify"));

    // Cleanup
    let _ = std::fs::remove_file(temp_db);
}

#[test]
fn test_iphelper_live_telemetry() {
    let telemetry = NetworkTelemetryEngine::new();
    let stats = telemetry.poll_global_stats();

    // On any active machine, bytes sent or received must be greater than zero or valid non-negative values
    assert!(stats.total_download_bytes > 0 || stats.total_upload_bytes > 0 || stats.is_connected);
    assert!(!stats.adapter_name.is_empty());

    // Test socket detection
    let (tcp, udp) = telemetry.get_active_socket_counts();
    println!(
        "Detected {} TCP sockets and {} UDP sockets on Windows system",
        tcp, udp
    );
    assert!(
        tcp + udp > 0,
        "Should detect at least one socket on a running Windows OS"
    );
}

#[test]
fn test_sqlite_settings_persistence() {
    let temp_db = std::env::temp_dir().join(format!(
        "test_bw_settings_{}.db",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let db = Database::new(temp_db.clone()).expect("Init DB");

    db.set_setting("selected_adapter", "Wi-Fi")
        .expect("Set adapter");
    db.set_setting("monitoring_interval_ms", "1000")
        .expect("Set interval");
    db.set_setting("theme", "system").expect("Set theme");

    let map = db.get_all_settings().expect("Get settings");
    assert_eq!(
        map.get("selected_adapter").map(String::as_str),
        Some("Wi-Fi")
    );
    assert_eq!(
        map.get("monitoring_interval_ms").map(String::as_str),
        Some("1000")
    );
    assert_eq!(map.get("theme").map(String::as_str), Some("system"));

    let _ = std::fs::remove_file(temp_db);
}

#[test]
fn test_sqlite_analytics_batch() {
    let temp_db = std::env::temp_dir().join(format!(
        "test_bw_batch_{}.db",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let db = Database::new(temp_db.clone()).expect("Init DB");

    let batch = vec![
        (
            "chrome.exe".to_string(),
            r"C:\chrome.exe".to_string(),
            1000u64,
            200u64,
        ),
        (
            "chrome.exe".to_string(),
            r"C:\chrome.exe".to_string(),
            500u64,
            100u64,
        ),
        (
            "discord.exe".to_string(),
            r"C:\discord.exe".to_string(),
            300u64,
            400u64,
        ),
    ];
    db.log_analytics_batch(&batch).expect("Log analytics batch");

    let analytics = db.get_analytics("hourly").expect("Get analytics");
    assert_eq!(analytics.len(), 2);
    assert_eq!(analytics[0]["app_name"], "chrome.exe");
    assert_eq!(analytics[0]["bytes_downloaded"], 1500);
    assert_eq!(analytics[0]["bytes_uploaded"], 300);

    let _ = std::fs::remove_file(temp_db);
}

#[test]
fn test_live_process_identity_resolution() {
    use bandwidthx_app_lib::network::CentralizedTelemetryManager;
    use bandwidthx_app_lib::process::ProcessManager;
    use std::sync::Arc;

    let engine = Arc::new(NetworkTelemetryEngine::new());
    let proc_mgr = Arc::new(ProcessManager::new());
    let mgr = CentralizedTelemetryManager::new(engine, proc_mgr);
    let snap = mgr.sample_fresh(None, &[]);

    assert!(
        !snap.processes.is_empty(),
        "Expected active network processes"
    );
    let total = snap.processes.len().min(20);
    let mut named = 0usize;
    let mut with_icon = 0usize;
    for p in snap.processes.iter().take(20) {
        if !p.display_name.is_empty() {
            named += 1;
        }
        if p.icon_data_url.is_some() {
            with_icon += 1;
        }
        println!(
            "PID={:<6} raw={:<24} display={:<36} sig={:?} icon={} protected={}",
            p.pid,
            p.name,
            p.display_name,
            p.signature_status,
            p.icon_data_url.is_some(),
            p.is_protected
        );
    }
    println!(
        "Identity summary (first {} processes): named={}/{}, icons={}/{}",
        total, named, total, with_icon, total
    );
    assert_eq!(
        named, total,
        "Every process must have a non-empty display_name"
    );
}

#[test]
fn test_service_safety_classification_and_protected_stop_rejection() {
    use bandwidthx_app_lib::service::{ServiceSafetyClassification, WindowsServiceManager};

    assert_eq!(
        WindowsServiceManager::classify_service("BFE", None),
        ServiceSafetyClassification::Protected
    );
    assert_eq!(
        WindowsServiceManager::classify_service("mpssvc", None),
        ServiceSafetyClassification::Protected
    );
    assert_eq!(
        WindowsServiceManager::classify_service("Dnscache", None),
        ServiceSafetyClassification::Protected
    );
    assert_eq!(
        WindowsServiceManager::classify_service(
            "Spooler",
            Some(r"C:\Windows\System32\spoolsv.exe")
        ),
        ServiceSafetyClassification::System
    );
    assert_eq!(
        WindowsServiceManager::classify_service(
            "CustomAppSvc",
            Some(r"C:\Program Files\Vendor\svc.exe")
        ),
        ServiceSafetyClassification::User
    );

    let mgr = WindowsServiceManager::new();
    let stop_err = mgr
        .stop_service("BFE")
        .expect_err("Stopping protected service must be rejected");
    assert!(
        stop_err.contains("protected Windows core service"),
        "Unexpected error: {}",
        stop_err
    );
}
