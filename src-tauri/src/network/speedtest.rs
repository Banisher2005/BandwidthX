use bytes::Bytes;
use futures_util::stream;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const DOWNLOAD_WORKERS: usize = 4;
const UPLOAD_WORKERS: usize = 4;
const DOWNLOAD_DURATION: Duration = Duration::from_secs(7);
const UPLOAD_DURATION: Duration = Duration::from_secs(6);
const PROGRESS_TICK_MS: u64 = 150;
const UPLOAD_SLICE_BYTES: usize = 64 * 1024; // 64 KB
const UPLOAD_REQ_MAX_BYTES: usize = 2 * 1024 * 1024; // 2 MB per streaming POST
const DEFAULT_ENDPOINT: &str = "https://speed.cloudflare.com";
const FALLBACK_DOWNLOAD_URLS: &[&str] = &[
    "https://proof.ovh.net/files/10Mb.dat",
    "https://ash-speed.hetzner.com/100MB.bin",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpeedTestProgress {
    pub is_running: bool,
    pub phase: String, // "idle" | "latency" | "download" | "upload" | "completed" | "cancelled" | "error"
    pub progress_percent: u32,
    pub ping_ms: f64,
    pub jitter_ms: f64,
    pub download_speed_bps: u64,
    pub upload_speed_bps: u64,
    pub current_throughput_bps: u64,
    pub bytes_transferred: u64,
    pub server_name: String,
    pub error_message: Option<String>,
    pub timestamp: Option<String>,
}

impl Default for SpeedTestProgress {
    fn default() -> Self {
        Self {
            is_running: false,
            phase: "idle".to_string(),
            progress_percent: 0,
            ping_ms: 0.0,
            jitter_ms: 0.0,
            download_speed_bps: 0,
            upload_speed_bps: 0,
            current_throughput_bps: 0,
            bytes_transferred: 0,
            server_name: "Cloudflare Edge CDN".to_string(),
            error_message: None,
            timestamp: None,
        }
    }
}

struct RunningGuard {
    flag: Arc<AtomicBool>,
}

impl Drop for RunningGuard {
    fn drop(&mut self) {
        self.flag.store(false, Ordering::SeqCst);
    }
}

pub struct SpeedTestEngine {
    client: reqwest::Client,
    progress: Arc<RwLock<SpeedTestProgress>>,
    cancel_flag: Arc<AtomicBool>,
    is_running: Arc<AtomicBool>,
}

impl Default for SpeedTestEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl SpeedTestEngine {
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .user_agent("BandwidthX/3.1")
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(20))
            .pool_max_idle_per_host(8)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            client,
            progress: Arc::new(RwLock::new(SpeedTestProgress::default())),
            cancel_flag: Arc::new(AtomicBool::new(false)),
            is_running: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn get_progress(&self) -> SpeedTestProgress {
        self.progress.read().clone()
    }

    pub fn cancel(&self) -> bool {
        self.cancel_flag.store(true, Ordering::SeqCst);
        let mut p = self.progress.write();
        if p.is_running {
            p.is_running = false;
            p.phase = "cancelled".to_string();
            p.current_throughput_bps = 0;
        }
        true
    }

    fn emit_progress(app_handle: &Option<AppHandle>, progress: &SpeedTestProgress) {
        if let Some(ref app) = app_handle {
            let _ = app.emit("speedtest://progress", progress);
        }
    }

    fn update_and_emit<F>(&self, app_handle: &Option<AppHandle>, updater: F) -> SpeedTestProgress
    where
        F: FnOnce(&mut SpeedTestProgress),
    {
        let snapshot = {
            let mut p = self.progress.write();
            updater(&mut p);
            p.clone()
        };
        Self::emit_progress(app_handle, &snapshot);
        snapshot
    }

    fn fail_test(
        &self,
        app_handle: &Option<AppHandle>,
        err_msg: String,
    ) -> Result<SpeedTestProgress, String> {
        self.update_and_emit(app_handle, |p| {
            p.is_running = false;
            p.phase = "error".to_string();
            p.current_throughput_bps = 0;
            p.error_message = Some(err_msg.clone());
        });
        Err(err_msg)
    }

    fn cancelled_result(
        &self,
        app_handle: &Option<AppHandle>,
    ) -> Result<SpeedTestProgress, String> {
        self.update_and_emit(app_handle, |p| {
            p.is_running = false;
            p.phase = "cancelled".to_string();
            p.current_throughput_bps = 0;
        });
        Err("Speed test cancelled by user".to_string())
    }

    pub async fn run_test(
        &self,
        custom_endpoint: Option<String>,
        app_handle: Option<AppHandle>,
    ) -> Result<SpeedTestProgress, String> {
        // Atomic concurrency guard: prevent overlapping runs from corrupting progress state
        if self
            .is_running
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err("A speed test is already in progress".to_string());
        }
        let _run_guard = RunningGuard {
            flag: Arc::clone(&self.is_running),
        };
        self.cancel_flag.store(false, Ordering::SeqCst);

        // Build ordered endpoint candidate chain (strip trailing slashes)
        let mut endpoint_chain: Vec<String> = Vec::new();
        if let Some(custom) = custom_endpoint {
            let trimmed = custom.trim().trim_end_matches('/').to_string();
            if !trimmed.is_empty()
                && (trimmed.starts_with("https://") || trimmed.starts_with("http://"))
            {
                endpoint_chain.push(trimmed);
            }
        }
        if !endpoint_chain
            .iter()
            .any(|e| e.eq_ignore_ascii_case(DEFAULT_ENDPOINT))
        {
            endpoint_chain.push(DEFAULT_ENDPOINT.to_string());
        }

        let initial_server_name = server_label(&endpoint_chain[0]);
        self.update_and_emit(&app_handle, |p| {
            *p = SpeedTestProgress {
                is_running: true,
                phase: "latency".to_string(),
                progress_percent: 3,
                server_name: initial_server_name,
                timestamp: Some(chrono::Local::now().to_rfc3339()),
                ..Default::default()
            };
        });

        // ---------------------------------------------------------------------
        // PHASE 1: WARMUP + LATENCY & JITTER (1 warmup discarded + 8 warm probes)
        // ---------------------------------------------------------------------
        let mut active_endpoint: Option<String> = None;
        let mut last_warmup_err = String::new();

        for candidate in &endpoint_chain {
            if self.cancel_flag.load(Ordering::SeqCst) {
                return self.cancelled_result(&app_handle);
            }
            let warmup_url = format!("{}/__down?bytes=0", candidate);
            match self.client.get(&warmup_url).send().await {
                Ok(resp) if resp.status().is_success() => {
                    let _ = resp.bytes().await;
                    active_endpoint = Some(candidate.clone());
                    break;
                }
                Ok(resp) => {
                    last_warmup_err = format!(
                        "Endpoint '{}' returned HTTP {}",
                        candidate,
                        resp.status().as_u16()
                    );
                }
                Err(e) => {
                    last_warmup_err = format!("Endpoint '{}' unreachable: {}", candidate, e);
                }
            }
        }

        let endpoint_base = match active_endpoint {
            Some(ep) => ep,
            None => {
                return self.fail_test(
                    &app_handle,
                    format!(
                        "All speed test endpoints failed warmup: {}",
                        last_warmup_err
                    ),
                );
            }
        };

        let active_server_name = server_label(&endpoint_base);
        self.update_and_emit(&app_handle, |p| {
            p.server_name = active_server_name.clone();
            p.progress_percent = 6;
        });

        let ping_url = format!("{}/__down?bytes=0", endpoint_base);
        let mut samples = Vec::with_capacity(8);

        for i in 0..8 {
            if self.cancel_flag.load(Ordering::SeqCst) {
                return self.cancelled_result(&app_handle);
            }

            let start = Instant::now();
            if let Ok(resp) = self.client.get(&ping_url).send().await {
                if resp.status().is_success() {
                    let _ = resp.bytes().await;
                    let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
                    samples.push(elapsed_ms);
                }
            }

            let pct = 6 + ((i + 1) * 2) as u32; // up to 22%
            let live_ping = compute_trimmed_median(&samples).unwrap_or(0.0);
            let live_jitter = compute_jitter(&samples);
            self.update_and_emit(&app_handle, |p| {
                p.ping_ms = round1(live_ping);
                p.jitter_ms = round1(live_jitter);
                p.progress_percent = pct;
            });

            tokio::time::sleep(Duration::from_millis(40)).await;
        }

        if samples.is_empty() {
            return self.fail_test(
                &app_handle,
                "Failed to obtain valid HTTP 200 latency measurements".to_string(),
            );
        }

        let final_ping = round1(compute_trimmed_median(&samples).unwrap_or(0.0));
        let final_jitter = round1(compute_jitter(&samples));

        self.update_and_emit(&app_handle, |p| {
            p.ping_ms = final_ping;
            p.jitter_ms = final_jitter;
            p.phase = "download".to_string();
            p.progress_percent = 25;
        });

        // ---------------------------------------------------------------------
        // PHASE 2: PARALLEL DOWNLOAD (4 concurrent streams, up to 7 seconds)
        // ---------------------------------------------------------------------
        let dl_bytes = Arc::new(AtomicU64::new(0));
        let dl_start = Instant::now();
        let dl_deadline = tokio::time::Instant::now() + DOWNLOAD_DURATION;
        let dl_primary_url = format!("{}/__down?bytes=25000000", endpoint_base);

        let mut dl_handles = Vec::with_capacity(DOWNLOAD_WORKERS);
        for worker_idx in 0..DOWNLOAD_WORKERS {
            let client = self.client.clone();
            let cancel = Arc::clone(&self.cancel_flag);
            let bytes_counter = Arc::clone(&dl_bytes);
            let primary_url = dl_primary_url.clone();

            dl_handles.push(tokio::spawn(async move {
                let mut candidate_urls = vec![primary_url];
                for &fb in FALLBACK_DOWNLOAD_URLS {
                    candidate_urls.push(fb.to_string());
                }
                let mut url_idx = 0usize;

                while tokio::time::Instant::now() < dl_deadline && !cancel.load(Ordering::SeqCst) {
                    let url = &candidate_urls[url_idx % candidate_urls.len()];
                    let remaining =
                        dl_deadline.saturating_duration_since(tokio::time::Instant::now());
                    if remaining.is_zero() {
                        break;
                    }

                    let req_res = tokio::time::timeout(
                        remaining.min(Duration::from_secs(6)),
                        client.get(url).send(),
                    )
                    .await;

                    let mut resp = match req_res {
                        Ok(Ok(r)) if r.status().is_success() => r,
                        _ => {
                            url_idx += 1;
                            if url_idx >= candidate_urls.len() * 2 {
                                break;
                            }
                            tokio::time::sleep(Duration::from_millis(
                                80 + (worker_idx as u64 * 20),
                            ))
                            .await;
                            continue;
                        }
                    };

                    while tokio::time::Instant::now() < dl_deadline
                        && !cancel.load(Ordering::SeqCst)
                    {
                        let rem =
                            dl_deadline.saturating_duration_since(tokio::time::Instant::now());
                        if rem.is_zero() {
                            break;
                        }
                        match tokio::time::timeout(rem, resp.chunk()).await {
                            Ok(Ok(Some(chunk))) => {
                                bytes_counter.fetch_add(chunk.len() as u64, Ordering::Relaxed);
                            }
                            Ok(Ok(None)) => break, // chunk finished; start next request if time remains
                            Ok(Err(_)) | Err(_) => break,
                        }
                    }
                }
            }));
        }

        // Live download progress reporter (~150ms ticks)
        let mut last_tick_bytes = 0u64;
        let mut last_tick_time = Instant::now();
        while tokio::time::Instant::now() < dl_deadline {
            if self.cancel_flag.load(Ordering::SeqCst) {
                for h in dl_handles {
                    h.abort();
                }
                return self.cancelled_result(&app_handle);
            }
            if dl_handles.iter().all(|h| h.is_finished()) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(PROGRESS_TICK_MS)).await;

            let now = Instant::now();
            let total_bytes = dl_bytes.load(Ordering::Relaxed);
            let elapsed_total = dl_start.elapsed().as_secs_f64();
            let dt = now.duration_since(last_tick_time).as_secs_f64();
            let avg_bps = if elapsed_total > 0.1 {
                (total_bytes as f64 / elapsed_total) as u64
            } else {
                0
            };
            let inst_bps = if dt > 0.05 {
                (total_bytes.saturating_sub(last_tick_bytes) as f64 / dt) as u64
            } else {
                avg_bps
            };
            last_tick_bytes = total_bytes;
            last_tick_time = now;

            let frac = (elapsed_total / DOWNLOAD_DURATION.as_secs_f64()).clamp(0.0, 1.0);
            let pct = 25 + (frac * 37.0) as u32; // 25% -> 62%

            self.update_and_emit(&app_handle, |p| {
                p.current_throughput_bps = inst_bps;
                p.download_speed_bps = avg_bps;
                p.bytes_transferred = total_bytes;
                p.progress_percent = pct;
            });
        }

        for h in dl_handles {
            let _ = tokio::time::timeout(Duration::from_millis(500), h).await;
        }

        if self.cancel_flag.load(Ordering::SeqCst) {
            return self.cancelled_result(&app_handle);
        }

        let total_dl_bytes = dl_bytes.load(Ordering::Relaxed);
        let dl_elapsed = dl_start.elapsed().as_secs_f64();
        if total_dl_bytes == 0 {
            return self.fail_test(
                &app_handle,
                "Download phase failed: no valid HTTP 200 bytes were received".to_string(),
            );
        }
        let final_dl_bps = if dl_elapsed > 0.05 {
            (total_dl_bytes as f64 / dl_elapsed) as u64
        } else {
            0
        };

        self.update_and_emit(&app_handle, |p| {
            p.download_speed_bps = final_dl_bps;
            p.current_throughput_bps = 0;
            p.bytes_transferred = total_dl_bytes;
            p.phase = "upload".to_string();
            p.progress_percent = 65;
        });

        // ---------------------------------------------------------------------
        // PHASE 3: PARALLEL STREAMING UPLOAD (4 workers, 64KB chunks, up to 6s)
        // ---------------------------------------------------------------------
        let upload_url = format!("{}/__up", endpoint_base);
        let ul_confirmed_bytes = Arc::new(AtomicU64::new(0));
        let ul_live_bytes = Arc::new(AtomicU64::new(0));
        let ul_verified_endpoint = Arc::new(AtomicBool::new(false));
        let ul_start = Instant::now();
        let ul_deadline = tokio::time::Instant::now() + UPLOAD_DURATION;
        let chunk_template = Bytes::from(vec![0x58u8; UPLOAD_SLICE_BYTES]);

        let mut ul_handles = Vec::with_capacity(UPLOAD_WORKERS);
        for _ in 0..UPLOAD_WORKERS {
            let client = self.client.clone();
            let cancel = Arc::clone(&self.cancel_flag);
            let confirmed = Arc::clone(&ul_confirmed_bytes);
            let live = Arc::clone(&ul_live_bytes);
            let verified = Arc::clone(&ul_verified_endpoint);
            let url = upload_url.clone();
            let template = chunk_template.clone();

            ul_handles.push(tokio::spawn(async move {
                let mut consecutive_failures = 0usize;

                while tokio::time::Instant::now() < ul_deadline && !cancel.load(Ordering::SeqCst) {
                    let remaining =
                        ul_deadline.saturating_duration_since(tokio::time::Instant::now());
                    if remaining < Duration::from_millis(120) {
                        break;
                    }

                    let req_sent = Arc::new(AtomicU64::new(0));
                    let req_sent_stream = Arc::clone(&req_sent);
                    let cancel_stream = Arc::clone(&cancel);
                    let live_stream = Arc::clone(&live);
                    let verified_stream = Arc::clone(&verified);
                    let slice_bytes = template.clone();
                    let req_budget = UPLOAD_REQ_MAX_BYTES;

                    let body_stream = stream::unfold(0usize, move |yielded| {
                        let req_sent_stream = Arc::clone(&req_sent_stream);
                        let cancel_stream = Arc::clone(&cancel_stream);
                        let live_stream = Arc::clone(&live_stream);
                        let verified_stream = Arc::clone(&verified_stream);
                        let slice_bytes = slice_bytes.clone();

                        async move {
                            if yielded >= req_budget
                                || cancel_stream.load(Ordering::SeqCst)
                                || tokio::time::Instant::now() >= ul_deadline
                            {
                                return None;
                            }
                            let len = slice_bytes.len();
                            req_sent_stream.fetch_add(len as u64, Ordering::Relaxed);
                            if verified_stream.load(Ordering::Relaxed) {
                                live_stream.fetch_add(len as u64, Ordering::Relaxed);
                            }
                            Some((Ok::<Bytes, std::io::Error>(slice_bytes), yielded + len))
                        }
                    });

                    let post_res = tokio::time::timeout(
                        remaining + Duration::from_secs(2),
                        client
                            .post(&url)
                            .header("Content-Type", "application/octet-stream")
                            .body(reqwest::Body::wrap_stream(body_stream))
                            .send(),
                    )
                    .await;

                    let sent_this_req = req_sent.load(Ordering::Relaxed);
                    match post_res {
                        Ok(Ok(resp)) if resp.status().is_success() => {
                            let _ = resp.bytes().await;
                            consecutive_failures = 0;
                            let was_verified = verified.swap(true, Ordering::SeqCst);
                            confirmed.fetch_add(sent_this_req, Ordering::Relaxed);
                            if !was_verified {
                                live.fetch_add(sent_this_req, Ordering::Relaxed);
                            }
                        }
                        _ => {
                            // Never count bytes from failed / non-2xx upload requests
                            if verified.load(Ordering::Relaxed) {
                                let _ =
                                    live.try_update(Ordering::Relaxed, Ordering::Relaxed, |cur| {
                                        Some(cur.saturating_sub(sent_this_req))
                                    });
                            }
                            consecutive_failures += 1;
                            if consecutive_failures >= 3 {
                                break;
                            }
                            tokio::time::sleep(Duration::from_millis(120)).await;
                        }
                    }
                }
            }));
        }

        // Live upload progress reporter (~150ms ticks)
        let mut last_ul_bytes = 0u64;
        let mut last_ul_time = Instant::now();
        while tokio::time::Instant::now() < ul_deadline {
            if self.cancel_flag.load(Ordering::SeqCst) {
                for h in ul_handles {
                    h.abort();
                }
                return self.cancelled_result(&app_handle);
            }
            if ul_handles.iter().all(|h| h.is_finished()) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(PROGRESS_TICK_MS)).await;

            let now = Instant::now();
            let current_ul = ul_live_bytes
                .load(Ordering::Relaxed)
                .max(ul_confirmed_bytes.load(Ordering::Relaxed));
            let elapsed_total = ul_start.elapsed().as_secs_f64();
            let dt = now.duration_since(last_ul_time).as_secs_f64();
            let avg_bps = if elapsed_total > 0.1 {
                (current_ul as f64 / elapsed_total) as u64
            } else {
                0
            };
            let inst_bps = if dt > 0.05 {
                (current_ul.saturating_sub(last_ul_bytes) as f64 / dt) as u64
            } else {
                avg_bps
            };
            last_ul_bytes = current_ul;
            last_ul_time = now;

            let frac = (elapsed_total / UPLOAD_DURATION.as_secs_f64()).clamp(0.0, 1.0);
            let pct = 65 + (frac * 32.0) as u32; // 65% -> 97%

            self.update_and_emit(&app_handle, |p| {
                p.current_throughput_bps = inst_bps;
                p.upload_speed_bps = avg_bps;
                p.bytes_transferred = total_dl_bytes + current_ul;
                p.progress_percent = pct;
            });
        }

        // Wait briefly for in-flight upload HTTP status confirmations
        for h in ul_handles {
            let _ = tokio::time::timeout(Duration::from_secs(2), h).await;
        }

        if self.cancel_flag.load(Ordering::SeqCst) {
            return self.cancelled_result(&app_handle);
        }

        let total_ul_bytes = ul_confirmed_bytes.load(Ordering::Relaxed);
        let ul_elapsed = ul_start.elapsed().as_secs_f64();
        let final_ul_bps = if ul_elapsed > 0.05 && total_ul_bytes > 0 {
            (total_ul_bytes as f64 / ul_elapsed) as u64
        } else {
            0
        };

        // ---------------------------------------------------------------------
        // PHASE 4: COMPLETION
        // ---------------------------------------------------------------------
        let final_progress = self.update_and_emit(&app_handle, |p| {
            p.is_running = false;
            p.phase = "completed".to_string();
            p.progress_percent = 100;
            p.download_speed_bps = final_dl_bps;
            p.upload_speed_bps = final_ul_bps;
            p.current_throughput_bps = 0;
            p.bytes_transferred = total_dl_bytes + total_ul_bytes;
            p.error_message = None;
        });

        Ok(final_progress)
    }
}

fn server_label(endpoint: &str) -> String {
    if endpoint.to_ascii_lowercase().contains("cloudflare") {
        "Cloudflare Edge CDN".to_string()
    } else {
        format!("Custom Server ({})", endpoint)
    }
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn compute_trimmed_median(samples: &[f64]) -> Option<f64> {
    if samples.is_empty() {
        return None;
    }
    let mut sorted = samples.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let slice = if sorted.len() >= 5 {
        &sorted[1..sorted.len() - 1]
    } else {
        &sorted[..]
    };
    let mid = slice.len() / 2;
    if slice.len() % 2 == 1 {
        Some(slice[mid])
    } else {
        Some((slice[mid - 1] + slice[mid]) / 2.0)
    }
}

fn compute_jitter(samples: &[f64]) -> f64 {
    if samples.len() < 2 {
        return 0.0;
    }
    let diff_sum: f64 = samples.windows(2).map(|w| (w[1] - w[0]).abs()).sum();
    diff_sum / (samples.len() - 1) as f64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_trimmed_median_and_jitter() {
        let samples = vec![12.0, 14.0, 13.0, 99.0, 11.0, 15.0, 12.5, 13.5];
        let med = compute_trimmed_median(&samples).unwrap();
        // Sorted: [11, 12, 12.5, 13, 13.5, 14, 15, 99] -> trimmed: [12, 12.5, 13, 13.5, 14, 15] -> median = (13+13.5)/2 = 13.25
        assert!((med - 13.25).abs() < 0.001);
        assert!(compute_jitter(&[10.0, 14.0, 12.0]) == 3.0);
        assert!(compute_jitter(&[10.0]) == 0.0);
    }
}
