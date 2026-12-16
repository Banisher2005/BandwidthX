use bandwidthx_common::{GlobalNetworkStats, NetworkAdapterInfo};
use parking_lot::Mutex;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;
use windows_sys::Win32::Foundation::{ERROR_ACCESS_DENIED, ERROR_INSUFFICIENT_BUFFER};
use windows_sys::Win32::NetworkManagement::IpHelper::{
    FreeMibTable, GetBestInterface, GetExtendedTcpTable, GetExtendedUdpTable, GetIfTable2,
    GetPerTcp6ConnectionEStats, GetPerTcpConnectionEStats, SetPerTcp6ConnectionEStats,
    SetPerTcpConnectionEStats, SetTcpEntry, TCP_ESTATS_DATA_ROD_v0, TCP_ESTATS_DATA_RW_v0,
    TcpConnectionEstatsData, MIB_IF_TABLE2, MIB_TCP6ROW, MIB_TCPROW_LH, TCP_TABLE_OWNER_PID_ALL,
    UDP_TABLE_OWNER_PID,
};
use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6};

const TABLE_RETRY_ATTEMPTS: usize = 3;
const TABLE_BUFFER_PADDING: usize = 4096;

#[derive(Debug, Clone, Hash, PartialEq, Eq)]
pub enum SocketTelemetryKey {
    V4 {
        local_addr: u32,
        local_port: u32,
        remote_addr: u32,
        remote_port: u32,
    },
    V6 {
        local_addr: [u8; 16],
        local_port: u32,
        remote_addr: [u8; 16],
        remote_port: u32,
    },
}

#[derive(Debug, Clone, Copy, Default)]
pub struct PidTrafficSample {
    pub down_bps: u64,
    pub up_bps: u64,
    pub down_delta_bytes: u64,
    pub up_delta_bytes: u64,
}

pub struct NetworkTelemetryEngine {
    selected_adapter: Mutex<String>,
    last_adapter_luid: Mutex<Option<u64>>,
    last_sample_time: Mutex<Option<Instant>>,
    last_in_bytes: Mutex<u64>,
    last_out_bytes: Mutex<u64>,
    cached_stats: Mutex<GlobalNetworkStats>,
    // Socket EStats tracking for IPv4 & IPv6 with lifetime handling
    socket_estats_cache: Mutex<HashMap<SocketTelemetryKey, (u64, u64, Instant)>>,
    // Measured traffic per PID from EStats
    measured_pid_traffic: Mutex<HashMap<u32, PidTrafficSample>>,
    // Tracks whether SetPerTcp*ConnectionEStats consistently failed with ERROR_ACCESS_DENIED (5)
    estats_access_denied: AtomicBool,
}

#[derive(Debug, Clone, Hash, PartialEq, Eq)]
pub struct SocketKey {
    pub local_addr: u32,
    pub local_port: u16,
    pub remote_addr: u32,
    pub remote_port: u16,
}

#[derive(Debug, Clone)]
pub struct SocketInfo {
    pub pid: u32,
    pub protocol: &'static str,
    pub is_ipv6: bool,
    pub local_port: u16,
    pub remote_port: u16,
    pub state: String,
    pub raw_local_addr: u32,
    pub raw_remote_addr: u32,
}

#[repr(C)]
struct MIB_TCPROW_OWNER_PID_RAW {
    state: u32,
    local_addr: u32,
    local_port: u32,
    remote_addr: u32,
    remote_port: u32,
    owning_pid: u32,
}

#[repr(C)]
struct MIB_TCP6ROW_OWNER_PID_RAW {
    local_addr: [u8; 16],
    local_scope_id: u32,
    local_port: u32,
    remote_addr: [u8; 16],
    remote_scope_id: u32,
    remote_port: u32,
    state: u32,
    owning_pid: u32,
}

#[repr(C)]
struct MIB_UDPROW_OWNER_PID_RAW {
    local_addr: u32,
    local_port: u32,
    owning_pid: u32,
}

#[repr(C)]
struct MIB_UDP6ROW_OWNER_PID_RAW {
    local_addr: [u8; 16],
    local_scope_id: u32,
    local_port: u32,
    owning_pid: u32,
}

/// Fetches a Windows Extended TCP Table (`TCP_TABLE_OWNER_PID_ALL`) with retry + buffer padding
/// on `ERROR_INSUFFICIENT_BUFFER` (122).
unsafe fn fetch_extended_tcp_table(address_family: u32) -> Option<Vec<u8>> {
    let mut size: u32 = 0;
    let _ = GetExtendedTcpTable(
        std::ptr::null_mut(),
        &mut size,
        0,
        address_family,
        TCP_TABLE_OWNER_PID_ALL,
        0,
    );
    if size == 0 {
        return None;
    }

    for _ in 0..TABLE_RETRY_ATTEMPTS {
        let alloc_size = (size as usize).saturating_add(TABLE_BUFFER_PADDING);
        let mut buffer = vec![0u8; alloc_size];
        let mut req_size = alloc_size as u32;
        let ret = GetExtendedTcpTable(
            buffer.as_mut_ptr() as *mut _,
            &mut req_size,
            0,
            address_family,
            TCP_TABLE_OWNER_PID_ALL,
            0,
        );
        if ret == 0 {
            return Some(buffer);
        }
        if ret == ERROR_INSUFFICIENT_BUFFER {
            size = req_size.max(size.saturating_add(TABLE_BUFFER_PADDING as u32));
            continue;
        }
        return None;
    }
    None
}

/// Fetches a Windows Extended UDP Table (`UDP_TABLE_OWNER_PID`) with retry + buffer padding
/// on `ERROR_INSUFFICIENT_BUFFER` (122).
unsafe fn fetch_extended_udp_table(address_family: u32) -> Option<Vec<u8>> {
    let mut size: u32 = 0;
    let _ = GetExtendedUdpTable(
        std::ptr::null_mut(),
        &mut size,
        0,
        address_family,
        UDP_TABLE_OWNER_PID,
        0,
    );
    if size == 0 {
        return None;
    }

    for _ in 0..TABLE_RETRY_ATTEMPTS {
        let alloc_size = (size as usize).saturating_add(TABLE_BUFFER_PADDING);
        let mut buffer = vec![0u8; alloc_size];
        let mut req_size = alloc_size as u32;
        let ret = GetExtendedUdpTable(
            buffer.as_mut_ptr() as *mut _,
            &mut req_size,
            0,
            address_family,
            UDP_TABLE_OWNER_PID,
            0,
        );
        if ret == 0 {
            return Some(buffer);
        }
        if ret == ERROR_INSUFFICIENT_BUFFER {
            size = req_size.max(size.saturating_add(TABLE_BUFFER_PADDING as u32));
            continue;
        }
        return None;
    }
    None
}

/// Computes rate in bytes/sec from monotonic counter deltas.
/// Returns `None` if `elapsed_secs < 0.25` to reject near-zero interval spikes,
/// and clamps counter wrap/reset (`curr < prev`) to `Some(0)`.
pub fn compute_rate_bps(prev_bytes: u64, curr_bytes: u64, elapsed_secs: f64) -> Option<u64> {
    if elapsed_secs < 0.25 || !elapsed_secs.is_finite() {
        return None;
    }
    if curr_bytes < prev_bytes {
        return Some(0);
    }
    let delta = curr_bytes - prev_bytes;
    Some(((delta as f64) / elapsed_secs).round() as u64)
}

/// Computes Exponential Moving Average (EMA) for headline display smoothing.
pub fn compute_ema(prev_ema: f64, raw_bps: u64, alpha: f64) -> u64 {
    let clamped_alpha = alpha.clamp(0.0, 1.0);
    let next = clamped_alpha * (raw_bps as f64) + (1.0 - clamped_alpha) * prev_ema;
    next.round().max(0.0) as u64
}

/// Classifies whether a network interface is virtual (Hyper-V, WSL, VPN, VMware, tunnel, etc.).
pub fn is_virtual_adapter(
    if_type: u32,
    alias: &str,
    description: &str,
    hardware_interface: bool,
) -> bool {
    // 24 = Software Loopback, 53 = PropVirtual, 131 = Tunnel
    if matches!(if_type, 24 | 53 | 131) {
        return true;
    }
    if !hardware_interface {
        return true;
    }
    let combined = format!("{} {}", alias, description).to_ascii_lowercase();
    const VIRTUAL_KEYWORDS: &[&str] = &[
        "vethernet",
        "hyper-v",
        "wsl",
        "vmware",
        "virtualbox",
        "vbox",
        "tap-windows",
        "wintun",
        "wireguard",
        "openvpn",
        "nordlynx",
        "zerotier",
        "tailscale",
        "hamachi",
        "teredo",
        "isatap",
        "6to4",
        "npcap",
        "loopback",
        "kernel debug",
        "wi-fi direct",
        "wan miniport",
        "bluetooth",
        "virtual",
        "qos packet scheduler",
        "wfp",
    ];
    VIRTUAL_KEYWORDS.iter().any(|kw| combined.contains(kw))
}

fn utf16_array_to_string(buf: &[u16]) -> String {
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..len])
}

fn adapter_type_label(if_type: u32) -> &'static str {
    match if_type {
        6 => "Ethernet 802.3",
        71 => "Wi-Fi 802.11",
        53 | 131 => "Virtual / Tunnel",
        _ => "Network Interface",
    }
}

struct EnumeratedRow {
    info: NetworkAdapterInfo,
    index: u32,
}

impl Default for NetworkTelemetryEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl NetworkTelemetryEngine {
    pub fn new() -> Self {
        Self {
            selected_adapter: Mutex::new(String::from("Auto-detect active")),
            last_adapter_luid: Mutex::new(None),
            last_sample_time: Mutex::new(None),
            last_in_bytes: Mutex::new(0),
            last_out_bytes: Mutex::new(0),
            cached_stats: Mutex::new(GlobalNetworkStats {
                download_speed_bps: 0,
                upload_speed_bps: 0,
                app_download_bps: 0,
                app_upload_bps: 0,
                total_download_bytes: 0,
                total_upload_bytes: 0,
                active_connections: 0,
                detected_applications: 0,
                adapter_name: String::from("Detecting interface..."),
                adapter_type: String::from("Physical"),
                is_connected: false,
            }),
            socket_estats_cache: Mutex::new(HashMap::new()),
            measured_pid_traffic: Mutex::new(HashMap::new()),
            estats_access_denied: AtomicBool::new(false),
        }
    }

    /// Returns `true` when TCP EStats failed with `ERROR_ACCESS_DENIED` (5) across sockets
    /// (typically because the app is not elevated and the BandwidthX Service is offline).
    pub fn estats_requires_admin(&self) -> bool {
        self.estats_access_denied.load(Ordering::SeqCst)
    }

    pub fn set_selected_adapter(&self, adapter: &str) {
        let trimmed = adapter.trim();
        let next = if trimmed.is_empty() {
            "Auto-detect active".to_string()
        } else {
            trimmed.to_string()
        };
        let mut guard = self.selected_adapter.lock();
        if *guard != next {
            *guard = next;
            // Reset baseline cleanly on adapter switch
            *self.last_adapter_luid.lock() = None;
            *self.last_sample_time.lock() = None;
            *self.last_in_bytes.lock() = 0;
            *self.last_out_bytes.lock() = 0;
        }
    }

    fn read_if_table_rows() -> Vec<EnumeratedRow> {
        let mut out = Vec::new();
        let mut table_ptr: *mut MIB_IF_TABLE2 = std::ptr::null_mut();

        unsafe {
            if GetIfTable2(&mut table_ptr) == 0 && !table_ptr.is_null() {
                let table = &*table_ptr;
                let rows =
                    std::slice::from_raw_parts(table.Table.as_ptr(), table.NumEntries as usize);
                for row in rows {
                    // Exclude software loopback (24) and NDIS light-weight filter rows (bit 1 = FilterInterface)
                    let bitfield = row.InterfaceAndOperStatusFlags._bitfield;
                    let is_filter = (bitfield & 0x02) != 0;
                    if row.Type == 24 || is_filter {
                        continue;
                    }
                    let hardware_interface = (bitfield & 0x01) != 0;
                    let alias = utf16_array_to_string(&row.Alias);
                    let description = utf16_array_to_string(&row.Description);
                    let is_virtual =
                        is_virtual_adapter(row.Type, &alias, &description, hardware_interface);
                    let is_connected = row.OperStatus == 1;

                    out.push(EnumeratedRow {
                        info: NetworkAdapterInfo {
                            luid: row.InterfaceLuid.Value,
                            alias,
                            description,
                            adapter_type: adapter_type_label(row.Type).to_string(),
                            is_virtual,
                            is_connected,
                            in_octets: row.InOctets,
                            out_octets: row.OutOctets,
                        },
                        index: row.InterfaceIndex,
                    });
                }
                FreeMibTable(table_ptr as *const _);
            }
        }

        // Sort: connected physical adapters first, then connected virtual, then disconnected
        out.sort_by(|a, b| {
            b.info
                .is_connected
                .cmp(&a.info.is_connected)
                .then_with(|| a.info.is_virtual.cmp(&b.info.is_virtual))
                .then_with(|| {
                    (b.info.in_octets + b.info.out_octets)
                        .cmp(&(a.info.in_octets + a.info.out_octets))
                })
        });
        out
    }

    /// Lists all non-loopback network adapters with virtual/physical classification.
    pub fn list_adapters(&self) -> Vec<NetworkAdapterInfo> {
        Self::read_if_table_rows()
            .into_iter()
            .map(|r| r.info)
            .collect()
    }

    fn choose_active_adapter(
        rows: &[EnumeratedRow],
        preference: &str,
    ) -> Option<NetworkAdapterInfo> {
        if rows.is_empty() {
            return None;
        }

        // Explicit user selection by alias or LUID string
        if !preference.eq_ignore_ascii_case("Auto-detect active") {
            if let Some(found) = rows.iter().find(|r| {
                r.info.alias.eq_ignore_ascii_case(preference)
                    || r.info.luid.to_string() == preference
            }) {
                return Some(found.info.clone());
            }
        }

        // Auto-detect: query default IPv4 route interface (to 8.8.8.8 in network byte order)
        let mut best_if_index: u32 = 0;
        let best_ok = unsafe { GetBestInterface(0x0808_0808u32.to_be(), &mut best_if_index) } == 0;
        if best_ok && best_if_index != 0 {
            if let Some(found) = rows
                .iter()
                .find(|r| r.index == best_if_index && r.info.is_connected && !r.info.is_virtual)
            {
                return Some(found.info.clone());
            }
        }

        // Next: highest-traffic connected physical adapter
        if let Some(found) = rows
            .iter()
            .find(|r| r.info.is_connected && !r.info.is_virtual)
        {
            return Some(found.info.clone());
        }

        // Fallback: if best interface is a connected VPN/tunnel, allow it rather than showing offline
        if best_ok && best_if_index != 0 {
            if let Some(found) = rows
                .iter()
                .find(|r| r.index == best_if_index && r.info.is_connected)
            {
                return Some(found.info.clone());
            }
        }

        rows.iter()
            .find(|r| r.info.is_connected)
            .map(|r| r.info.clone())
    }

    /// Queries global interface throughput, TCP EStats, and all sockets in a single coordinated pass.
    pub fn poll_telemetry_pass(
        &self,
    ) -> (
        GlobalNetworkStats,
        HashMap<u32, Vec<SocketInfo>>,
        HashMap<u32, PidTrafficSample>,
    ) {
        self.poll_telemetry_pass_with_options(true)
    }

    /// Queries global interface throughput, all sockets, and optionally TCP EStats.
    /// Pass `include_estats = false` when kernel ETW per-PID counters are active to avoid redundant table scans.
    pub fn poll_telemetry_pass_with_options(
        &self,
        include_estats: bool,
    ) -> (
        GlobalNetworkStats,
        HashMap<u32, Vec<SocketInfo>>,
        HashMap<u32, PidTrafficSample>,
    ) {
        let rows = Self::read_if_table_rows();
        let preference = self.selected_adapter.lock().clone();
        let selected = Self::choose_active_adapter(&rows, &preference);

        let (selected_luid, total_in, total_out, adapter_name, adapter_type, is_connected) =
            match selected {
                Some(info) => (
                    Some(info.luid),
                    info.in_octets,
                    info.out_octets,
                    if info.alias.is_empty() {
                        info.description.clone()
                    } else {
                        info.alias.clone()
                    },
                    info.adapter_type,
                    info.is_connected,
                ),
                None => (
                    None,
                    0,
                    0,
                    String::from("No active network adapter"),
                    String::from("Disconnected"),
                    false,
                ),
            };

        let now = Instant::now();
        let mut last_luid = self.last_adapter_luid.lock();
        let mut last_time = self.last_sample_time.lock();
        let mut last_in = self.last_in_bytes.lock();
        let mut last_out = self.last_out_bytes.lock();

        let mut down_bps = 0u64;
        let mut up_bps = 0u64;

        let adapter_unchanged = *last_luid == selected_luid && selected_luid.is_some();
        if adapter_unchanged {
            if let Some(prev_time) = *last_time {
                let elapsed = now.duration_since(prev_time).as_secs_f64();
                if let Some(rate_in) = compute_rate_bps(*last_in, total_in, elapsed) {
                    down_bps = rate_in;
                } else {
                    // Preserve previous rate when dt is too short rather than jumping to 0
                    down_bps = self.cached_stats.lock().download_speed_bps;
                }
                if let Some(rate_out) = compute_rate_bps(*last_out, total_out, elapsed) {
                    up_bps = rate_out;
                } else {
                    up_bps = self.cached_stats.lock().upload_speed_bps;
                }
            }
        }

        // Only advance baseline when dt >= 0.25s or adapter changed/initial
        let should_update_baseline = !adapter_unchanged
            || last_time
                .map(|t| now.duration_since(t).as_secs_f64() >= 0.25)
                .unwrap_or(true);

        if should_update_baseline {
            *last_luid = selected_luid;
            *last_time = Some(now);
            *last_in = total_in;
            *last_out = total_out;
        }

        drop(last_luid);
        drop(last_time);
        drop(last_in);
        drop(last_out);

        // Single pass socket enumeration
        let sockets_by_pid = self.get_sockets_by_pid();
        let tcp_count: usize = sockets_by_pid
            .values()
            .flat_map(|list| list.iter())
            .filter(|s| s.protocol == "TCP")
            .count();

        // Only query TCP EStats when ETW per-PID telemetry is not active
        let (app_down, app_up, pid_samples) = if include_estats {
            self.sample_estats_traffic()
        } else {
            (0, 0, HashMap::new())
        };

        let stats = GlobalNetworkStats {
            download_speed_bps: down_bps,
            upload_speed_bps: up_bps,
            app_download_bps: app_down,
            app_upload_bps: app_up,
            total_download_bytes: total_in,
            total_upload_bytes: total_out,
            active_connections: tcp_count,
            detected_applications: sockets_by_pid.len(),
            adapter_name,
            adapter_type,
            is_connected,
        };

        *self.cached_stats.lock() = stats.clone();
        (stats, sockets_by_pid, pid_samples)
    }

    /// Queries real-time interface statistics from Windows GetIfTable2.
    pub fn poll_global_stats(&self) -> GlobalNetworkStats {
        self.poll_telemetry_pass().0
    }

    fn accumulate_estats_delta(
        cache: &mut HashMap<SocketTelemetryKey, (u64, u64, Instant)>,
        pid_traffic: &mut HashMap<u32, PidTrafficSample>,
        key: SocketTelemetryKey,
        pid: u32,
        bytes_in: u64,
        bytes_out: u64,
        now: Instant,
    ) {
        if let Some(&(prev_in, prev_out, prev_time)) = cache.get(&key) {
            let dt = now.duration_since(prev_time).as_secs_f64();
            if dt >= 0.25 {
                let d_in = bytes_in.saturating_sub(prev_in);
                let d_out = bytes_out.saturating_sub(prev_out);
                let rate_in = compute_rate_bps(prev_in, bytes_in, dt).unwrap_or(0);
                let rate_out = compute_rate_bps(prev_out, bytes_out, dt).unwrap_or(0);

                let entry = pid_traffic.entry(pid).or_default();
                entry.down_bps += rate_in;
                entry.up_bps += rate_out;
                entry.down_delta_bytes += d_in;
                entry.up_delta_bytes += d_out;

                cache.insert(key, (bytes_in, bytes_out, now));
            }
        } else {
            cache.insert(key, (bytes_in, bytes_out, now));
        }
    }

    /// Queries TCP EStats on active IPv4 and IPv6 connections using official `TcpConnectionEstatsData`
    /// and `TCP_ESTATS_DATA_ROD_v0`, aggregating genuine bytes by PID.
    fn sample_estats_traffic(&self) -> (u64, u64, HashMap<u32, PidTrafficSample>) {
        let now = Instant::now();
        let mut pid_traffic: HashMap<u32, PidTrafficSample> = HashMap::new();
        let mut active_keys: HashSet<SocketTelemetryKey> = HashSet::new();
        let mut cache = self.socket_estats_cache.lock();

        let mut set_denied_count = 0usize;
        let mut set_ok_count = 0usize;

        unsafe {
            // 1. IPv4 TCP EStats sampling
            if let Some(buffer4) = fetch_extended_tcp_table(AF_INET as u32) {
                let num_entries = *(buffer4.as_ptr() as *const u32) as usize;
                let max_possible = (buffer4.len().saturating_sub(std::mem::size_of::<u32>()))
                    / std::mem::size_of::<MIB_TCPROW_OWNER_PID_RAW>();
                let safe_count = num_entries.min(max_possible);
                let table_ptr = buffer4.as_ptr().add(std::mem::size_of::<u32>())
                    as *const MIB_TCPROW_OWNER_PID_RAW;
                let rows = std::slice::from_raw_parts(table_ptr, safe_count);

                for row in rows {
                    if row.state == 5 {
                        let key = SocketTelemetryKey::V4 {
                            local_addr: row.local_addr,
                            local_port: row.local_port,
                            remote_addr: row.remote_addr,
                            remote_port: row.remote_port,
                        };
                        active_keys.insert(key.clone());

                        let mut mib_row: MIB_TCPROW_LH = std::mem::zeroed();
                        mib_row.Anonymous.dwState = row.state;
                        mib_row.dwLocalAddr = row.local_addr;
                        mib_row.dwLocalPort = row.local_port;
                        mib_row.dwRemoteAddr = row.remote_addr;
                        mib_row.dwRemotePort = row.remote_port;

                        // Enable EStats collection on newly observed established sockets
                        let mut enable_ok = true;
                        if !cache.contains_key(&key) {
                            let mut rw = TCP_ESTATS_DATA_RW_v0 {
                                EnableCollection: 1,
                            };
                            let set_res = SetPerTcpConnectionEStats(
                                &mib_row,
                                TcpConnectionEstatsData,
                                &mut rw as *mut _ as *mut u8,
                                0,
                                std::mem::size_of::<TCP_ESTATS_DATA_RW_v0>() as u32,
                                0,
                            );
                            if set_res == 0 {
                                set_ok_count += 1;
                            } else if set_res == ERROR_ACCESS_DENIED {
                                set_denied_count += 1;
                                enable_ok = false;
                            }
                        }

                        if !enable_ok {
                            continue;
                        }

                        let mut rod: TCP_ESTATS_DATA_ROD_v0 = std::mem::zeroed();
                        if GetPerTcpConnectionEStats(
                            &mib_row,
                            TcpConnectionEstatsData,
                            std::ptr::null_mut(),
                            0,
                            0,
                            std::ptr::null_mut(),
                            0,
                            0,
                            &mut rod as *mut _ as *mut u8,
                            0,
                            std::mem::size_of::<TCP_ESTATS_DATA_ROD_v0>() as u32,
                        ) == 0
                        {
                            Self::accumulate_estats_delta(
                                &mut cache,
                                &mut pid_traffic,
                                key,
                                row.owning_pid,
                                rod.DataBytesIn,
                                rod.DataBytesOut,
                                now,
                            );
                        }
                    }
                }
            }

            // 2. IPv6 TCP EStats sampling
            if let Some(buffer6) = fetch_extended_tcp_table(AF_INET6 as u32) {
                let num_entries6 = *(buffer6.as_ptr() as *const u32) as usize;
                let max_possible = (buffer6.len().saturating_sub(std::mem::size_of::<u32>()))
                    / std::mem::size_of::<MIB_TCP6ROW_OWNER_PID_RAW>();
                let safe_count = num_entries6.min(max_possible);
                let table_ptr6 = buffer6.as_ptr().add(std::mem::size_of::<u32>())
                    as *const MIB_TCP6ROW_OWNER_PID_RAW;
                let rows6 = std::slice::from_raw_parts(table_ptr6, safe_count);

                for row in rows6 {
                    if row.state == 5 {
                        let key = SocketTelemetryKey::V6 {
                            local_addr: row.local_addr,
                            local_port: row.local_port,
                            remote_addr: row.remote_addr,
                            remote_port: row.remote_port,
                        };
                        active_keys.insert(key.clone());

                        let mut mib_row6: MIB_TCP6ROW = std::mem::zeroed();
                        mib_row6.State = row.state as i32;
                        mib_row6.LocalAddr.u.Byte = row.local_addr;
                        mib_row6.dwLocalScopeId = row.local_scope_id;
                        mib_row6.dwLocalPort = row.local_port;
                        mib_row6.RemoteAddr.u.Byte = row.remote_addr;
                        mib_row6.dwRemoteScopeId = row.remote_scope_id;
                        mib_row6.dwRemotePort = row.remote_port;

                        let mut enable_ok = true;
                        if !cache.contains_key(&key) {
                            let mut rw = TCP_ESTATS_DATA_RW_v0 {
                                EnableCollection: 1,
                            };
                            let set_res = SetPerTcp6ConnectionEStats(
                                &mib_row6,
                                TcpConnectionEstatsData,
                                &mut rw as *mut _ as *mut u8,
                                0,
                                std::mem::size_of::<TCP_ESTATS_DATA_RW_v0>() as u32,
                                0,
                            );
                            if set_res == 0 {
                                set_ok_count += 1;
                            } else if set_res == ERROR_ACCESS_DENIED {
                                set_denied_count += 1;
                                enable_ok = false;
                            }
                        }

                        if !enable_ok {
                            continue;
                        }

                        let mut rod: TCP_ESTATS_DATA_ROD_v0 = std::mem::zeroed();
                        if GetPerTcp6ConnectionEStats(
                            &mib_row6,
                            TcpConnectionEstatsData,
                            std::ptr::null_mut(),
                            0,
                            0,
                            std::ptr::null_mut(),
                            0,
                            0,
                            &mut rod as *mut _ as *mut u8,
                            0,
                            std::mem::size_of::<TCP_ESTATS_DATA_ROD_v0>() as u32,
                        ) == 0
                        {
                            Self::accumulate_estats_delta(
                                &mut cache,
                                &mut pid_traffic,
                                key,
                                row.owning_pid,
                                rod.DataBytesIn,
                                rod.DataBytesOut,
                                now,
                            );
                        }
                    }
                }
            }
        }

        if set_denied_count > 0 && set_ok_count == 0 && cache.is_empty() {
            self.estats_access_denied.store(true, Ordering::SeqCst);
        } else if set_ok_count > 0 || !cache.is_empty() {
            self.estats_access_denied.store(false, Ordering::SeqCst);
        }

        // Socket Lifetime Management: Evict sockets that are no longer active or older than 5s
        cache
            .retain(|k, (_, _, t)| active_keys.contains(k) && now.duration_since(*t).as_secs() < 5);

        let mut total_app_down = 0u64;
        let mut total_app_up = 0u64;
        for sample in pid_traffic.values() {
            total_app_down += sample.down_bps;
            total_app_up += sample.up_bps;
        }

        *self.measured_pid_traffic.lock() = pid_traffic.clone();
        (total_app_down, total_app_up, pid_traffic)
    }

    /// Returns actual measured per-PID traffic `(download_bps, upload_bps)`
    pub fn get_measured_pid_traffic(&self) -> HashMap<u32, (u64, u64)> {
        self.measured_pid_traffic
            .lock()
            .iter()
            .map(|(k, v)| (*k, (v.down_bps, v.up_bps)))
            .collect()
    }

    /// Forcefully terminates an established TCP connection via SetTcpEntry (MIB_TCP_STATE_DELETE_TCB).
    /// Ports are encoded in network byte order inside the lower 16 bits of the 32-bit MIB field.
    pub fn terminate_tcp_connection(
        local_addr: u32,
        local_port: u16,
        remote_addr: u32,
        remote_port: u16,
    ) -> bool {
        unsafe {
            let mut row: MIB_TCPROW_LH = std::mem::zeroed();
            row.Anonymous.dwState = 12; // MIB_TCP_STATE_DELETE_TCB
            row.dwLocalAddr = local_addr;
            row.dwLocalPort = (local_port.to_be()) as u32;
            row.dwRemoteAddr = remote_addr;
            row.dwRemotePort = (remote_port.to_be()) as u32;

            SetTcpEntry(&row) == 0
        }
    }

    /// Retrieves all active TCP and UDP sockets (both IPv4 and IPv6) grouped by owning PID
    pub fn get_sockets_by_pid(&self) -> HashMap<u32, Vec<SocketInfo>> {
        let mut map: HashMap<u32, Vec<SocketInfo>> = HashMap::new();

        unsafe {
            // 1. IPv4 TCP Table
            if let Some(buffer) = fetch_extended_tcp_table(AF_INET as u32) {
                let num = *(buffer.as_ptr() as *const u32) as usize;
                let max_possible = (buffer.len().saturating_sub(std::mem::size_of::<u32>()))
                    / std::mem::size_of::<MIB_TCPROW_OWNER_PID_RAW>();
                let table = buffer.as_ptr().add(std::mem::size_of::<u32>())
                    as *const MIB_TCPROW_OWNER_PID_RAW;
                for row in std::slice::from_raw_parts(table, num.min(max_possible)) {
                    let state = parse_tcp_state(row.state);
                    map.entry(row.owning_pid).or_default().push(SocketInfo {
                        pid: row.owning_pid,
                        protocol: "TCP",
                        is_ipv6: false,
                        local_port: u16::from_be(row.local_port as u16),
                        remote_port: u16::from_be(row.remote_port as u16),
                        state: state.to_string(),
                        raw_local_addr: row.local_addr,
                        raw_remote_addr: row.remote_addr,
                    });
                }
            }

            // 2. IPv6 TCP Table
            if let Some(buffer) = fetch_extended_tcp_table(AF_INET6 as u32) {
                let num = *(buffer.as_ptr() as *const u32) as usize;
                let max_possible = (buffer.len().saturating_sub(std::mem::size_of::<u32>()))
                    / std::mem::size_of::<MIB_TCP6ROW_OWNER_PID_RAW>();
                let table = buffer.as_ptr().add(std::mem::size_of::<u32>())
                    as *const MIB_TCP6ROW_OWNER_PID_RAW;
                for row in std::slice::from_raw_parts(table, num.min(max_possible)) {
                    let state = parse_tcp_state(row.state);
                    map.entry(row.owning_pid).or_default().push(SocketInfo {
                        pid: row.owning_pid,
                        protocol: "TCP",
                        is_ipv6: true,
                        local_port: u16::from_be(row.local_port as u16),
                        remote_port: u16::from_be(row.remote_port as u16),
                        state: state.to_string(),
                        raw_local_addr: 0,
                        raw_remote_addr: 0,
                    });
                }
            }

            // 3. IPv4 UDP Table
            if let Some(buffer) = fetch_extended_udp_table(AF_INET as u32) {
                let num = *(buffer.as_ptr() as *const u32) as usize;
                let max_possible = (buffer.len().saturating_sub(std::mem::size_of::<u32>()))
                    / std::mem::size_of::<MIB_UDPROW_OWNER_PID_RAW>();
                let table = buffer.as_ptr().add(std::mem::size_of::<u32>())
                    as *const MIB_UDPROW_OWNER_PID_RAW;
                for row in std::slice::from_raw_parts(table, num.min(max_possible)) {
                    map.entry(row.owning_pid).or_default().push(SocketInfo {
                        pid: row.owning_pid,
                        protocol: "UDP",
                        is_ipv6: false,
                        local_port: u16::from_be(row.local_port as u16),
                        remote_port: 0,
                        state: "LISTENING".to_string(),
                        raw_local_addr: row.local_addr,
                        raw_remote_addr: 0,
                    });
                }
            }

            // 4. IPv6 UDP Table
            if let Some(buffer) = fetch_extended_udp_table(AF_INET6 as u32) {
                let num = *(buffer.as_ptr() as *const u32) as usize;
                let max_possible = (buffer.len().saturating_sub(std::mem::size_of::<u32>()))
                    / std::mem::size_of::<MIB_UDP6ROW_OWNER_PID_RAW>();
                let table = buffer.as_ptr().add(std::mem::size_of::<u32>())
                    as *const MIB_UDP6ROW_OWNER_PID_RAW;
                for row in std::slice::from_raw_parts(table, num.min(max_possible)) {
                    map.entry(row.owning_pid).or_default().push(SocketInfo {
                        pid: row.owning_pid,
                        protocol: "UDP",
                        is_ipv6: true,
                        local_port: u16::from_be(row.local_port as u16),
                        remote_port: 0,
                        state: "LISTENING".to_string(),
                        raw_local_addr: 0,
                        raw_remote_addr: 0,
                    });
                }
            }
        }

        map
    }

    pub fn get_active_socket_counts(&self) -> (usize, usize) {
        let sockets = self.get_sockets_by_pid();
        let mut tcp = 0;
        let mut udp = 0;
        for list in sockets.values() {
            for s in list {
                if s.protocol == "TCP" {
                    tcp += 1;
                } else {
                    udp += 1;
                }
            }
        }
        (tcp, udp)
    }
}

fn parse_tcp_state(state: u32) -> &'static str {
    match state {
        1 => "CLOSED",
        2 => "LISTEN",
        3 => "SYN_SENT",
        4 => "SYN_RCVD",
        5 => "ESTABLISHED",
        6 => "FIN_WAIT1",
        7 => "FIN_WAIT2",
        8 => "CLOSE_WAIT",
        9 => "CLOSING",
        10 => "LAST_ACK",
        11 => "TIME_WAIT",
        12 => "DELETE_TCB",
        _ => "UNKNOWN",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_compute_rate_bps_normal_wrap_and_short_dt() {
        assert_eq!(compute_rate_bps(1000, 3000, 1.0), Some(2000));
        assert_eq!(compute_rate_bps(5000, 100, 1.0), Some(0));
        assert_eq!(compute_rate_bps(100, 200, 0.05), None);
    }

    #[test]
    fn test_compute_ema_smoothing() {
        assert_eq!(compute_ema(1000.0, 2000, 0.3), 1300);
        assert_eq!(compute_ema(0.0, 1000, 0.3), 300);
    }

    #[test]
    fn test_tcp_port_network_byte_order_encoding() {
        let port: u16 = 443;
        let encoded = (port.to_be()) as u32;
        assert_eq!(u16::from_be(encoded as u16), 443);
        assert_eq!(encoded >> 16, 0);
    }

    #[test]
    fn test_estats_struct_size_matches_win32_spec() {
        assert_eq!(TcpConnectionEstatsData, 1);
        assert!(std::mem::size_of::<TCP_ESTATS_DATA_ROD_v0>() >= 96);
    }

    #[test]
    fn test_is_virtual_adapter_filters_hyperv_wsl_vpn() {
        assert!(is_virtual_adapter(
            6,
            "vEthernet (WSL)",
            "Hyper-V Virtual Ethernet Adapter",
            false
        ));
        assert!(is_virtual_adapter(
            131,
            "Local Area Connection",
            "Tunnel Adapter",
            true
        ));
        assert!(is_virtual_adapter(
            53,
            "ZeroTier",
            "ZeroTier Virtual Port",
            false
        ));
        assert!(is_virtual_adapter(
            6,
            "WireGuard Tunnel",
            "WireGuard Tunnel",
            false
        ));
        assert!(is_virtual_adapter(
            6,
            "Ethernet 2",
            "VMware Virtual Ethernet Adapter",
            true
        ));
        assert!(!is_virtual_adapter(
            71,
            "Wi-Fi",
            "Intel(R) Wi-Fi 6E AX211 160MHz",
            true
        ));
        assert!(!is_virtual_adapter(
            6,
            "Ethernet",
            "Realtek PCIe GbE Family Controller",
            true
        ));
    }
}
