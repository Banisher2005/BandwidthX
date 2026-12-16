use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::ffi::c_void;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
use windows_sys::Win32::NetworkManagement::IpHelper::{
    IcmpCloseHandle, IcmpCreateFile, IcmpSendEcho, ICMP_ECHO_REPLY,
};

const MAX_HISTORY_SAMPLES: usize = 30;
const PROBE_TIMEOUT_MS: u32 = 1500;
const DEFAULT_TARGET_HOST: &str = "1.1.1.1";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetHealthSample {
    pub timestamp: String,
    pub ping_ms: Option<f64>,
    pub dns_ms: Option<f64>,
    pub ok: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetHealthSnapshot {
    pub status: String, // "online" | "degraded" | "offline"
    pub ping_ms: Option<f64>,
    pub jitter_ms: Option<f64>,
    pub packet_loss_pct: f64,
    pub dns_ms: Option<f64>,
    pub target_host: String,
    pub last_checked: Option<String>,
    pub uptime_pct: f64,
    pub history: Vec<NetHealthSample>,
}

impl Default for NetHealthSnapshot {
    fn default() -> Self {
        Self {
            status: "online".to_string(),
            ping_ms: None,
            jitter_ms: None,
            packet_loss_pct: 0.0,
            dns_ms: None,
            target_host: DEFAULT_TARGET_HOST.to_string(),
            last_checked: None,
            uptime_pct: 100.0,
            history: Vec::new(),
        }
    }
}

pub struct NetHealthMonitor {
    history: RwLock<VecDeque<NetHealthSample>>,
    latest: RwLock<NetHealthSnapshot>,
    target_host: String,
}

impl Default for NetHealthMonitor {
    fn default() -> Self {
        Self::new()
    }
}

impl NetHealthMonitor {
    pub fn new() -> Self {
        Self {
            history: RwLock::new(VecDeque::with_capacity(MAX_HISTORY_SAMPLES)),
            latest: RwLock::new(NetHealthSnapshot::default()),
            target_host: DEFAULT_TARGET_HOST.to_string(),
        }
    }

    pub fn get_snapshot(&self) -> NetHealthSnapshot {
        self.latest.read().clone()
    }

    /// Executes a real connectivity probe (native Win32 ICMP Echo to 1.1.1.1 with TCP connect fallback
    /// + async DNS lookup latency), updates the rolling 30-sample ring buffer, and returns the latest snapshot.
    pub async fn run_probe(&self) -> NetHealthSnapshot {
        let (ping_ms, dns_ms) = tokio::join!(measure_ping_ms(), measure_dns_ms());
        let ok = ping_ms.is_some();
        let now_str = chrono::Local::now().to_rfc3339();

        let sample = NetHealthSample {
            timestamp: now_str.clone(),
            ping_ms: ping_ms.map(round1),
            dns_ms: dns_ms.map(round1),
            ok,
        };

        let snapshot = {
            let mut hist = self.history.write();
            if hist.len() >= MAX_HISTORY_SAMPLES {
                hist.pop_front();
            }
            hist.push_back(sample);
            compute_snapshot(&hist, &self.target_host, Some(now_str))
        };

        *self.latest.write() = snapshot.clone();
        snapshot
    }
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

/// Computes live status, ping, RFC 3550-style jitter, packet loss, DNS latency, and uptime
/// from the rolling history ring buffer.
pub fn compute_snapshot(
    history: &VecDeque<NetHealthSample>,
    target_host: &str,
    last_checked: Option<String>,
) -> NetHealthSnapshot {
    if history.is_empty() {
        return NetHealthSnapshot {
            target_host: target_host.to_string(),
            last_checked,
            ..Default::default()
        };
    }

    let total = history.len();
    let failed = history.iter().filter(|s| !s.ok).count();
    let packet_loss_pct = round1((failed as f64 / total as f64) * 100.0);
    let uptime_pct = round1((100.0 - packet_loss_pct).clamp(0.0, 100.0));

    let ok_pings: Vec<f64> = history.iter().filter_map(|s| s.ping_ms).collect();
    let latest_ping = history
        .back()
        .and_then(|s| s.ping_ms)
        .or_else(|| ok_pings.last().copied());

    let jitter_ms = if ok_pings.len() >= 2 {
        let diff_sum: f64 = ok_pings.windows(2).map(|w| (w[1] - w[0]).abs()).sum();
        Some(round1(diff_sum / (ok_pings.len() - 1) as f64))
    } else if ok_pings.len() == 1 {
        Some(0.0)
    } else {
        None
    };

    let latest_dns = history.iter().rev().find_map(|s| s.dns_ms);

    let last_two_failed = if total >= 2 {
        !history[total - 1].ok && !history[total - 2].ok
    } else {
        !history[total - 1].ok
    };

    let status = if last_two_failed || packet_loss_pct >= 80.0 {
        "offline".to_string()
    } else if packet_loss_pct >= 10.0
        || latest_ping.map(|p| p > 150.0).unwrap_or(false)
        || jitter_ms.map(|j| j > 40.0).unwrap_or(false)
    {
        "degraded".to_string()
    } else {
        "online".to_string()
    };

    NetHealthSnapshot {
        status,
        ping_ms: latest_ping,
        jitter_ms,
        packet_loss_pct,
        dns_ms: latest_dns,
        target_host: target_host.to_string(),
        last_checked,
        uptime_pct,
        history: history.iter().cloned().collect(),
    }
}

/// Attempts native Windows ICMP Echo (`IcmpSendEcho`) to 1.1.1.1, falling back to async TCP connect RTT
/// to `1.1.1.1:443` and `8.8.8.8:53` if ICMP is blocked by a firewall or ISP.
async fn measure_ping_ms() -> Option<f64> {
    let icmp_res = tokio::task::spawn_blocking(|| icmp_ping_ipv4([1, 1, 1, 1], PROBE_TIMEOUT_MS))
        .await
        .ok()
        .flatten();
    if icmp_res.is_some() {
        return icmp_res;
    }

    // Fallback 1: TCP connect RTT to Cloudflare 1.1.1.1:443
    if let Some(ms) = tcp_connect_rtt_ms(
        "1.1.1.1:443",
        Duration::from_millis(PROBE_TIMEOUT_MS as u64),
    )
    .await
    {
        return Some(ms);
    }

    // Fallback 2: TCP connect RTT to Google Public DNS 8.8.8.8:53
    tcp_connect_rtt_ms("8.8.8.8:53", Duration::from_millis(PROBE_TIMEOUT_MS as u64)).await
}

fn icmp_ping_ipv4(octets: [u8; 4], timeout_ms: u32) -> Option<f64> {
    unsafe {
        let handle = IcmpCreateFile();
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            return None;
        }

        // IPv4 address in network byte order (IPAddr is u32 in memory order of the 4 octets)
        let dest_addr = u32::from_ne_bytes(octets);
        let payload = b"BandwidthX-Probe-3.1";
        let reply_size = std::mem::size_of::<ICMP_ECHO_REPLY>() + payload.len() + 64;
        // Allocate aligned u64 buffer to guarantee alignment for ICMP_ECHO_REPLY
        let u64_len = reply_size.div_ceil(std::mem::size_of::<u64>());
        let mut reply_buf = vec![0u64; u64_len];

        let start = Instant::now();
        let count = IcmpSendEcho(
            handle,
            dest_addr,
            payload.as_ptr() as *const c_void,
            payload.len() as u16,
            std::ptr::null(),
            reply_buf.as_mut_ptr() as *mut c_void,
            (u64_len * std::mem::size_of::<u64>()) as u32,
            timeout_ms,
        );
        let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;

        let result = if count > 0 {
            let reply = &*(reply_buf.as_ptr() as *const ICMP_ECHO_REPLY);
            // IP_SUCCESS == 0
            if reply.Status == 0 {
                let rtt = if reply.RoundTripTime == 0 {
                    elapsed_ms.max(0.1)
                } else {
                    // Preserve sub-millisecond timing while staying consistent with kernel RTT
                    let kernel_rtt = reply.RoundTripTime as f64;
                    if (elapsed_ms - kernel_rtt).abs() <= 2.5 {
                        elapsed_ms
                    } else {
                        kernel_rtt
                    }
                };
                Some(rtt)
            } else {
                None
            }
        } else {
            None
        };

        IcmpCloseHandle(handle);
        result
    }
}

async fn tcp_connect_rtt_ms(addr: &str, timeout: Duration) -> Option<f64> {
    let start = Instant::now();
    match tokio::time::timeout(timeout, tokio::net::TcpStream::connect(addr)).await {
        Ok(Ok(_stream)) => Some((start.elapsed().as_secs_f64() * 1000.0).max(0.1)),
        _ => None,
    }
}

async fn measure_dns_ms() -> Option<f64> {
    let start = Instant::now();
    match tokio::time::timeout(
        Duration::from_millis(PROBE_TIMEOUT_MS as u64),
        tokio::net::lookup_host("cloudflare.com:443"),
    )
    .await
    {
        Ok(Ok(mut addrs)) => {
            if addrs.next().is_some() {
                Some((start.elapsed().as_secs_f64() * 1000.0).max(0.1))
            } else {
                None
            }
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(ping: Option<f64>, dns: Option<f64>, ok: bool) -> NetHealthSample {
        NetHealthSample {
            timestamp: "2026-12-16T00:00:00Z".to_string(),
            ping_ms: ping,
            dns_ms: dns,
            ok,
        }
    }

    #[test]
    fn test_compute_snapshot_online_and_jitter() {
        let mut hist = VecDeque::new();
        hist.push_back(sample(Some(10.0), Some(14.0), true));
        hist.push_back(sample(Some(14.0), Some(15.0), true));
        hist.push_back(sample(Some(12.0), Some(13.0), true));
        let snap = compute_snapshot(&hist, "1.1.1.1", Some("now".to_string()));
        assert_eq!(snap.status, "online");
        assert_eq!(snap.ping_ms, Some(12.0));
        // |14-10| = 4, |12-14| = 2 => avg = 3.0
        assert_eq!(snap.jitter_ms, Some(3.0));
        assert_eq!(snap.packet_loss_pct, 0.0);
        assert_eq!(snap.uptime_pct, 100.0);
        assert_eq!(snap.dns_ms, Some(13.0));
    }

    #[test]
    fn test_compute_snapshot_degraded_high_ping_or_loss() {
        let mut hist = VecDeque::new();
        for _ in 0..8 {
            hist.push_back(sample(Some(20.0), Some(10.0), true));
        }
        hist.push_back(sample(None, None, false));
        hist.push_back(sample(Some(22.0), Some(10.0), true));
        // 1/10 = 10% packet loss => degraded
        let snap = compute_snapshot(&hist, "1.1.1.1", None);
        assert_eq!(snap.status, "degraded");
        assert_eq!(snap.packet_loss_pct, 10.0);

        let mut high_ping = VecDeque::new();
        high_ping.push_back(sample(Some(180.0), Some(12.0), true));
        let snap2 = compute_snapshot(&high_ping, "1.1.1.1", None);
        assert_eq!(snap2.status, "degraded");
    }

    #[test]
    fn test_compute_snapshot_offline_consecutive_failures() {
        let mut hist = VecDeque::new();
        hist.push_back(sample(Some(15.0), Some(10.0), true));
        hist.push_back(sample(None, None, false));
        hist.push_back(sample(None, None, false));
        let snap = compute_snapshot(&hist, "1.1.1.1", None);
        assert_eq!(snap.status, "offline");
    }
}
