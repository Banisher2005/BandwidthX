use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;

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

/// Parses a `Microsoft-Windows-Kernel-Network` event into `(pid, size_bytes, is_inbound)`.
/// Covers TCPv4 (10/11), TCPv6 (26/27), UDPv4 (42/43), and UDPv6 (58/59).
pub fn parse_kernel_network_event(event_id: u16, user_data: &[u8]) -> Option<(u32, u64, bool)> {
    let is_inbound = match event_id {
        10 | 26 | 42 | 58 => false, // Send (outbound)
        11 | 27 | 43 | 59 => true,  // Recv (inbound)
        _ => return None,
    };

    if user_data.len() < 8 {
        return None;
    }

    let pid = u32::from_le_bytes([user_data[0], user_data[1], user_data[2], user_data[3]]);
    let size = u32::from_le_bytes([user_data[4], user_data[5], user_data[6], user_data[7]]) as u64;
    if size == 0 {
        return None;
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

struct EtwContext {
    counters: Arc<Mutex<HashMap<u32, (u64, u64)>>>,
    active: Arc<AtomicBool>,
}

unsafe extern "system" fn event_record_callback(event_record: *mut EVENT_RECORD) {
    if event_record.is_null() {
        return;
    }
    let record = &*event_record;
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
        let mut map = ctx.counters.lock();
        let entry = map.entry(pid).or_insert((0, 0));
        if is_inbound {
            entry.0 = entry.0.saturating_add(size);
        } else {
            entry.1 = entry.1.saturating_add(size);
        }
    }
}

pub struct EtwNetworkCollector {
    counters: Arc<Mutex<HashMap<u32, (u64, u64)>>>,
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

        let counters = Arc::new(Mutex::new(HashMap::new()));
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
        let list = self
            .counters
            .lock()
            .iter()
            .map(|(&pid, &(rx_bytes, tx_bytes))| PidByteCounter {
                pid,
                rx_bytes,
                tx_bytes,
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

    fn make_payload(pid: u32, size: u32) -> [u8; 16] {
        let mut buf = [0u8; 16];
        buf[0..4].copy_from_slice(&pid.to_le_bytes());
        buf[4..8].copy_from_slice(&size.to_le_bytes());
        buf
    }

    #[test]
    fn test_parse_kernel_network_event_tcp_udp_v4_v6() {
        assert_eq!(
            parse_kernel_network_event(10, &make_payload(1234, 512)),
            Some((1234, 512, false))
        );
        assert_eq!(
            parse_kernel_network_event(11, &make_payload(1234, 2048)),
            Some((1234, 2048, true))
        );
        assert_eq!(
            parse_kernel_network_event(26, &make_payload(444, 128)),
            Some((444, 128, false))
        );
        assert_eq!(
            parse_kernel_network_event(27, &make_payload(444, 256)),
            Some((444, 256, true))
        );
        assert_eq!(
            parse_kernel_network_event(42, &make_payload(888, 64)),
            Some((888, 64, false))
        );
        assert_eq!(
            parse_kernel_network_event(43, &make_payload(888, 96)),
            Some((888, 96, true))
        );
        assert_eq!(
            parse_kernel_network_event(58, &make_payload(999, 1200)),
            Some((999, 1200, false))
        );
        assert_eq!(
            parse_kernel_network_event(59, &make_payload(999, 1400)),
            Some((999, 1400, true))
        );
    }

    #[test]
    fn test_parse_kernel_network_event_ignores_short_or_unrelated() {
        assert_eq!(parse_kernel_network_event(10, &[1, 2, 3]), None);
        assert_eq!(
            parse_kernel_network_event(12, &make_payload(100, 500)),
            None
        ); // Connect, not data
        assert_eq!(parse_kernel_network_event(11, &make_payload(100, 0)), None);
    }
}
