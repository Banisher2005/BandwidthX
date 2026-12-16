use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use bandwidthx_common::PidByteCounter;
use parking_lot::Mutex;
use windows_sys::core::GUID;
use windows_sys::Win32::Foundation::{ERROR_ALREADY_EXISTS, ERROR_SUCCESS};
use windows_sys::Win32::System::Diagnostics::Etw::{
    CloseTrace, ControlTraceW, EnableTraceEx2, OpenTraceW, ProcessTrace, StartTraceW,
    CONTROLTRACE_HANDLE, EVENT_CONTROL_CODE_ENABLE_PROVIDER, EVENT_RECORD,
    EVENT_TRACE_CONTROL_STOP, EVENT_TRACE_LOGFILEW, EVENT_TRACE_LOGFILEW_0, EVENT_TRACE_LOGFILEW_1,
    EVENT_TRACE_PROPERTIES, EVENT_TRACE_REAL_TIME_MODE, PROCESSTRACE_HANDLE,
    PROCESS_TRACE_MODE_EVENT_RECORD, PROCESS_TRACE_MODE_REAL_TIME, TRACE_LEVEL_INFORMATION,
    WNODE_FLAG_TRACED_GUID,
};

pub const KERNEL_NETWORK_SESSION_NAME: &str = "BandwidthX_Kernel_Network";

/// {7DD42A49-5329-4832-8DFD-43D979153A88} — Microsoft-Windows-Kernel-Network
const KERNEL_NETWORK_PROVIDER_GUID: GUID = GUID::from_u128(0x7dd42a49_5329_4832_8dfd_43d979153a88);

const KERNEL_NETWORK_KEYWORD_IPV4: u64 = 0x10;
const KERNEL_NETWORK_KEYWORD_IPV6: u64 = 0x20;
const INVALID_PROCESSTRACE_HANDLE: u64 = u64::MAX;

/// PIDs with no network events for longer than 120 seconds are pruned to prevent unbounded growth.
const STALE_PID_TTL: Duration = Duration::from_secs(120);
/// Minimum interval between pruning sweeps to keep callback overhead near zero.
const PRUNE_INTERVAL: Duration = Duration::from_secs(30);

#[inline]
fn guid_eq(a: &GUID, b: &GUID) -> bool {
    a.data1 == b.data1 && a.data2 == b.data2 && a.data3 == b.data3 && a.data4 == b.data4
}

#[inline]
fn is_ipv6_loopback(addr: &[u8]) -> bool {
    if addr.len() < 16 {
        return false;
    }
    // Exact ::1
    let is_v6_local = addr[..15].iter().all(|&b| b == 0) && addr[15] == 1;
    // IPv4-mapped ::ffff:127.x.x.x
    let is_v4_mapped_local = addr[..10].iter().all(|&b| b == 0)
        && addr[10] == 0xff
        && addr[11] == 0xff
        && addr[12] == 127;
    is_v6_local || is_v4_mapped_local
}

/// Parses a `Microsoft-Windows-Kernel-Network` event into `(pid, size_bytes, is_inbound)`.
/// Covers TCPv4 (10/11), TCPv6 (26/27), UDPv4 (42/43), and UDPv6 (58/59).
/// Filters out invalid sentinel PIDs (`0`, `u32::MAX`) and loopback traffic (`127.x.x.x`, `::1`, `::ffff:127.x.x.x`)
/// so per-PID ETW rates match physical NIC `GlobalNetworkStats`.
pub fn parse_kernel_network_event(event_id: u16, user_data: &[u8]) -> Option<(u32, u64, bool)> {
    let (is_inbound, is_ipv6) = match event_id {
        10 | 42 => (false, false), // TCPv4 / UDPv4 Send (outbound)
        11 | 43 => (true, false),  // TCPv4 / UDPv4 Recv (inbound)
        26 | 58 => (false, true),  // TCPv6 / UDPv6 Send (outbound)
        27 | 59 => (true, true),   // TCPv6 / UDPv6 Recv (inbound)
        _ => return None,
    };

    if user_data.len() < 8 {
        return None;
    }

    let pid = u32::from_le_bytes([user_data[0], user_data[1], user_data[2], user_data[3]]);
    if pid == 0 || pid == u32::MAX {
        return None;
    }

    let size = u32::from_le_bytes([user_data[4], user_data[5], user_data[6], user_data[7]]) as u64;
    if size == 0 {
        return None;
    }

    // Filter out loopback traffic so per-process rates align with physical NIC counters
    if is_ipv6 {
        if user_data.len() >= 40 {
            let daddr = &user_data[8..24];
            let saddr = &user_data[24..40];
            if is_ipv6_loopback(daddr) || is_ipv6_loopback(saddr) {
                return None;
            }
        }
    } else if user_data.len() >= 16 {
        let daddr = &user_data[8..12];
        let saddr = &user_data[12..16];
        if daddr[0] == 127 || saddr[0] == 127 {
            return None;
        }
    }

    Some((pid, size, is_inbound))
}

fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn build_trace_properties(session_name_wide: &[u16]) -> Vec<u8> {
    let props_size = std::mem::size_of::<EVENT_TRACE_PROPERTIES>();
    let name_bytes = std::mem::size_of_val(session_name_wide);
    let total_size = props_size + name_bytes;
    let mut buf = vec![0u8; total_size];

    unsafe {
        let props = &mut *(buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES);
        props.Wnode.BufferSize = total_size as u32;
        props.Wnode.Flags = WNODE_FLAG_TRACED_GUID;
        props.Wnode.ClientContext = 1; // QPC clock resolution
        props.BufferSize = 64; // 64 KB per buffer
        props.MinimumBuffers = 4;
        props.MaximumBuffers = 16;
        props.LogFileMode = EVENT_TRACE_REAL_TIME_MODE;
        props.FlushTimer = 1; // Flush every 1 second
        props.LoggerNameOffset = props_size as u32;

        let name_dst = buf.as_mut_ptr().add(props_size) as *mut u16;
        std::ptr::copy_nonoverlapping(
            session_name_wide.as_ptr(),
            name_dst,
            session_name_wide.len(),
        );
    }

    buf
}

/// Stops any active or stale named ETW trace session (e.g. left over from an unclean shutdown).
pub fn stop_named_etw_session(session_name: &str) {
    let name_w = to_wide_null(session_name);
    let mut props_buf = build_trace_properties(&name_w);
    unsafe {
        let _ = ControlTraceW(
            CONTROLTRACE_HANDLE { Value: 0 },
            name_w.as_ptr(),
            props_buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES,
            EVENT_TRACE_CONTROL_STOP,
        );
    }
}

struct PidCounterEntry {
    rx_bytes: u64,
    tx_bytes: u64,
    last_seen: Instant,
}

struct CounterTable {
    entries: HashMap<u32, PidCounterEntry>,
    last_prune: Instant,
}

impl CounterTable {
    fn new() -> Self {
        Self {
            entries: HashMap::new(),
            last_prune: Instant::now(),
        }
    }

    fn record(&mut self, pid: u32, size: u64, is_inbound: bool, now: Instant) {
        let entry = self.entries.entry(pid).or_insert(PidCounterEntry {
            rx_bytes: 0,
            tx_bytes: 0,
            last_seen: now,
        });
        if is_inbound {
            entry.rx_bytes = entry.rx_bytes.saturating_add(size);
        } else {
            entry.tx_bytes = entry.tx_bytes.saturating_add(size);
        }
        entry.last_seen = now;

        self.prune_if_due(now);
    }

    fn prune_if_due(&mut self, now: Instant) {
        if now.saturating_duration_since(self.last_prune) >= PRUNE_INTERVAL {
            self.entries
                .retain(|_, v| now.saturating_duration_since(v.last_seen) <= STALE_PID_TTL);
            self.last_prune = now;
        }
    }
}

struct EtwContext {
    counters: Arc<Mutex<CounterTable>>,
    active: Arc<AtomicBool>,
}

unsafe extern "system" fn event_record_callback(event_record: *mut EVENT_RECORD) {
    if event_record.is_null() {
        return;
    }
    let record = &*event_record;
    if !guid_eq(
        &record.EventHeader.ProviderId,
        &KERNEL_NETWORK_PROVIDER_GUID,
    ) {
        return;
    }
    if record.UserContext.is_null() || record.UserData.is_null() || record.UserDataLength < 8 {
        return;
    }
    let ctx = &*(record.UserContext as *const EtwContext);
    if !ctx.active.load(Ordering::Relaxed) {
        return;
    }

    let user_data =
        std::slice::from_raw_parts(record.UserData as *const u8, record.UserDataLength as usize);
    if let Some((pid, size, is_inbound)) =
        parse_kernel_network_event(record.EventHeader.EventDescriptor.Id, user_data)
    {
        let now = Instant::now();
        let mut table = ctx.counters.lock();
        table.record(pid, size, is_inbound, now);
    }
}

pub struct EtwNetworkCollector {
    counters: Arc<Mutex<CounterTable>>,
    active: Arc<AtomicBool>,
    session_handle: Mutex<CONTROLTRACE_HANDLE>,
    trace_handle: Mutex<PROCESSTRACE_HANDLE>,
    worker: Mutex<Option<JoinHandle<()>>>,
    ctx_ptr: Mutex<usize>,
}

impl EtwNetworkCollector {
    pub fn start() -> Result<Arc<Self>, String> {
        // Stop any stale session from a previous crash before opening a fresh one
        stop_named_etw_session(KERNEL_NETWORK_SESSION_NAME);

        let name_w = to_wide_null(KERNEL_NETWORK_SESSION_NAME);
        let mut props_buf = build_trace_properties(&name_w);
        let mut session_handle = CONTROLTRACE_HANDLE { Value: 0 };

        let start_res = unsafe {
            StartTraceW(
                &mut session_handle,
                name_w.as_ptr(),
                props_buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES,
            )
        };

        if start_res == ERROR_ALREADY_EXISTS {
            stop_named_etw_session(KERNEL_NETWORK_SESSION_NAME);
            props_buf = build_trace_properties(&name_w);
            let retry = unsafe {
                StartTraceW(
                    &mut session_handle,
                    name_w.as_ptr(),
                    props_buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES,
                )
            };
            if retry != ERROR_SUCCESS {
                return Err(format!("StartTraceW retry failed: {}", retry));
            }
        } else if start_res != ERROR_SUCCESS {
            return Err(format!("StartTraceW failed: {}", start_res));
        }

        let enable_res = unsafe {
            EnableTraceEx2(
                session_handle,
                &KERNEL_NETWORK_PROVIDER_GUID,
                EVENT_CONTROL_CODE_ENABLE_PROVIDER,
                TRACE_LEVEL_INFORMATION as u8,
                KERNEL_NETWORK_KEYWORD_IPV4 | KERNEL_NETWORK_KEYWORD_IPV6,
                0,
                0,
                std::ptr::null(),
            )
        };
        if enable_res != ERROR_SUCCESS {
            stop_named_etw_session(KERNEL_NETWORK_SESSION_NAME);
            return Err(format!("EnableTraceEx2 failed: {}", enable_res));
        }

        let counters = Arc::new(Mutex::new(CounterTable::new()));
        let active = Arc::new(AtomicBool::new(true));

        let ctx = Box::new(EtwContext {
            counters: Arc::clone(&counters),
            active: Arc::clone(&active),
        });
        let ctx_raw = Box::into_raw(ctx);

        let mut logger_name_w = to_wide_null(KERNEL_NETWORK_SESSION_NAME);
        let mut logfile: EVENT_TRACE_LOGFILEW = unsafe { std::mem::zeroed() };
        logfile.LoggerName = logger_name_w.as_mut_ptr();
        logfile.Anonymous1 = EVENT_TRACE_LOGFILEW_0 {
            ProcessTraceMode: PROCESS_TRACE_MODE_REAL_TIME | PROCESS_TRACE_MODE_EVENT_RECORD,
        };
        logfile.Anonymous2 = EVENT_TRACE_LOGFILEW_1 {
            EventRecordCallback: Some(event_record_callback),
        };
        logfile.Context = ctx_raw as *mut c_void;

        let trace_handle = unsafe { OpenTraceW(&mut logfile) };
        if trace_handle.Value == INVALID_PROCESSTRACE_HANDLE {
            stop_named_etw_session(KERNEL_NETWORK_SESSION_NAME);
            unsafe {
                drop(Box::from_raw(ctx_raw));
            }
            return Err(format!(
                "OpenTraceW failed: {}",
                std::io::Error::last_os_error()
            ));
        }

        let active_for_thread = Arc::clone(&active);
        let worker = std::thread::Builder::new()
            .name("bandwidthx-etw".to_string())
            .spawn(move || {
                let mut handles = [trace_handle];
                let _ = unsafe {
                    ProcessTrace(handles.as_mut_ptr(), 1, std::ptr::null(), std::ptr::null())
                };
                active_for_thread.store(false, Ordering::SeqCst);
            })
            .map_err(|e| {
                unsafe {
                    let _ = CloseTrace(trace_handle);
                    drop(Box::from_raw(ctx_raw));
                }
                stop_named_etw_session(KERNEL_NETWORK_SESSION_NAME);
                format!("Failed to spawn ETW consumer thread: {}", e)
            })?;

        Ok(Arc::new(Self {
            counters,
            active,
            session_handle: Mutex::new(session_handle),
            trace_handle: Mutex::new(trace_handle),
            worker: Mutex::new(Some(worker)),
            ctx_ptr: Mutex::new(ctx_raw as usize),
        }))
    }

    pub fn is_active(&self) -> bool {
        self.active.load(Ordering::Relaxed)
    }

    pub fn snapshot_counters(&self) -> (bool, Vec<PidByteCounter>) {
        let active = self.is_active();
        let now = Instant::now();
        let mut table = self.counters.lock();
        table.prune_if_due(now);
        let list = table
            .entries
            .iter()
            .map(|(&pid, entry)| PidByteCounter {
                pid,
                rx_bytes: entry.rx_bytes,
                tx_bytes: entry.tx_bytes,
            })
            .collect();
        (active, list)
    }

    pub fn stop(&self) {
        self.active.store(false, Ordering::SeqCst);
        stop_named_etw_session(KERNEL_NETWORK_SESSION_NAME);
        *self.session_handle.lock() = CONTROLTRACE_HANDLE { Value: 0 };

        let th = {
            let mut guard = self.trace_handle.lock();
            let v = *guard;
            *guard = PROCESSTRACE_HANDLE {
                Value: INVALID_PROCESSTRACE_HANDLE,
            };
            v
        };
        if th.Value != INVALID_PROCESSTRACE_HANDLE && th.Value != 0 {
            unsafe {
                let _ = CloseTrace(th);
            }
        }

        if let Some(handle) = self.worker.lock().take() {
            let _ = handle.join();
        }

        let ptr = {
            let mut guard = self.ctx_ptr.lock();
            let p = *guard;
            *guard = 0;
            p
        };
        if ptr != 0 {
            unsafe {
                drop(Box::from_raw(ptr as *mut EtwContext));
            }
        }
    }
}

impl Drop for EtwNetworkCollector {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_v4_payload(pid: u32, size: u32, daddr: [u8; 4], saddr: [u8; 4]) -> [u8; 16] {
        let mut buf = [0u8; 16];
        buf[0..4].copy_from_slice(&pid.to_le_bytes());
        buf[4..8].copy_from_slice(&size.to_le_bytes());
        buf[8..12].copy_from_slice(&daddr);
        buf[12..16].copy_from_slice(&saddr);
        buf
    }

    fn make_v6_payload(pid: u32, size: u32, daddr: [u8; 16], saddr: [u8; 16]) -> [u8; 40] {
        let mut buf = [0u8; 40];
        buf[0..4].copy_from_slice(&pid.to_le_bytes());
        buf[4..8].copy_from_slice(&size.to_le_bytes());
        buf[8..24].copy_from_slice(&daddr);
        buf[24..40].copy_from_slice(&saddr);
        buf
    }

    #[test]
    fn test_parse_kernel_network_event_tcp_udp_v4_v6() {
        let lan = [192, 168, 1, 10];
        let ext = [1, 1, 1, 1];
        let v6_a = [
            0x26, 0x06, 0x47, 0x00, 0x47, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0x11, 0x11,
        ];
        let v6_b = [
            0x20, 0x01, 0x48, 0x60, 0x48, 0x60, 0, 0, 0, 0, 0, 0, 0, 0, 0x88, 0x88,
        ];

        assert_eq!(
            parse_kernel_network_event(10, &make_v4_payload(1234, 512, ext, lan)),
            Some((1234, 512, false))
        );
        assert_eq!(
            parse_kernel_network_event(11, &make_v4_payload(1234, 2048, lan, ext)),
            Some((1234, 2048, true))
        );
        assert_eq!(
            parse_kernel_network_event(26, &make_v6_payload(444, 128, v6_a, v6_b)),
            Some((444, 128, false))
        );
        assert_eq!(
            parse_kernel_network_event(27, &make_v6_payload(444, 256, v6_b, v6_a)),
            Some((444, 256, true))
        );
        assert_eq!(
            parse_kernel_network_event(42, &make_v4_payload(888, 64, ext, lan)),
            Some((888, 64, false))
        );
        assert_eq!(
            parse_kernel_network_event(43, &make_v4_payload(888, 96, lan, ext)),
            Some((888, 96, true))
        );
        assert_eq!(
            parse_kernel_network_event(58, &make_v6_payload(999, 1200, v6_a, v6_b)),
            Some((999, 1200, false))
        );
        assert_eq!(
            parse_kernel_network_event(59, &make_v6_payload(999, 1400, v6_b, v6_a)),
            Some((999, 1400, true))
        );
    }

    #[test]
    fn test_parse_kernel_network_event_filters_loopback_and_sentinel_pids() {
        let lan = [192, 168, 1, 10];
        let ext = [8, 8, 8, 8];
        let loopback_v4 = [127, 0, 0, 1];

        // IPv4 loopback in daddr or saddr must be ignored
        assert_eq!(
            parse_kernel_network_event(10, &make_v4_payload(500, 1024, loopback_v4, lan)),
            None
        );
        assert_eq!(
            parse_kernel_network_event(11, &make_v4_payload(500, 1024, lan, loopback_v4)),
            None
        );

        // IPv6 ::1 loopback must be ignored
        let mut v6_loop = [0u8; 16];
        v6_loop[15] = 1;
        let v6_ext = [
            0x26, 0x06, 0x47, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x11,
        ];
        assert_eq!(
            parse_kernel_network_event(26, &make_v6_payload(501, 512, v6_loop, v6_ext)),
            None
        );
        assert_eq!(
            parse_kernel_network_event(27, &make_v6_payload(501, 512, v6_ext, v6_loop)),
            None
        );

        // IPv4-mapped IPv6 loopback ::ffff:127.0.0.1 must be ignored
        let mut v4_mapped_loop = [0u8; 16];
        v4_mapped_loop[10] = 0xff;
        v4_mapped_loop[11] = 0xff;
        v4_mapped_loop[12..16].copy_from_slice(&[127, 0, 0, 1]);
        assert_eq!(
            parse_kernel_network_event(58, &make_v6_payload(502, 256, v4_mapped_loop, v6_ext)),
            None
        );

        // Sentinel PIDs 0 and u32::MAX must be ignored
        assert_eq!(
            parse_kernel_network_event(10, &make_v4_payload(0, 512, ext, lan)),
            None
        );
        assert_eq!(
            parse_kernel_network_event(10, &make_v4_payload(u32::MAX, 512, ext, lan)),
            None
        );
    }

    #[test]
    fn test_parse_kernel_network_event_ignores_short_or_unrelated() {
        let lan = [192, 168, 1, 10];
        let ext = [1, 1, 1, 1];
        assert_eq!(parse_kernel_network_event(10, &[1, 2, 3]), None);
        assert_eq!(
            parse_kernel_network_event(12, &make_v4_payload(100, 500, ext, lan)),
            None
        ); // Connect, not data
        assert_eq!(
            parse_kernel_network_event(11, &make_v4_payload(100, 0, lan, ext)),
            None
        );
    }

    #[test]
    fn test_counter_table_prunes_stale_pids_over_120s() {
        let mut table = CounterTable::new();
        let t0 = Instant::now();
        table.last_prune = t0;

        table.record(1001, 500, true, t0);
        let t_mid = t0 + Duration::from_secs(100);
        table.record(1002, 800, false, t_mid);

        // At t0 + 135s: PID 1001 is 135s old (> 120s -> pruned), PID 1002 is 35s old (kept)
        let t_late = t0 + Duration::from_secs(135);
        table.prune_if_due(t_late);

        assert!(!table.entries.contains_key(&1001));
        assert!(table.entries.contains_key(&1002));
        assert_eq!(table.entries[&1002].tx_bytes, 800);
    }
}
