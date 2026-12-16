export type PageType =
  | 'network'
  | 'applications'
  | 'exclusive'
  | 'analytics'
  | 'services'
  | 'settings';

export type RuleType =
  | 'allow'
  | 'block'
  | 'exclusive_exemption';

export type Direction = 'inbound' | 'outbound' | 'both';

export interface NetworkRule {
  id: string;
  app_name: string;
  executable_path: string;
  rule_type: RuleType;
  direction: Direction;
  limit_bytes_per_sec?: number | null;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export type SignatureStatus = 'microsoft' | 'signed' | 'unsigned' | 'unknown';

export interface ProcessNetworkInfo {
  pid: number;
  creation_time?: number;
  name: string;
  exe_path: string;
  display_name?: string;
  publisher?: string | null;
  signature_status?: SignatureStatus;
  icon_data_url?: string | null;
  hosted_services?: string[];
  package_name?: string | null;
  is_protected?: boolean;
  download_bytes_sec: number;
  upload_bytes_sec: number;
  total_download_bytes: number;
  total_upload_bytes: number;
  connection_count: number;
  is_exclusive_target: boolean;
  is_blocked: boolean;
  has_rules: boolean;
  active_tcp_connections: number;
  active_udp_endpoints: number;
  icon?: string;
}

export interface ApplicationGroup {
  groupKey: string;
  displayName: string;
  rawName: string;
  exePath: string;
  publisher: string | null;
  signatureStatus: SignatureStatus;
  iconDataUrl: string | null;
  hostedServices: string[];
  packageName: string | null;
  isProtected: boolean;
  isBlocked: boolean;
  isExclusiveTarget: boolean;
  downloadBytesSec: number;
  uploadBytesSec: number;
  totalDownloadBytes: number;
  totalUploadBytes: number;
  connectionCount: number;
  activeTcpConnections: number;
  activeUdpEndpoints: number;
  processes: ProcessNetworkInfo[];
  primaryProcess: ProcessNetworkInfo;
}

export interface GlobalNetworkStats {
  download_speed_bps: number;
  upload_speed_bps: number;
  app_download_bps?: number;
  app_upload_bps?: number;
  total_download_bytes: number;
  total_upload_bytes: number;
  active_connections: number;
  detected_applications: number;
  adapter_name: string;
  adapter_type: string;
  is_connected: boolean;
}

export interface TeardownReport {
  ipv4_terminated: number;
  ipv4_failed: number;
  ipv6_unmanaged: number;
  ipv6_notice: string;
}

export interface ExclusiveModeState {
  is_active: boolean;
  target_pid: number | null;
  target_creation_time?: number | null;
  target_app_name: string | null;
  target_exe_path: string | null;
  allowed_exemptions: string[];
  restricted_apps_count: number;
  allowed_apps_count: number;
  activated_at: string | null;
  last_error: string | null;
  teardown_report?: TeardownReport | null;
}

export interface NetworkAdapterInfo {
  luid: number;
  alias: string;
  description: string;
  adapter_type: string;
  is_virtual: boolean;
  is_connected: boolean;
  in_octets: number;
  out_octets: number;
}

export interface TelemetrySnapshotPayload {
  stats: GlobalNetworkStats;
  smoothed_download_bps: number;
  smoothed_upload_bps: number;
  processes: ProcessNetworkInfo[];
  exclusive_state: ExclusiveModeState;
  service_status: ServiceStatus;
  rules: NetworkRule[];
  telemetry_source: string;
}

export interface ServiceStatus {
  is_running: boolean;
  is_elevated: boolean;
  is_service_connected: boolean;
  exclusive_mode_active: boolean;
  active_filter_count: number;
  version: string;
}

export interface TrafficHistoryPoint {
  time: string;
  download: number;
  upload: number;
  rawDownload: number;
  rawUpload: number;
}

export type NetHealthStatus = 'online' | 'degraded' | 'offline' | 'probing';

export interface NetHealthSample {
  timestamp: string;
  ping_ms: number | null;
  dns_ms: number | null;
  ok: boolean;
}

export interface NetHealthSnapshot {
  status: NetHealthStatus;
  target_host: string;
  ping_ms: number | null;
  jitter_ms: number | null;
  packet_loss_pct: number;
  dns_ms: number | null;
  uptime_pct: number;
  last_checked: string | null;
  history: NetHealthSample[];
}

export interface AnalyticsRecord {
  id?: number;
  app_name: string;
  executable_path: string;
  bytes_downloaded: number;
  bytes_uploaded: number;
  timestamp: string;
}

export interface AppSettings {
  start_with_windows: boolean;
  start_minimized: boolean;
  monitoring_interval_ms: number;
  speed_test_endpoint?: string;
  data_retention_days: number;
  selected_adapter: string;
  notifications_enabled: boolean;
  theme: string;
  fail_safe_timeout_seconds: number;
  exclusive_exemptions?: string[];
}

export interface SpeedTestProgress {
  is_running: boolean;
  phase: 'idle' | 'latency' | 'download' | 'upload' | 'completed' | 'cancelled' | 'error';
  progress_percent: number;
  ping_ms: number;
  jitter_ms: number;
  download_speed_bps: number;
  upload_speed_bps: number;
  current_throughput_bps: number;
  bytes_transferred: number;
  server_name: string;
  error_message?: string | null;
  timestamp?: string | null;
}

export type ServiceSafetyClassification = 'Protected' | 'System' | 'User' | 'Unknown';

export interface WindowsServiceInfo {
  service_name: string;
  display_name: string;
  pid: number | null;
  exe_path: string | null;
  status: string;
  startup_type: string;
  description: string;
  classification: ServiceSafetyClassification;
  can_stop: boolean;
  can_start: boolean;
  can_restart: boolean;
}
