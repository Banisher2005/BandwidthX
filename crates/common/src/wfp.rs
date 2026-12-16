use crate::{
    ExclusiveModeState, TeardownReport, BANDWIDTHX_PROVIDER_GUID, BANDWIDTHX_SUBLAYER_GUID,
};
use parking_lot::Mutex;
use std::collections::{HashMap, HashSet};
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use windows_sys::core::GUID;
use windows_sys::Win32::Foundation::{
    CloseHandle, FWP_E_ALREADY_EXISTS, FWP_E_FILTER_NOT_FOUND, HANDLE,
};
use windows_sys::Win32::NetworkManagement::IpHelper::{
    GetExtendedTcpTable, GetExtendedUdpTable, SetTcpEntry, MIB_TCPROW_LH, MIB_UDP6ROW_OWNER_PID,
    MIB_UDPROW_OWNER_PID, TCP_TABLE_OWNER_PID_ALL, UDP_TABLE_OWNER_PID,
};
use windows_sys::Win32::NetworkManagement::WindowsFilteringPlatform::{
    FwpmEngineClose0, FwpmEngineOpen0, FwpmFilterAdd0, FwpmFilterDeleteById0, FwpmFreeMemory0,
    FwpmGetAppIdFromFileName0, FwpmProviderAdd0, FwpmSubLayerAdd0, FwpmTransactionAbort0,
    FwpmTransactionBegin0, FwpmTransactionCommit0, FWPM_CONDITION_ALE_APP_ID, FWPM_CONDITION_FLAGS,
    FWPM_CONDITION_IP_LOCAL_PORT, FWPM_CONDITION_IP_REMOTE_PORT, FWPM_FILTER0,
    FWPM_FILTER_CONDITION0, FWPM_LAYER_ALE_AUTH_CONNECT_V4, FWPM_LAYER_ALE_AUTH_CONNECT_V6,
    FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4, FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6, FWPM_PROVIDER0,
    FWPM_SESSION0, FWPM_SESSION_FLAG_DYNAMIC, FWPM_SUBLAYER0, FWP_ACTION_BLOCK, FWP_ACTION_PERMIT,
    FWP_BYTE_BLOB, FWP_BYTE_BLOB_TYPE, FWP_CONDITION_FLAG_IS_LOOPBACK, FWP_MATCH_EQUAL,
    FWP_MATCH_FLAGS_ALL_SET, FWP_UINT16, FWP_UINT32, FWP_UINT64,
};
use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Rpc::RPC_C_AUTHN_WINNT;
use windows_sys::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
};

const ALE_LAYERS: [GUID; 4] = [
    FWPM_LAYER_ALE_AUTH_CONNECT_V4,
    FWPM_LAYER_ALE_AUTH_CONNECT_V6,
    FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4,
    FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6,
];

/// Parses a hyphenated GUID string into a Win32 `GUID`.
fn parse_guid(s: &str) -> GUID {
    let clean = s.replace('-', "");
    let mut bytes = [0u8; 16];
    for (i, chunk) in clean.as_bytes().chunks(2).enumerate() {
        if i < 16 {
            let str_val = std::str::from_utf8(chunk).unwrap_or("00");
            bytes[i] = u8::from_str_radix(str_val, 16).unwrap_or(0);
        }
    }
    GUID {
        data1: u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]),
        data2: u16::from_be_bytes([bytes[4], bytes[5]]),
        data3: u16::from_be_bytes([bytes[6], bytes[7]]),
        data4: [
            bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15],
        ],
    }
}

/// Normalizes an executable path for case-insensitive lookup and matching.
pub fn normalize_exe_path(path: &str) -> String {
    let trimmed = path.trim().trim_matches('"');
    let stripped = trimmed.strip_prefix(r"\\?\").unwrap_or(trimmed);
    stripped.to_ascii_lowercase()
}

/// Builds the UTF-16LE null-terminated byte representation of `"System\0"`,
/// which Windows Filtering Platform uses as the ALE Application ID for Kernel PID 4.
pub fn build_system_app_id_bytes() -> Vec<u8> {
    "System"
        .encode_utf16()
        .chain(std::iter::once(0u16))
        .flat_map(|unit| unit.to_le_bytes())
        .collect()
}

/// Resolves the dynamic `%SystemRoot%` directory and returns the core Windows system executable paths.
pub fn get_core_system_exe_paths() -> Vec<String> {
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    let base = system_root.trim_end_matches('\\');
    vec![
        format!(r"{}\System32\svchost.exe", base),
        format!(r"{}\System32\lsass.exe", base),
        format!(r"{}\System32\services.exe", base),
    ]
}

fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Queries the full Win32 image path for a running PID via `QueryFullProcessImageNameW`.
pub fn query_process_exe_path(pid: u32) -> Option<String> {
    if pid <= 4 {
        return None;
    }
    unsafe {
        let handle: HANDLE = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buf = [0u16; 1024];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut size);
        CloseHandle(handle);
        if ok != 0 && size > 0 {
            Some(String::from_utf16_lossy(&buf[..size as usize]))
        } else {
            None
        }
    }
}

#[derive(Debug, Clone)]
struct ProcessSnapshotEntry {
    pid: u32,
    parent_pid: u32,
    exe_name_lower: String,
}

fn snapshot_processes() -> Vec<ProcessSnapshotEntry> {
    let mut entries = Vec::new();
    unsafe {
        let snapshot: HANDLE = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if (snapshot as isize) != -1 {
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            if Process32FirstW(snapshot, &mut entry) != 0 {
                loop {
                    let name_len = entry
                        .szExeFile
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(entry.szExeFile.len());
                    let exe_name_lower =
                        String::from_utf16_lossy(&entry.szExeFile[..name_len]).to_ascii_lowercase();
                    entries.push(ProcessSnapshotEntry {
                        pid: entry.th32ProcessID,
                        parent_pid: entry.th32ParentProcessID,
                        exe_name_lower,
                    });
                    if Process32NextW(snapshot, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snapshot);
        }
    }
    entries
}

/// Safely constructs and adds a single WFP filter without any dangling stack pointers.
/// Every pointer (`weight.Anonymous.uint64`, `providerKey`, `displayData.name`, `filterCondition`)
/// remains valid on the stack for the entire duration of `FwpmFilterAdd0`.
#[allow(clippy::too_many_arguments)]
unsafe fn add_wfp_filter(
    engine: HANDLE,
    layer_key: GUID,
    sublayer_key: GUID,
    provider_key: &mut GUID,
    weight_value: u64,
    action_type: u32,
    name: &str,
    conditions: &mut [FWPM_FILTER_CONDITION0],
) -> Result<u64, u32> {
    let mut filter: FWPM_FILTER0 = std::mem::zeroed();
    filter.layerKey = layer_key;
    filter.subLayerKey = sublayer_key;
    filter.providerKey = provider_key as *mut GUID;

    let mut weight: u64 = weight_value;
    filter.weight.r#type = FWP_UINT64;
    filter.weight.Anonymous.uint64 = &mut weight;

    filter.action.r#type = action_type;

    let mut name_wide = to_wide_null(name);
    filter.displayData.name = name_wide.as_mut_ptr();

    if !conditions.is_empty() {
        filter.filterCondition = conditions.as_mut_ptr();
        filter.numFilterConditions = conditions.len() as u32;
    }

    let mut filter_id: u64 = 0;
    let res = FwpmFilterAdd0(engine, &filter, std::ptr::null_mut(), &mut filter_id);
    if res == 0 {
        Ok(filter_id)
    } else {
        Err(res)
    }
}

/// Deletes the specified filter IDs inside a single atomic WFP transaction.
unsafe fn delete_filters_transactional(engine: HANDLE, filter_ids: &[u64]) -> Result<(), String> {
    if filter_ids.is_empty() || engine == (0 as HANDLE) {
        return Ok(());
    }

    let begin_res = FwpmTransactionBegin0(engine, 0);
    if begin_res != 0 {
        return Err(format!(
            "Failed to start WFP filter delete transaction: 0x{:08X}",
            begin_res
        ));
    }

    for &filter_id in filter_ids {
        let del_res = FwpmFilterDeleteById0(engine, filter_id);
        if del_res != 0 && del_res != (FWP_E_FILTER_NOT_FOUND as u32) {
            let _ = FwpmTransactionAbort0(engine);
            return Err(format!(
                "Failed to delete WFP filter {}: 0x{:08X}",
                filter_id, del_res
            ));
        }
    }

    let commit_res = FwpmTransactionCommit0(engine);
    if commit_res != 0 {
        let _ = FwpmTransactionAbort0(engine);
        return Err(format!(
            "Failed to commit WFP filter delete transaction: 0x{:08X}",
            commit_res
        ));
    }

    Ok(())
}

/// Adds ALE App ID filters across all 4 ALE layers (Connect v4/v6 + RecvAccept v4/v6)
/// for a given `FWP_BYTE_BLOB` pointer.
#[allow(clippy::too_many_arguments)]
unsafe fn add_app_blob_filters(
    engine: HANDLE,
    sublayer_key: GUID,
    provider_key: &mut GUID,
    weight_value: u64,
    action_type: u32,
    filter_name: &str,
    app_blob: *mut FWP_BYTE_BLOB,
    out_ids: &mut Vec<u64>,
) -> Result<(), u32> {
    for &layer in &ALE_LAYERS {
        let mut cond: FWPM_FILTER_CONDITION0 = std::mem::zeroed();
        cond.fieldKey = FWPM_CONDITION_ALE_APP_ID;
        cond.matchType = FWP_MATCH_EQUAL;
        cond.conditionValue.r#type = FWP_BYTE_BLOB_TYPE;
        cond.conditionValue.Anonymous.byteBlob = app_blob;

        let filter_id = add_wfp_filter(
            engine,
            layer,
            sublayer_key,
            provider_key,
            weight_value,
            action_type,
            filter_name,
            std::slice::from_mut(&mut cond),
        )?;
        out_ids.push(filter_id);
    }
    Ok(())
}

/// Ensures the WFP engine session, BandwidthX Provider, and BandwidthX Sublayer are open/registered.
fn ensure_engine_open_locked(handle_slot: &mut HANDLE) -> Result<HANDLE, String> {
    if *handle_slot != (0 as HANDLE) {
        return Ok(*handle_slot);
    }

    unsafe {
        let mut session: FWPM_SESSION0 = std::mem::zeroed();
        session.flags = FWPM_SESSION_FLAG_DYNAMIC; // Kernel auto-cleanup on process exit

        let mut h_engine: HANDLE = 0 as HANDLE;
        let status = FwpmEngineOpen0(
            std::ptr::null(),
            RPC_C_AUTHN_WINNT,
            std::ptr::null(),
            &session,
            &mut h_engine,
        );

        if status != 0 {
            return Err(format!("FwpmEngineOpen0 failed: 0x{:08X}", status));
        }

        let mut provider_guid = parse_guid(BANDWIDTHX_PROVIDER_GUID);
        let mut provider: FWPM_PROVIDER0 = std::mem::zeroed();
        provider.providerKey = provider_guid;

        let mut provider_name_wide = to_wide_null("BandwidthX WFP Provider");
        let mut provider_desc_wide = to_wide_null("BandwidthX Kernel Network Enforcement Provider");
        provider.displayData.name = provider_name_wide.as_mut_ptr();
        provider.displayData.description = provider_desc_wide.as_mut_ptr();

        let provider_status = FwpmProviderAdd0(h_engine, &provider, std::ptr::null_mut());
        if provider_status != 0 && provider_status != (FWP_E_ALREADY_EXISTS as u32) {
            FwpmEngineClose0(h_engine);
            return Err(format!(
                "FwpmProviderAdd0 failed: 0x{:08X}",
                provider_status
            ));
        }

        let sublayer_guid = parse_guid(BANDWIDTHX_SUBLAYER_GUID);
        let mut sublayer: FWPM_SUBLAYER0 = std::mem::zeroed();
        sublayer.subLayerKey = sublayer_guid;
        sublayer.providerKey = &mut provider_guid;
        sublayer.weight = 0xF000;

        let mut desc_wide = to_wide_null("BandwidthX ALE Sublayer");
        sublayer.displayData.name = desc_wide.as_mut_ptr();

        let sublayer_status = FwpmSubLayerAdd0(h_engine, &sublayer, std::ptr::null_mut());
        if sublayer_status != 0 && sublayer_status != (FWP_E_ALREADY_EXISTS as u32) {
            FwpmEngineClose0(h_engine);
            return Err(format!(
                "FwpmSubLayerAdd0 failed: 0x{:08X}",
                sublayer_status
            ));
        }

        *handle_slot = h_engine;
        Ok(h_engine)
    }
}

pub struct HardenedWfpEngine {
    /// Protects the dynamic WFP session handle and serializes WFP transactions.
    engine_handle: Mutex<HANDLE>,
    is_exclusive_active: AtomicBool,
    exclusive_state: Mutex<ExclusiveModeState>,
    /// Filter IDs installed exclusively for Exclusive Mode (isolated from app block rules).
    exclusive_filter_ids: Mutex<Vec<u64>>,
    /// Persistent per-application block rule filter IDs keyed by normalized lowercase exe path.
    blocked_app_filters: Mutex<HashMap<String, Vec<u64>>>,
}

unsafe impl Send for HardenedWfpEngine {}
unsafe impl Sync for HardenedWfpEngine {}

impl Default for HardenedWfpEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl HardenedWfpEngine {
    pub fn new() -> Self {
        Self {
            engine_handle: Mutex::new(0 as HANDLE),
            is_exclusive_active: AtomicBool::new(false),
            exclusive_state: Mutex::new(ExclusiveModeState::default()),
            exclusive_filter_ids: Mutex::new(Vec::new()),
            blocked_app_filters: Mutex::new(HashMap::new()),
        }
    }

    pub fn is_admin() -> bool {
        use windows_sys::Win32::Security::{
            GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
        };
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

        unsafe {
            let mut token: HANDLE = 0 as HANDLE;
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) != 0 {
                let mut elevation: TOKEN_ELEVATION = std::mem::zeroed();
                let mut size: u32 = std::mem::size_of::<TOKEN_ELEVATION>() as u32;
                let res = GetTokenInformation(
                    token,
                    TokenElevation,
                    &mut elevation as *mut _ as *mut _,
                    size,
                    &mut size,
                );
                CloseHandle(token);
                if res != 0 {
                    return elevation.TokenIsElevated != 0;
                }
            }
        }
        false
    }

    pub fn ensure_engine_open(&self) -> Result<HANDLE, String> {
        let mut handle_lock = self.engine_handle.lock();
        ensure_engine_open_locked(&mut handle_lock)
    }

    /// Collects all running PIDs belonging to the target application family:
    /// 1. `target_pid` itself
    /// 2. All sibling processes whose full image path matches `exe_path` (case-insensitive)
    /// 3. All descendant child processes spawned by `target_pid` or any sibling PID
    ///
    /// Also returns any distinct executable paths of descendant child processes (e.g., a game
    /// launched by a launcher or a companion helper binary) so WFP permit filters can cover them.
    pub fn collect_target_process_family(
        &self,
        target_pid: u32,
        exe_path: &str,
    ) -> (HashSet<u32>, Vec<String>) {
        let target_norm = normalize_exe_path(exe_path);
        let snapshot = snapshot_processes();
        let mut family_pids: HashSet<u32> = HashSet::new();

        if target_pid > 4 {
            family_pids.insert(target_pid);
        }

        // 1. Collect all sibling processes with the same normalized full executable path
        if !target_norm.is_empty() {
            for proc_entry in &snapshot {
                if proc_entry.pid <= 4 {
                    continue;
                }
                if let Some(full_path) = query_process_exe_path(proc_entry.pid) {
                    if normalize_exe_path(&full_path) == target_norm {
                        family_pids.insert(proc_entry.pid);
                    }
                }
            }
        }

        // 2. Iteratively walk parent -> child links to collect all descendant processes
        loop {
            let mut added_any = false;
            for proc_entry in &snapshot {
                if proc_entry.pid <= 4 || family_pids.contains(&proc_entry.pid) {
                    continue;
                }
                if proc_entry.parent_pid > 4 && family_pids.contains(&proc_entry.parent_pid) {
                    family_pids.insert(proc_entry.pid);
                    added_any = true;
                }
            }
            if !added_any {
                break;
            }
        }

        // 3. Collect distinct valid child executable paths for WFP permit rules
        let mut seen_paths: HashSet<String> = HashSet::new();
        if !target_norm.is_empty() {
            seen_paths.insert(target_norm);
        }
        let mut child_exe_paths = Vec::new();
        for &pid in &family_pids {
            if let Some(full_path) = query_process_exe_path(pid) {
                let norm = normalize_exe_path(&full_path);
                if !norm.is_empty() && seen_paths.insert(norm) {
                    child_exe_paths.push(full_path);
                }
            }
        }

        (family_pids, child_exe_paths)
    }

    /// Collects all running PIDs whose full executable path matches `exe_path` (case-insensitive).
    pub fn get_pids_for_exe_path(&self, exe_path: &str) -> Vec<u32> {
        let target_norm = normalize_exe_path(exe_path);
        if target_norm.is_empty() {
            return Vec::new();
        }
        let mut pids = Vec::new();
        for proc_entry in snapshot_processes() {
            if proc_entry.pid <= 4 {
                continue;
            }
            if let Some(full_path) = query_process_exe_path(proc_entry.pid) {
                if normalize_exe_path(&full_path) == target_norm {
                    pids.push(proc_entry.pid);
                }
            }
        }
        pids
    }

    /// Transactionally removes ONLY Exclusive Mode filters, leaving persistent app block rules intact.
    fn remove_exclusive_filters_locked(&self, engine: HANDLE) -> Result<usize, String> {
        let existing_ids: Vec<u64> = { self.exclusive_filter_ids.lock().clone() };
        if !existing_ids.is_empty() {
            unsafe {
                delete_filters_transactional(engine, &existing_ids)?;
            }
            self.exclusive_filter_ids.lock().clear();
        }
        self.is_exclusive_active.store(false, Ordering::SeqCst);
        *self.exclusive_state.lock() = ExclusiveModeState::default();
        Ok(existing_ids.len())
    }

    /// Transactionally enables Exclusive Mode with explicit weights, multi-process family protection,
    /// and active connection teardown — WITHOUT disturbing persistent app block rules.
    pub fn enable_exclusive_mode(
        &self,
        target_pid: u32,
        target_creation_time: u64,
        exe_path: &str,
        app_name: &str,
        exemptions: &[String],
    ) -> Result<ExclusiveModeState, String> {
        let target_norm = normalize_exe_path(exe_path);
        let custom_exemptions: Vec<String> = exemptions
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && normalize_exe_path(s) != target_norm)
            .collect();

        // Collect all sibling + child PIDs and distinct child executable paths before building filters
        let (family_pids, child_exe_paths) =
            self.collect_target_process_family(target_pid, exe_path);

        let core_system_exes = get_core_system_exe_paths();
        let mut system_and_custom_norms: HashSet<String> = core_system_exes
            .iter()
            .map(|p| normalize_exe_path(p))
            .collect();
        for ex in &custom_exemptions {
            system_and_custom_norms.insert(normalize_exe_path(ex));
        }

        let extra_child_exes: Vec<String> = child_exe_paths
            .into_iter()
            .filter(|p| !system_and_custom_norms.contains(&normalize_exe_path(p)))
            .collect();

        let sublayer_guid = parse_guid(BANDWIDTHX_SUBLAYER_GUID);
        let mut provider_guid = parse_guid(BANDWIDTHX_PROVIDER_GUID);
        let mut added_ids = Vec::new();

        {
            let mut handle_lock = self.engine_handle.lock();
            let engine = ensure_engine_open_locked(&mut handle_lock)?;

            // Remove ONLY prior Exclusive Mode filters; preserve persistent app block rules.
            self.remove_exclusive_filters_locked(engine)?;

            unsafe {
                // Begin atomic transaction
                let begin_res = FwpmTransactionBegin0(engine, 0);
                if begin_res != 0 {
                    return Err(format!(
                        "Failed to start WFP transaction: 0x{:08X}",
                        begin_res
                    ));
                }

                // 1. Loopback Permit (Weight 15) across all 4 ALE layers
                for &layer in &ALE_LAYERS {
                    let mut cond: FWPM_FILTER_CONDITION0 = std::mem::zeroed();
                    cond.fieldKey = FWPM_CONDITION_FLAGS;
                    cond.matchType = FWP_MATCH_FLAGS_ALL_SET;
                    cond.conditionValue.r#type = FWP_UINT32;
                    cond.conditionValue.Anonymous.uint32 = FWP_CONDITION_FLAG_IS_LOOPBACK;

                    match add_wfp_filter(
                        engine,
                        layer,
                        sublayer_guid,
                        &mut provider_guid,
                        15,
                        FWP_ACTION_PERMIT,
                        "BandwidthX Loopback Permit",
                        std::slice::from_mut(&mut cond),
                    ) {
                        Ok(id) => added_ids.push(id),
                        Err(res) => {
                            let _ = FwpmTransactionAbort0(engine);
                            return Err(format!(
                                "Failed to add loopback permit filter: 0x{:08X}",
                                res
                            ));
                        }
                    }
                }

                // 2. DNS Remote Port 53 Permit (Weight 14) across all 4 ALE layers
                for &layer in &ALE_LAYERS {
                    let mut cond: FWPM_FILTER_CONDITION0 = std::mem::zeroed();
                    cond.fieldKey = FWPM_CONDITION_IP_REMOTE_PORT;
                    cond.matchType = FWP_MATCH_EQUAL;
                    cond.conditionValue.r#type = FWP_UINT16;
                    cond.conditionValue.Anonymous.uint16 = 53;

                    match add_wfp_filter(
                        engine,
                        layer,
                        sublayer_guid,
                        &mut provider_guid,
                        14,
                        FWP_ACTION_PERMIT,
                        "BandwidthX DNS Permit",
                        std::slice::from_mut(&mut cond),
                    ) {
                        Ok(id) => added_ids.push(id),
                        Err(res) => {
                            let _ = FwpmTransactionAbort0(engine);
                            return Err(format!("Failed to add DNS permit filter: 0x{:08X}", res));
                        }
                    }
                }

                // 3. DHCPv4 (67/68) & DHCPv6 (546/547) Permits (Weight 13)
                // Explicitly permit remote ports 67/547 and local ports 68/546 on both
                // ALE_AUTH_CONNECT_V4/V6 and ALE_AUTH_RECV_ACCEPT_V4/V6.
                let dhcp_rules: [(GUID, GUID, u16, &str); 8] = [
                    (
                        FWPM_LAYER_ALE_AUTH_CONNECT_V4,
                        FWPM_CONDITION_IP_REMOTE_PORT,
                        67,
                        "BandwidthX DHCPv4 Outbound Server Port 67 Permit",
                    ),
                    (
                        FWPM_LAYER_ALE_AUTH_CONNECT_V4,
                        FWPM_CONDITION_IP_LOCAL_PORT,
                        68,
                        "BandwidthX DHCPv4 Outbound Client Port 68 Permit",
                    ),
                    (
                        FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4,
                        FWPM_CONDITION_IP_LOCAL_PORT,
                        68,
                        "BandwidthX DHCPv4 Inbound Local Port 68 Permit",
                    ),
                    (
                        FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4,
                        FWPM_CONDITION_IP_REMOTE_PORT,
                        67,
                        "BandwidthX DHCPv4 Inbound Remote Port 67 Permit",
                    ),
                    (
                        FWPM_LAYER_ALE_AUTH_CONNECT_V6,
                        FWPM_CONDITION_IP_REMOTE_PORT,
                        547,
                        "BandwidthX DHCPv6 Outbound Server Port 547 Permit",
                    ),
                    (
                        FWPM_LAYER_ALE_AUTH_CONNECT_V6,
                        FWPM_CONDITION_IP_LOCAL_PORT,
                        546,
                        "BandwidthX DHCPv6 Outbound Client Port 546 Permit",
                    ),
                    (
                        FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6,
                        FWPM_CONDITION_IP_LOCAL_PORT,
                        546,
                        "BandwidthX DHCPv6 Inbound Local Port 546 Permit",
                    ),
                    (
                        FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6,
                        FWPM_CONDITION_IP_REMOTE_PORT,
                        547,
                        "BandwidthX DHCPv6 Inbound Remote Port 547 Permit",
                    ),
                ];

                for (layer, field_key, port, name) in dhcp_rules {
                    let mut cond: FWPM_FILTER_CONDITION0 = std::mem::zeroed();
                    cond.fieldKey = field_key;
                    cond.matchType = FWP_MATCH_EQUAL;
                    cond.conditionValue.r#type = FWP_UINT16;
                    cond.conditionValue.Anonymous.uint16 = port;

                    match add_wfp_filter(
                        engine,
                        layer,
                        sublayer_guid,
                        &mut provider_guid,
                        13,
                        FWP_ACTION_PERMIT,
                        name,
                        std::slice::from_mut(&mut cond),
                    ) {
                        Ok(id) => added_ids.push(id),
                        Err(res) => {
                            let _ = FwpmTransactionAbort0(engine);
                            return Err(format!(
                                "Failed to add DHCP permit filter ({}): 0x{:08X}",
                                name, res
                            ));
                        }
                    }
                }

                // 4a. Kernel System (PID 4) Permit (Weight 10) using UTF-16LE "System\0" byte blob
                let mut system_kernel_bytes = build_system_app_id_bytes();
                let mut system_kernel_blob = FWP_BYTE_BLOB {
                    size: system_kernel_bytes.len() as u32,
                    data: system_kernel_bytes.as_mut_ptr(),
                };
                if let Err(res) = add_app_blob_filters(
                    engine,
                    sublayer_guid,
                    &mut provider_guid,
                    10,
                    FWP_ACTION_PERMIT,
                    "BandwidthX Kernel System Permit",
                    &mut system_kernel_blob,
                    &mut added_ids,
                ) {
                    let _ = FwpmTransactionAbort0(engine);
                    return Err(format!(
                        "Failed to add Kernel System permit filter: 0x{:08X}",
                        res
                    ));
                }

                // 4b. Core Windows System Services Permit (Weight 10) resolved from %SystemRoot%
                for sys_path in &core_system_exes {
                    let sys_wide = to_wide_null(sys_path);
                    let mut sys_blob: *mut FWP_BYTE_BLOB = std::ptr::null_mut();
                    let app_res = FwpmGetAppIdFromFileName0(sys_wide.as_ptr(), &mut sys_blob);
                    if app_res != 0 || sys_blob.is_null() {
                        let _ = FwpmTransactionAbort0(engine);
                        return Err(format!(
                            "Failed to resolve WFP App ID for core system service {}: 0x{:08X}",
                            sys_path, app_res
                        ));
                    }

                    let filter_name = format!("BandwidthX System Service Permit: {}", sys_path);
                    let add_res = add_app_blob_filters(
                        engine,
                        sublayer_guid,
                        &mut provider_guid,
                        10,
                        FWP_ACTION_PERMIT,
                        &filter_name,
                        sys_blob,
                        &mut added_ids,
                    );
                    FwpmFreeMemory0(&mut sys_blob as *mut _ as *mut *mut c_void);

                    if let Err(res) = add_res {
                        let _ = FwpmTransactionAbort0(engine);
                        return Err(format!(
                            "Failed to add system service permit filter for {}: 0x{:08X}",
                            sys_path, res
                        ));
                    }
                }

                // 4c. User-configured Allow-List Exemptions (Weight 12)
                for exempt_path in &custom_exemptions {
                    let ex_wide = to_wide_null(exempt_path);
                    let mut ex_blob: *mut FWP_BYTE_BLOB = std::ptr::null_mut();
                    if FwpmGetAppIdFromFileName0(ex_wide.as_ptr(), &mut ex_blob) == 0
                        && !ex_blob.is_null()
                    {
                        let filter_name = format!("BandwidthX Allow-List Permit: {}", exempt_path);
                        let add_res = add_app_blob_filters(
                            engine,
                            sublayer_guid,
                            &mut provider_guid,
                            12,
                            FWP_ACTION_PERMIT,
                            &filter_name,
                            ex_blob,
                            &mut added_ids,
                        );
                        FwpmFreeMemory0(&mut ex_blob as *mut _ as *mut *mut c_void);

                        if let Err(res) = add_res {
                            let _ = FwpmTransactionAbort0(engine);
                            return Err(format!(
                                "Failed to add allow-list permit filter for {}: 0x{:08X}",
                                exempt_path, res
                            ));
                        }
                    }
                }

                // 5a. Target Application Permit (Weight 15)
                let path_wide = to_wide_null(exe_path);
                let mut app_id_blob: *mut FWP_BYTE_BLOB = std::ptr::null_mut();
                let app_id_res = FwpmGetAppIdFromFileName0(path_wide.as_ptr(), &mut app_id_blob);

                if app_id_res == 0 && !app_id_blob.is_null() {
                    let filter_name = format!("BandwidthX Target Permit: {}", app_name);
                    let add_res = add_app_blob_filters(
                        engine,
                        sublayer_guid,
                        &mut provider_guid,
                        15,
                        FWP_ACTION_PERMIT,
                        &filter_name,
                        app_id_blob,
                        &mut added_ids,
                    );
                    FwpmFreeMemory0(&mut app_id_blob as *mut _ as *mut *mut c_void);

                    if let Err(res) = add_res {
                        let _ = FwpmTransactionAbort0(engine);
                        return Err(format!("Failed to add target permit filter: 0x{:08X}", res));
                    }
                } else {
                    let _ = FwpmTransactionAbort0(engine);
                    return Err(format!(
                        "Failed to get application ID for {} (0x{:08X})",
                        exe_path, app_id_res
                    ));
                }

                // 5b. Target Descendant Child Process Distinct Executables Permit (Weight 15)
                for child_exe in &extra_child_exes {
                    let child_wide = to_wide_null(child_exe);
                    let mut child_blob: *mut FWP_BYTE_BLOB = std::ptr::null_mut();
                    if FwpmGetAppIdFromFileName0(child_wide.as_ptr(), &mut child_blob) == 0
                        && !child_blob.is_null()
                    {
                        let filter_name = format!("BandwidthX Target Child Permit: {}", child_exe);
                        let add_res = add_app_blob_filters(
                            engine,
                            sublayer_guid,
                            &mut provider_guid,
                            15,
                            FWP_ACTION_PERMIT,
                            &filter_name,
                            child_blob,
                            &mut added_ids,
                        );
                        FwpmFreeMemory0(&mut child_blob as *mut _ as *mut *mut c_void);

                        if let Err(res) = add_res {
                            let _ = FwpmTransactionAbort0(engine);
                            return Err(format!(
                                "Failed to add target child permit filter for {}: 0x{:08X}",
                                child_exe, res
                            ));
                        }
                    }
                }

                // 6. Restrict All Other Applications (Weight 1) across all 4 ALE layers
                for &layer in &ALE_LAYERS {
                    match add_wfp_filter(
                        engine,
                        layer,
                        sublayer_guid,
                        &mut provider_guid,
                        1,
                        FWP_ACTION_BLOCK,
                        "BandwidthX Restrict All Other",
                        &mut [],
                    ) {
                        Ok(id) => added_ids.push(id),
                        Err(res) => {
                            let _ = FwpmTransactionAbort0(engine);
                            return Err(format!("Failed to add block all filter: 0x{:08X}", res));
                        }
                    }
                }

                // Commit atomic transaction
                let commit_res = FwpmTransactionCommit0(engine);
                if commit_res != 0 {
                    let _ = FwpmTransactionAbort0(engine);
                    return Err(format!(
                        "Failed to commit WFP transaction: 0x{:08X}",
                        commit_res
                    ));
                }
            }

            self.is_exclusive_active.store(true, Ordering::SeqCst);
            *self.exclusive_filter_ids.lock() = added_ids;
        }

        // 7. Build complete exempt PID set:
        //    - Target PID + all sibling PIDs matching exe_path + all descendant child PIDs
        //    - Core system services (svchost, lsass, services)
        //    - Custom allow-list applications (by normalized full path + filename fallback)
        let mut exempt_pid_set: HashSet<u32> = family_pids;
        exempt_pid_set.extend(self.get_system_exempt_pids());

        let mut custom_exempt_names = Vec::new();
        for exempt_path in &custom_exemptions {
            let exact_pids = self.get_pids_for_exe_path(exempt_path);
            if !exact_pids.is_empty() {
                exempt_pid_set.extend(exact_pids);
            } else if let Some(name) = std::path::Path::new(exempt_path)
                .file_name()
                .and_then(|n| n.to_str())
            {
                custom_exempt_names.push(name.to_ascii_lowercase());
            }
        }
        if !custom_exempt_names.is_empty() {
            exempt_pid_set.extend(self.get_pids_for_exe_names(&custom_exempt_names));
        }

        // Compute real count of unique non-exempt applications before tearing down sockets
        let restricted_apps_count = self.count_restricted_apps(&exempt_pid_set);

        let exempt_pids_vec: Vec<u32> = exempt_pid_set.into_iter().collect();
        let teardown_report =
            self.terminate_unpermitted_tcp_connections(target_pid, &exempt_pids_vec);

        let mut allowed_exemptions = vec![
            "svchost.exe (Core System Services)".to_string(),
            "System (Kernel PID 4)".to_string(),
            "lsass.exe (Local Security Authority)".to_string(),
            "services.exe (Service Controller)".to_string(),
            "DNS (UDP/TCP Port 53)".to_string(),
            "DHCPv4 (UDP Ports 67, 68)".to_string(),
            "DHCPv6 (UDP Ports 546, 547)".to_string(),
            "Loopback (127.0.0.1, ::1)".to_string(),
        ];
        allowed_exemptions.extend(custom_exemptions);

        let allowed_count = allowed_exemptions.len();
        let state = ExclusiveModeState {
            is_active: true,
            target_pid: Some(target_pid),
            target_creation_time: if target_creation_time > 0 {
                Some(target_creation_time)
            } else {
                None
            },
            target_app_name: Some(app_name.to_string()),
            target_exe_path: Some(exe_path.to_string()),
            allowed_exemptions,
            restricted_apps_count,
            allowed_apps_count: allowed_count,
            activated_at: Some(chrono::Local::now().to_rfc3339()),
            last_error: None,
            teardown_report: Some(teardown_report),
        };

        *self.exclusive_state.lock() = state.clone();
        Ok(state)
    }

    /// Computes the real count of unique non-exempt applications currently holding active
    /// network sockets (TCPv4, TCPv6, UDPv4, UDPv6), falling back to unique non-exempt
    /// running user processes if no active sockets are found.
    pub fn count_restricted_apps(&self, exempt_pids: &HashSet<u32>) -> usize {
        let mut active_socket_pids: HashSet<u32> = HashSet::new();

        unsafe {
            // IPv4 TCP
            let mut size: u32 = 0;
            let _ = GetExtendedTcpTable(
                std::ptr::null_mut(),
                &mut size,
                0,
                AF_INET as u32,
                TCP_TABLE_OWNER_PID_ALL,
                0,
            );
            if size > 0 {
                let mut buf = vec![0u8; size as usize];
                if GetExtendedTcpTable(
                    buf.as_mut_ptr() as *mut _,
                    &mut size,
                    0,
                    AF_INET as u32,
                    TCP_TABLE_OWNER_PID_ALL,
                    0,
                ) == 0
                {
                    let num = *(buf.as_ptr() as *const u32) as usize;
                    let table = buf.as_ptr().add(std::mem::size_of::<u32>())
                        as *const MIB_TCPROW_OWNER_PID_RAW;
                    for row in std::slice::from_raw_parts(table, num) {
                        if row.owning_pid > 4 && !exempt_pids.contains(&row.owning_pid) {
                            active_socket_pids.insert(row.owning_pid);
                        }
                    }
                }
            }

            // IPv6 TCP
            let mut size6: u32 = 0;
            let _ = GetExtendedTcpTable(
                std::ptr::null_mut(),
                &mut size6,
                0,
                AF_INET6 as u32,
                TCP_TABLE_OWNER_PID_ALL,
                0,
            );
            if size6 > 0 {
                let mut buf6 = vec![0u8; size6 as usize];
                if GetExtendedTcpTable(
                    buf6.as_mut_ptr() as *mut _,
                    &mut size6,
                    0,
                    AF_INET6 as u32,
                    TCP_TABLE_OWNER_PID_ALL,
                    0,
                ) == 0
                {
                    let num6 = *(buf6.as_ptr() as *const u32) as usize;
                    let table6 = buf6.as_ptr().add(std::mem::size_of::<u32>())
                        as *const MIB_TCP6ROW_OWNER_PID_RAW;
                    for row in std::slice::from_raw_parts(table6, num6) {
                        if row.owning_pid > 4 && !exempt_pids.contains(&row.owning_pid) {
                            active_socket_pids.insert(row.owning_pid);
                        }
                    }
                }
            }

            // IPv4 UDP
            let mut usize4: u32 = 0;
            let _ = GetExtendedUdpTable(
                std::ptr::null_mut(),
                &mut usize4,
                0,
                AF_INET as u32,
                UDP_TABLE_OWNER_PID,
                0,
            );
            if usize4 > 0 {
                let mut ubuf4 = vec![0u8; usize4 as usize];
                if GetExtendedUdpTable(
                    ubuf4.as_mut_ptr() as *mut _,
                    &mut usize4,
                    0,
                    AF_INET as u32,
                    UDP_TABLE_OWNER_PID,
                    0,
                ) == 0
                {
                    let num = *(ubuf4.as_ptr() as *const u32) as usize;
                    let table = ubuf4.as_ptr().add(std::mem::size_of::<u32>())
                        as *const MIB_UDPROW_OWNER_PID;
                    for row in std::slice::from_raw_parts(table, num) {
                        if row.dwOwningPid > 4 && !exempt_pids.contains(&row.dwOwningPid) {
                            active_socket_pids.insert(row.dwOwningPid);
                        }
                    }
                }
            }

            // IPv6 UDP
            let mut usize6: u32 = 0;
            let _ = GetExtendedUdpTable(
                std::ptr::null_mut(),
                &mut usize6,
                0,
                AF_INET6 as u32,
                UDP_TABLE_OWNER_PID,
                0,
            );
            if usize6 > 0 {
                let mut ubuf6 = vec![0u8; usize6 as usize];
                if GetExtendedUdpTable(
                    ubuf6.as_mut_ptr() as *mut _,
                    &mut usize6,
                    0,
                    AF_INET6 as u32,
                    UDP_TABLE_OWNER_PID,
                    0,
                ) == 0
                {
                    let num = *(ubuf6.as_ptr() as *const u32) as usize;
                    let table = ubuf6.as_ptr().add(std::mem::size_of::<u32>())
                        as *const MIB_UDP6ROW_OWNER_PID;
                    for row in std::slice::from_raw_parts(table, num) {
                        if row.dwOwningPid > 4 && !exempt_pids.contains(&row.dwOwningPid) {
                            active_socket_pids.insert(row.dwOwningPid);
                        }
                    }
                }
            }
        }

        if !active_socket_pids.is_empty() {
            let mut unique_apps: HashSet<String> = HashSet::new();
            for pid in active_socket_pids {
                if let Some(path) = query_process_exe_path(pid) {
                    unique_apps.insert(normalize_exe_path(&path));
                } else {
                    unique_apps.insert(format!("pid:{}", pid));
                }
            }
            return unique_apps.len();
        }

        // Fallback when no active sockets are currently open: count unique non-exempt running apps
        let mut unique_running: HashSet<String> = HashSet::new();
        for entry in snapshot_processes() {
            if entry.pid > 4
                && !exempt_pids.contains(&entry.pid)
                && !entry.exe_name_lower.is_empty()
            {
                unique_running.insert(entry.exe_name_lower);
            }
        }
        unique_running.len()
    }

    pub fn get_pids_for_exe_names(&self, lower_names: &[String]) -> Vec<u32> {
        let mut pids = Vec::new();
        for entry in snapshot_processes() {
            if lower_names
                .iter()
                .any(|target| target == &entry.exe_name_lower)
            {
                pids.push(entry.pid);
            }
        }
        pids
    }

    /// Queries running PIDs of essential system processes to protect them from connection teardown.
    pub fn get_system_exempt_pids(&self) -> Vec<u32> {
        let mut pids = Vec::new();
        for entry in snapshot_processes() {
            if entry.exe_name_lower == "svchost.exe"
                || entry.exe_name_lower == "lsass.exe"
                || entry.exe_name_lower == "services.exe"
            {
                pids.push(entry.pid);
            }
        }
        pids
    }

    /// Terminates established IPv4 TCP sockets belonging specifically to `target_pids`.
    fn terminate_tcp_connections_for_pids(&self, target_pids: &HashSet<u32>) -> (usize, usize) {
        if target_pids.is_empty() {
            return (0, 0);
        }
        let mut terminated = 0usize;
        let mut failed = 0usize;

        unsafe {
            let mut size: u32 = 0;
            let _ = GetExtendedTcpTable(
                std::ptr::null_mut(),
                &mut size,
                0,
                AF_INET as u32,
                TCP_TABLE_OWNER_PID_ALL,
                0,
            );
            if size > 0 {
                let mut buffer = vec![0u8; size as usize];
                if GetExtendedTcpTable(
                    buffer.as_mut_ptr() as *mut _,
                    &mut size,
                    0,
                    AF_INET as u32,
                    TCP_TABLE_OWNER_PID_ALL,
                    0,
                ) == 0
                {
                    let num = *(buffer.as_ptr() as *const u32) as usize;
                    let table = buffer.as_ptr().add(std::mem::size_of::<u32>())
                        as *const MIB_TCPROW_OWNER_PID_RAW;
                    for row in std::slice::from_raw_parts(table, num) {
                        if row.owning_pid <= 4 || !target_pids.contains(&row.owning_pid) {
                            continue;
                        }
                        // Skip local loopback connections (127.x.x.x)
                        let local_first_byte = (row.local_addr & 0xFF) as u8;
                        let remote_first_byte = (row.remote_addr & 0xFF) as u8;
                        if local_first_byte == 127 || remote_first_byte == 127 {
                            continue;
                        }
                        // State 5 is MIB_TCP_STATE_ESTAB
                        if row.state == 5 {
                            let mut kill_row: MIB_TCPROW_LH = std::mem::zeroed();
                            kill_row.Anonymous.dwState = 12; // MIB_TCP_STATE_DELETE_TCB
                            kill_row.dwLocalAddr = row.local_addr;
                            kill_row.dwLocalPort = row.local_port;
                            kill_row.dwRemoteAddr = row.remote_addr;
                            kill_row.dwRemotePort = row.remote_port;
                            let res = SetTcpEntry(&kill_row);
                            if res == 0 {
                                terminated += 1;
                            } else {
                                eprintln!(
                                    "Failed to terminate blocked app IPv4 TCP connection for PID {}: error code {}",
                                    row.owning_pid, res
                                );
                                failed += 1;
                            }
                        }
                    }
                }
            }
        }

        (terminated, failed)
    }

    /// Terminates established TCP sockets for unpermitted processes using SetTcpEntry.
    /// Strictly preserves target application family sockets, system kernel, and exempt services.
    /// Returns TeardownReport surfacing terminated, failed, and unmanaged IPv6 counts.
    pub fn terminate_unpermitted_tcp_connections(
        &self,
        permitted_pid: u32,
        exempt_pids: &[u32],
    ) -> TeardownReport {
        let mut ipv4_terminated = 0;
        let mut ipv4_failed = 0;
        let mut ipv6_unmanaged = 0;

        let exempt_set: HashSet<u32> = exempt_pids.iter().copied().collect();

        unsafe {
            // 1. IPv4 TCP Connection Teardown
            let mut size: u32 = 0;
            let _ = GetExtendedTcpTable(
                std::ptr::null_mut(),
                &mut size,
                0,
                AF_INET as u32,
                TCP_TABLE_OWNER_PID_ALL,
                0,
            );
            if size > 0 {
                let mut buffer = vec![0u8; size as usize];
                if GetExtendedTcpTable(
                    buffer.as_mut_ptr() as *mut _,
                    &mut size,
                    0,
                    AF_INET as u32,
                    TCP_TABLE_OWNER_PID_ALL,
                    0,
                ) == 0
                {
                    let num = *(buffer.as_ptr() as *const u32) as usize;
                    let table = buffer.as_ptr().add(std::mem::size_of::<u32>())
                        as *const MIB_TCPROW_OWNER_PID_RAW;
                    for row in std::slice::from_raw_parts(table, num) {
                        // STRICT EXCLUSION: Never terminate target app family, system PIDs (0, 4), or exempt services
                        if row.owning_pid == permitted_pid
                            || row.owning_pid <= 4
                            || exempt_set.contains(&row.owning_pid)
                        {
                            continue;
                        }

                        // Skip local loopback connections (127.x.x.x)
                        let local_first_byte = (row.local_addr & 0xFF) as u8;
                        let remote_first_byte = (row.remote_addr & 0xFF) as u8;
                        if local_first_byte == 127 || remote_first_byte == 127 {
                            continue;
                        }

                        // State 5 is MIB_TCP_STATE_ESTAB
                        if row.state == 5 {
                            let mut kill_row: MIB_TCPROW_LH = std::mem::zeroed();
                            kill_row.Anonymous.dwState = 12; // MIB_TCP_STATE_DELETE_TCB
                            kill_row.dwLocalAddr = row.local_addr;
                            kill_row.dwLocalPort = row.local_port;
                            kill_row.dwRemoteAddr = row.remote_addr;
                            kill_row.dwRemotePort = row.remote_port;
                            let res = SetTcpEntry(&kill_row);
                            if res == 0 {
                                ipv4_terminated += 1;
                            } else {
                                eprintln!(
                                    "Failed to terminate unpermitted IPv4 TCP connection for PID {}: error code {}",
                                    row.owning_pid, res
                                );
                                ipv4_failed += 1;
                            }
                        }
                    }
                }
            }

            // 2. IPv6 Established Connection Inspection
            let mut size6: u32 = 0;
            let _ = GetExtendedTcpTable(
                std::ptr::null_mut(),
                &mut size6,
                0,
                AF_INET6 as u32,
                TCP_TABLE_OWNER_PID_ALL,
                0,
            );
            if size6 > 0 {
                let mut buffer6 = vec![0u8; size6 as usize];
                if GetExtendedTcpTable(
                    buffer6.as_mut_ptr() as *mut _,
                    &mut size6,
                    0,
                    AF_INET6 as u32,
                    TCP_TABLE_OWNER_PID_ALL,
                    0,
                ) == 0
                {
                    let num6 = *(buffer6.as_ptr() as *const u32) as usize;
                    let table6 = buffer6.as_ptr().add(std::mem::size_of::<u32>())
                        as *const MIB_TCP6ROW_OWNER_PID_RAW;
                    for row in std::slice::from_raw_parts(table6, num6) {
                        if row.owning_pid == permitted_pid
                            || row.owning_pid <= 4
                            || exempt_set.contains(&row.owning_pid)
                        {
                            continue;
                        }
                        if row.state == 5 {
                            // User-space IP Helper lacks SetTcp6Entry. ALE blocks subsequent connection attempts.
                            ipv6_unmanaged += 1;
                        }
                    }
                }
            }
        }

        TeardownReport {
            ipv4_terminated,
            ipv4_failed,
            ipv6_unmanaged,
            ipv6_notice: "IPv6 established connections cannot currently be forcefully terminated through the user-mode IP Helper path; ALE filters block subsequent packet transactions.".to_string(),
        }
    }

    /// Block a specific application executable across all 4 ALE layers and tear down
    /// its existing established IPv4 TCP connections. Avoids duplicate filters by
    /// removing any existing block filters for the same executable path first.
    pub fn block_application(&self, exe_path: &str, app_name: &str) -> Result<u64, String> {
        let key = normalize_exe_path(exe_path);
        if key.is_empty() {
            return Err("Executable path cannot be empty".to_string());
        }

        let sublayer_guid = parse_guid(BANDWIDTHX_SUBLAYER_GUID);
        let mut provider_guid = parse_guid(BANDWIDTHX_PROVIDER_GUID);
        let mut new_ids = Vec::with_capacity(ALE_LAYERS.len());

        {
            let mut handle_lock = self.engine_handle.lock();
            let engine = ensure_engine_open_locked(&mut handle_lock)?;

            // Avoid duplicate block filters for the same executable path
            let prior_ids = self.blocked_app_filters.lock().get(&key).cloned();
            if let Some(ids) = prior_ids {
                unsafe {
                    delete_filters_transactional(engine, &ids)?;
                }
                self.blocked_app_filters.lock().remove(&key);
            }

            unsafe {
                let begin_res = FwpmTransactionBegin0(engine, 0);
                if begin_res != 0 {
                    return Err(format!(
                        "Failed to start WFP transaction: 0x{:08X}",
                        begin_res
                    ));
                }

                let path_wide = to_wide_null(exe_path);
                let mut app_id_blob: *mut FWP_BYTE_BLOB = std::ptr::null_mut();
                let app_id_res = FwpmGetAppIdFromFileName0(path_wide.as_ptr(), &mut app_id_blob);

                if app_id_res == 0 && !app_id_blob.is_null() {
                    let filter_name = format!("BandwidthX Block: {}", app_name);
                    let add_res = add_app_blob_filters(
                        engine,
                        sublayer_guid,
                        &mut provider_guid,
                        15,
                        FWP_ACTION_BLOCK,
                        &filter_name,
                        app_id_blob,
                        &mut new_ids,
                    );
                    FwpmFreeMemory0(&mut app_id_blob as *mut _ as *mut *mut c_void);

                    if let Err(res) = add_res {
                        let _ = FwpmTransactionAbort0(engine);
                        return Err(format!("Failed to add block filter: 0x{:08X}", res));
                    }
                } else {
                    let _ = FwpmTransactionAbort0(engine);
                    return Err(format!(
                        "Failed to obtain Windows Application ID for {} (0x{:08X})",
                        exe_path, app_id_res
                    ));
                }

                let commit_res = FwpmTransactionCommit0(engine);
                if commit_res != 0 {
                    let _ = FwpmTransactionAbort0(engine);
                    return Err(format!(
                        "Failed to commit WFP transaction: 0x{:08X}",
                        commit_res
                    ));
                }
            }

            self.blocked_app_filters.lock().insert(key, new_ids.clone());
        }

        // Terminate existing established IPv4 TCP connections belonging to PIDs of exe_path
        let target_pids: HashSet<u32> = self.get_pids_for_exe_path(exe_path).into_iter().collect();
        let _ = self.terminate_tcp_connections_for_pids(&target_pids);

        let primary_id = new_ids.first().copied().unwrap_or(0);
        Ok(primary_id)
    }

    /// Removes persistent WFP block filters for a specific application executable
    /// via `FwpmFilterDeleteById0`, returning the number of filters deleted.
    pub fn unblock_application(&self, exe_path: &str) -> Result<usize, String> {
        let key = normalize_exe_path(exe_path);
        if key.is_empty() {
            return Ok(0);
        }

        let handle_lock = self.engine_handle.lock();
        let filter_ids = match self.blocked_app_filters.lock().get(&key).cloned() {
            Some(ids) => ids,
            None => return Ok(0),
        };

        let engine = *handle_lock;
        unsafe {
            delete_filters_transactional(engine, &filter_ids)?;
        }

        let removed = filter_ids.len();
        self.blocked_app_filters.lock().remove(&key);
        Ok(removed)
    }

    /// Disables Exclusive Mode by deleting ONLY Exclusive Mode filter IDs inside a WFP
    /// transaction while preserving persistent application block rules.
    pub fn disable_exclusive_mode(&self) -> ExclusiveModeState {
        let handle_lock = self.engine_handle.lock();
        let engine = *handle_lock;

        if let Err(e) = self.remove_exclusive_filters_locked(engine) {
            eprintln!(
                "[WFP] Warning: transactional exclusive filter removal failed ({}); clearing local exclusive state",
                e
            );
            self.exclusive_filter_ids.lock().clear();
            self.is_exclusive_active.store(false, Ordering::SeqCst);
            *self.exclusive_state.lock() = ExclusiveModeState::default();
        }

        ExclusiveModeState::default()
    }

    /// Emergency restore: tears down the entire dynamic WFP session, removing BOTH
    /// Exclusive Mode filters and persistent application block filters.
    pub fn emergency_restore(&self) {
        let mut handle_lock = self.engine_handle.lock();
        if *handle_lock != (0 as HANDLE) {
            unsafe {
                FwpmEngineClose0(*handle_lock);
            }
            *handle_lock = 0 as HANDLE;
        }

        self.is_exclusive_active.store(false, Ordering::SeqCst);
        self.exclusive_filter_ids.lock().clear();
        self.blocked_app_filters.lock().clear();
        *self.exclusive_state.lock() = ExclusiveModeState::default();
    }

    pub fn get_exclusive_state(&self) -> ExclusiveModeState {
        self.exclusive_state.lock().clone()
    }

    /// Returns the combined count of active Exclusive Mode filters and persistent App Block filters.
    pub fn get_active_filter_count(&self) -> usize {
        let excl_len = self.exclusive_filter_ids.lock().len();
        let blocked_len: usize = self.blocked_app_filters.lock().values().map(Vec::len).sum();
        excl_len + blocked_len
    }

    /// Returns all active WFP filter IDs (both Exclusive Mode and persistent App Block filters).
    pub fn get_active_filter_ids(&self) -> Vec<u64> {
        let mut ids = self.exclusive_filter_ids.lock().clone();
        for app_ids in self.blocked_app_filters.lock().values() {
            ids.extend_from_slice(app_ids);
        }
        ids
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_wfp_data_type_constants_match_windows_abi() {
        assert_eq!(FWP_UINT16, 2);
        assert_eq!(FWP_UINT32, 3);
        assert_eq!(FWP_UINT64, 4);
        assert_eq!(FWP_BYTE_BLOB_TYPE, 12);
    }

    #[test]
    fn test_system_app_id_bytes_utf16le_null_terminated() {
        let bytes = build_system_app_id_bytes();
        // "System\0" = 7 UTF-16 code units = 14 bytes
        assert_eq!(bytes.len(), 14);
        assert_eq!(
            bytes,
            vec![b'S', 0, b'y', 0, b's', 0, b't', 0, b'e', 0, b'm', 0, 0, 0]
        );
    }

    #[test]
    fn test_emergency_restore_resets_state_and_all_filters() {
        let engine = HardenedWfpEngine::new();
        engine.is_exclusive_active.store(true, Ordering::SeqCst);
        engine.exclusive_filter_ids.lock().extend([101, 102, 103]);
        engine.blocked_app_filters.lock().insert(
            normalize_exe_path(r"C:\Apps\Bad.exe"),
            vec![201, 202, 203, 204],
        );
        *engine.exclusive_state.lock() = ExclusiveModeState {
            is_active: true,
            target_pid: Some(4321),
            target_creation_time: Some(999_999),
            target_app_name: Some("TestApp".to_string()),
            target_exe_path: Some(r"C:\Apps\TestApp.exe".to_string()),
            allowed_exemptions: vec![r"C:\Apps\Helper.exe".to_string()],
            ..ExclusiveModeState::default()
        };

        assert_eq!(engine.get_active_filter_count(), 7);
        assert_eq!(engine.get_active_filter_ids().len(), 7);

        engine.emergency_restore();

        assert!(!engine.is_exclusive_active.load(Ordering::SeqCst));
        assert_eq!(engine.get_active_filter_count(), 0);
        assert!(engine.get_active_filter_ids().is_empty());
        assert!(engine.exclusive_filter_ids.lock().is_empty());
        assert!(engine.blocked_app_filters.lock().is_empty());
        let state = engine.get_exclusive_state();
        assert!(!state.is_active);
        assert_eq!(state.target_pid, None);
        assert!(state
            .allowed_exemptions
            .contains(&"svchost.exe".to_string()));
    }

    #[test]
    fn test_disable_exclusive_mode_preserves_blocked_app_filters() {
        let engine = HardenedWfpEngine::new();
        engine.is_exclusive_active.store(true, Ordering::SeqCst);
        engine.exclusive_filter_ids.lock().extend([10, 11, 12, 13]);
        engine.blocked_app_filters.lock().insert(
            normalize_exe_path(r"C:\Apps\Blocked.exe"),
            vec![501, 502, 503, 504],
        );

        assert_eq!(engine.get_active_filter_count(), 8);

        let restored = engine.disable_exclusive_mode();
        assert!(!restored.is_active);
        assert_eq!(restored.target_pid, None);
        // Exclusive filters removed, persistent blocked app filters preserved!
        assert!(engine.exclusive_filter_ids.lock().is_empty());
        assert_eq!(engine.get_active_filter_count(), 4);
        assert_eq!(engine.get_active_filter_ids(), vec![501, 502, 503, 504]);
    }

    #[test]
    fn test_unblock_application_removes_only_target_app_filters() {
        let engine = HardenedWfpEngine::new();
        engine.exclusive_filter_ids.lock().extend([1, 2]);
        engine.blocked_app_filters.lock().insert(
            normalize_exe_path(r"C:\Apps\Alpha.exe"),
            vec![100, 101, 102, 103],
        );
        engine.blocked_app_filters.lock().insert(
            normalize_exe_path(r"C:\Apps\Beta.exe"),
            vec![200, 201, 202, 203],
        );

        // Case-insensitive + quoted path normalization
        let removed = engine
            .unblock_application(r#""c:\apps\alpha.exe""#)
            .expect("unblock alpha");
        assert_eq!(removed, 4);
        assert_eq!(engine.get_active_filter_count(), 6);

        // Unblocking a non-blocked app is a safe no-op returning 0
        let removed_again = engine
            .unblock_application(r"C:\Apps\Alpha.exe")
            .expect("unblock again");
        assert_eq!(removed_again, 0);
        assert_eq!(engine.get_active_filter_count(), 6);
    }
}
