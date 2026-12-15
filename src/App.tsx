import { useState, useEffect, useCallback, useRef } from 'react';
import {
  PageType,
  GlobalNetworkStats,
  ProcessNetworkInfo,
  ExclusiveModeState,
  ServiceStatus,
  NetworkRule,
  AppSettings,
  TrafficHistoryPoint,
  TelemetrySnapshotPayload,
} from './types';
import { api, isTauriEnvironment } from './services/api';
import { formatSpeedWithHysteresis } from './utils/format';
import { Header } from './components/layout/Header';
import { Sidebar } from './components/layout/Sidebar';
import { StatusBar } from './components/layout/StatusBar';
import { NetworkPage } from './components/dashboard/NetworkPage';
import { ApplicationsPage } from './components/applications/ApplicationsPage';
import { WindowsServicesPage } from './components/services/WindowsServicesPage';
import { ExclusiveModePage } from './components/exclusive/ExclusiveModePage';
import { SettingsPage } from './components/settings/SettingsPage';

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'Operation failed';
}

export function App() {
  const [currentPage, setCurrentPage] = useState<PageType>('network');
  const [isMonitoring, setIsMonitoring] = useState(
    () => typeof document === 'undefined' || document.visibilityState === 'visible'
  );
  const downUnitRef = useRef(-1);
  const upUnitRef = useRef(-1);
  const [notification, setNotification] = useState<string | null>(null);
  const [micaActive, setMicaActive] = useState(false);

  const [stats, setStats] = useState<GlobalNetworkStats>({
    download_speed_bps: 0,
    upload_speed_bps: 0,
    total_download_bytes: 0,
    total_upload_bytes: 0,
    active_connections: 0,
    detected_applications: 0,
    adapter_name: 'Detecting network adapter...',
    adapter_type: 'Unknown',
    is_connected: false,
  });

  const [smoothedSpeeds, setSmoothedSpeeds] = useState({
    down: 0,
    up: 0,
    downUnitIndex: -1,
    upUnitIndex: -1,
  });
  const [telemetrySource, setTelemetrySource] = useState<string>('estats');
  const [processes, setProcesses] = useState<ProcessNetworkInfo[]>([]);
  const [exclusiveState, setExclusiveState] = useState<ExclusiveModeState>({
    is_active: false,
    target_pid: null,
    target_app_name: null,
    target_exe_path: null,
    allowed_exemptions: ['svchost.exe', 'System', 'lsass.exe', 'services.exe'],
    restricted_apps_count: 0,
    allowed_apps_count: 0,
    activated_at: null,
    last_error: null,
    teardown_report: null,
  });

  const [serviceStatus, setServiceStatus] = useState<ServiceStatus>({
    is_running: false,
    is_elevated: false,
    is_service_connected: false,
    exclusive_mode_active: false,
    active_filter_count: 0,
    version: '3.0.0',
  });

  const [rules, setRules] = useState<NetworkRule[]>([]);
  const [settings, setSettings] = useState<AppSettings>({
    start_with_windows: false,
    start_minimized: false,
    monitoring_interval_ms: 1000,
    speed_test_endpoint: 'https://speed.cloudflare.com',
    data_retention_days: 30,
    selected_adapter: 'Auto-detect active',
    notifications_enabled: true,
    theme: 'system',
    fail_safe_timeout_seconds: 30,
    exclusive_exemptions: [],
  });

  const [history, setHistory] = useState<TrafficHistoryPoint[]>(() => {
    const initial: TrafficHistoryPoint[] = [];
    const now = new Date();
    for (let i = 59; i >= 0; i--) {
      const t = new Date(now.getTime() - i * 1000);
      initial.push({
        time: t.toTimeString().split(' ')[0],
        download: 0,
        upload: 0,
        rawDownload: 0,
        rawUpload: 0,
      });
    }
    return initial;
  });

  // Apply light / dark / system theme + Mica flag to document root
  useEffect(() => {
    const root = document.documentElement;
    const media = window.matchMedia('(prefers-color-scheme: dark)');

    const applyTheme = () => {
      const mode = settings.theme;
      const resolved =
        mode === 'light' || mode === 'dark' ? mode : media.matches ? 'dark' : 'light';
      root.setAttribute('data-theme', resolved);
    };

    applyTheme();
    api.setAppTheme(settings.theme).catch(() => {});
    media.addEventListener('change', applyTheme);
    return () => media.removeEventListener('change', applyTheme);
  }, [settings.theme]);

  useEffect(() => {
    api
      .getMicaActive()
      .then((active) => {
        setMicaActive(active);
        document.documentElement.setAttribute('data-mica', active ? 'true' : 'false');
      })
      .catch(() => {
        document.documentElement.setAttribute('data-mica', 'false');
      });
  }, []);

  const showNotification = useCallback((msg: string) => {
    setNotification(msg);
    setTimeout(() => setNotification(null), 4000);
  }, []);

  const applySnapshot = useCallback((payload: TelemetrySnapshotPayload) => {
    setStats(payload.stats);
    const nextDownFmt = formatSpeedWithHysteresis(
      payload.smoothed_download_bps,
      downUnitRef.current
    );
    downUnitRef.current = nextDownFmt.unitIndex;
    const nextUpFmt = formatSpeedWithHysteresis(
      payload.smoothed_upload_bps,
      upUnitRef.current
    );
    upUnitRef.current = nextUpFmt.unitIndex;
    setSmoothedSpeeds({
      down: payload.smoothed_download_bps,
      up: payload.smoothed_upload_bps,
      downUnitIndex: nextDownFmt.unitIndex,
      upUnitIndex: nextUpFmt.unitIndex,
    });
    setTelemetrySource(payload.telemetry_source || 'estats');
    setProcesses(payload.processes);
    setExclusiveState(payload.exclusive_state);
    setServiceStatus(payload.service_status);
    setRules(payload.rules);

    const timeStr = new Date().toTimeString().split(' ')[0];
    setHistory((prev) => [
      ...prev.slice(1),
      {
        time: timeStr,
        download: payload.stats.download_speed_bps,
        upload: payload.stats.upload_speed_bps,
        rawDownload: payload.stats.download_speed_bps,
        rawUpload: payload.stats.upload_speed_bps,
      },
    ]);
  }, []);

  const refreshTelemetry = useCallback(async () => {
    try {
      const snapshot = await api.getTelemetrySnapshot();
      applySnapshot(snapshot);
    } catch (err) {
      console.error('Error fetching telemetry:', err);
    }
  }, [applySnapshot]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let fallbackTimer: ReturnType<typeof setInterval> | undefined;
    let active = true;

    const handleVisibilityChange = () => {
      const visible = document.visibilityState === 'visible';
      setIsMonitoring(visible);
      api.setTelemetrySubscription(true, visible).catch(console.error);
    };

    void api.getTelemetrySnapshot().then(applySnapshot).catch(console.error);
    api
      .setTelemetrySubscription(true, document.visibilityState === 'visible')
      .catch(console.error);

    document.addEventListener('visibilitychange', handleVisibilityChange);

    if (isTauriEnvironment()) {
      api
        .subscribeTelemetry((payload) => {
          if (active && document.visibilityState === 'visible') {
            applySnapshot(payload);
          }
        })
        .then((fn) => {
          if (active) {
            unlisten = fn;
          } else {
            fn();
          }
        });
    } else {
      fallbackTimer = setInterval(() => {
        if (document.visibilityState === 'visible') {
          refreshTelemetry();
        }
      }, settings.monitoring_interval_ms || 1000);
    }

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      api.setTelemetrySubscription(false, false).catch(() => {});
      if (unlisten) unlisten();
      if (fallbackTimer) clearInterval(fallbackTimer);
    };
  }, [applySnapshot, refreshTelemetry, settings.monitoring_interval_ms]);

  useEffect(() => {
    api.getSettings().then(setSettings).catch(console.error);
  }, []);

  const handleToggleBlock = useCallback(
    async (proc: ProcessNetworkInfo) => {
      try {
        if (proc.is_blocked) {
          await api.deleteRule(`block-${proc.name}`, proc.exe_path);
          showNotification(`Unblocked network access for ${proc.display_name || proc.name}`);
        } else {
          const rule: NetworkRule = {
            id: `block-${Date.now()}`,
            app_name: proc.display_name || proc.name,
            executable_path: proc.exe_path,
            rule_type: 'block',
            direction: 'both',
            limit_bytes_per_sec: null,
            enabled: true,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          await api.saveRule(rule);
          showNotification(`Blocked network access for ${proc.display_name || proc.name}`);
        }
        refreshTelemetry();
      } catch (err: unknown) {
        showNotification(`Enforcement error: ${getErrorMessage(err)}`);
      }
    },
    [refreshTelemetry, showNotification]
  );

  const handleToggleExclusive = useCallback(
    async (
      targetPid?: number,
      exePath?: string,
      appName?: string,
      creationTime?: number,
      exemptions?: string[]
    ) => {
      try {
        if (exclusiveState.is_active) {
          const res = await api.disableExclusiveMode();
          setExclusiveState(res);
          showNotification('Exclusive Mode disabled. Normal network access restored.');
        } else if (targetPid && exePath && appName) {
          const res = await api.enableExclusiveMode(
            targetPid,
            exePath,
            appName,
            creationTime,
            exemptions ?? settings.exclusive_exemptions ?? []
          );
          setExclusiveState(res);
          showNotification(`Exclusive Mode active for ${appName}.`);
        }
        refreshTelemetry();
      } catch (err: unknown) {
        showNotification(`Exclusive Mode error: ${getErrorMessage(err)}`);
      }
    },
    [exclusiveState.is_active, refreshTelemetry, settings.exclusive_exemptions, showNotification]
  );

  const handleUpdateExemptions = useCallback(
    (exemptions: string[]) => {
      const next = { ...settings, exclusive_exemptions: exemptions };
      setSettings(next);
      api.saveSettings(next).catch(console.error);
    },
    [settings]
  );

  const handleEmergencyRestore = useCallback(async () => {
    try {
      await api.emergencyRestore();
      showNotification('Emergency Restore complete: all BandwidthX WFP filters removed.');
      refreshTelemetry();
    } catch (err: unknown) {
      showNotification(`Restore error: ${getErrorMessage(err)}`);
    }
  }, [refreshTelemetry, showNotification]);

  const handleStartService = useCallback(async () => {
    try {
      await api.startBandwidthXService();
      showNotification('BandwidthX Enforcement Service started.');
      refreshTelemetry();
    } catch (err: unknown) {
      showNotification(`Could not start service: ${getErrorMessage(err)}`);
    }
  }, [refreshTelemetry, showNotification]);

  const handleRepairService = useCallback(async () => {
    try {
      await api.repairBandwidthXService();
      showNotification('BandwidthX Enforcement Service restarted and repaired.');
      refreshTelemetry();
    } catch (err: unknown) {
      showNotification(`Could not repair service: ${getErrorMessage(err)}`);
    }
  }, [refreshTelemetry, showNotification]);

  const handleElevateSession = useCallback(async () => {
    try {
      await api.relaunchElevated();
    } catch (err: unknown) {
      showNotification(`Elevation cancelled: ${getErrorMessage(err)}`);
    }
  }, [showNotification]);

  const blockedCount = processes.filter((p) => p.is_blocked).length;

  return (
    <div className="flex flex-col h-screen w-screen bg-background text-content-primary overflow-hidden font-sans">
      {notification && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-14 right-4 z-50 fluent-card text-content-primary px-3.5 py-2 rounded-md shadow-lg text-xs font-medium flex items-center space-x-2 border-accent"
        >
          <span className="w-2 h-2 rounded-full bg-accent"></span>
          <span>{notification}</span>
        </div>
      )}

      <Header
        stats={stats}
        exclusiveState={exclusiveState}
        serviceStatus={serviceStatus}
        onEmergencyRestore={handleEmergencyRestore}
        onRefresh={refreshTelemetry}
        onNavigate={setCurrentPage}
      />

      <div className="flex flex-1 overflow-hidden">
        <Sidebar
          currentPage={currentPage}
          onNavigate={setCurrentPage}
          exclusiveActive={exclusiveState.is_active}
          blockedCount={blockedCount}
        />

        <main className="flex-1 overflow-y-auto p-5 bg-background">
          {serviceStatus.version_mismatch && (
            <div
              role="alert"
              className="mb-4 max-w-6xl mx-auto px-4 py-2.5 rounded-md bg-status-danger/10 border border-status-danger/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
            >
              <div className="text-content-primary">
                <span className="font-semibold text-status-danger">
                  Service Version / IPC Mismatch:
                </span>{' '}
                <span className="text-content-secondary">
                  {serviceStatus.mismatch_reason ||
                    `Installed service (v${serviceStatus.version}) does not match the desktop app protocol.`}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {!serviceStatus.is_elevated && (
                  <button
                    type="button"
                    onClick={handleElevateSession}
                    className="px-3 py-1.5 rounded-md bg-surface-tertiary hover:bg-accent hover:text-accent-fg border border-border-subtle text-content-primary font-semibold text-xs transition-colors"
                  >
                    Elevate Session
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleRepairService}
                  className="px-3 py-1.5 rounded-md bg-status-danger hover:opacity-90 text-white font-semibold text-xs"
                >
                  Restart / Repair Service
                </button>
              </div>
            </div>
          )}
          {!serviceStatus.is_running && !serviceStatus.version_mismatch && (
            <div
              role="alert"
              className="mb-4 max-w-6xl mx-auto px-4 py-2.5 rounded-md bg-status-warning/10 border border-status-warning/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
            >
              <div className="text-content-primary">
                <span className="font-semibold">BandwidthX Service is offline.</span>{' '}
                <span className="text-content-secondary">
                  WFP enforcement and ETW kernel telemetry are unavailable until the service starts.
                </span>
              </div>
              <button
                type="button"
                onClick={handleStartService}
                className="px-3 py-1.5 rounded-md bg-accent hover:bg-accent-hover text-accent-fg font-semibold text-xs shrink-0"
              >
                Start Service
              </button>
            </div>
          )}
          {!serviceStatus.is_elevated && (
            <div
              role="status"
              className="mb-4 max-w-6xl mx-auto px-4 py-2 rounded-md bg-surface-secondary border border-border-subtle flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
            >
              <div className="text-content-secondary">
                <span className="font-semibold text-content-primary">Standard User Mode</span> — Live monitoring &amp; ETW telemetry are active. Firewall blocking, Exclusive Mode, process termination, and service controls require UAC elevation.
              </div>
              <button
                type="button"
                onClick={handleElevateSession}
                className="px-3 py-1 rounded-md bg-surface-tertiary hover:bg-accent hover:text-accent-fg border border-border-subtle text-content-primary font-semibold text-xs shrink-0 transition-colors"
              >
                Elevate Session
              </button>
            </div>
          )}
          {(currentPage === 'network' ||
            currentPage === 'overview' ||
            currentPage === 'analytics') && (
            <NetworkPage
              stats={stats}
              smoothedDownloadBps={smoothedSpeeds.down}
              smoothedUploadBps={smoothedSpeeds.up}
              downUnitIndex={smoothedSpeeds.downUnitIndex}
              upUnitIndex={smoothedSpeeds.upUnitIndex}
              history={history}
              speedTestEndpoint={settings.speed_test_endpoint}
            />
          )}

          {(currentPage === 'applications' || currentPage === 'rules') && (
            <ApplicationsPage
              processes={processes}
              rules={rules}
              telemetrySource={telemetrySource}
              onToggleBlock={handleToggleBlock}
              onSelectExclusive={() => {
                setCurrentPage('exclusive');
              }}
              onRefresh={refreshTelemetry}
              onNotification={showNotification}
            />
          )}

          {currentPage === 'services' && (
            <WindowsServicesPage onNotification={showNotification} />
          )}

          {currentPage === 'exclusive' && (
            <ExclusiveModePage
              exclusiveState={exclusiveState}
              serviceStatus={serviceStatus}
              processes={processes}
              customExemptions={settings.exclusive_exemptions ?? []}
              onUpdateExemptions={handleUpdateExemptions}
              onToggleExclusive={handleToggleExclusive}
              onEmergencyRestore={handleEmergencyRestore}
            />
          )}

          {currentPage === 'settings' && (
            <SettingsPage
              settings={settings}
              serviceStatus={serviceStatus}
              micaActive={micaActive}
              onUpdateSettings={(newSettings) => {
                setSettings(newSettings);
                api.saveSettings(newSettings);
              }}
              onEmergencyRestore={handleEmergencyRestore}
              onResetDatabase={() => {
                showNotification('Database reset.');
              }}
              onNotification={showNotification}
            />
          )}
        </main>
      </div>

      <StatusBar
        stats={stats}
        serviceStatus={serviceStatus}
        isMonitoring={isMonitoring}
      />
    </div>
  );
}

export default App;
