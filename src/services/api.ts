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
  NetHealthSnapshot,
  NetHealthSample,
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
  return getFallbackData<T>(cmd, args);
}

// Browser preview subscribers for live Net Health & Speed Test simulation
const mockNetHealthListeners = new Set<(payload: NetHealthSnapshot) => void>();
const mockSpeedTestListeners = new Set<(payload: SpeedTestProgress) => void>();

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

  // Live Net Checker
  getNetHealth: async (): Promise<NetHealthSnapshot> => {
    if (!isTauri) return getFallbackData<NetHealthSnapshot>('get_net_health');
    try {
      return await invokeBackend<NetHealthSnapshot>('get_net_health');
    } catch {
      return getFallbackData<NetHealthSnapshot>('get_net_health');
    }
  },
  runNetHealthProbe: async (): Promise<NetHealthSnapshot> => {
    if (!isTauri) {
      return getFallbackData<NetHealthSnapshot>('run_net_health_probe');
    }
    try {
      return await invokeBackend<NetHealthSnapshot>('run_net_health_probe');
    } catch {
      return getFallbackData<NetHealthSnapshot>('run_net_health_probe');
    }
  },
  subscribeNetHealth: async (
    onUpdate: (payload: NetHealthSnapshot) => void
  ): Promise<() => void> => {
    if (!isTauri) {
      mockNetHealthListeners.add(onUpdate);
      return () => {
        mockNetHealthListeners.delete(onUpdate);
      };
    }
    const { listen } = await import('@tauri-apps/api/event');
    const unlisten = await listen<NetHealthSnapshot>('nethealth://update', (event) => {
      onUpdate(event.payload);
    });
    return unlisten;
  },

  // Speed Test
  startSpeedTest: (custom_endpoint?: string) =>
    invokeBackend<SpeedTestProgress>('start_speed_test', { custom_endpoint }),
  getSpeedTestProgress: () => invokeBackend<SpeedTestProgress>('get_speed_test_progress'),
  cancelSpeedTest: () => invokeBackend<boolean>('cancel_speed_test'),
  subscribeSpeedTest: async (
    onProgress: (payload: SpeedTestProgress) => void
  ): Promise<() => void> => {
    if (!isTauri) {
      mockSpeedTestListeners.add(onProgress);
      return () => {
        mockSpeedTestListeners.delete(onProgress);
      };
    }
    const { listen } = await import('@tauri-apps/api/event');
    const unlisten = await listen<SpeedTestProgress>('speedtest://progress', (event) => {
      onProgress(event.payload);
    });
    return unlisten;
  },

  // Network & Processes
  getGlobalNetworkStats: () => invokeBackend<GlobalNetworkStats>('get_global_network_stats'),
  getProcessNetworkList: () => invokeBackend<ProcessNetworkInfo[]>('get_process_network_list'),
  terminateProcess: (pid: number, claimed_creation_time?: number) =>
    invokeBackend<boolean>('terminate_process', {
      pid,
      claimed_creation_time: claimed_creation_time || 0,
    }),

  // Windows Services
  getWindowsServicesList: () => invokeBackend<WindowsServiceInfo[]>('get_windows_services_list'),
  startWindowsService: (service_name: string) =>
    invokeBackend<boolean>('start_windows_service', { service_name }),
  stopWindowsService: (service_name: string) =>
    invokeBackend<boolean>('stop_windows_service', { service_name }),
  restartWindowsService: (service_name: string) =>
    invokeBackend<boolean>('restart_windows_service', { service_name }),

  // Exclusive Mode & Rules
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
  deleteRule: (rule_id: string, exe_path: string) =>
    invokeBackend<boolean>('delete_rule', { rule_id, exe_path }),
  emergencyRestore: () => invokeBackend<boolean>('emergency_restore'),

  // Service, Privileges, Analytics & Settings
  getServiceStatus: () => invokeBackend<ServiceStatus>('get_service_status'),
  startBandwidthXService: () => invokeBackend<boolean>('start_bandwidthx_service'),
  installOrStartService: async (): Promise<boolean> => {
    if (!isTauri) return getFallbackData<boolean>('install_or_start_service');
    try {
      return await invokeBackend<boolean>('install_or_start_service');
    } catch {
      return await invokeBackend<boolean>('start_bandwidthx_service');
    }
  },
  relaunchElevated: () => invokeBackend<boolean>('relaunch_elevated'),
  getAnalytics: (range: string) => invokeBackend<AnalyticsRecord[]>('get_analytics', { range }),
  exportAnalyticsCsv: (range: string) =>
    invokeBackend<string>('export_analytics_csv', { range }),
  resetDatabase: async (): Promise<boolean> => {
    if (!isTauri) return getFallbackData<boolean>('reset_database');
    return invokeBackend<boolean>('reset_database');
  },
  getSettings: () => invokeBackend<AppSettings>('get_settings'),
  saveSettings: (settings: AppSettings) => invokeBackend<boolean>('save_settings', { settings }),
};

// ============================================================================
// Rich Interactive Browser-Preview Fallback Engine (used only when !isTauri)
// ============================================================================

interface MockState {
  tick: number;
  totalDown: number;
  totalUp: number;
  serviceRunning: boolean;
  blockedExePaths: Set<string>;
  rules: NetworkRule[];
  exclusive: ExclusiveModeState;
  settings: AppSettings;
  netHealth: NetHealthSnapshot;
  speedTest: SpeedTestProgress;
  speedTestTimer: ReturnType<typeof setInterval> | null;
  services: WindowsServiceInfo[];
  analyticsCleared: boolean;
  terminatedPids: Set<number>;
}

function buildInitialSamples(): NetHealthSample[] {
  const now = Date.now();
  const samples: NetHealthSample[] = [];
  for (let i = 29; i >= 0; i--) {
    const t = new Date(now - i * 3000);
    const ping = +(14.5 + Math.sin(i * 0.45) * 3.4 + (i % 7 === 0 ? 4.2 : 0)).toFixed(1);
    samples.push({
      timestamp: t.toISOString(),
      ping_ms: ping,
      dns_ms: +(7.2 + Math.cos(i * 0.3) * 1.8).toFixed(1),
      ok: true,
    });
  }
  return samples;
}

const mockState: MockState = {
  tick: 0,
  totalDown: 18_420_000_000,
  totalUp: 3_680_000_000,
  serviceRunning: true,
  blockedExePaths: new Set<string>(),
  rules: [],
  exclusive: {
    is_active: false,
    target_pid: null,
    target_app_name: null,
    target_exe_path: null,
    allowed_exemptions: ['System', 'svchost.exe', 'lsass.exe', 'services.exe'],
    restricted_apps_count: 0,
    allowed_apps_count: 4,
    activated_at: null,
    last_error: null,
    teardown_report: null,
  },
  settings: {
    start_with_windows: false,
    start_minimized: false,
    monitoring_interval_ms: 1000,
    speed_test_endpoint: 'https://speed.cloudflare.com',
    data_retention_days: 30,
    selected_adapter: 'Auto-detect active',
    notifications_enabled: true,
    theme: 'dark',
    fail_safe_timeout_seconds: 30,
    exclusive_exemptions: ['Discord.exe'],
  },
  netHealth: {
    status: 'online',
    target_host: '1.1.1.1',
    ping_ms: 16.4,
    jitter_ms: 1.9,
    packet_loss_pct: 0,
    dns_ms: 8.1,
    uptime_pct: 100,
    last_checked: new Date().toISOString(),
    history: buildInitialSamples(),
  },
  speedTest: {
    is_running: false,
    phase: 'idle',
    progress_percent: 0,
    ping_ms: 16.4,
    jitter_ms: 2.1,
    download_speed_bps: 0,
    upload_speed_bps: 0,
    current_throughput_bps: 0,
    bytes_transferred: 0,
    server_name: 'Cloudflare Edge CDN',
    error_message: null,
    timestamp: null,
  },
  speedTestTimer: null,
  services: [
    {
      service_name: 'BandwidthX',
      display_name: 'BandwidthX WFP Enforcement Service',
      pid: 4120,
      exe_path: 'C:\\Program Files\\BandwidthX\\bandwidthx-service.exe',
      status: 'Running',
      startup_type: 'Automatic',
      description: 'Privileged Windows Filtering Platform and ETW network telemetry daemon.',
      classification: 'User',
      can_stop: true,
      can_start: false,
      can_restart: true,
    },
    {
      service_name: 'BFE',
      display_name: 'Base Filtering Engine',
      pid: 1244,
      exe_path: 'C:\\Windows\\System32\\svchost.exe -k LocalServiceNoNetworkFirewall -p',
      status: 'Running',
      startup_type: 'Automatic',
      description: 'Manages firewall and Internet Protocol security policies.',
      classification: 'Protected',
      can_stop: false,
      can_start: false,
      can_restart: false,
    },
    {
      service_name: 'Dnscache',
      display_name: 'DNS Client',
      pid: 1608,
      exe_path: 'C:\\Windows\\System32\\svchost.exe -k NetworkService -p',
      status: 'Running',
      startup_type: 'Automatic',
      description: 'Caches Domain Name System (DNS) names and registers computer name.',
      classification: 'Protected',
      can_stop: false,
      can_start: false,
      can_restart: false,
    },
    {
      service_name: 'wuauserv',
      display_name: 'Windows Update',
      pid: 5520,
      exe_path: 'C:\\Windows\\System32\\svchost.exe -k netsvcs -p',
      status: 'Running',
      startup_type: 'Manual',
      description: 'Enables the detection, download, and installation of updates for Windows.',
      classification: 'System',
      can_stop: true,
      can_start: false,
      can_restart: true,
    },
    {
      service_name: 'BITS',
      display_name: 'Background Intelligent Transfer Service',
      pid: 3112,
      exe_path: 'C:\\Windows\\System32\\svchost.exe -k netsvcs -p',
      status: 'Running',
      startup_type: 'Manual',
      description: 'Transfers files in the background using idle network bandwidth.',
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
      description: 'Steam Client Service monitors and updates Steam content.',
      classification: 'User',
      can_stop: false,
      can_start: true,
      can_restart: false,
    },
    {
      service_name: 'Tailscale',
      display_name: 'Tailscale Mesh VPN',
      pid: 6280,
      exe_path: 'C:\\Program Files\\Tailscale\\tailscaled.exe',
      status: 'Running',
      startup_type: 'Automatic',
      description: 'Zero-config WireGuard mesh overlay daemon.',
      classification: 'User',
      can_stop: true,
      can_start: false,
      can_restart: true,
    },
  ],
  analyticsCleared: false,
  terminatedPids: new Set<number>(),
};

function emitMockNetHealth(snapshot: NetHealthSnapshot) {
  mockNetHealthListeners.forEach((fn) => fn(snapshot));
}

function emitMockSpeedTest(prog: SpeedTestProgress) {
  mockSpeedTestListeners.forEach((fn) => fn(prog));
}

function advanceMockNetHealth(targetHost?: string): NetHealthSnapshot {
  const host = targetHost || mockState.netHealth.target_host || '1.1.1.1';
  const prevSamples = mockState.netHealth.history;
  const wave = Math.sin(Date.now() / 4200) * 3.1 + (Math.random() - 0.5) * 2.4;
  const ping = +Math.max(8.2, 16.2 + wave).toFixed(1);
  const dns = +Math.max(3.5, 7.8 + (Math.random() - 0.5) * 2.2).toFixed(1);
  const sample: NetHealthSample = {
    timestamp: new Date().toISOString(),
    ping_ms: ping,
    dns_ms: dns,
    ok: true,
  };
  const history = [...prevSamples.slice(-29), sample];
  const validPings = history.map((s) => s.ping_ms).filter((v): v is number => v !== null);
  let jitter = 1.4;
  if (validPings.length > 1) {
    let diffSum = 0;
    for (let i = 1; i < validPings.length; i++) {
      diffSum += Math.abs(validPings[i] - validPings[i - 1]);
    }
    jitter = +(diffSum / (validPings.length - 1)).toFixed(1);
  }
  const okCount = history.filter((s) => s.ok).length;
  const loss = +(((history.length - okCount) / Math.max(1, history.length)) * 100).toFixed(1);
  const uptime = +(100 - loss).toFixed(1);

  mockState.netHealth = {
    status: loss > 20 ? 'offline' : ping > 90 || loss > 2 ? 'degraded' : 'online',
    target_host: host,
    ping_ms: ping,
    jitter_ms: jitter,
    packet_loss_pct: loss,
    dns_ms: dns,
    uptime_pct: uptime,
    last_checked: new Date().toISOString(),
    history,
  };
  emitMockNetHealth(mockState.netHealth);
  return mockState.netHealth;
}

function buildMockProcesses(): ProcessNetworkInfo[] {
  mockState.tick += 1;
  const t = mockState.tick;
  const osc = (base: number, amp: number, phase: number) =>
    Math.max(0, Math.round(base + Math.sin(t * 0.45 + phase) * amp + Math.cos(t * 0.19 + phase) * amp * 0.4));

  const raw: ProcessNetworkInfo[] = [
    {
      pid: 18420,
      creation_time: 1001,
      name: 'steam.exe',
      exe_path: 'C:\\Program Files (x86)\\Steam\\steam.exe',
      display_name: 'Steam Client',
      publisher: 'Valve Corporation',
      signature_status: 'signed',
      hosted_services: [],
      is_protected: false,
      download_bytes_sec: osc(8_600_000, 3_400_000, 0.2),
      upload_bytes_sec: osc(260_000, 90_000, 0.6),
      total_download_bytes: 11_420_000_000 + t * 5_200_000,
      total_upload_bytes: 420_000_000 + t * 180_000,
      connection_count: 14,
      is_exclusive_target: false,
      is_blocked: false,
      has_rules: false,
      active_tcp_connections: 11,
      active_udp_endpoints: 3,
    },
    {
      pid: 14208,
      creation_time: 1002,
      name: 'chrome.exe',
      exe_path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      display_name: 'Google Chrome',
      publisher: 'Google LLC',
      signature_status: 'signed',
      hosted_services: [],
      is_protected: false,
      download_bytes_sec: osc(3_200_000, 1_450_000, 1.3),
      upload_bytes_sec: osc(410_000, 180_000, 1.7),
      total_download_bytes: 4_120_000_000 + t * 1_900_000,
      total_upload_bytes: 690_000_000 + t * 210_000,
      connection_count: 26,
      is_exclusive_target: false,
      is_blocked: false,
      has_rules: false,
      active_tcp_connections: 21,
      active_udp_endpoints: 5,
    },
    {
      pid: 14299,
      creation_time: 1003,
      name: 'chrome.exe',
      exe_path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      display_name: 'Google Chrome',
      publisher: 'Google LLC',
      signature_status: 'signed',
      hosted_services: [],
      is_protected: false,
      download_bytes_sec: osc(480_000, 220_000, 2.1),
      upload_bytes_sec: osc(84_000, 42_000, 2.5),
      total_download_bytes: 580_000_000 + t * 320_000,
      total_upload_bytes: 112_000_000 + t * 60_000,
      connection_count: 8,
      is_exclusive_target: false,
      is_blocked: false,
      has_rules: false,
      active_tcp_connections: 6,
      active_udp_endpoints: 2,
    },
    {
      pid: 9420,
      creation_time: 1004,
      name: 'obs64.exe',
      exe_path: 'C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe',
      display_name: 'OBS Studio',
      publisher: 'OBS Project',
      signature_status: 'signed',
      hosted_services: [],
      is_protected: false,
      download_bytes_sec: osc(92_000, 34_000, 0.9),
      upload_bytes_sec: osc(1_150_000, 240_000, 0.4),
      total_download_bytes: 190_000_000 + t * 50_000,
      total_upload_bytes: 1_840_000_000 + t * 980_000,
      connection_count: 6,
      is_exclusive_target: false,
      is_blocked: false,
      has_rules: false,
      active_tcp_connections: 4,
      active_udp_endpoints: 2,
    },
    {
      pid: 8940,
      creation_time: 1005,
      name: 'Discord.exe',
      exe_path: 'C:\\Users\\User\\AppData\\Local\\Discord\\app-1.0.9168\\Discord.exe',
      display_name: 'Discord',
      publisher: 'Discord Inc.',
      signature_status: 'signed',
      hosted_services: [],
      is_protected: false,
      download_bytes_sec: osc(380_000, 140_000, 2.8),
      upload_bytes_sec: osc(290_000, 110_000, 3.1),
      total_download_bytes: 940_000_000 + t * 240_000,
      total_upload_bytes: 540_000_000 + t * 180_000,
      connection_count: 9,
      is_exclusive_target: false,
      is_blocked: false,
      has_rules: false,
      active_tcp_connections: 6,
      active_udp_endpoints: 3,
    },
    {
      pid: 11204,
      creation_time: 1006,
      name: 'Code.exe',
      exe_path: 'C:\\Users\\User\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
      display_name: 'Visual Studio Code',
      publisher: 'Microsoft Corporation',
      signature_status: 'microsoft',
      hosted_services: [],
      is_protected: false,
      download_bytes_sec: osc(145_000, 85_000, 3.9),
      upload_bytes_sec: osc(62_000, 31_000, 4.2),
      total_download_bytes: 420_000_000 + t * 80_000,
      total_upload_bytes: 165_000_000 + t * 40_000,
      connection_count: 7,
      is_exclusive_target: false,
      is_blocked: false,
      has_rules: false,
      active_tcp_connections: 7,
      active_udp_endpoints: 0,
    },
    {
      pid: 16720,
      creation_time: 1007,
      name: 'Spotify.exe',
      exe_path: 'C:\\Users\\User\\AppData\\Roaming\\Spotify\\Spotify.exe',
      display_name: 'Spotify',
      publisher: 'Spotify AB',
      signature_status: 'signed',
      hosted_services: [],
      is_protected: false,
      download_bytes_sec: osc(210_000, 120_000, 5.0),
      upload_bytes_sec: osc(24_000, 12_000, 5.4),
      total_download_bytes: 610_000_000 + t * 110_000,
      total_upload_bytes: 45_000_000 + t * 10_000,
      connection_count: 5,
      is_exclusive_target: false,
      is_blocked: false,
      has_rules: false,
      active_tcp_connections: 5,
      active_udp_endpoints: 0,
    },
    {
      pid: 2040,
      creation_time: 1008,
      name: 'svchost.exe',
      exe_path: 'C:\\Windows\\System32\\svchost.exe',
      display_name: 'DNS Client (svchost)',
      publisher: 'Microsoft Windows',
      signature_status: 'microsoft',
      hosted_services: ['DNS Client (Dnscache)'],
      is_protected: true,
      download_bytes_sec: osc(2_400, 1_100, 1.1),
      upload_bytes_sec: osc(1_600, 700, 1.5),
      total_download_bytes: 14_200_000 + t * 1_800,
      total_upload_bytes: 9_800_000 + t * 1_200,
      connection_count: 3,
      is_exclusive_target: false,
      is_blocked: false,
      has_rules: false,
      active_tcp_connections: 0,
      active_udp_endpoints: 3,
    },
  ];

  const exActive = mockState.exclusive.is_active;
  const exPath = (mockState.exclusive.target_exe_path || '').toLowerCase();
  const exemptionsLower = [
    ...mockState.exclusive.allowed_exemptions,
    ...(mockState.settings.exclusive_exemptions || []),
  ].map((s) => s.toLowerCase());

  return raw
    .filter((p) => !mockState.terminatedPids.has(p.pid))
    .map((p) => {
      const lowerPath = p.exe_path.toLowerCase();
      const lowerName = p.name.toLowerCase();
      const isTarget = exActive && exPath === lowerPath;
      const isExempt =
        p.is_protected ||
        exemptionsLower.some((ex) => lowerPath === ex || lowerName === ex || lowerPath.endsWith(`\\${ex}`));
      const isExplicitlyBlocked = mockState.blockedExePaths.has(lowerPath);
      const isBlockedByEx = exActive && !isTarget && !isExempt;
      const blocked = isExplicitlyBlocked || isBlockedByEx;

      // Boost target slightly when in exclusive mode for authentic feel
      const dl = blocked ? 0 : isTarget ? Math.round(p.download_bytes_sec * 1.45) : p.download_bytes_sec;
      const ul = blocked ? 0 : isTarget ? Math.round(p.upload_bytes_sec * 1.25) : p.upload_bytes_sec;

      return {
        ...p,
        download_bytes_sec: dl,
        upload_bytes_sec: ul,
        is_exclusive_target: isTarget,
        is_blocked: isExplicitlyBlocked,
        has_rules: isExplicitlyBlocked,
      };
    });
}

function startMockSpeedTest(customEndpoint?: string): SpeedTestProgress {
  if (mockState.speedTestTimer) {
    clearInterval(mockState.speedTestTimer);
    mockState.speedTestTimer = null;
  }

  const serverName =
    customEndpoint && !customEndpoint.includes('cloudflare')
      ? `Custom Node (${customEndpoint})`
      : 'Cloudflare Edge CDN';

  let step = 0;
  mockState.speedTest = {
    is_running: true,
    phase: 'latency',
    progress_percent: 4,
    ping_ms: 0,
    jitter_ms: 0,
    download_speed_bps: 0,
    upload_speed_bps: 0,
    current_throughput_bps: 0,
    bytes_transferred: 0,
    server_name: serverName,
    error_message: null,
    timestamp: null,
  };
  emitMockSpeedTest(mockState.speedTest);

  mockState.speedTestTimer = setInterval(() => {
    step += 1;
    if (step <= 6) {
      mockState.speedTest = {
        ...mockState.speedTest,
        phase: 'latency',
        progress_percent: Math.round((step / 6) * 18),
        ping_ms: +(15.2 + Math.random() * 2.4).toFixed(1),
        jitter_ms: +(1.6 + Math.random() * 1.1).toFixed(1),
        current_throughput_bps: 0,
      };
    } else if (step <= 24) {
      const k = (step - 6) / 18;
      // Ramp up to ~485 Mbps (60.6 MB/s)
      const bps = Math.round((28_000_000 + Math.sin(k * Math.PI * 0.72) * 34_000_000 + (Math.random() - 0.5) * 3_200_000));
      mockState.speedTest = {
        ...mockState.speedTest,
        phase: 'download',
        progress_percent: Math.round(18 + k * 46),
        current_throughput_bps: bps,
        download_speed_bps: Math.round(bps * 0.96),
        bytes_transferred: mockState.speedTest.bytes_transferred + Math.round(bps * 0.2),
      };
    } else if (step <= 38) {
      const k = (step - 24) / 14;
      // Ramp up to ~162 Mbps (20.25 MB/s)
      const bps = Math.round((11_000_000 + Math.sin(k * Math.PI * 0.78) * 10_500_000 + (Math.random() - 0.5) * 1_400_000));
      mockState.speedTest = {
        ...mockState.speedTest,
        phase: 'upload',
        progress_percent: Math.round(64 + k * 34),
        current_throughput_bps: bps,
        upload_speed_bps: Math.round(bps * 0.97),
        bytes_transferred: mockState.speedTest.bytes_transferred + Math.round(bps * 0.2),
      };
    } else {
      if (mockState.speedTestTimer) {
        clearInterval(mockState.speedTestTimer);
        mockState.speedTestTimer = null;
      }
      mockState.speedTest = {
        ...mockState.speedTest,
        is_running: false,
        phase: 'completed',
        progress_percent: 100,
        current_throughput_bps: 0,
        timestamp: new Date().toISOString(),
      };
    }
    emitMockSpeedTest(mockState.speedTest);
  }, 180);

  return mockState.speedTest;
}

function getFallbackData<T>(cmd: string, args?: Record<string, unknown>): T {
  if (cmd === 'get_telemetry_snapshot') {
    const processes = buildMockProcesses();
    const downBps = processes.reduce((acc, p) => acc + p.download_bytes_sec, 0);
    const upBps = processes.reduce((acc, p) => acc + p.upload_bytes_sec, 0);
    mockState.totalDown += downBps;
    mockState.totalUp += upBps;

    const adapterLabel =
      mockState.settings.selected_adapter && mockState.settings.selected_adapter !== 'Auto-detect active'
        ? mockState.settings.selected_adapter
        : 'Ethernet (Intel I225-V 2.5GbE)';

    const stats: GlobalNetworkStats = {
      download_speed_bps: downBps,
      upload_speed_bps: upBps,
      app_download_bps: downBps,
      app_upload_bps: upBps,
      total_download_bytes: mockState.totalDown,
      total_upload_bytes: mockState.totalUp,
      active_connections: processes.reduce((acc, p) => acc + p.connection_count, 0),
      detected_applications: processes.length,
      adapter_name: adapterLabel,
      adapter_type: 'Ethernet 802.3',
      is_connected: true,
    };

    const filterCount =
      (mockState.exclusive.is_active ? 6 : 0) + mockState.blockedExePaths.size * 2;

    return {
      stats,
      smoothed_download_bps: downBps,
      smoothed_upload_bps: upBps,
      processes,
      exclusive_state: mockState.exclusive,
      service_status: {
        is_running: mockState.serviceRunning,
        is_elevated: true,
        is_service_connected: mockState.serviceRunning,
        exclusive_mode_active: mockState.exclusive.is_active,
        active_filter_count: filterCount,
        version: '3.1.0',
      },
      rules: mockState.rules,
      telemetry_source: mockState.serviceRunning ? 'etw' : 'estats_requires_service_or_admin',
    } as unknown as T;
  }

  if (cmd === 'get_net_health') {
    return mockState.netHealth as unknown as T;
  }

  if (cmd === 'run_net_health_probe') {
    return advanceMockNetHealth(args?.target_host as string | undefined) as unknown as T;
  }

  if (cmd === 'set_telemetry_subscription' || cmd === 'set_app_theme') {
    return true as unknown as T;
  }

  if (cmd === 'save_settings') {
    if (args?.settings) {
      mockState.settings = { ...mockState.settings, ...(args.settings as AppSettings) };
    }
    return true as unknown as T;
  }

  if (cmd === 'get_settings') {
    return { ...mockState.settings } as unknown as T;
  }

  if (cmd === 'get_mica_active') {
    return false as unknown as T;
  }

  if (cmd === 'list_network_adapters') {
    return [
      {
        luid: 1,
        alias: 'Ethernet',
        description: 'Intel(R) Ethernet Controller (3) I225-V',
        adapter_type: 'Ethernet 802.3',
        is_virtual: false,
        is_connected: true,
        in_octets: mockState.totalDown,
        out_octets: mockState.totalUp,
      },
      {
        luid: 2,
        alias: 'Wi-Fi 6E',
        description: 'Intel(R) Wi-Fi 6E AX211 160MHz',
        adapter_type: 'IEEE 802.11',
        is_virtual: false,
        is_connected: false,
        in_octets: 840_000_000,
        out_octets: 210_000_000,
      },
      {
        luid: 3,
        alias: 'vEthernet (WSL)',
        description: 'Hyper-V Virtual Ethernet Adapter',
        adapter_type: 'Ethernet 802.3',
        is_virtual: true,
        is_connected: true,
        in_octets: 42_000_000,
        out_octets: 14_500_000,
      },
    ] as unknown as T;
  }

  if (cmd === 'get_global_network_stats') {
    return getFallbackData<TelemetrySnapshotPayload>('get_telemetry_snapshot').stats as unknown as T;
  }

  if (cmd === 'get_process_network_list') {
    return buildMockProcesses() as unknown as T;
  }

  if (cmd === 'terminate_process') {
    const pid = Number(args?.pid || 0);
    if (pid > 4) mockState.terminatedPids.add(pid);
    return true as unknown as T;
  }

  if (cmd === 'get_exclusive_mode_state') {
    return mockState.exclusive as unknown as T;
  }

  if (cmd === 'enable_exclusive_mode') {
    const targetPid = Number(args?.target_pid || 0);
    const exePath = String(args?.exe_path || '');
    const appName = String(args?.app_name || 'Application');
    const exemptions = (args?.exemptions as string[]) || [];
    mockState.exclusive = {
      is_active: true,
      target_pid: targetPid,
      target_app_name: appName,
      target_exe_path: exePath,
      allowed_exemptions: ['System', 'svchost.exe', 'lsass.exe', 'services.exe', ...exemptions],
      restricted_apps_count: 6,
      allowed_apps_count: 4 + exemptions.length + 1,
      activated_at: new Date().toISOString(),
      last_error: null,
      teardown_report: {
        ipv4_terminated: 19,
        ipv4_failed: 0,
        ipv6_unmanaged: 2,
        ipv6_notice: 'Existing IPv6 sockets remain until natural close; all new IPv6 traffic blocked by WFP ALE.',
      },
    };
    return mockState.exclusive as unknown as T;
  }

  if (cmd === 'disable_exclusive_mode') {
    mockState.exclusive = {
      ...mockState.exclusive,
      is_active: false,
      target_pid: null,
      target_app_name: null,
      target_exe_path: null,
      restricted_apps_count: 0,
      activated_at: null,
      teardown_report: null,
    };
    return mockState.exclusive as unknown as T;
  }

  if (cmd === 'get_rules') {
    return [...mockState.rules] as unknown as T;
  }

  if (cmd === 'save_rule') {
    const rule = args?.rule as NetworkRule;
    if (rule) {
      mockState.rules = [...mockState.rules.filter((r) => r.executable_path.toLowerCase() !== rule.executable_path.toLowerCase()), rule];
      if (rule.enabled && rule.rule_type === 'block') {
        mockState.blockedExePaths.add(rule.executable_path.toLowerCase());
      }
    }
    return rule as unknown as T;
  }

  if (cmd === 'delete_rule') {
    const exePath = String(args?.exe_path || '').toLowerCase();
    const ruleId = String(args?.rule_id || '');
    mockState.blockedExePaths.delete(exePath);
    mockState.rules = mockState.rules.filter(
      (r) => r.id !== ruleId && r.executable_path.toLowerCase() !== exePath
    );
    return true as unknown as T;
  }

  if (cmd === 'emergency_restore') {
    mockState.blockedExePaths.clear();
    mockState.rules = [];
    mockState.exclusive = {
      ...mockState.exclusive,
      is_active: false,
      target_pid: null,
      target_app_name: null,
      target_exe_path: null,
      restricted_apps_count: 0,
      activated_at: null,
      teardown_report: null,
    };
    return true as unknown as T;
  }

  if (cmd === 'get_service_status') {
    return getFallbackData<TelemetrySnapshotPayload>('get_telemetry_snapshot').service_status as unknown as T;
  }

  if (cmd === 'start_bandwidthx_service' || cmd === 'install_or_start_service') {
    mockState.serviceRunning = true;
    return true as unknown as T;
  }

  if (cmd === 'relaunch_elevated') {
    return true as unknown as T;
  }

  if (cmd === 'get_windows_services_list') {
    return mockState.services.map((s) => ({ ...s })) as unknown as T;
  }

  if (cmd === 'start_windows_service') {
    const name = String(args?.service_name || '');
    mockState.services = mockState.services.map((s) =>
      s.service_name === name
        ? { ...s, status: 'Running', pid: s.pid || Math.floor(4000 + Math.random() * 5000), can_start: false, can_stop: true, can_restart: true }
        : s
    );
    return true as unknown as T;
  }

  if (cmd === 'stop_windows_service') {
    const name = String(args?.service_name || '');
    mockState.services = mockState.services.map((s) =>
      s.service_name === name
        ? { ...s, status: 'Stopped', pid: null, can_start: true, can_stop: false, can_restart: false }
        : s
    );
    return true as unknown as T;
  }

  if (cmd === 'restart_windows_service') {
    const name = String(args?.service_name || '');
    mockState.services = mockState.services.map((s) =>
      s.service_name === name
        ? { ...s, status: 'Running', pid: Math.floor(4000 + Math.random() * 5000), can_start: false, can_stop: true, can_restart: true }
        : s
    );
    return true as unknown as T;
  }

  if (cmd === 'start_speed_test') {
    return startMockSpeedTest(args?.custom_endpoint as string | undefined) as unknown as T;
  }

  if (cmd === 'get_speed_test_progress') {
    return { ...mockState.speedTest } as unknown as T;
  }

  if (cmd === 'cancel_speed_test') {
    if (mockState.speedTestTimer) {
      clearInterval(mockState.speedTestTimer);
      mockState.speedTestTimer = null;
    }
    mockState.speedTest = {
      ...mockState.speedTest,
      is_running: false,
      phase: 'cancelled',
      current_throughput_bps: 0,
    };
    emitMockSpeedTest(mockState.speedTest);
    return true as unknown as T;
  }

  if (cmd === 'get_analytics') {
    if (mockState.analyticsCleared) return [] as unknown as T;
    const range = String(args?.range || 'daily');
    const mult = range === 'hourly' ? 0.14 : range === 'daily' ? 1 : range === 'weekly' ? 5.8 : 22.4;
    const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const records: AnalyticsRecord[] = [
      {
        app_name: 'Steam Client',
        executable_path: 'C:\\Program Files (x86)\\Steam\\steam.exe',
        bytes_downloaded: Math.round(11_420_000_000 * mult),
        bytes_uploaded: Math.round(420_000_000 * mult),
        timestamp: nowStr,
      },
      {
        app_name: 'Google Chrome',
        executable_path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        bytes_downloaded: Math.round(4_700_000_000 * mult),
        bytes_uploaded: Math.round(802_000_000 * mult),
        timestamp: nowStr,
      },
      {
        app_name: 'OBS Studio',
        executable_path: 'C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe',
        bytes_downloaded: Math.round(190_000_000 * mult),
        bytes_uploaded: Math.round(1_840_000_000 * mult),
        timestamp: nowStr,
      },
      {
        app_name: 'Discord',
        executable_path: 'C:\\Users\\User\\AppData\\Local\\Discord\\app-1.0.9168\\Discord.exe',
        bytes_downloaded: Math.round(940_000_000 * mult),
        bytes_uploaded: Math.round(540_000_000 * mult),
        timestamp: nowStr,
      },
      {
        app_name: 'Spotify',
        executable_path: 'C:\\Users\\User\\AppData\\Roaming\\Spotify\\Spotify.exe',
        bytes_downloaded: Math.round(610_000_000 * mult),
        bytes_uploaded: Math.round(45_000_000 * mult),
        timestamp: nowStr,
      },
      {
        app_name: 'Visual Studio Code',
        executable_path: 'C:\\Users\\User\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
        bytes_downloaded: Math.round(420_000_000 * mult),
        bytes_uploaded: Math.round(165_000_000 * mult),
        timestamp: nowStr,
      },
    ];
    return records as unknown as T;
  }

  if (cmd === 'export_analytics_csv') {
    const records = getFallbackData<AnalyticsRecord[]>('get_analytics', args);
    const lines = ['Application,ExecutablePath,BytesDownloaded,BytesUploaded,Timestamp'];
    for (const r of records) {
      lines.push(
        `"${r.app_name.replace(/"/g, '""')}","${r.executable_path.replace(/"/g, '""')}",${r.bytes_downloaded},${r.bytes_uploaded},"${r.timestamp}"`
      );
    }
    return (lines.join('\n') + '\n') as unknown as T;
  }

  if (cmd === 'reset_database') {
    mockState.analyticsCleared = true;
    return true as unknown as T;
  }

  return {} as unknown as T;
}
