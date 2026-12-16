import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Database,
  Globe,
  Monitor,
  Network,
  Play,
  RotateCcw,
  Save,
  Server,
  Shield,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { AppSettings, NetworkAdapterInfo, ServiceStatus } from '../../types';
import { api } from '../../services/api';
import { SpotlightCard } from '../ui/SpotlightCard';
import { ConfirmModal } from '../ui/ConfirmModal';

interface SettingsPageProps {
  settings: AppSettings;
  serviceStatus: ServiceStatus;
  micaActive?: boolean;
  onUpdateSettings: (settings: AppSettings) => Promise<void> | void;
  onEmergencyRestore: () => void;
  onStartService: () => Promise<void> | void;
  onElevateSession: () => Promise<void> | void;
  onResetDatabase: () => Promise<void> | void;
  onNotification: (msg: string) => void;
}

const ToggleSwitch: React.FC<{
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel: string;
}> = ({ checked, onChange, ariaLabel }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    onClick={() => onChange(!checked)}
    className={`relative inline-flex h-5 w-9 items-center rounded-full border transition-colors shrink-0 ${
      checked
        ? 'bg-accent border-accent-bright'
        : 'bg-surface-well border-border-strong'
    }`}
  >
    <span
      className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform duration-200 ${
        checked ? 'translate-x-[18px]' : 'translate-x-[2px]'
      }`}
    />
  </button>
);

export const SettingsPage: React.FC<SettingsPageProps> = ({
  settings,
  serviceStatus,
  micaActive = false,
  onUpdateSettings,
  onEmergencyRestore,
  onStartService,
  onElevateSession,
  onResetDatabase,
  onNotification,
}) => {
  const [draftOverride, setDraftOverride] = useState<AppSettings | null>(null);
  const draft = draftOverride ?? settings;
  const setDraft = (next: AppSettings) => setDraftOverride(next);
  const [adapters, setAdapters] = useState<NetworkAdapterInfo[]>([]);
  const [showVirtualAdapters, setShowVirtualAdapters] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [serviceBusy, setServiceBusy] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);

  useEffect(() => {
    api.listNetworkAdapters().then(setAdapters).catch(console.error);
  }, []);

  const isDirty = useMemo(() => {
    return (
      draft.theme !== settings.theme ||
      draft.monitoring_interval_ms !== settings.monitoring_interval_ms ||
      draft.data_retention_days !== settings.data_retention_days ||
      draft.selected_adapter !== settings.selected_adapter ||
      (draft.speed_test_endpoint || '') !== (settings.speed_test_endpoint || '') ||
      draft.start_with_windows !== settings.start_with_windows ||
      draft.start_minimized !== settings.start_minimized ||
      draft.notifications_enabled !== settings.notifications_enabled ||
      draft.fail_safe_timeout_seconds !== settings.fail_safe_timeout_seconds
    );
  }, [draft, settings]);

  const visibleAdapters = adapters.filter((a) => showVirtualAdapters || !a.is_virtual);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onUpdateSettings(draft);
      setDraftOverride(null);
      setSavedFlash(true);
      onNotification('Settings saved and applied.');
      setTimeout(() => setSavedFlash(false), 2200);
    } finally {
      setSaving(false);
    }
  };

  const handleServiceAction = async () => {
    setServiceBusy(true);
    try {
      await onStartService();
    } finally {
      setServiceBusy(false);
    }
  };

  const handleConfirmResetDb = async () => {
    setResetBusy(true);
    try {
      await onResetDatabase();
      setResetConfirmOpen(false);
    } finally {
      setResetBusy(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-4 pb-8">
      {/* Header with Dirty-State Tracker */}
      <SpotlightCard variant="panel" className="p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-base font-bold text-content-primary tracking-tight">
            Settings &amp; Diagnostics
          </h1>
          <p className="text-xs text-content-secondary mt-0.5">
            Telemetry cadence, system startup, WFP service control, and local analytics storage.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {isDirty && (
            <>
              <span className="px-2.5 py-1 rounded-full bg-status-warning/15 border border-status-warning/35 text-status-warning text-[11px] font-semibold">
                Unsaved changes
              </span>
              <button
                type="button"
                onClick={() => setDraftOverride(null)}
                className="px-3 py-1.5 rounded-[7px] bx-control hover:bg-surface-tertiary text-xs font-medium text-content-secondary"
              >
                Discard
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={!isDirty || saving}
            className="px-4 py-1.5 rounded-[8px] bg-accent hover:bg-accent-hover text-accent-fg text-xs font-semibold inline-flex items-center gap-1.5 shadow-crimson transition-all disabled:opacity-40 disabled:shadow-none"
          >
            {savedFlash ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={2} />
                <span>Saved</span>
              </>
            ) : (
              <>
                <Save className="w-3.5 h-3.5" strokeWidth={2} />
                <span>{saving ? 'Saving...' : 'Save Changes'}</span>
              </>
            )}
          </button>
        </div>
      </SpotlightCard>

      {/* Service & Privilege Control Card */}
      <SpotlightCard className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-sm font-bold text-content-primary flex items-center gap-2">
            <Cpu className="w-4 h-4 text-accent-bright" strokeWidth={2} />
            <span>Service &amp; Privilege Control</span>
          </h2>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleServiceAction()}
              disabled={serviceBusy}
              className="px-3 py-1.5 rounded-[7px] bg-accent/15 hover:bg-accent hover:text-accent-fg border border-accent/35 text-accent-bright text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <Play className="w-3 h-3 fill-current" strokeWidth={2} />
              <span>
                {serviceBusy
                  ? 'Starting...'
                  : serviceStatus.is_running
                  ? 'Verify / Restart Service'
                  : 'Install / Start Service'}
              </span>
            </button>

            {!serviceStatus.is_elevated && (
              <button
                type="button"
                onClick={() => void onElevateSession()}
                className="px-3 py-1.5 rounded-[7px] bx-control hover:bg-surface-tertiary text-content-primary text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <Shield className="w-3.5 h-3.5 text-status-warning" strokeWidth={2} />
                <span>Relaunch Elevated</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="p-3.5 bx-well">
            <div className="text-content-muted text-[11px] mb-1">Privilege Session</div>
            <div className="font-data font-semibold text-content-primary flex items-center gap-1.5">
              <ShieldCheck
                className={`w-4 h-4 ${
                  serviceStatus.is_elevated ? 'text-status-success' : 'text-status-warning'
                }`}
                strokeWidth={2}
              />
              <span>{serviceStatus.is_elevated ? 'Administrator' : 'Standard User'}</span>
            </div>
          </div>

          <div className="p-3.5 bx-well">
            <div className="text-content-muted text-[11px] mb-1">Enforcement Service</div>
            <div
              className={`font-data font-semibold flex items-center gap-1.5 ${
                serviceStatus.is_running ? 'text-status-success' : 'text-status-danger'
              }`}
            >
              <Server className="w-4 h-4" strokeWidth={2} />
              <span>
                {serviceStatus.is_running ? `Running (v${serviceStatus.version})` : 'Offline'}
              </span>
            </div>
          </div>

          <div className="p-3.5 bx-well">
            <div className="text-content-muted text-[11px] mb-1">Active WFP ALE Filters</div>
            <div className="font-data font-semibold text-content-primary">
              {serviceStatus.active_filter_count} active
            </div>
          </div>
        </div>
      </SpotlightCard>

      {/* Appearance, Telemetry & Startup */}
      <SpotlightCard className="p-5 space-y-4">
        <h2 className="font-display text-sm font-bold text-content-primary flex items-center gap-2">
          <Monitor className="w-4 h-4 text-accent-bright" strokeWidth={2} />
          <span>Appearance, Telemetry &amp; Behavior</span>
        </h2>

        <div className="divide-y divide-border text-xs">
          <div className="pb-3.5 flex items-center justify-between gap-4">
            <div>
              <div className="font-medium text-content-primary">Color Theme</div>
              <div className="text-content-muted mt-0.5">
                {micaActive
                  ? 'Windows 11 Mica compositing active'
                  : 'Crimson-Obsidian Dark or Alabaster-Rose Light'}
              </div>
            </div>
            <select
              value={draft.theme || 'dark'}
              onChange={(e) => setDraft({ ...draft, theme: e.target.value })}
              className="px-3 py-1.5 rounded-[7px] bx-well text-xs text-content-primary cursor-pointer"
            >
              <option value="dark">Dark (Crimson-Obsidian)</option>
              <option value="light">Light (Alabaster-Rose)</option>
              <option value="system">Follow System</option>
            </select>
          </div>

          <div className="py-3.5 flex items-center justify-between gap-4">
            <div>
              <div className="font-medium text-content-primary">Monitoring Refresh Interval</div>
              <div className="text-content-muted mt-0.5">
                Live telemetry polling cadence when visible (auto-throttles to 5s when minimized)
              </div>
            </div>
            <select
              value={draft.monitoring_interval_ms}
              onChange={(e) =>
                setDraft({ ...draft, monitoring_interval_ms: parseInt(e.target.value, 10) })
              }
              className="px-3 py-1.5 rounded-[7px] bx-well font-data text-xs text-content-primary cursor-pointer"
            >
              <option value="500">500 ms (High Precision)</option>
              <option value="1000">1000 ms (Balanced)</option>
              <option value="2000">2000 ms (Low CPU)</option>
              <option value="5000">5000 ms (Power Saver)</option>
            </select>
          </div>

          <div className="py-3.5 flex items-center justify-between gap-4">
            <div>
              <div className="font-medium text-content-primary">Fail-Safe Watchdog Timeout</div>
              <div className="text-content-muted mt-0.5">
                Auto-releases WFP locks if the service loses UI heartbeat
              </div>
            </div>
            <select
              value={draft.fail_safe_timeout_seconds}
              onChange={(e) =>
                setDraft({ ...draft, fail_safe_timeout_seconds: parseInt(e.target.value, 10) })
              }
              className="px-3 py-1.5 rounded-[7px] bx-well font-data text-xs text-content-primary cursor-pointer"
            >
              <option value="15">15 seconds</option>
              <option value="30">30 seconds (Default)</option>
              <option value="60">60 seconds</option>
              <option value="120">120 seconds</option>
            </select>
          </div>

          <div className="py-3.5 flex items-center justify-between gap-4">
            <div>
              <div className="font-medium text-content-primary">Start with Windows</div>
              <div className="text-content-muted mt-0.5">
                Launch BandwidthX automatically when signing into Windows
              </div>
            </div>
            <ToggleSwitch
              checked={draft.start_with_windows}
              onChange={(v) => setDraft({ ...draft, start_with_windows: v })}
              ariaLabel="Start with Windows"
            />
          </div>

          <div className="py-3.5 flex items-center justify-between gap-4">
            <div>
              <div className="font-medium text-content-primary">Start Minimized</div>
              <div className="text-content-muted mt-0.5">
                Keep the console tucked quietly in the background at launch
              </div>
            </div>
            <ToggleSwitch
              checked={draft.start_minimized}
              onChange={(v) => setDraft({ ...draft, start_minimized: v })}
              ariaLabel="Start Minimized"
            />
          </div>

          <div className="pt-3.5 flex items-center justify-between gap-4">
            <div>
              <div className="font-medium text-content-primary">In-App Status Notifications</div>
              <div className="text-content-muted mt-0.5">
                Display toast confirmations for firewall blocks, focus lock, and service changes
              </div>
            </div>
            <ToggleSwitch
              checked={draft.notifications_enabled}
              onChange={(v) => setDraft({ ...draft, notifications_enabled: v })}
              ariaLabel="Enable Notifications"
            />
          </div>
        </div>
      </SpotlightCard>

      {/* Network Adapter & Speed Test Endpoint */}
      <SpotlightCard className="p-5 space-y-4">
        <h2 className="font-display text-sm font-bold text-content-primary flex items-center gap-2">
          <Globe className="w-4 h-4 text-accent-bright" strokeWidth={2} />
          <span>Network Adapter &amp; Speed Test</span>
        </h2>

        <div className="space-y-4 text-xs">
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-content-secondary font-medium inline-flex items-center gap-1.5">
                <Network className="w-3.5 h-3.5 text-accent-bright" strokeWidth={2} />
                <span>Monitored Interface</span>
              </label>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-content-muted cursor-pointer">
                <input
                  type="checkbox"
                  checked={showVirtualAdapters}
                  onChange={(e) => setShowVirtualAdapters(e.target.checked)}
                  className="rounded accent-[var(--accent)]"
                />
                <span>Include virtual / VPN adapters</span>
              </label>
            </div>
            <select
              value={draft.selected_adapter || 'Auto-detect active'}
              onChange={(e) => setDraft({ ...draft, selected_adapter: e.target.value })}
              className="w-full px-3 py-2 rounded-[8px] bx-well text-xs text-content-primary cursor-pointer"
            >
              <option value="Auto-detect active">
                Auto-detect active physical adapter (Recommended)
              </option>
              {visibleAdapters.map((a) => (
                <option key={a.luid} value={a.alias || String(a.luid)}>
                  {a.alias || a.description} ({a.adapter_type}
                  {a.is_virtual ? ' · Virtual' : ''}
                  {a.is_connected ? '' : ' · Offline'})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-content-secondary font-medium mb-1.5">
              Default Speed Test Endpoint
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={draft.speed_test_endpoint || 'https://speed.cloudflare.com'}
                onChange={(e) => setDraft({ ...draft, speed_test_endpoint: e.target.value })}
                placeholder="https://speed.cloudflare.com"
                className="flex-1 px-3 py-2 rounded-[8px] bx-well font-data text-xs text-content-primary"
              />
              <button
                type="button"
                onClick={() =>
                  setDraft({ ...draft, speed_test_endpoint: 'https://speed.cloudflare.com' })
                }
                className="px-3 py-2 rounded-[8px] bx-control hover:bg-surface-tertiary text-content-secondary hover:text-content-primary text-xs"
              >
                Reset
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-border">
            <div>
              <div className="font-medium text-content-primary">Analytics Data Retention</div>
              <div className="text-content-muted mt-0.5">
                How long local SQLite traffic records are kept
              </div>
            </div>
            <select
              value={draft.data_retention_days}
              onChange={(e) =>
                setDraft({ ...draft, data_retention_days: parseInt(e.target.value, 10) })
              }
              className="px-3 py-1.5 rounded-[7px] bx-well font-data text-xs text-content-primary cursor-pointer"
            >
              <option value="7">7 Days</option>
              <option value="30">30 Days</option>
              <option value="90">90 Days</option>
              <option value="365">1 Year</option>
            </select>
          </div>
        </div>
      </SpotlightCard>

      {/* Storage Reset & Emergency Recovery */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <SpotlightCard className="p-5 flex flex-col justify-between gap-4">
          <div className="flex items-start gap-3">
            <Database className="w-5 h-5 text-content-secondary shrink-0 mt-0.5" strokeWidth={1.9} />
            <div>
              <h3 className="font-display text-sm font-bold text-content-primary">
                Reset Analytics Database
              </h3>
              <p className="text-xs text-content-secondary mt-1 leading-relaxed">
                Clears all stored historical bandwidth records from SQLite without affecting active
                firewall rules or preferences.
              </p>
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setResetConfirmOpen(true)}
              className="px-3.5 py-1.5 rounded-[7px] bx-control hover:bg-surface-tertiary text-content-primary text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5 text-status-danger" strokeWidth={2} />
              <span>Reset Analytics DB</span>
            </button>
          </div>
        </SpotlightCard>

        <SpotlightCard variant="danger" className="p-5 flex flex-col justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="w-5 h-5 text-accent-bright shrink-0 mt-0.5"
              strokeWidth={1.9}
            />
            <div>
              <h3 className="font-display text-sm font-bold text-accent-bright">
                Emergency Network Recovery
              </h3>
              <p className="text-xs text-content-secondary mt-1 leading-relaxed">
                Immediately removes all BandwidthX WFP sublayers and filters, restoring unrestricted
                Windows networking without modifying Windows Defender Firewall.
              </p>
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={onEmergencyRestore}
              className="px-4 py-1.5 rounded-[7px] bg-accent hover:bg-accent-hover text-accent-fg text-xs font-semibold shadow-crimson inline-flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" strokeWidth={2} />
              <span>Emergency Restore</span>
            </button>
          </div>
        </SpotlightCard>
      </div>

      {/* Confirm DB Reset Modal */}
      <ConfirmModal
        open={resetConfirmOpen}
        title="Reset Analytics Database"
        description={
          <p>
            This permanently deletes all recorded bandwidth history in the local BandwidthX SQLite
            database. Your settings and firewall rules will remain intact.
          </p>
        }
        confirmLabel="Clear History"
        tone="danger"
        loading={resetBusy}
        onConfirm={() => void handleConfirmResetDb()}
        onCancel={() => setResetConfirmOpen(false)}
      />
    </div>
  );
};
