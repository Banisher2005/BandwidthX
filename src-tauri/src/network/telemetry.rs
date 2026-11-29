use parking_lot::{Mutex, RwLock};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::network::iphelper::{
    compute_ema, compute_rate_bps, NetworkTelemetryEngine, PidTrafficSample,
};
use crate::process::ProcessManager;
use bandwidthx_common::{GlobalNetworkStats, PidByteCounter, ProcessNetworkInfo};

const EMA_ALPHA: f64 = 0.3;

#[derive(Clone)]
pub struct TelemetrySnapshot {
    pub global_stats: GlobalNetworkStats,
    pub smoothed_download_bps: u64,
    pub smoothed_upload_bps: u64,
    pub processes: Vec<ProcessNetworkInfo>,
    pub telemetry_source: String,
    pub timestamp: Instant,
}

type EtwSnapshotState = Option<(Instant, HashMap<u32, (u64, u64)>)>;

pub struct CentralizedTelemetryManager {
    telemetry_engine: Arc<NetworkTelemetryEngine>,
    process_manager: Arc<ProcessManager>,
    cached_snapshot: RwLock<Option<TelemetrySnapshot>>,
    sampling_lock: Mutex<()>,
    ema_state: Mutex<(f64, f64)>,
    etw_prev: Mutex<EtwSnapshotState>,
    pending_analytics: Mutex<HashMap<(String, String), (u64, u64)>>,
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
            etw_prev: Mutex::new(None),
            pending_analytics: Mutex::new(HashMap::new()),
        }
    }

    /// Obtains an atomic, synchronized telemetry snapshot using EStats fallback.
    pub fn get_snapshot(
        &self,
        exclusive_target_path: Option<&str>,
        blocked_paths: &[String],
    ) -> TelemetrySnapshot {
        self.get_snapshot_with_etw(exclusive_target_path, blocked_paths, None)
    }

    /// Obtains an atomic telemetry snapshot, preferring service ETW counters when active
    /// and falling back cleanly to TCP EStats otherwise.
    pub fn get_snapshot_with_etw(
        &self,
        exclusive_target_path: Option<&str>,
        blocked_paths: &[String],
        etw_data: Option<(bool, Vec<PidByteCounter>)>,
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

        self.sample_fresh_with_etw(exclusive_target_path, blocked_paths, etw_data)
    }

    pub fn sample_fresh(
        &self,
        exclusive_target_path: Option<&str>,
        blocked_paths: &[String],
    ) -> TelemetrySnapshot {
        self.sample_fresh_with_etw(exclusive_target_path, blocked_paths, None)
    }

    /// Gathers live metrics from Windows IP Helper, ETW (if active) or TCP EStats, and ToolHelp32
    /// under a single-flight lock to prevent duplicate baseline resets.
    pub fn sample_fresh_with_etw(
        &self,
        exclusive_target_path: Option<&str>,
        blocked_paths: &[String],
        etw_data: Option<(bool, Vec<PidByteCounter>)>,
    ) -> TelemetrySnapshot {
        let _guard = self.sampling_lock.lock();

        {
            let cache = self.cached_snapshot.read();
            if let Some(ref snapshot) = *cache {
                if snapshot.timestamp.elapsed() < Duration::from_millis(500) {
                    return snapshot.clone();
                }
            }
        }

        // 1. Poll interface throughput, sockets, and EStats per-PID metrics in one pass
        let (mut global_stats, sockets_by_pid, estats_traffic) =
            self.telemetry_engine.poll_telemetry_pass();

        // 2. If privileged ETW kernel network session is active, prefer its TCP+UDP counters
        let (measured_traffic, telemetry_source) = match etw_data {
            Some((true, counters)) => {
                let etw_samples = self.compute_etw_rates(&counters);
                let mut total_down = 0u64;
                let mut total_up = 0u64;
                for s in etw_samples.values() {
                    total_down += s.down_bps;
                    total_up += s.up_bps;
                }
                global_stats.app_download_bps = total_down;
                global_stats.app_upload_bps = total_up;
                (etw_samples, "etw".to_string())
            }
            _ => {
                *self.etw_prev.lock() = None;
                (estats_traffic, "estats".to_string())
            }
        };

        // 3. Smooth headline display speeds with EMA (keep raw speeds in global_stats for charts)
        let (smoothed_down, smoothed_up) = {
            let mut ema = self.ema_state.lock();
            let next_down = compute_ema(ema.0, global_stats.download_speed_bps, EMA_ALPHA);
            let next_up = compute_ema(ema.1, global_stats.upload_speed_bps, EMA_ALPHA);
            *ema = (next_down as f64, next_up as f64);
            (next_down, next_up)
        };

        // 4. Associate with running processes and validate PID lifetime
        let processes = self.process_manager.get_processes_with_network(
            &sockets_by_pid,
            &measured_traffic,
            exclusive_target_path,
            blocked_paths,
        );

        // 5. Buffer actual delta bytes in memory for batched 60s SQLite persistence
        {
            let mut buf = self.pending_analytics.lock();
            for proc_info in &processes {
                if let Some(sample) = measured_traffic.get(&proc_info.pid) {
                    if sample.down_delta_bytes > 0 || sample.up_delta_bytes > 0 {
                        let entry = buf
                            .entry((proc_info.name.clone(), proc_info.exe_path.clone()))
                            .or_insert((0, 0));
                        entry.0 += sample.down_delta_bytes;
                        entry.1 += sample.up_delta_bytes;
                    }
                }
            }
        }

        let snapshot = TelemetrySnapshot {
            global_stats,
            smoothed_download_bps: smoothed_down,
            smoothed_upload_bps: smoothed_up,
            processes,
            telemetry_source,
            timestamp: Instant::now(),
        };

        *self.cached_snapshot.write() = Some(snapshot.clone());

        snapshot
    }

    fn compute_etw_rates(&self, counters: &[PidByteCounter]) -> HashMap<u32, PidTrafficSample> {
        let now = Instant::now();
        let current_map: HashMap<u32, (u64, u64)> = counters
            .iter()
            .map(|c| (c.pid, (c.rx_bytes, c.tx_bytes)))
            .collect();

        let mut prev_guard = self.etw_prev.lock();
        let mut samples = HashMap::new();

        if let Some((prev_time, ref prev_map)) = *prev_guard {
            let dt = now.duration_since(prev_time).as_secs_f64();
            if dt >= 0.25 {
                for (&pid, &(rx, tx)) in &current_map {
                    let (prev_rx, prev_tx) = prev_map.get(&pid).copied().unwrap_or((0, 0));
                    let d_rx = rx.saturating_sub(prev_rx);
                    let d_tx = tx.saturating_sub(prev_tx);
                    let down_bps = compute_rate_bps(prev_rx, rx, dt).unwrap_or(0);
                    let up_bps = compute_rate_bps(prev_tx, tx, dt).unwrap_or(0);
                    samples.insert(
                        pid,
                        PidTrafficSample {
                            down_bps,
                            up_bps,
                            down_delta_bytes: d_rx,
                            up_delta_bytes: d_tx,
                        },
                    );
                }
                *prev_guard = Some((now, current_map));
            }
        } else {
            *prev_guard = Some((now, current_map));
        }

        samples
    }

    pub fn drain_pending_analytics(&self) -> Vec<(String, String, u64, u64)> {
        let mut buf = self.pending_analytics.lock();
        buf.drain()
            .map(|((name, path), (down, up))| (name, path, down, up))
            .collect()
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_compute_etw_rates_baseline_delta_and_reset() {
        let engine = Arc::new(NetworkTelemetryEngine::new());
        let proc_mgr = Arc::new(ProcessManager::new());
        let mgr = CentralizedTelemetryManager::new(engine, proc_mgr);

        // First call records baseline only and yields no synthetic rates
        let first = mgr.compute_etw_rates(&[PidByteCounter {
            pid: 555,
            rx_bytes: 1_000,
            tx_bytes: 500,
        }]);
        assert!(first.is_empty());

        // Backdate baseline timestamp so dt >= 0.25s without flakiness
        {
            let mut prev = mgr.etw_prev.lock();
            let (_, map) = prev.take().unwrap();
            *prev = Some((Instant::now() - Duration::from_secs(1), map));
        }

        // Second call computes accurate deltas (rx +2000, tx +1000 over ~1s)
        let second = mgr.compute_etw_rates(&[PidByteCounter {
            pid: 555,
            rx_bytes: 3_000,
            tx_bytes: 1_500,
        }]);
        let sample = second.get(&555).expect("PID 555 rate sample");
        assert_eq!(sample.down_delta_bytes, 2_000);
        assert_eq!(sample.up_delta_bytes, 1_000);
        assert!(sample.down_bps > 1_500 && sample.down_bps <= 2_200);
        assert!(sample.up_bps > 700 && sample.up_bps <= 1_100);

        // Simulate counter reset (smaller counter values) -> must saturate cleanly to 0
        {
            let mut prev = mgr.etw_prev.lock();
            let (_, map) = prev.take().unwrap();
            *prev = Some((Instant::now() - Duration::from_secs(1), map));
        }
        let reset = mgr.compute_etw_rates(&[PidByteCounter {
            pid: 555,
            rx_bytes: 100,
            tx_bytes: 50,
        }]);
        let reset_sample = reset.get(&555).expect("PID 555 reset sample");
        assert_eq!(reset_sample.down_delta_bytes, 0);
        assert_eq!(reset_sample.up_delta_bytes, 0);
        assert_eq!(reset_sample.down_bps, 0);
        assert_eq!(reset_sample.up_bps, 0);
    }
}
