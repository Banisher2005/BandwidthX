import {
  GlobalNetworkStats,
  ProcessNetworkInfo,
  ExclusiveModeState,
  ServiceStatus,
  NetworkRule,
  AppSettings,
  AnalyticsRecord,
  SpeedTestProgress,
  WindowsServiceInfo,
  NetworkAdapterInfo,
  TelemetrySnapshotPayload,
} from '../types';

interface TauriWindow extends Window {
  __TAURI_INTERNALS__?: unknown;
}

let isTauri = false;
try {
  isTauri = typeof window !== 'undefined' && Boolean((window as TauriWindow).__TAURI_INTERNALS__);
} catch {
  isTauri = false;
}

export function isTauriEnvironment(): boolean {
  return isTauri;
}

// Dynamic import or invoke wrapper
async function invokeBackend<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (isTauri) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      return await invoke<T>(cmd, args);
    } catch (err) {
      console.error(`Tauri invoke failed for ${cmd}:`, err);
      throw err;
    }
  }

  // Fallback for browser preview / testing
  return getFallbackData<T>(cmd, args);
}

export const api = {
  getTelemetrySnapshot: () => invokeBackend<TelemetrySnapshotPayload>('get_telemetry_snapshot'),
  setTelemetrySubscription: (subscribed: boolean, visible: boolean) =>
    invokeBackend<boolean>('set_telemetry_subscription', { subscribed, visible }),
  listNetworkAdapters: () => invokeBackend<NetworkAdapterInfo[]>('list_network_adapters'),
  getMicaActive: () => invokeBackend<boolean>('get_mica_active'),
  setAppTheme: (theme: string) => invokeBackend<boolean>('set_app_theme', { theme }),
  subscribeTelemetry: async (
    onSnapshot: (payload: TelemetrySnapshotPayload) => void
  ): Promise<() => void> => {
    if (!isTauri) {
      return () => {};
    }
    const { listen } = await import('@tauri-apps/api/event');
    const unlisten = await listen<TelemetrySnapshotPayload>('telemetry://snapshot', (event) => {
      onSnapshot(event.payload);
    });
    return unlisten;
  },
  getGlobalNetworkStats: () => invokeBackend<GlobalNetworkStats>('get_global_network_stats'),
  getProcessNetworkList: () => invokeBackend<ProcessNetworkInfo[]>('get_process_network_list'),
  terminateProcess: (pid: number, claimed_creation_time?: number) =>
    invokeBackend<boolean>('terminate_process', { pid, claimed_creation_time: claimed_creation_time || 0 }),
  startSpeedTest: (custom_endpoint?: string) =>
    invokeBackend<SpeedTestProgress>('start_speed_test', { custom_endpoint }),
  getSpeedTestProgress: () => invokeBackend<SpeedTestProgress>('get_speed_test_progress'),
  cancelSpeedTest: () => invokeBackend<boolean>('cancel_speed_test'),
  getWindowsServicesList: () => invokeBackend<WindowsServiceInfo[]>('get_windows_services_list'),
  startWindowsService: (service_name: string) => invokeBackend<boolean>('start_windows_service', { service_name }),
  stopWindowsService: (service_name: string) => invokeBackend<boolean>('stop_windows_service', { service_name }),
  restartWindowsService: (service_name: string) => invokeBackend<boolean>('restart_windows_service', { service_name }),
  getExclusiveModeState: () => invokeBackend<ExclusiveModeState>('get_exclusive_mode_state'),
  enableExclusiveMode: (
    target_pid: number,
    exe_path: string,
    app_name: string,
    target_creation_time?: number,
    exemptions?: string[]
  ) =>
    invokeBackend<ExclusiveModeState>('enable_exclusive_mode', {
      target_pid,
      exe_path,
      app_name,
      target_creation_time: target_creation_time || 0,
      exemptions: exemptions || [],
    }),
  disableExclusiveMode: () => invokeBackend<ExclusiveModeState>('disable_exclusive_mode'),
  getRules: () => invokeBackend<NetworkRule[]>('get_rules'),
  saveRule: (rule: NetworkRule) => invokeBackend<NetworkRule>('save_rule', { rule }),
  deleteRule: (rule_id: string, exe_path: string) => invokeBackend<boolean>('delete_rule', { rule_id, exe_path }),
  emergencyRestore: () => invokeBackend<boolean>('emergency_restore'),
  getServiceStatus: () => invokeBackend<ServiceStatus>('get_service_status'),
  startBandwidthXService: () => invokeBackend<boolean>('start_bandwidthx_service'),
  repairBandwidthXService: () => invokeBackend<boolean>('repair_bandwidthx_service'),
  relaunchElevated: () => invokeBackend<boolean>('relaunch_elevated'),
  getAnalytics: (range: string) => invokeBackend<AnalyticsRecord[]>('get_analytics', { range }),
  exportAnalyticsCsv: (range: string) => invokeBackend<string>('export_analytics_csv', { range }),
  getSettings: () => invokeBackend<AppSettings>('get_settings'),
  saveSettings: (settings: AppSettings) => invokeBackend<boolean>('save_settings', { settings }),
};

// Fallback provider for interactive browser-only preview testing
function getFallbackData<T>(cmd: string, _args?: Record<string, unknown>): T {
  if (cmd === 'get_telemetry_snapshot') {
    const stats = getFallbackData<GlobalNetworkStats>('get_global_network_stats');
    return {
      stats,
      smoothed_download_bps: stats.download_speed_bps,
      smoothed_upload_bps: stats.upload_speed_bps,
      processes: getFallbackData<ProcessNetworkInfo[]>('get_process_network_list'),
      exclusive_state: getFallbackData<ExclusiveModeState>('get_exclusive_mode_state'),
      service_status: getFallbackData<ServiceStatus>('get_service_status'),
      rules: [],
      telemetry_source: 'etw',
    } as unknown as T;
  }
  if (cmd === 'set_telemetry_subscription' || cmd === 'save_settings' || cmd === 'set_app_theme') {
    return true as unknown as T;
  }
  if (cmd === 'get_mica_active') {
    return false as unknown as T;
  }
  if (cmd === 'list_network_adapters') {
    return [
      {
        luid: 1,
        alias: 'Ethernet',
        description: 'Realtek PCIe GbE Family Controller',
        adapter_type: 'Ethernet 802.3',
        is_virtual: false,
        is_connected: true,
        in_octets: 5320000000,
        out_octets: 1420000000,
      },
      {
        luid: 2,
        alias: 'vEthernet (WSL)',
        description: 'Hyper-V Virtual Ethernet Adapter',
        adapter_type: 'Ethernet 802.3',
        is_virtual: true,
        is_connected: true,
        in_octets: 12000000,
        out_octets: 4500000,
      },
    ] as unknown as T;
  }
  if (cmd === 'get_global_network_stats') {
    return {
      download_speed_bps: 4250000,
      upload_speed_bps: 1120000,
      total_download_bytes: 5320000000,
      total_upload_bytes: 1420000000,
      active_connections: 48,
      detected_applications: 14,
      adapter_name: 'Ethernet (Realtek PCIe GbE)',
      adapter_type: 'Ethernet 802.3',
      is_connected: true,
    } as unknown as T;
  }
  if (cmd === 'get_process_network_list') {
    return [
      {
        pid: 14208,
        name: 'chrome.exe',
        exe_path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        display_name: 'Google Chrome',
        publisher: 'Google LLC',
        signature_status: 'signed',
        hosted_services: [],
        is_protected: false,
        download_bytes_sec: 2840000,
        upload_bytes_sec: 145000,
        total_download_bytes: 3120000000,
        total_upload_bytes: 290000000,
        connection_count: 24,
        is_exclusive_target: false,
        is_blocked: false,
        has_rules: false,
        active_tcp_connections: 20,
        active_udp_endpoints: 4,
      },
      {
        pid: 14299,
        name: 'chrome.exe',
        exe_path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        display_name: 'Google Chrome',
        publisher: 'Google LLC',
        signature_status: 'signed',
        hosted_services: [],
        is_protected: false,
        download_bytes_sec: 120000,
        upload_bytes_sec: 22000,
        total_download_bytes: 80000000,
        total_upload_bytes: 12000000,
        connection_count: 6,
        is_exclusive_target: false,
        is_blocked: false,
        has_rules: false,
        active_tcp_connections: 5,
        active_udp_endpoints: 1,
      },
      {
        pid: 8940,
        name: 'Discord.exe',
        exe_path: 'C:\\Users\\User\\AppData\\Local\\Discord\\app-1.0.9008\\Discord.exe',
        display_name: 'Discord',
        publisher: 'Discord Inc.',
        signature_status: 'signed',
        hosted_services: [],
        is_protected: false,
        download_bytes_sec: 420000,
        upload_bytes_sec: 380000,
        total_download_bytes: 840000000,
        total_upload_bytes: 410000000,
        connection_count: 8,
        is_exclusive_target: false,
        is_blocked: false,
        has_rules: false,
        active_tcp_connections: 6,
        active_udp_endpoints: 2,
      },
      {
        pid: 2040,
        name: 'svchost.exe',
        exe_path: 'C:\\Windows\\System32\\svchost.exe',
        display_name: 'DNS Client (svchost)',
        publisher: 'Microsoft Windows',
        signature_status: 'microsoft',
        hosted_services: ['DNS Client (Dnscache)'],
        is_protected: true,
        download_bytes_sec: 1200,
        upload_bytes_sec: 800,
        total_download_bytes: 4200000,
        total_upload_bytes: 2800000,
        connection_count: 2,
        is_exclusive_target: false,
        is_blocked: false,
        has_rules: false,
        active_tcp_connections: 0,
        active_udp_endpoints: 2,
      },
      {
        pid: 9312,
        name: 'OneDrive.exe',
        exe_path: 'C:\\Program Files\\Microsoft OneDrive\\OneDrive.exe',
        display_name: 'Microsoft OneDrive',
        publisher: 'Microsoft Corporation',
        signature_status: 'microsoft',
        hosted_services: [],
        is_protected: false,
        download_bytes_sec: 0,
        upload_bytes_sec: 0,
        total_download_bytes: 19400000,
        total_upload_bytes: 62500000,
        connection_count: 0,
        is_exclusive_target: false,
        is_blocked: true,
        has_rules: true,
        active_tcp_connections: 0,
        active_udp_endpoints: 0,
      },
    ] as unknown as T;
  }
  if (cmd === 'get_exclusive_mode_state') {
    return {
      is_active: false,
      target_pid: null,
      target_app_name: null,
      target_exe_path: null,
      allowed_exemptions: ['svchost.exe', 'System', 'lsass.exe', 'services.exe'],
      restricted_apps_count: 0,
      allowed_apps_count: 4,
      activated_at: null,
      last_error: null,
    } as unknown as T;
  }
  if (cmd === 'get_service_status') {
    return {
      is_running: true,
      is_elevated: true,
      is_service_connected: true,
      exclusive_mode_active: false,
      active_filter_count: 0,
      version: '3.0.0',
      protocol_version: 2,
      version_mismatch: false,
      mismatch_reason: null,
    } as unknown as T;
  }
  if (cmd === 'get_rules') {
    return [] as unknown as T;
  }
  if (cmd === 'get_windows_services_list') {
    return [
      {
        service_name: 'BandwidthX',
        display_name: 'BandwidthX Enforcement Service',
        pid: 5356,
        exe_path: 'C:\\Program Files\\BandwidthX\\resources\\bandwidthx-service.exe',
        status: 'Running',
        startup_type: 'Automatic',
        description: 'ETW network telemetry & dynamic WFP enforcement service.',
        classification: 'Protected',
        can_stop: false,
        can_start: false,
        can_restart: false,
      },
      {
        service_name: 'BFE',
        display_name: 'Base Filtering Engine',
        pid: 1732,
        exe_path: 'C:\\Windows\\System32\\svchost.exe',
        status: 'Running',
        startup_type: 'Automatic',
        description: 'Core Windows Filtering Platform policy engine.',
        classification: 'Protected',
        can_stop: false,
        can_start: false,
        can_restart: false,
      },
      {
        service_name: 'Dnscache',
        display_name: 'DNS Client',
        pid: 2040,
        exe_path: 'C:\\Windows\\System32\\svchost.exe',
        status: 'Running',
        startup_type: 'Automatic',
        description: 'Caches DNS names and registers full computer name.',
        classification: 'Protected',
        can_stop: false,
        can_start: false,
        can_restart: false,
      },
      {
        service_name: 'Spooler',
        display_name: 'Print Spooler',
        pid: 5100,
        exe_path: 'C:\\Windows\\System32\\spoolsv.exe',
        status: 'Running',
        startup_type: 'Automatic',
        description: 'This service spools print jobs and handles printer interaction.',
        classification: 'System',
        can_stop: true,
        can_start: false,
        can_restart: true,
      },
      {
        service_name: 'Steam Client Service',
        display_name: 'Steam Client Service',
        pid: null,
        exe_path: 'C:\\Program Files (x86)\\Common Files\\Steam\\SteamService.exe',
        status: 'Stopped',
        startup_type: 'Manual',
        description: 'Monitors and updates Steam client content.',
        classification: 'User',
        can_stop: false,
        can_start: true,
        can_restart: false,
      },
    ] as unknown as T;
  }
  if (cmd === 'get_speed_test_progress' || cmd === 'start_speed_test') {
    return {
      is_running: false,
      phase: 'completed',
      progress_percent: 100,
      ping_ms: 18.4,
      jitter_ms: 2.8,
      download_speed_bps: 142800000,
      upload_speed_bps: 38400000,
      current_throughput_bps: 0,
      bytes_transferred: 20000000,
      server_name: 'Cloudflare Edge CDN (Default)',
      error_message: null,
      timestamp: new Date().toISOString(),
    } as unknown as T;
  }
  if (cmd === 'terminate_process' || cmd === 'stop_windows_service' || cmd === 'start_windows_service' || cmd === 'restart_windows_service' || cmd === 'start_bandwidthx_service' || cmd === 'repair_bandwidthx_service' || cmd === 'relaunch_elevated') {
    return true as unknown as T;
  }
  if (cmd === 'get_settings') {
    return {
      start_with_windows: false,
      start_minimized: false,
      monitoring_interval_ms: 1000,
      speed_test_endpoint: 'https://speed.cloudflare.com',
      data_retention_days: 30,
      selected_adapter: 'Auto-detect active',
      notifications_enabled: true,
      theme: 'system',
      fail_safe_timeout_seconds: 30,
    } as unknown as T;
  }
  return {} as unknown as T;
}
