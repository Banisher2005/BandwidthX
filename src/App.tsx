import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApplicationGroup,
  AppSettings,
  ExclusiveModeState,
  GlobalNetworkStats,
  NetHealthSnapshot,
  NetworkRule,
  PageType,
  ProcessNetworkInfo,
  ServiceStatus,
  TelemetrySnapshotPayload,
  TrafficHistoryPoint,
} from './types';
import { api, isTauriEnvironment } from './services/api';
import { formatSpeedWithHysteresis } from './utils/format';
import { groupProcessesByApp } from './utils/grouping';
import { InteractiveBg } from './components/ui/InteractiveBg';
import { SplashLoader } from './components/ui/SplashLoader';
import { ConfirmModal } from './components/ui/ConfirmModal';
import { Topbar } from './components/layout/Topbar';
import { NetworkPage } from './components/dashboard/NetworkPage';
import { ApplicationsPage } from './components/applications/ApplicationsPage';
import { ExclusiveModePage } from './components/exclusive/ExclusiveModePage';
import { AnalyticsPage } from './components/analytics/AnalyticsPage';
import { WindowsServicesPage } from './components/services/WindowsServicesPage';
import { SettingsPage } from './components/settings/SettingsPage';

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'Operation failed';
}

export function App() {
  const [currentPage, setCurrentPage] = useState<PageType>('network');
  const [preselectedExclusiveExe, setPreselectedExclusiveExe] = useState<string | null>(null);
  const downUnitRef = useRef(-1);
  const upUnitRef = useRef(-1);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [notification, setNotification] = useState<string | null>(null);
  const [micaActive, setMicaActive] = useState(false);
  const [resolvedTheme, setResolvedTheme] = useState<'dark' | 'light'>('dark');
  const [serviceActionBusy, setServiceActionBusy] = useState(false);
  const [probingHealth, setProbingHealth] = useState(false);
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);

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
  const [telemetrySource, setTelemetrySource] = useState<string>('etw');
  const [processes, setProcesses] = useState<ProcessNetworkInfo[]>([]);
  const [exclusiveState, setExclusiveState] = useState<ExclusiveModeState>({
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
  });

  const [serviceStatus, setServiceStatus] = useState<ServiceStatus>({
    is_running: false,
    is_elevated: false,
    is_service_connected: false,
    exclusive_mode_active: false,
    active_filter_count: 0,
    version: '3.1.0',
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
    theme: 'dark',
    fail_safe_timeout_seconds: 30,
    exclusive_exemptions: [],
  });

  const [netHealth, setNetHealth] = useState<NetHealthSnapshot>({
    status: 'probing',
    target_host: '1.1.1.1',
    ping_ms: null,
    jitter_ms: null,
    packet_loss_pct: 0,
    dns_ms: null,
    uptime_pct: 100,
    last_checked: null,
    history: [],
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

  // Clean race-free notification toast
  const showNotification = useCallback(
    (msg: string) => {
      if (!settings.notifications_enabled && !msg.toLowerCase().includes('error')) {
        return;
      }
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
      setNotification(msg);
      toastTimerRef.current = setTimeout(() => {
        setNotification(null);
        toastTimerRef.current = null;
      }, 4200);
    },
    [settings.notifications_enabled]
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Theme resolution (dark default) + Tauri window theme sync
  useEffect(() => {
    const root = document.documentElement;
    const media = window.matchMedia('(prefers-color-scheme: dark)');

    const applyTheme = () => {
      const mode = settings.theme || 'dark';
      const resolved: 'dark' | 'light' =
        mode === 'light' || mode === 'dark' ? mode : media.matches ? 'dark' : 'light';
      root.setAttribute('data-theme', resolved);
      setResolvedTheme(resolved);
    };

    applyTheme();
    api.setAppTheme(settings.theme || 'dark').catch(() => {});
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

  // Telemetry subscription lifecycle
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let fallbackTimer: ReturnType<typeof setInterval> | undefined;
    let active = true;

    const handleVisibilityChange = () => {
      const visible = document.visibilityState === 'visible';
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
          if (active) unlisten = fn;
          else fn();
        });
    } else {
      fallbackTimer = setInterval(() => {
        if (document.visibilityState === 'visible') {
          void refreshTelemetry();
        }
      }, settings.monitoring_interval_ms || 1000);
    }

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      api.setTelemetrySubscription(false, false).catch(() => {});
      unlisten?.();
      if (fallbackTimer) clearInterval(fallbackTimer);
    };
  }, [applySnapshot, refreshTelemetry, settings.monitoring_interval_ms]);

  // Live Net Health subscription & background probe loop
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let active = true;
    let mockProbeTimer: ReturnType<typeof setInterval> | undefined;

    void api
      .getNetHealth()
      .then((snap) => {
        if (active && snap) setNetHealth(snap);
      })
      .catch(() => {});

    api
      .subscribeNetHealth((snap) => {
        if (active && snap) setNetHealth(snap);
      })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});

    if (!isTauriEnvironment()) {
      mockProbeTimer = setInterval(() => {
        if (document.visibilityState === 'visible') {
          void api.runNetHealthProbe().then((snap) => {
            if (active && snap) setNetHealth(snap);
          });
        }
      }, 4500);
    }

    return () => {
      active = false;
      unlisten?.();
      if (mockProbeTimer) clearInterval(mockProbeTimer);
    };
  }, []);

  // Load persisted settings
  useEffect(() => {
    api
      .getSettings()
      .then((loaded) => {
        if (loaded && typeof loaded === 'object') {
          setSettings((prev) => ({
            ...prev,
            ...loaded,
            theme: loaded.theme || 'dark',
          }));
        }
      })
      .catch(console.error);
  }, []);

  const handleRunHealthProbe = useCallback(async () => {
    setProbingHealth(true);
    try {
      const snap = await api.runNetHealthProbe();
      if (snap) setNetHealth(snap);
    } catch (err: unknown) {
      showNotification(`Probe error: ${getErrorMessage(err)}`);
    } finally {
      setProbingHealth(false);
    }
  }, [showNotification]);

  const handleUpdateSettings = useCallback(async (next: AppSettings) => {
    setSettings(next);
    await api.saveSettings(next);
  }, []);

  const handleToggleTheme = useCallback(() => {
    const nextTheme = resolvedTheme === 'dark' ? 'light' : 'dark';
    const next = { ...settings, theme: nextTheme };
    setSettings(next);
    api.saveSettings(next).catch(console.error);
  }, [resolvedTheme, settings]);

  const handleSelectAdapter = useCallback(
    (adapter: string) => {
      const next = { ...settings, selected_adapter: adapter };
      setSettings(next);
      api.saveSettings(next).catch(console.error);
      showNotification(`Switched telemetry adapter to ${adapter}.`);
      void refreshTelemetry();
    },
    [settings, showNotification, refreshTelemetry]
  );

  const handleToggleBlock = useCallback(
    async (proc: ProcessNetworkInfo) => {
      try {
        if (proc.is_blocked) {
          const matchingRule = rules.find(
            (r) => r.executable_path.toLowerCase() === proc.exe_path.toLowerCase()
          );
          await api.deleteRule(matchingRule?.id || `block-${proc.name}`, proc.exe_path);
          showNotification(`Unblocked internet access for ${proc.display_name || proc.name}.`);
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
          showNotification(`Blocked internet access for ${proc.display_name || proc.name}.`);
        }
        await refreshTelemetry();
      } catch (err: unknown) {
        showNotification(`Enforcement error: ${getErrorMessage(err)}`);
      }
    },
    [rules, refreshTelemetry, showNotification]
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
          showNotification('Exclusive Focus disengaged. Normal network routing restored.');
        } else if (targetPid && exePath && appName) {
          const res = await api.enableExclusiveMode(
            targetPid,
            exePath,
            appName,
            creationTime,
            exemptions ?? settings.exclusive_exemptions ?? []
          );
          setExclusiveState(res);
          showNotification(`Exclusive Focus engaged for ${appName}.`);
        }
        await refreshTelemetry();
      } catch (err: unknown) {
        showNotification(`Exclusive Focus error: ${getErrorMessage(err)}`);
      }
    },
    [exclusiveState.is_active, refreshTelemetry, settings.exclusive_exemptions, showNotification]
  );

  const handleFocusApp = useCallback((group: ApplicationGroup) => {
    setPreselectedExclusiveExe(group.exePath);
    setCurrentPage('exclusive');
  }, []);

  const handleUpdateExemptions = useCallback(
    (exemptions: string[]) => {
      const next = { ...settings, exclusive_exemptions: exemptions };
      setSettings(next);
      api.saveSettings(next).catch(console.error);
    },
    [settings]
  );

  const executeEmergencyRestore = useCallback(async () => {
    setRestoreBusy(true);
    try {
      await api.emergencyRestore();
      setRestoreConfirmOpen(false);
      showNotification('Emergency Restore complete: all BandwidthX WFP filters cleared.');
      await refreshTelemetry();
    } catch (err: unknown) {
      showNotification(`Restore error: ${getErrorMessage(err)}`);
    } finally {
      setRestoreBusy(false);
    }
  }, [refreshTelemetry, showNotification]);

  const handleStartService = useCallback(async () => {
    setServiceActionBusy(true);
    try {
      await api.installOrStartService();
      showNotification('BandwidthX Enforcement Service started.');
      await refreshTelemetry();
    } catch (err: unknown) {
      showNotification(`Service startup error: ${getErrorMessage(err)}`);
    } finally {
      setServiceActionBusy(false);
    }
  }, [refreshTelemetry, showNotification]);

  const handleElevateSession = useCallback(async () => {
    try {
      await api.relaunchElevated();
    } catch (err: unknown) {
      showNotification(`Elevation cancelled: ${getErrorMessage(err)}`);
    }
  }, [showNotification]);

  const handleResetDatabase = useCallback(async () => {
    try {
      await api.resetDatabase();
      showNotification('Analytics history database cleared.');
    } catch (err: unknown) {
      showNotification(`Database reset error: ${getErrorMessage(err)}`);
    }
  }, [showNotification]);

  const activeAppsCount = useMemo(() => {
    return groupProcessesByApp(processes).filter(
      (g) => g.downloadBytesSec > 0 || g.uploadBytesSec > 0
    ).length;
  }, [processes]);

  const blockedCount = useMemo(
    () => processes.filter((p) => p.is_blocked).length,
    [processes]
  );

  // Smoothly map live throughput (0 -> 25 MB/s+) into shader atmospheric energy (0.08 -> 1.0)
  const bgEnergy = useMemo(() => {
    const combined = smoothedSpeeds.down + smoothedSpeeds.up;
    return Math.min(1, 0.08 + Math.log10(1 + combined / 350_000) / 2.2);
  }, [smoothedSpeeds.down, smoothedSpeeds.up]);

  return (
    <div className="relative flex flex-col h-screen w-screen overflow-hidden font-sans text-content-primary">
      {/* Live WebGL Crimson-Obsidian Packet-Horizon Canvas */}
      <InteractiveBg
        energy={bgEnergy}
        exclusiveActive={exclusiveState.is_active}
        theme={resolvedTheme}
      />

      {/* Brief Glass-Curtain Preloader */}
      <SplashLoader />

      {/* Toast Notification Pill */}
      {notification && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-50 bx-panel px-4 py-2.5 text-xs font-medium text-content-primary flex items-center gap-2.5 border-accent/40 max-w-md"
        >
          <span className="w-2 h-2 rounded-full bg-accent-bright shrink-0" />
          <span className="leading-snug">{notification}</span>
        </div>
      )}

      {/* Single Floating Glass Topbar */}
      <Topbar
        currentPage={currentPage}
        onNavigate={setCurrentPage}
        activeAppsCount={activeAppsCount}
        blockedCount={blockedCount}
        exclusiveState={exclusiveState}
        serviceStatus={serviceStatus}
        netHealth={netHealth}
        resolvedTheme={resolvedTheme}
        serviceActionBusy={serviceActionBusy}
        onToggleTheme={handleToggleTheme}
        onStartService={() => void handleStartService()}
        onEmergencyRestore={() => setRestoreConfirmOpen(true)}
        onQuickProbe={() => void handleRunHealthProbe()}
      />

      {/* Main View Viewport */}
      <main className="relative z-10 flex-1 overflow-y-auto px-4 pt-2 pb-4">
        {/* Compact Privilege Notice (only when non-elevated in Tauri) */}
        {!serviceStatus.is_elevated && isTauriEnvironment() && (
          <div className="max-w-[1400px] mx-auto mb-3 px-4 py-2 rounded-[10px] bx-card flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-content-secondary">
              <strong className="text-content-primary">Standard User Session</strong> — Live
              monitoring active. Firewall rules, Exclusive Focus, and service controls require UAC
              elevation.
            </span>
            <button
              type="button"
              onClick={() => void handleElevateSession()}
              className="px-3 py-1 rounded-[6px] bg-accent/15 hover:bg-accent hover:text-accent-fg border border-accent/35 text-accent-bright font-semibold text-xs transition-colors"
            >
              Elevate Session
            </button>
          </div>
        )}

        {currentPage === 'network' && (
          <NetworkPage
            stats={stats}
            smoothedDownloadBps={smoothedSpeeds.down}
            smoothedUploadBps={smoothedSpeeds.up}
            downUnitIndex={smoothedSpeeds.downUnitIndex}
            upUnitIndex={smoothedSpeeds.upUnitIndex}
            history={history}
            processes={processes}
            serviceStatus={serviceStatus}
            telemetrySource={telemetrySource}
            netHealth={netHealth}
            probingHealth={probingHealth}
            selectedAdapter={settings.selected_adapter || 'Auto-detect active'}
            speedTestEndpoint={settings.speed_test_endpoint}
            onSelectAdapter={handleSelectAdapter}
            onStartService={() => void handleStartService()}
            onRunHealthProbe={() => void handleRunHealthProbe()}
            onFocusApp={handleFocusApp}
            onNotification={showNotification}
          />
        )}

        {currentPage === 'applications' && (
          <ApplicationsPage
            processes={processes}
            rules={rules}
            telemetrySource={telemetrySource}
            onToggleBlock={handleToggleBlock}
            onSelectExclusive={handleFocusApp}
            onRefresh={() => void refreshTelemetry()}
            onNotification={showNotification}
          />
        )}

        {currentPage === 'exclusive' && (
          <ExclusiveModePage
            exclusiveState={exclusiveState}
            serviceStatus={serviceStatus}
            processes={processes}
            customExemptions={settings.exclusive_exemptions ?? []}
            preselectedExePath={preselectedExclusiveExe}
            onClearPreselection={() => setPreselectedExclusiveExe(null)}
            onUpdateExemptions={handleUpdateExemptions}
            onToggleExclusive={handleToggleExclusive}
            onEmergencyRestore={() => setRestoreConfirmOpen(true)}
            onElevateSession={() => void handleElevateSession()}
          />
        )}

        {currentPage === 'analytics' && <AnalyticsPage onNotification={showNotification} />}

        {currentPage === 'services' && <WindowsServicesPage onNotification={showNotification} />}

        {currentPage === 'settings' && (
          <SettingsPage
            settings={settings}
            serviceStatus={serviceStatus}
            micaActive={micaActive}
            onUpdateSettings={handleUpdateSettings}
            onEmergencyRestore={() => setRestoreConfirmOpen(true)}
            onStartService={handleStartService}
            onElevateSession={handleElevateSession}
            onResetDatabase={handleResetDatabase}
            onNotification={showNotification}
          />
        )}
      </main>

      {/* Emergency Restore Confirmation Modal */}
      <ConfirmModal
        open={restoreConfirmOpen}
        title="Emergency Network Restore"
        description={
          <p>
            Immediately purge all BandwidthX Windows Filtering Platform filters, disengage Exclusive
            Focus, and restore unrestricted internet access across all applications? Built-in
            Windows Defender Firewall rules are untouched.
          </p>
        }
        confirmLabel="Restore All Networking"
        tone="crimson"
        loading={restoreBusy}
        onConfirm={() => void executeEmergencyRestore()}
        onCancel={() => setRestoreConfirmOpen(false)}
      />
    </div>
  );
}

export default App;
