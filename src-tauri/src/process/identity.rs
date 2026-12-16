use std::collections::{HashMap, HashSet};
use std::ffi::c_void;
use std::fs::File;
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, SyncSender};
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};

use bandwidthx_common::SignatureStatus;
use base64::Engine as _;
use parking_lot::Mutex;
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, MAX_PATH};
use windows_sys::Win32::Graphics::Gdi::{
    CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
};
use windows_sys::Win32::Security::Cryptography::Catalog::{
    CryptCATAdminAcquireContext2, CryptCATAdminCalcHashFromFileHandle2,
    CryptCATAdminEnumCatalogFromHash, CryptCATAdminReleaseCatalogContext,
    CryptCATAdminReleaseContext, CryptCATCatalogInfoFromContext, CATALOG_INFO,
};
use windows_sys::Win32::Security::Cryptography::{
    CertCloseStore, CertFindCertificateInStore, CertFreeCertificateContext, CertGetNameStringW,
    CryptMsgClose, CryptMsgGetParam, CryptQueryObject, CERT_FIND_SUBJECT_CERT, CERT_INFO,
    CERT_NAME_SIMPLE_DISPLAY_TYPE, CERT_QUERY_CONTENT_FLAG_PKCS7_SIGNED_EMBED,
    CERT_QUERY_FORMAT_FLAG_BINARY, CERT_QUERY_OBJECT_FILE, CMSG_SIGNER_INFO,
    CMSG_SIGNER_INFO_PARAM, HCERTSTORE, PKCS_7_ASN_ENCODING, X509_ASN_ENCODING,
};
use windows_sys::Win32::Security::WinTrust::{
    WinVerifyTrust, WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_CATALOG_INFO, WINTRUST_DATA,
    WINTRUST_DATA_0, WINTRUST_FILE_INFO, WTD_CHOICE_CATALOG, WTD_CHOICE_FILE,
    WTD_REVOCATION_CHECK_NONE, WTD_STATEACTION_CLOSE, WTD_STATEACTION_VERIFY, WTD_UI_NONE,
};
use windows_sys::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
};
use windows_sys::Win32::Storage::Packaging::Appx::{GetPackageFullName, GetPackagePathByFullName};
use windows_sys::Win32::System::Services::{
    CloseServiceHandle, EnumServicesStatusExW, OpenSCManagerW, ENUM_SERVICE_STATUS_PROCESSW,
    SC_ENUM_PROCESS_INFO, SC_MANAGER_ENUMERATE_SERVICE, SERVICE_ACTIVE, SERVICE_WIN32,
};
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
use windows_sys::Win32::UI::Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON};
use windows_sys::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, ICONINFO};

#[derive(Debug, Clone)]
pub struct ResolvedProcessIdentity {
    pub display_name: String,
    pub publisher: Option<String>,
    pub signature_status: SignatureStatus,
    pub icon_data_url: Option<String>,
    pub hosted_services: Vec<String>,
    pub package_name: Option<String>,
    pub is_protected: bool,
}

#[derive(Debug, Clone)]
struct CachedExeMetadata {
    display_name: Option<String>,
    publisher: Option<String>,
    signature_status: SignatureStatus,
    icon_data_url: Option<String>,
    enriched: bool,
}

struct EnrichmentJob {
    key: (String, u64),
    exe_path: String,
    mtime: u64,
    company_hint: Option<String>,
}

#[derive(Debug, Clone, Default)]
struct VersionStrings {
    file_description: Option<String>,
    product_name: Option<String>,
    company_name: Option<String>,
}

type ScmServiceMap = HashMap<u32, Vec<(String, String)>>;

pub struct ProcessIdentityResolver {
    exe_cache: Arc<Mutex<HashMap<(String, u64), CachedExeMetadata>>>,
    enrichment_in_flight: Arc<Mutex<HashSet<(String, u64)>>>,
    enrichment_tx: SyncSender<EnrichmentJob>,
    scm_cache: Mutex<(Instant, ScmServiceMap)>,
    icon_cache_dir: Option<PathBuf>,
}

impl Default for ProcessIdentityResolver {
    fn default() -> Self {
        Self::new()
    }
}

impl ProcessIdentityResolver {
    pub fn new() -> Self {
        let icon_cache_dir = std::env::var_os("LOCALAPPDATA").map(|base| {
            let dir = PathBuf::from(base).join("BandwidthX").join("icon-cache");
            let _ = std::fs::create_dir_all(&dir);
            dir
        });

        let exe_cache: Arc<Mutex<HashMap<(String, u64), CachedExeMetadata>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let enrichment_in_flight: Arc<Mutex<HashSet<(String, u64)>>> =
            Arc::new(Mutex::new(HashSet::new()));
        let (tx, rx) = mpsc::sync_channel::<EnrichmentJob>(128);

        let worker_cache = Arc::clone(&exe_cache);
        let worker_inflight = Arc::clone(&enrichment_in_flight);
        let worker_icon_dir = icon_cache_dir.clone();

        let _ = std::thread::Builder::new()
            .name("bx-identity-worker".to_string())
            .spawn(move || {
                while let Ok(job) = rx.recv() {
                    let (signature_status, signer_name) =
                        verify_file_signature(&job.exe_path, job.company_hint.as_deref());
                    let icon_data_url = load_or_extract_icon_from_dir(
                        worker_icon_dir.as_ref(),
                        &job.exe_path,
                        job.mtime,
                    );

                    {
                        let mut cache = worker_cache.lock();
                        if let Some(entry) = cache.get_mut(&job.key) {
                            entry.signature_status = signature_status;
                            if signer_name.is_some() {
                                entry.publisher = signer_name;
                            }
                            if icon_data_url.is_some() {
                                entry.icon_data_url = icon_data_url;
                            }
                            entry.enriched = true;
                        }
                    }

                    worker_inflight.lock().remove(&job.key);
                }
            });

        Self {
            exe_cache,
            enrichment_in_flight,
            enrichment_tx: tx,
            scm_cache: Mutex::new((Instant::now() - Duration::from_secs(60), HashMap::new())),
            icon_cache_dir,
        }
    }

    pub fn resolve(&self, pid: u32, exe_path: &str, raw_name: &str) -> ResolvedProcessIdentity {
        let is_protected = is_protected_process(pid, exe_path, raw_name);

        if pid == 0 {
            return ResolvedProcessIdentity {
                display_name: "System Idle Process".to_string(),
                publisher: Some("Microsoft Windows".to_string()),
                signature_status: SignatureStatus::Microsoft,
                icon_data_url: None,
                hosted_services: Vec::new(),
                package_name: None,
                is_protected: true,
            };
        }
        if pid == 4 {
            return ResolvedProcessIdentity {
                display_name: "Windows Kernel (System)".to_string(),
                publisher: Some("Microsoft Windows".to_string()),
                signature_status: SignatureStatus::Microsoft,
                icon_data_url: None,
                hosted_services: Vec::new(),
                package_name: None,
                is_protected: true,
            };
        }

        // 1. Resolve cached exe metadata (version strings, Authenticode signature, PNG icon)
        let system32_meta_path = if exe_path.is_empty() && is_known_system32_binary(raw_name) {
            let candidate = format!(r"C:\Windows\System32\{}", raw_name);
            if Path::new(&candidate).exists() {
                Some(candidate)
            } else {
                None
            }
        } else {
            None
        };
        let meta_lookup_path = if !exe_path.is_empty() {
            Some(exe_path)
        } else {
            system32_meta_path.as_deref()
        };

        let exe_meta = if let Some(path_for_meta) = meta_lookup_path {
            self.resolve_exe_metadata(path_for_meta)
        } else {
            CachedExeMetadata {
                display_name: None,
                publisher: None,
                signature_status: SignatureStatus::Unknown,
                icon_data_url: None,
                enriched: true,
            }
        };

        // 2. svchost.exe: map hosted services via Win32 SCM
        let lower_raw = raw_name.to_ascii_lowercase();
        let mut hosted_services = Vec::new();
        let mut display_name = exe_meta
            .display_name
            .clone()
            .unwrap_or_else(|| fallback_exe_display_name(raw_name, exe_path));

        if lower_raw == "svchost.exe" {
            let services = self.get_hosted_services_for_pid(pid);
            display_name = format_svchost_label(&services);
            hosted_services = services
                .into_iter()
                .map(|(name, disp)| {
                    if disp.is_empty() || disp.eq_ignore_ascii_case(&name) {
                        name
                    } else {
                        format!("{} ({})", disp, name)
                    }
                })
                .collect();
        }

        // 3. Packaged / UWP / Store app resolution
        let mut package_name = None;
        let mut uwp_publisher = None;
        if let Some((pkg_full, pkg_display, pkg_pub)) = resolve_uwp_package_info(pid) {
            package_name = Some(pkg_full);
            if !pkg_display.is_empty() {
                display_name = pkg_display;
            }
            if pkg_pub.is_some() {
                uwp_publisher = pkg_pub;
            }
        } else if lower_raw == "applicationframehost.exe" {
            display_name = "Windows App Frame Host".to_string();
        }

        ResolvedProcessIdentity {
            display_name,
            publisher: uwp_publisher.or(exe_meta.publisher),
            signature_status: exe_meta.signature_status,
            icon_data_url: exe_meta.icon_data_url,
            hosted_services,
            package_name,
            is_protected,
        }
    }

    fn resolve_exe_metadata(&self, exe_path: &str) -> CachedExeMetadata {
        let mtime = std::fs::metadata(exe_path)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

        let key = (exe_path.to_ascii_lowercase(), mtime);
        if let Some(cached) = self.exe_cache.lock().get(&key).cloned() {
            if !cached.enriched {
                self.schedule_background_enrichment(key, exe_path, mtime, cached.publisher.clone());
            }
            return cached;
        }

        // Hot-path fast resolution: read lightweight PE version strings & already-cached disk icon only.
        // Slow Authenticode WinVerifyTrust & GDI icon extraction run asynchronously on the background worker.
        let ver = read_version_strings(exe_path);
        let display_name = pick_friendly_name(&ver, exe_path);
        let disk_icon = load_cached_icon_from_disk(self.icon_cache_dir.as_ref(), exe_path, mtime);
        let company_hint = ver.company_name.clone();

        let meta = CachedExeMetadata {
            display_name,
            publisher: ver.company_name,
            signature_status: SignatureStatus::Unknown,
            icon_data_url: disk_icon,
            enriched: false,
        };
        self.exe_cache.lock().insert(key.clone(), meta.clone());
        self.schedule_background_enrichment(key, exe_path, mtime, company_hint);
        meta
    }

    fn schedule_background_enrichment(
        &self,
        key: (String, u64),
        exe_path: &str,
        mtime: u64,
        company_hint: Option<String>,
    ) {
        let mut inflight = self.enrichment_in_flight.lock();
        if !inflight.insert(key.clone()) {
            return;
        }
        let job = EnrichmentJob {
            key: key.clone(),
            exe_path: exe_path.to_string(),
            mtime,
            company_hint,
        };
        if self.enrichment_tx.try_send(job).is_err() {
            // Bounded channel is full; release inflight marker so a subsequent tick can retry
            inflight.remove(&key);
        }
    }

    fn get_hosted_services_for_pid(&self, pid: u32) -> Vec<(String, String)> {
        let mut cache = self.scm_cache.lock();
        if (cache.0.elapsed() >= Duration::from_secs(10) || !cache.1.contains_key(&pid))
            && cache.0.elapsed() >= Duration::from_secs(2)
        {
            cache.1 = query_active_services_by_pid();
            cache.0 = Instant::now();
        }
        cache.1.get(&pid).cloned().unwrap_or_default()
    }
}

fn load_cached_icon_from_disk(
    icon_cache_dir: Option<&PathBuf>,
    exe_path: &str,
    mtime: u64,
) -> Option<String> {
    let dir = icon_cache_dir?;
    let hash = fnv1a_64(&exe_path.to_ascii_lowercase());
    let disk_path = dir.join(format!("{:016x}_{}.png", hash, mtime));
    let bytes = std::fs::read(&disk_path).ok()?;
    if bytes.is_empty() {
        return None;
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:image/png;base64,{}", b64))
}

fn load_or_extract_icon_from_dir(
    icon_cache_dir: Option<&PathBuf>,
    exe_path: &str,
    mtime: u64,
) -> Option<String> {
    if let Some(cached) = load_cached_icon_from_disk(icon_cache_dir, exe_path, mtime) {
        return Some(cached);
    }

    let png_bytes = extract_exe_icon_png(exe_path)?;
    if let Some(dir) = icon_cache_dir {
        let hash = fnv1a_64(&exe_path.to_ascii_lowercase());
        let disk_path = dir.join(format!("{:016x}_{}.png", hash, mtime));
        let _ = std::fs::write(disk_path, &png_bytes);
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(&png_bytes);
    Some(format!("data:image/png;base64,{}", b64))
}

pub fn format_svchost_label(services: &[(String, String)]) -> String {
    if services.is_empty() {
        return "Service Host (svchost.exe)".to_string();
    }
    let names: Vec<&str> = services
        .iter()
        .map(|(svc, disp)| {
            if disp.trim().is_empty() {
                svc.as_str()
            } else {
                disp.as_str()
            }
        })
        .collect();

    if names.len() == 1 {
        format!("{} (svchost)", names[0])
    } else if names.len() <= 3 {
        format!("{} (svchost)", names.join(", "))
    } else {
        format!("{} + {} services (svchost)", names[0], names.len() - 1)
    }
}

pub fn is_known_system32_binary(raw_name: &str) -> bool {
    let lower = raw_name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "svchost.exe"
            | "lsass.exe"
            | "services.exe"
            | "csrss.exe"
            | "wininit.exe"
            | "smss.exe"
            | "winlogon.exe"
            | "dwm.exe"
            | "audiodg.exe"
            | "spoolsv.exe"
            | "fontdrvhost.exe"
    )
}

pub fn is_protected_process(pid: u32, exe_path: &str, raw_name: &str) -> bool {
    if pid <= 4 || exe_path.trim().is_empty() {
        return true;
    }
    let lower_name = raw_name.to_ascii_lowercase();
    const PROTECTED_NAMES: &[&str] = &[
        "system",
        "system idle process",
        "svchost.exe",
        "lsass.exe",
        "services.exe",
        "csrss.exe",
        "wininit.exe",
        "smss.exe",
        "winlogon.exe",
        "dwm.exe",
        "audiodg.exe",
        "fontdrvhost.exe",
        "memory compression",
        "bandwidthx-service.exe",
        "bandwidthx.exe",
    ];
    PROTECTED_NAMES.contains(&lower_name.as_str())
}

pub fn clean_uwp_package_name(package_full_name: &str) -> String {
    let base = package_full_name
        .split('_')
        .next()
        .unwrap_or(package_full_name);
    let product_segment = base.split('.').next_back().unwrap_or(base);
    // Split PascalCase transitions (e.g., "WindowsCalculator" -> "Windows Calculator")
    let mut out = String::with_capacity(product_segment.len() + 4);
    let chars: Vec<char> = product_segment.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        if i > 0 && c.is_uppercase() {
            let prev = chars[i - 1];
            let next_is_lower = chars.get(i + 1).map(|n| n.is_lowercase()).unwrap_or(false);
            if prev.is_lowercase() || (prev.is_uppercase() && next_is_lower) {
                out.push(' ');
            }
        }
        out.push(c);
    }
    if out.is_empty() {
        package_full_name.to_string()
    } else {
        out
    }
}

fn fallback_exe_display_name(raw_name: &str, exe_path: &str) -> String {
    let candidate = if !raw_name.is_empty() {
        raw_name
    } else {
        Path::new(exe_path)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("Unknown Process")
    };
    candidate
        .strip_suffix(".exe")
        .or_else(|| candidate.strip_suffix(".EXE"))
        .unwrap_or(candidate)
        .to_string()
}

fn pick_friendly_name(ver: &VersionStrings, exe_path: &str) -> Option<String> {
    let stem = Path::new(exe_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    if let Some(ref desc) = ver.file_description {
        let trimmed = desc.trim();
        if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case(stem) {
            return Some(trimmed.to_string());
        }
    }
    if let Some(ref prod) = ver.product_name {
        let trimmed = prod.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    if let Some(ref desc) = ver.file_description {
        let trimmed = desc.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    None
}

fn fnv1a_64(input: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in input.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

unsafe fn wide_ptr_to_string(ptr: *const u16) -> String {
    if ptr.is_null() {
        return String::new();
    }
    let mut len = 0usize;
    while *ptr.add(len) != 0 {
        len += 1;
    }
    String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len))
}

fn read_version_strings(exe_path: &str) -> VersionStrings {
    let path_w = to_wide_null(exe_path);
    unsafe {
        let mut dummy: u32 = 0;
        let size = GetFileVersionInfoSizeW(path_w.as_ptr(), &mut dummy);
        if size == 0 {
            return VersionStrings::default();
        }
        let mut buf = vec![0u8; size as usize];
        if GetFileVersionInfoW(path_w.as_ptr(), 0, size, buf.as_mut_ptr() as *mut c_void) == 0 {
            return VersionStrings::default();
        }

        // Determine translation codepage pairs
        let mut lang_cp = "040904B0".to_string();
        let trans_query = to_wide_null(r"\VarFileInfo\Translation");
        let mut trans_ptr: *mut c_void = std::ptr::null_mut();
        let mut trans_len: u32 = 0;
        if VerQueryValueW(
            buf.as_ptr() as *const c_void,
            trans_query.as_ptr(),
            &mut trans_ptr,
            &mut trans_len,
        ) != 0
            && !trans_ptr.is_null()
            && trans_len >= 4
        {
            let pair = std::slice::from_raw_parts(trans_ptr as *const u16, 2);
            lang_cp = format!("{:04X}{:04X}", pair[0], pair[1]);
        }

        let query_field = |field: &str| -> Option<String> {
            for cp in [lang_cp.as_str(), "040904B0", "040904E4", "040004B0"] {
                let sub = to_wide_null(&format!(r"\StringFileInfo\{}\{}", cp, field));
                let mut val_ptr: *mut c_void = std::ptr::null_mut();
                let mut val_len: u32 = 0;
                if VerQueryValueW(
                    buf.as_ptr() as *const c_void,
                    sub.as_ptr(),
                    &mut val_ptr,
                    &mut val_len,
                ) != 0
                    && !val_ptr.is_null()
                    && val_len > 0
                {
                    let slice = std::slice::from_raw_parts(val_ptr as *const u16, val_len as usize);
                    let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
                    let s = String::from_utf16_lossy(&slice[..end]).trim().to_string();
                    if !s.is_empty() {
                        return Some(s);
                    }
                }
            }
            None
        };

        VersionStrings {
            file_description: query_field("FileDescription"),
            product_name: query_field("ProductName"),
            company_name: query_field("CompanyName"),
        }
    }
}

fn verify_file_signature(
    exe_path: &str,
    company_hint: Option<&str>,
) -> (SignatureStatus, Option<String>) {
    let path_w = to_wide_null(exe_path);

    unsafe {
        let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
        let mut file_info = WINTRUST_FILE_INFO {
            cbStruct: std::mem::size_of::<WINTRUST_FILE_INFO>() as u32,
            pcwszFilePath: path_w.as_ptr(),
            hFile: std::ptr::null_mut(),
            pgKnownSubject: std::ptr::null_mut(),
        };

        let mut win_data: WINTRUST_DATA = std::mem::zeroed();
        win_data.cbStruct = std::mem::size_of::<WINTRUST_DATA>() as u32;
        win_data.dwUIChoice = WTD_UI_NONE;
        win_data.fdwRevocationChecks = WTD_REVOCATION_CHECK_NONE;
        win_data.dwUnionChoice = WTD_CHOICE_FILE;
        win_data.Anonymous = WINTRUST_DATA_0 {
            pFile: &mut file_info,
        };
        win_data.dwStateAction = WTD_STATEACTION_VERIFY;

        let verify_res = WinVerifyTrust(
            std::ptr::null_mut(),
            &mut action,
            &mut win_data as *mut _ as *mut c_void,
        );

        win_data.dwStateAction = WTD_STATEACTION_CLOSE;
        let _ = WinVerifyTrust(
            std::ptr::null_mut(),
            &mut action,
            &mut win_data as *mut _ as *mut c_void,
        );

        if verify_res == 0 {
            let signer = extract_embedded_signer_name(&path_w);
            let effective_publisher = signer
                .clone()
                .or_else(|| company_hint.map(|s| s.to_string()));
            let status = classify_signer(effective_publisher.as_deref());
            return (status, effective_publisher);
        }

        // Inbox Windows binaries (e.g., svchost.exe) are often catalog-signed rather than embedded
        if let Some(cat_signer) = verify_catalog_signature(exe_path, &path_w, company_hint) {
            let status = classify_signer(Some(&cat_signer));
            return (status, Some(cat_signer));
        }
    }

    (SignatureStatus::Unsigned, None)
}

fn classify_signer(signer: Option<&str>) -> SignatureStatus {
    match signer {
        Some(name) if name.to_ascii_lowercase().contains("microsoft") => SignatureStatus::Microsoft,
        Some(_) => SignatureStatus::Signed,
        None => SignatureStatus::Signed,
    }
}

unsafe fn extract_embedded_signer_name(path_w: &[u16]) -> Option<String> {
    let mut encoding = 0u32;
    let mut content_type = 0u32;
    let mut format_type = 0u32;
    let mut cert_store: HCERTSTORE = std::ptr::null_mut();
    let mut msg: *mut c_void = std::ptr::null_mut();

    let ok = CryptQueryObject(
        CERT_QUERY_OBJECT_FILE,
        path_w.as_ptr() as *const c_void,
        CERT_QUERY_CONTENT_FLAG_PKCS7_SIGNED_EMBED,
        CERT_QUERY_FORMAT_FLAG_BINARY,
        0,
        &mut encoding,
        &mut content_type,
        &mut format_type,
        &mut cert_store,
        &mut msg,
        std::ptr::null_mut(),
    );

    if ok == 0 {
        return None;
    }

    let mut signer_name = None;
    if !msg.is_null() && !cert_store.is_null() {
        let mut signer_info_size = 0u32;
        let _ = CryptMsgGetParam(
            msg,
            CMSG_SIGNER_INFO_PARAM,
            0,
            std::ptr::null_mut(),
            &mut signer_info_size,
        );
        if signer_info_size > 0 {
            let mut buf = vec![0u8; signer_info_size as usize];
            if CryptMsgGetParam(
                msg,
                CMSG_SIGNER_INFO_PARAM,
                0,
                buf.as_mut_ptr() as *mut c_void,
                &mut signer_info_size,
            ) != 0
            {
                let signer_info = &*(buf.as_ptr() as *const CMSG_SIGNER_INFO);
                let mut lookup_info: CERT_INFO = std::mem::zeroed();
                lookup_info.Issuer = signer_info.Issuer;
                lookup_info.SerialNumber = signer_info.SerialNumber;

                let leaf_cert = CertFindCertificateInStore(
                    cert_store,
                    X509_ASN_ENCODING | PKCS_7_ASN_ENCODING,
                    0,
                    CERT_FIND_SUBJECT_CERT,
                    &lookup_info as *const _ as *const c_void,
                    std::ptr::null(),
                );
                if !leaf_cert.is_null() {
                    let mut name_buf = [0u16; 256];
                    let chars = CertGetNameStringW(
                        leaf_cert,
                        CERT_NAME_SIMPLE_DISPLAY_TYPE,
                        0,
                        std::ptr::null(),
                        name_buf.as_mut_ptr(),
                        name_buf.len() as u32,
                    );
                    if chars > 1 {
                        let s = String::from_utf16_lossy(&name_buf[..(chars as usize - 1)]);
                        if !s.trim().is_empty() {
                            signer_name = Some(s);
                        }
                    }
                    CertFreeCertificateContext(leaf_cert);
                }
            }
        }
    }

    if !msg.is_null() {
        CryptMsgClose(msg);
    }
    if !cert_store.is_null() {
        CertCloseStore(cert_store, 0);
    }

    signer_name
}

unsafe fn verify_catalog_signature(
    exe_path: &str,
    path_w: &[u16],
    company_hint: Option<&str>,
) -> Option<String> {
    let file = File::open(exe_path).ok()?;
    let handle = file.as_raw_handle() as HANDLE;

    let mut cat_admin: isize = 0;
    if CryptCATAdminAcquireContext2(
        &mut cat_admin,
        std::ptr::null(),
        std::ptr::null(),
        std::ptr::null(),
        0,
    ) == 0
    {
        return None;
    }

    let mut hash_len: u32 = 0;
    let _ = CryptCATAdminCalcHashFromFileHandle2(
        cat_admin,
        handle,
        &mut hash_len,
        std::ptr::null_mut(),
        0,
    );
    if hash_len == 0 {
        CryptCATAdminReleaseContext(cat_admin, 0);
        return None;
    }

    let mut hash = vec![0u8; hash_len as usize];
    if CryptCATAdminCalcHashFromFileHandle2(cat_admin, handle, &mut hash_len, hash.as_mut_ptr(), 0)
        == 0
    {
        CryptCATAdminReleaseContext(cat_admin, 0);
        return None;
    }

    let mut prev_cat: isize = 0;
    let cat_info_handle =
        CryptCATAdminEnumCatalogFromHash(cat_admin, hash.as_ptr(), hash_len, 0, &mut prev_cat);
    if cat_info_handle == 0 {
        CryptCATAdminReleaseContext(cat_admin, 0);
        return None;
    }

    let mut cat_info: CATALOG_INFO = std::mem::zeroed();
    cat_info.cbStruct = std::mem::size_of::<CATALOG_INFO>() as u32;
    let got_info = CryptCATCatalogInfoFromContext(cat_info_handle, &mut cat_info, 0);
    if got_info == 0 {
        CryptCATAdminReleaseCatalogContext(cat_admin, cat_info_handle, 0);
        CryptCATAdminReleaseContext(cat_admin, 0);
        return None;
    }

    let member_tag_str: String = hash.iter().map(|b| format!("{:02X}", b)).collect();
    let member_tag_w = to_wide_null(&member_tag_str);

    let mut wci: WINTRUST_CATALOG_INFO = std::mem::zeroed();
    wci.cbStruct = std::mem::size_of::<WINTRUST_CATALOG_INFO>() as u32;
    wci.pcwszCatalogFilePath = cat_info.wszCatalogFile.as_ptr();
    wci.pcwszMemberTag = member_tag_w.as_ptr();
    wci.pcwszMemberFilePath = path_w.as_ptr();
    wci.hMemberFile = handle;
    wci.pbCalculatedFileHash = hash.as_mut_ptr();
    wci.cbCalculatedFileHash = hash_len;

    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    let mut win_data: WINTRUST_DATA = std::mem::zeroed();
    win_data.cbStruct = std::mem::size_of::<WINTRUST_DATA>() as u32;
    win_data.dwUIChoice = WTD_UI_NONE;
    win_data.fdwRevocationChecks = WTD_REVOCATION_CHECK_NONE;
    win_data.dwUnionChoice = WTD_CHOICE_CATALOG;
    win_data.Anonymous = WINTRUST_DATA_0 { pCatalog: &mut wci };
    win_data.dwStateAction = WTD_STATEACTION_VERIFY;

    let verify_res = WinVerifyTrust(
        std::ptr::null_mut(),
        &mut action,
        &mut win_data as *mut _ as *mut c_void,
    );
    win_data.dwStateAction = WTD_STATEACTION_CLOSE;
    let _ = WinVerifyTrust(
        std::ptr::null_mut(),
        &mut action,
        &mut win_data as *mut _ as *mut c_void,
    );

    CryptCATAdminReleaseCatalogContext(cat_admin, cat_info_handle, 0);
    CryptCATAdminReleaseContext(cat_admin, 0);

    if verify_res == 0 {
        let cat_path_slice = &cat_info.wszCatalogFile;
        let cat_signer = extract_embedded_signer_name(cat_path_slice);
        Some(
            cat_signer
                .or_else(|| company_hint.map(|s| s.to_string()))
                .unwrap_or_else(|| "Microsoft Windows".to_string()),
        )
    } else {
        None
    }
}

fn extract_exe_icon_png(exe_path: &str) -> Option<Vec<u8>> {
    let path_w = to_wide_null(exe_path);
    unsafe {
        let mut shfi: SHFILEINFOW = std::mem::zeroed();
        let res = SHGetFileInfoW(
            path_w.as_ptr(),
            0,
            &mut shfi,
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        );
        if res == 0 || shfi.hIcon.is_null() {
            return None;
        }

        let hicon = shfi.hIcon;
        let mut icon_info: ICONINFO = std::mem::zeroed();
        if GetIconInfo(hicon, &mut icon_info) == 0 {
            DestroyIcon(hicon);
            return None;
        }

        let hbm_color = icon_info.hbmColor;
        let hbm_mask = icon_info.hbmMask;
        let target_bm = if !hbm_color.is_null() {
            hbm_color
        } else {
            hbm_mask
        };
        if target_bm.is_null() {
            DestroyIcon(hicon);
            return None;
        }

        let mut bmp: BITMAP = std::mem::zeroed();
        if GetObjectW(
            target_bm,
            std::mem::size_of::<BITMAP>() as i32,
            &mut bmp as *mut _ as *mut c_void,
        ) == 0
            || bmp.bmWidth <= 0
            || bmp.bmHeight <= 0
        {
            if !hbm_color.is_null() {
                DeleteObject(hbm_color);
            }
            if !hbm_mask.is_null() {
                DeleteObject(hbm_mask);
            }
            DestroyIcon(hicon);
            return None;
        }

        let width = bmp.bmWidth as u32;
        let height = bmp.bmHeight as u32;
        let hdc = CreateCompatibleDC(std::ptr::null_mut());
        if hdc.is_null() {
            if !hbm_color.is_null() {
                DeleteObject(hbm_color);
            }
            if !hbm_mask.is_null() {
                DeleteObject(hbm_mask);
            }
            DestroyIcon(hicon);
            return None;
        }

        let mut bi: BITMAPINFO = std::mem::zeroed();
        bi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        bi.bmiHeader.biWidth = width as i32;
        bi.bmiHeader.biHeight = -(height as i32); // top-down BGRA
        bi.bmiHeader.biPlanes = 1;
        bi.bmiHeader.biBitCount = 32;
        bi.bmiHeader.biCompression = BI_RGB;

        let mut rgba = vec![0u8; (width * height * 4) as usize];
        let scan_lines = GetDIBits(
            hdc,
            target_bm,
            0,
            height,
            rgba.as_mut_ptr() as *mut c_void,
            &mut bi,
            DIB_RGB_COLORS,
        );

        let mut mask_bits = vec![0u8; (width * height * 4) as usize];
        let has_mask = if !hbm_mask.is_null() {
            GetDIBits(
                hdc,
                hbm_mask,
                0,
                height,
                mask_bits.as_mut_ptr() as *mut c_void,
                &mut bi,
                DIB_RGB_COLORS,
            ) > 0
        } else {
            false
        };

        DeleteDC(hdc);
        if !hbm_color.is_null() {
            DeleteObject(hbm_color);
        }
        if !hbm_mask.is_null() {
            DeleteObject(hbm_mask);
        }
        DestroyIcon(hicon);

        if scan_lines == 0 {
            return None;
        }

        // Convert BGRA -> RGBA and handle legacy icons without alpha channel
        let has_non_zero_alpha = rgba.as_chunks::<4>().0.iter().any(|px| px[3] != 0);
        for (idx, px) in rgba.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            px.swap(0, 2); // B <-> R
            if !has_non_zero_alpha {
                if has_mask {
                    let mask_px = mask_bits[idx * 4];
                    px[3] = if mask_px == 0 { 255 } else { 0 };
                } else {
                    px[3] = 255;
                }
            }
        }

        let mut png_out = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut png_out, width, height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().ok()?;
            writer.write_image_data(&rgba).ok()?;
        }
        Some(png_out)
    }
}

fn query_active_services_by_pid() -> HashMap<u32, Vec<(String, String)>> {
    let mut map: HashMap<u32, Vec<(String, String)>> = HashMap::new();
    unsafe {
        let scm = OpenSCManagerW(
            std::ptr::null(),
            std::ptr::null(),
            SC_MANAGER_ENUMERATE_SERVICE,
        );
        if scm.is_null() {
            return map;
        }

        let mut bytes_needed = 0u32;
        let mut count = 0u32;
        let mut resume = 0u32;
        let _ = EnumServicesStatusExW(
            scm,
            SC_ENUM_PROCESS_INFO,
            SERVICE_WIN32,
            SERVICE_ACTIVE,
            std::ptr::null_mut(),
            0,
            &mut bytes_needed,
            &mut count,
            &mut resume,
            std::ptr::null(),
        );

        if bytes_needed > 0 {
            let mut buf = vec![0u8; bytes_needed as usize];
            if EnumServicesStatusExW(
                scm,
                SC_ENUM_PROCESS_INFO,
                SERVICE_WIN32,
                SERVICE_ACTIVE,
                buf.as_mut_ptr(),
                bytes_needed,
                &mut bytes_needed,
                &mut count,
                &mut resume,
                std::ptr::null(),
            ) != 0
            {
                let entries = std::slice::from_raw_parts(
                    buf.as_ptr() as *const ENUM_SERVICE_STATUS_PROCESSW,
                    count as usize,
                );
                for entry in entries {
                    let pid = entry.ServiceStatusProcess.dwProcessId;
                    if pid != 0 {
                        let svc_name = wide_ptr_to_string(entry.lpServiceName);
                        let disp_name = wide_ptr_to_string(entry.lpDisplayName);
                        map.entry(pid).or_default().push((svc_name, disp_name));
                    }
                }
            }
        }
        CloseServiceHandle(scm);
    }
    map
}

fn resolve_uwp_package_info(pid: u32) -> Option<(String, String, Option<String>)> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }

        let mut name_len: u32 = 128;
        let mut name_buf = vec![0u16; name_len as usize];
        let res = GetPackageFullName(handle, &mut name_len, name_buf.as_mut_ptr());
        CloseHandle(handle);

        if res != 0 {
            return None;
        }
        let end = name_buf
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(name_buf.len());
        let pkg_full = String::from_utf16_lossy(&name_buf[..end]);
        if pkg_full.is_empty() {
            return None;
        }

        let pkg_full_w = to_wide_null(&pkg_full);
        let mut path_len: u32 = MAX_PATH;
        let mut path_buf = vec![0u16; path_len as usize];
        let mut display = String::new();
        let mut publisher = None;

        if GetPackagePathByFullName(pkg_full_w.as_ptr(), &mut path_len, path_buf.as_mut_ptr()) == 0
        {
            let pend = path_buf
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(path_buf.len());
            let pkg_dir = String::from_utf16_lossy(&path_buf[..pend]);
            let manifest_path = Path::new(&pkg_dir).join("AppxManifest.xml");
            if let Ok(xml) = std::fs::read_to_string(manifest_path) {
                if let Some(d) = extract_xml_tag(&xml, "DisplayName") {
                    if !d.starts_with("ms-resource:") {
                        display = d;
                    }
                }
                if let Some(p) = extract_xml_tag(&xml, "PublisherDisplayName") {
                    if !p.starts_with("ms-resource:") {
                        publisher = Some(p);
                    }
                }
            }
        }

        if display.is_empty() {
            display = clean_uwp_package_name(&pkg_full);
        }

        Some((pkg_full, display, publisher))
    }
}

fn extract_xml_tag(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{}>", tag);
    let close = format!("</{}>", tag);
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)? + start;
    let val = xml[start..end].trim();
    if val.is_empty() {
        None
    } else {
        Some(val.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_format_svchost_label() {
        assert_eq!(
            format_svchost_label(&[("wuauserv".into(), "Windows Update".into())]),
            "Windows Update (svchost)"
        );
        assert_eq!(
            format_svchost_label(&[
                ("Dnscache".into(), "DNS Client".into()),
                ("Dhcp".into(), "DHCP Client".into()),
            ]),
            "DNS Client, DHCP Client (svchost)"
        );
        assert_eq!(
            format_svchost_label(&[
                ("a".into(), "Alpha".into()),
                ("b".into(), "Beta".into()),
                ("c".into(), "Gamma".into()),
                ("d".into(), "Delta".into()),
            ]),
            "Alpha + 3 services (svchost)"
        );
        assert_eq!(format_svchost_label(&[]), "Service Host (svchost.exe)");
    }

    #[test]
    fn test_protected_process_rules() {
        assert!(is_protected_process(0, "", "System Idle Process"));
        assert!(is_protected_process(4, "", "System"));
        assert!(is_protected_process(
            800,
            r"C:\Windows\System32\svchost.exe",
            "svchost.exe"
        ));
        assert!(is_protected_process(
            900,
            r"C:\Windows\System32\lsass.exe",
            "lsass.exe"
        ));
        assert!(is_protected_process(1200, "", "audiodg.exe"));
        assert!(!is_protected_process(
            4560,
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            "chrome.exe"
        ));
    }

    #[test]
    fn test_clean_uwp_package_name() {
        assert_eq!(
            clean_uwp_package_name("Microsoft.WindowsCalculator_11.2405.2.0_x64__8wekyb3d8bbwe"),
            "Windows Calculator"
        );
        assert_eq!(
            clean_uwp_package_name("SpotifyAB.SpotifyMusic_1.2.3.0_x64__zpdnekdrzrea0"),
            "Spotify Music"
        );
    }

    #[test]
    fn test_resolve_current_executable_identity() {
        let resolver = ProcessIdentityResolver::new();
        let exe = std::env::current_exe().unwrap();
        let exe_str = exe.to_string_lossy().to_string();
        let pid = std::process::id();
        let id = resolver.resolve(pid, &exe_str, "test.exe");
        assert!(!id.display_name.is_empty());
        assert!(!id.is_protected);
    }

    #[test]
    fn test_resolve_system_svchost_and_microsoft_signature() {
        let resolver = ProcessIdentityResolver::new();
        let svchost = r"C:\Windows\System32\svchost.exe";
        if Path::new(svchost).exists() {
            // Initial call returns immediately without blocking on WinVerifyTrust / icon extraction
            let mut id = resolver.resolve(999999, svchost, "svchost.exe");
            assert!(id.is_protected);

            // Background worker populates signature and icon asynchronously within a short window
            let deadline = Instant::now() + Duration::from_secs(5);
            while (id.signature_status == SignatureStatus::Unknown || id.icon_data_url.is_none())
                && Instant::now() < deadline
            {
                std::thread::sleep(Duration::from_millis(50));
                id = resolver.resolve(999999, svchost, "svchost.exe");
            }
            assert_eq!(id.signature_status, SignatureStatus::Microsoft);
            assert!(id
                .icon_data_url
                .as_deref()
                .unwrap_or("")
                .starts_with("data:image/png;base64,"));
        }
    }
}
