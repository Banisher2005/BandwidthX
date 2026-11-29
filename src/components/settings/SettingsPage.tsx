import React, { useState, useEffect } from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  RotateCcw,
  Cpu,
  Monitor,
  Globe,
  Save,
  CheckCircle2,
  Server,
  Network,
} from 'lucide-react';
import { AppSettings, NetworkAdapterInfo, ServiceStatus } from '../../types';
import { api } from '../../services/api';

interface SettingsPageProps {
  settings: AppSettings;
  serviceStatus: ServiceStatus;
  micaActive?: boolean;
  onUpdateSettings: (settings: AppSettings) => void;
  onEmergencyRestore: () => void;
  onResetDatabase?: () => void;
  onNotification?: (msg: string) => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  settings,
  serviceStatus,
  micaActive = false,
  onUpdateSettings,
  onEmergencyRestore,
  onNotification,
}) => {
  const [draftSettings, setDraftSettings] = useState<AppSettings | null>(null);
  const localSettings = draftSettings ?? settings;
  const setLocalSettings = (updater: React.SetStateAction<AppSettings>) => {
    setDraftSettings((prev) =>
      typeof updater === 'function' ? updater(prev ?? settings) : updater
    );
  };
  const [isSaved, setIsSaved] = useState(false);
  const [adapters, setAdapters] = useState<NetworkAdapterInfo[]>([]);
  const [showVirtualAdapters, setShowVirtualAdapters] = useState(false);

  useEffect(() => {
    api.listNetworkAdapters().then(setAdapters).catch(console.error);
  }, []);

  const visibleAdapters = adapters.filter((a) => showVirtualAdapters || !a.is_virtual);

  const handleSave = () => {
    onUpdateSettings(localSettings);
    setDraftSettings(null);
    setIsSaved(true);
    if (onNotification) {
      onNotification('Settings saved');
    }
    setTimeout(() => setIsSaved(false), 2500);
  };

  return (
    <div className="space-y-4 max-w-4xl mx-auto pb-8">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-semibold text-content-primary">
            Settings &amp; Diagnostics
          </h2>
          <p className="text-xs text-content-secondary mt-0.5">
            Configure theme, network interface selection, speed test endpoint, and inspect WFP status
          </p>
        </div>

        <button
          type="button"
          onClick={handleSave}
          className="px-3.5 py-2 rounded-md bg-accent hover:bg-accent-hover text-accent-fg font-semibold text-xs transition-colors flex items-center space-x-1.5"
        >
          {isSaved ? (
            <>
              <CheckCircle2 className="w-4 h-4" strokeWidth={1.75} />
              <span>Saved</span>
            </>
          ) : (
            <>
              <Save className="w-4 h-4" strokeWidth={1.75} />
              <span>Save Changes</span>
            </>
          )}
        </button>
      </div>

      {/* WFP & Service Diagnostics */}
      <div className="fluent-card p-5 rounded-lg space-y-3">
        <h3 className="text-sm font-semibold text-content-primary flex items-center gap-2">
          <Cpu className="w-4 h-4 text-accent" strokeWidth={1.75} />
          <span>Windows Filtering Platform Status</span>
        </h3>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="p-3 rounded-md fluent-subtle">
            <div className="text-content-secondary mb-1">Privilege Level</div>
            <div className="font-mono font-semibold text-content-primary flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-accent" strokeWidth={1.75} />
              <span>{serviceStatus.is_elevated ? 'Administrator' : 'Standard User'}</span>
            </div>
          </div>

          <div className="p-3 rounded-md fluent-subtle">
            <div className="text-content-secondary mb-1">Service State</div>
            <div
              className={`font-mono font-semibold flex items-center gap-1.5 ${
                serviceStatus.is_running ? 'text-status-success' : 'text-status-danger'
              }`}
            >
              <Server className="w-4 h-4" strokeWidth={1.75} />
              <span>{serviceStatus.is_running ? 'Running' : 'Offline'}</span>
            </div>
          </div>

          <div className="p-3 rounded-md fluent-subtle">
            <div className="text-content-secondary mb-1">Active ALE Filters</div>
            <div className="font-mono font-semibold text-content-primary tabular-nums">
              {serviceStatus.active_filter_count} active filters
            </div>
          </div>
        </div>
      </div>

      {/* Appearance & Theme */}
      <div className="fluent-card p-5 rounded-lg space-y-4">
        <h3 className="text-sm font-semibold text-content-primary flex items-center gap-2">
          <Monitor className="w-4 h-4 text-accent" strokeWidth={1.75} />
          <span>Appearance &amp; Telemetry</span>
        </h3>

        <div className="space-y-3 divide-y divide-border text-xs">
          <div className="flex items-center justify-between">
            <div>
              <div className="font-medium text-content-primary">Color Theme</div>
              <div className="text-content-muted">
                {micaActive
                  ? 'Windows 11 Mica backdrop active'
                  : 'Solid Fluent surface active'}
              </div>
            </div>
            <select
              value={localSettings.theme || 'system'}
              onChange={(e) => setLocalSettings({ ...localSettings, theme: e.target.value })}
              className="px-3 py-1.5 rounded-md fluent-subtle text-xs text-content-primary focus:outline-none cursor-pointer"
            >
              <option value="system">Follow System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </div>

          <div className="pt-3 flex items-center justify-between">
            <div>
              <div className="font-medium text-content-primary">Monitoring Refresh Interval</div>
              <div className="text-content-muted">
                Sampling frequency when window is visible (automatically throttles to 5 s when minimized)
              </div>
            </div>
            <select
              value={localSettings.monitoring_interval_ms}
              onChange={(e) =>
                setLocalSettings({
                  ...localSettings,
                  monitoring_interval_ms: parseInt(e.target.value, 10),
                })
              }
              className="px-3 py-1.5 rounded-md fluent-subtle text-xs text-content-primary font-mono cursor-pointer"
            >
              <option value="500">500 ms</option>
              <option value="1000">1000 ms (Recommended)</option>
              <option value="2000">2000 ms</option>
            </select>
          </div>

          <div className="pt-3 flex items-center justify-between">
            <div>
              <div className="font-medium text-content-primary">Analytics Data Retention</div>
              <div className="text-content-muted">
                Retention window for aggregated SQLite traffic history
              </div>
            </div>
            <select
              value={localSettings.data_retention_days}
              onChange={(e) =>
                setLocalSettings({
                  ...localSettings,
                  data_retention_days: parseInt(e.target.value, 10),
                })
              }
              className="px-3 py-1.5 rounded-md fluent-subtle text-xs text-content-primary font-mono cursor-pointer"
            >
              <option value="7">7 Days</option>
              <option value="30">30 Days</option>
              <option value="90">90 Days</option>
              <option value="365">1 Year</option>
            </select>
          </div>
        </div>
      </div>

      {/* Network Adapter & Speed Test */}
      <div className="fluent-card p-5 rounded-lg space-y-4">
        <h3 className="text-sm font-semibold text-content-primary flex items-center gap-2">
          <Globe className="w-4 h-4 text-accent" strokeWidth={1.75} />
          <span>Network Interface &amp; Speed Test</span>
        </h3>

        <div className="space-y-4 text-xs">
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-content-secondary font-medium flex items-center gap-1.5">
                <Network className="w-3.5 h-3.5 text-accent" strokeWidth={1.75} />
                <span>Monitored Network Interface</span>
              </label>
              <label className="flex items-center gap-1.5 text-[11px] text-content-muted cursor-pointer">
                <input
                  type="checkbox"
                  checked={showVirtualAdapters}
                  onChange={(e) => setShowVirtualAdapters(e.target.checked)}
                  className="rounded accent-[var(--accent)]"
                />
                <span>Show virtual / VPN adapters</span>
              </label>
            </div>
            <select
              value={localSettings.selected_adapter || 'Auto-detect active'}
              onChange={(e) =>
                setLocalSettings({ ...localSettings, selected_adapter: e.target.value })
              }
              className="w-full px-3 py-2 rounded-md fluent-subtle text-xs text-content-primary cursor-pointer"
            >
              <option value="Auto-detect active">
                Auto-detect active physical adapter (Recommended)
              </option>
              {visibleAdapters.map((a) => (
                <option key={a.luid} value={a.alias || String(a.luid)}>
                  {a.alias || a.description} ({a.adapter_type}
                  {a.is_virtual ? ' • Virtual' : ''}
                  {a.is_connected ? '' : ' • Disconnected'})
                </option>
              ))}
            </select>
            <p className="text-[11px] text-content-muted mt-1">
              Virtual adapters (Hyper-V, WSL, VPN tunnels) are excluded in auto-detect mode to prevent double-counting.
            </p>
          </div>

          <div>
            <label className="block text-content-secondary font-medium mb-1.5">
              Speed Test Endpoint
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={localSettings.speed_test_endpoint || 'https://speed.cloudflare.com'}
                onChange={(e) =>
                  setLocalSettings({ ...localSettings, speed_test_endpoint: e.target.value })
                }
                placeholder="https://speed.cloudflare.com"
                className="flex-1 px-3 py-2 rounded-md fluent-subtle text-xs text-content-primary font-mono"
              />
              <button
                type="button"
                onClick={() =>
                  setLocalSettings({
                    ...localSettings,
                    speed_test_endpoint: 'https://speed.cloudflare.com',
                  })
                }
                className="px-3 py-2 rounded-md fluent-subtle hover:bg-surface-tertiary text-content-secondary hover:text-content-primary text-xs"
              >
                Reset Default
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Emergency Recovery */}
      <div className="fluent-card p-5 rounded-lg border-status-danger/40 space-y-3">
        <div className="flex items-start space-x-3">
          <AlertTriangle className="w-5 h-5 text-status-danger shrink-0 mt-0.5" strokeWidth={1.75} />
          <div>
            <h3 className="text-sm font-semibold text-status-danger">
              Emergency Network Recovery
            </h3>
            <p className="text-xs text-content-secondary mt-1 leading-relaxed">
              Immediately removes all BandwidthX WFP sublayers and filters and restores unrestricted Windows networking without touching built-in Windows Firewall rules.
            </p>
          </div>
        </div>

        <div className="pt-2 flex justify-end border-t border-border">
          <button
            type="button"
            onClick={onEmergencyRestore}
            className="px-4 py-2 rounded-md bg-status-danger/15 hover:bg-status-danger/25 border border-status-danger/40 text-status-danger font-semibold text-xs transition-colors flex items-center space-x-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>Emergency Restore</span>
          </button>
        </div>
      </div>
    </div>
  );
};
