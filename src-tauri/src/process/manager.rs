use crate::network::iphelper::{PidTrafficSample, SocketInfo};
use crate::process::identity::ProcessIdentityResolver;
use bandwidthx_common::ProcessNetworkInfo;
use parking_lot::Mutex;
use std::collections::HashMap;
use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HANDLE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Threading::{
    GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
};

struct TrackedProcess {
    creation_time: u64,
    exe_path: String,
    total_download: u64,
    total_upload: u64,
}

pub struct ProcessManager {
    // Map of PID -> TrackedProcess (for PID reuse protection and cumulative totals)
    process_tracker: Mutex<HashMap<u32, TrackedProcess>>,
    identity_resolver: ProcessIdentityResolver,
}

impl Default for ProcessManager {
    fn default() -> Self {
        Self::new()
    }
}

impl ProcessManager {
    pub fn new() -> Self {
        Self {
            process_tracker: Mutex::new(HashMap::new()),
            identity_resolver: ProcessIdentityResolver::new(),
        }
    }

    fn path_basename_matches(path: &str, exe_name: &str) -> bool {
        std::path::Path::new(path)
            .file_name()
            .and_then(|s| s.to_str())
            .map(|f| f.eq_ignore_ascii_case(exe_name))
            .unwrap_or(false)
    }

    /// Queries all running processes, validates process lifetime against PID reuse,
    /// and associates them with measured socket telemetry.
    pub fn get_processes_with_network(
        &self,
        sockets_by_pid: &HashMap<u32, Vec<SocketInfo>>,
        measured_traffic: &HashMap<u32, PidTrafficSample>,
        exclusive_target_path: Option<&str>,
        blocked_paths: &[String],
    ) -> Vec<ProcessNetworkInfo> {
        let mut processes = Vec::new();

        // 1. Snapshot running processes
        let snapshot: HANDLE = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if (snapshot as isize) == -1 {
            return processes;
        }

        let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;

        let mut current_snapshot_pids = Vec::new();
        let mut proc_names: HashMap<u32, String> = HashMap::new();

        unsafe {
            if Process32FirstW(snapshot, &mut entry) != 0 {
                loop {
                    let pid = entry.th32ProcessID;
                    let name_len = entry
                        .szExeFile
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(entry.szExeFile.len());
                    let name = String::from_utf16_lossy(&entry.szExeFile[..name_len]);

                    current_snapshot_pids.push(pid);
                    proc_names.insert(pid, name);

                    if Process32NextW(snapshot, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snapshot);
        }

        let mut tracker = self.process_tracker.lock();

        // Evict processes from tracker that no longer exist (process termination handling)
        let current_pid_set: std::collections::HashSet<u32> =
            current_snapshot_pids.iter().copied().collect();
        tracker.retain(|pid, _| current_pid_set.contains(pid));

        for pid in current_snapshot_pids {
            let sockets = sockets_by_pid.get(&pid);
            let socket_count = sockets.map(|s| s.len()).unwrap_or(0);
            let sample = measured_traffic.get(&pid).copied().unwrap_or_default();
            let raw_name = proc_names.get(&pid).map(|s| s.as_str()).unwrap_or("");

            let maybe_target = exclusive_target_path
                .map(|t| !t.is_empty() && Self::path_basename_matches(t, raw_name))
                .unwrap_or(false);
            let maybe_blocked = blocked_paths
                .iter()
                .any(|b| Self::path_basename_matches(b, raw_name));

            // Skip OpenProcess for zero-socket processes unless they have traffic or match an active policy filename
            if socket_count == 0
                && sample.down_delta_bytes == 0
                && sample.up_delta_bytes == 0
                && !maybe_target
                && !maybe_blocked
            {
                continue;
            }

            // Query process creation time to protect against PID reuse
            let (creation_time, exe_path) = self.get_process_identity(pid);

            let is_exclusive = exclusive_target_path.is_some_and(|t| {
                !t.is_empty() && !exe_path.is_empty() && exe_path.eq_ignore_ascii_case(t)
            });
            let is_blocked = !exe_path.is_empty()
                && blocked_paths
                    .iter()
                    .any(|b| exe_path.eq_ignore_ascii_case(b));

            if socket_count == 0
                && sample.down_delta_bytes == 0
                && sample.up_delta_bytes == 0
                && !is_exclusive
                && !is_blocked
            {
                continue;
            }

            let name = if raw_name.is_empty() {
                format!("Process_{}", pid)
            } else {
                raw_name.to_string()
            };

            let (tcp_count, udp_count) = sockets.map_or((0, 0), |s_list| {
                let mut tcp = 0;
                let mut udp = 0;
                for s in s_list {
                    if s.protocol == "TCP" {
                        tcp += 1;
                    } else {
                        udp += 1;
                    }
                }
                (tcp, udp)
            });

            // Check PID reuse
            let tracked = tracker.entry(pid).or_insert_with(|| TrackedProcess {
                creation_time,
                exe_path: exe_path.clone(),
                total_download: 0,
                total_upload: 0,
            });

            // If creation time changed, PID was recycled by the OS!
            if tracked.creation_time != 0
                && creation_time != 0
                && tracked.creation_time != creation_time
            {
                tracked.creation_time = creation_time;
                tracked.exe_path = exe_path.clone();
                tracked.total_download = 0;
                tracked.total_upload = 0;
            }

            // Accumulate actual transferred delta bytes (not bytes/sec rate)
            tracked.total_download += sample.down_delta_bytes;
            tracked.total_upload += sample.up_delta_bytes;

            let identity = self.identity_resolver.resolve(pid, &exe_path, &name);

            processes.push(ProcessNetworkInfo {
                pid,
                creation_time,
                name,
                exe_path,
                display_name: identity.display_name,
                publisher: identity.publisher,
                signature_status: identity.signature_status,
                icon_data_url: identity.icon_data_url,
                hosted_services: identity.hosted_services,
                package_name: identity.package_name,
                is_protected: identity.is_protected,
                download_bytes_sec: sample.down_bps,
                upload_bytes_sec: sample.up_bps,
                total_download_bytes: tracked.total_download,
                total_upload_bytes: tracked.total_upload,
                connection_count: socket_count,
                is_exclusive_target: is_exclusive,
                is_blocked,
                has_rules: is_blocked,
                active_tcp_connections: tcp_count,
                active_udp_endpoints: udp_count,
            });
        }

        // Sort: Active traffic first, then total connection count descending
        processes.sort_by(|a, b| {
            let speed_a = a.download_bytes_sec + a.upload_bytes_sec;
            let speed_b = b.download_bytes_sec + b.upload_bytes_sec;
            if speed_b != speed_a {
                speed_b.cmp(&speed_a)
            } else {
                b.connection_count.cmp(&a.connection_count)
            }
        });

        processes
    }

    /// Resolves full executable path and creation time for a process with PID reuse protection
    pub fn get_process_identity(&self, pid: u32) -> (u64, String) {
        if pid == 0 {
            return (0, String::from("System Idle Process"));
        }
        if pid == 4 {
            return (0, String::from("System"));
        }

        unsafe {
            let handle: HANDLE = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                // Inaccessible or protected process (e.g. PPL, anti-cheat): do not synthesize a fake path
                return (0, String::new());
            }

            // 1. Get process creation time
            let mut creation_time: FILETIME = std::mem::zeroed();
            let mut exit_time: FILETIME = std::mem::zeroed();
            let mut kernel_time: FILETIME = std::mem::zeroed();
            let mut user_time: FILETIME = std::mem::zeroed();

            let create_ts = if GetProcessTimes(
                handle,
                &mut creation_time,
                &mut exit_time,
                &mut kernel_time,
                &mut user_time,
            ) != 0
            {
                ((creation_time.dwHighDateTime as u64) << 32) | (creation_time.dwLowDateTime as u64)
            } else {
                0
            };

            // 2. Query full image name
            let mut path_buf = [0u16; 1024];
            let mut size: u32 = path_buf.len() as u32;
            let success = QueryFullProcessImageNameW(handle, 0, path_buf.as_mut_ptr(), &mut size);
            CloseHandle(handle);

            let path = if success != 0 && size > 0 {
                String::from_utf16_lossy(&path_buf[..size as usize])
            } else {
                String::new()
            };

            (create_ts, path)
        }
    }

    pub fn get_process_path(&self, pid: u32) -> String {
        self.get_process_identity(pid).1
    }

    /// Finds any currently running process matching `exe_path` (case-insensitive)
    /// and returns its exact `(pid, creation_time, full_path)`.
    pub fn find_live_process_by_path(&self, exe_path: &str) -> Option<(u32, u64, String)> {
        if exe_path.trim().is_empty() {
            return None;
        }
        let target_name = std::path::Path::new(exe_path)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");

        let snapshot: HANDLE = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if (snapshot as isize) == -1 {
            return None;
        }

        let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;

        let mut result = None;
        unsafe {
            if Process32FirstW(snapshot, &mut entry) != 0 {
                loop {
                    let pid = entry.th32ProcessID;
                    if pid > 4 {
                        let name_len = entry
                            .szExeFile
                            .iter()
                            .position(|&c| c == 0)
                            .unwrap_or(entry.szExeFile.len());
                        let name = String::from_utf16_lossy(&entry.szExeFile[..name_len]);
                        if target_name.is_empty() || name.eq_ignore_ascii_case(target_name) {
                            let (ts, path) = self.get_process_identity(pid);
                            if ts > 0 && path.eq_ignore_ascii_case(exe_path) {
                                result = Some((pid, ts, path));
                                break;
                            }
                        }
                    }
                    if Process32NextW(snapshot, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snapshot);
        }
        result
    }

    /// Safely terminates an exact running process instance after verifying PID and creation time.
    /// Never terminates other processes sharing the executable name.
    pub fn terminate_process(&self, pid: u32, claimed_creation_time: u64) -> Result<bool, String> {
        if pid == 0 || pid == 4 {
            return Err("Cannot terminate core Windows kernel or idle process".to_string());
        }

        unsafe {
            use windows_sys::Win32::System::Threading::{
                TerminateProcess, WaitForSingleObject, PROCESS_TERMINATE,
            };

            // Open with minimum required rights: PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE
            let handle: HANDLE = OpenProcess(
                PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | 0x00100000,
                0,
                pid,
            );
            if handle.is_null() {
                return Err(format!(
                    "Failed to open process PID {} for termination: {}",
                    pid,
                    std::io::Error::last_os_error()
                ));
            }

            // Verify process creation time if specified to prevent PID recycling race
            if claimed_creation_time > 0 {
                let mut creation_time: FILETIME = std::mem::zeroed();
                let mut exit_time: FILETIME = std::mem::zeroed();
                let mut kernel_time: FILETIME = std::mem::zeroed();
                let mut user_time: FILETIME = std::mem::zeroed();

                if GetProcessTimes(
                    handle,
                    &mut creation_time,
                    &mut exit_time,
                    &mut kernel_time,
                    &mut user_time,
                ) != 0
                {
                    let actual_ts = ((creation_time.dwHighDateTime as u64) << 32)
                        | (creation_time.dwLowDateTime as u64);
                    if actual_ts.abs_diff(claimed_creation_time) > 1024 {
                        CloseHandle(handle);
                        return Err(format!(
                            "PID recycling detected: PID {} was replaced (expected timestamp {}, actual is {})",
                            pid, claimed_creation_time, actual_ts
                        ));
                    }
                }
            }

            let term_res = TerminateProcess(handle, 1);
            if term_res == 0 {
                let err = std::io::Error::last_os_error();
                CloseHandle(handle);
                return Err(format!("TerminateProcess failed for PID {}: {}", pid, err));
            }

            // Verify whether process actually exited (wait up to 1500ms)
            let wait_res = WaitForSingleObject(handle, 1500);
            CloseHandle(handle);

            // Clean up from local tracker
            self.process_tracker.lock().remove(&pid);

            if wait_res == 0 {
                Ok(true)
            } else {
                Err(format!(
                    "Process PID {} signaled termination, but did not exit cleanly within timeout",
                    pid
                ))
            }
        }
    }
}
