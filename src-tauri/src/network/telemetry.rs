use std::sync::Arc;
use std::time::{Duration, Instant};
use parking_lot::{Mutex, RwLock};

use bandwidthx_common::{GlobalNetworkStats, ProcessNetworkInfo};
use crate::network::iphelper::{compute_ema, NetworkTelemetryEngine};
use crate::process::ProcessManager;

const EMA_ALPHA: f64 = 0.3;

#[derive(Clone)]
pub struct TelemetrySnapshot {
    pub global_stats: GlobalNetworkStats,
    pub smoothed_download_bps: u64,
    pub smoothed_upload_bps: u64,
    pub processes: Vec<ProcessNetworkInfo>,
    pub timestamp: Instant,
}

pub struct CentralizedTelemetryManager {
    telemetry_engine: Arc<NetworkTelemetryEngine>,
    process_manager: Arc<ProcessManager>,
    cached_snapshot: RwLock<Option<TelemetrySnapshot>>,
    sampling_lock: Mutex<()>,
    ema_state: Mutex<(f64, f64)>,
}

impl CentralizedTelemetryManager {
    pub fn new(
        telemetry_engine: Arc<NetworkTelemetryEngine>,
        process_manager: Arc<ProcessManager>,
    ) -> Self {
        Self {
            telemetry_engine,
            process_manager,
            cached_snapshot: RwLock::new(None),
            sampling_lock: Mutex::new(()),
            ema_state: Mutex::new((0.0, 0.0)),
        }
    }

    /// Obtains an atomic, synchronized telemetry snapshot.
    /// Serializes `sample_fresh` with `sampling_lock` so concurrent callers never race
    /// on cold or expired caches.
    pub fn get_snapshot(
        &self,
        exclusive_target_path: Option<&str>,
        blocked_paths: &[String],
    ) -> TelemetrySnapshot {
        let max_age = Duration::from_millis(800);

        {
            let cache = self.cached_snapshot.read();
            if let Some(ref snapshot) = *cache {
                if snapshot.timestamp.elapsed() < max_age {
                    return snapshot.clone();
                }
            }
        }

        self.sample_fresh(exclusive_target_path, blocked_paths)
    }

    /// Gathers live metrics from Windows IP Helper, TCP EStats, and ToolHelp32 process snapshots
    /// under a single-flight lock to prevent duplicate baseline resets.
    pub fn sample_fresh(
        &self,
        exclusive_target_path: Option<&str>,
        blocked_paths: &[String],
    ) -> TelemetrySnapshot {
        let _guard = self.sampling_lock.lock();

        // Double-check cache after acquiring single-flight lock
        {
            let cache = self.cached_snapshot.read();
            if let Some(ref snapshot) = *cache {
                if snapshot.timestamp.elapsed() < Duration::from_millis(500) {
                    return snapshot.clone();
                }
            }
        }

        // 1. Poll interface throughput, sockets, and EStats per-PID metrics in one pass
        let (global_stats, sockets_by_pid, measured_traffic) =
            self.telemetry_engine.poll_telemetry_pass();

        // 2. Smooth headline display speeds with EMA (keep raw speeds in global_stats for charts)
        let (smoothed_down, smoothed_up) = {
            let mut ema = self.ema_state.lock();
            let next_down = compute_ema(ema.0, global_stats.download_speed_bps, EMA_ALPHA);
            let next_up = compute_ema(ema.1, global_stats.upload_speed_bps, EMA_ALPHA);
            *ema = (next_down as f64, next_up as f64);
            (next_down, next_up)
        };

        // 3. Associate with running processes and validate PID lifetime
        let processes = self.process_manager.get_processes_with_network(
            &sockets_by_pid,
            &measured_traffic,
            exclusive_target_path,
            blocked_paths,
        );

        let snapshot = TelemetrySnapshot {
            global_stats,
            smoothed_download_bps: smoothed_down,
            smoothed_upload_bps: smoothed_up,
            processes,
            timestamp: Instant::now(),
        };

        *self.cached_snapshot.write() = Some(snapshot.clone());

        snapshot
    }

    pub fn get_global_stats(
        &self,
        exclusive_target: Option<&str>,
        blocked: &[String],
    ) -> GlobalNetworkStats {
        self.get_snapshot(exclusive_target, blocked).global_stats
    }

    pub fn get_processes(
        &self,
        exclusive_target: Option<&str>,
        blocked: &[String],
    ) -> Vec<ProcessNetworkInfo> {
        self.get_snapshot(exclusive_target, blocked).processes
    }

    pub fn engine(&self) -> &Arc<NetworkTelemetryEngine> {
        &self.telemetry_engine
    }
}
