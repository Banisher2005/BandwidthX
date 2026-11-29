import React, { useState, useEffect } from 'react';
import {
  ShieldAlert,
  ShieldCheck,
  CheckCircle2,
  Search,
  Lock,
  Unlock,
  Server,
  ArrowDown,
  ArrowUp,
  AlertTriangle,
  RotateCcw,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { ExclusiveModeState, ProcessNetworkInfo, ServiceStatus } from '../../types';
import { formatSpeed, formatBytes } from '../../utils/format';

interface ExclusiveModePageProps {
  exclusiveState: ExclusiveModeState;
  serviceStatus: ServiceStatus;
  processes: ProcessNetworkInfo[];
  customExemptions: string[];
  onUpdateExemptions: (exemptions: string[]) => void;
  onToggleExclusive: (
    targetPid?: number,
    exePath?: string,
    appName?: string,
    creationTime?: number,
    exemptions?: string[]
  ) => void;
  onEmergencyRestore: () => void;
}

export const ExclusiveModePage: React.FC<ExclusiveModePageProps> = ({
  exclusiveState,
  serviceStatus,
  processes,
  customExemptions,
  onUpdateExemptions,
  onToggleExclusive,
  onEmergencyRestore,
}) => {
  const selectable = processes.filter((p) => !p.is_protected && p.exe_path);

  const [selectedProcess, setSelectedProcess] = useState<ProcessNetworkInfo | null>(() => {
    if (exclusiveState.is_active && exclusiveState.target_exe_path) {
      return processes.find((p) => p.exe_path === exclusiveState.target_exe_path) || null;
    }
    return selectable[0] || null;
  });

  const [searchQuery, setSearchQuery] = useState('');
  const [newExemptionPath, setNewExemptionPath] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && confirmOpen) {
        setConfirmOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmOpen]);

  const filteredProcesses = selectable.filter((proc) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      (proc.display_name || proc.name).toLowerCase().includes(q) ||
      proc.name.toLowerCase().includes(q) ||
      proc.exe_path.toLowerCase().includes(q)
    );
  });

  const handleRequestToggle = () => {
    if (exclusiveState.is_active) {
      onToggleExclusive();
    } else if (selectedProcess) {
      setConfirmOpen(true);
    }
  };

  const handleConfirmEnable = () => {
    if (!selectedProcess) return;
    setConfirmOpen(false);
    onToggleExclusive(
      selectedProcess.pid,
      selectedProcess.exe_path,
      selectedProcess.display_name || selectedProcess.name,
      selectedProcess.creation_time,
      customExemptions
    );
  };

  const handleAddExemption = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newExemptionPath.trim();
    if (!trimmed) return;
    if (!customExemptions.some((ex) => ex.toLowerCase() === trimmed.toLowerCase())) {
      onUpdateExemptions([...customExemptions, trimmed]);
    }
    setNewExemptionPath('');
  };

  const handleRemoveExemption = (path: string) => {
    onUpdateExemptions(customExemptions.filter((ex) => ex !== path));
  };

  return (
    <div className="space-y-4 max-w-5xl mx-auto pb-8">
      {/* 1. Header & Master Toggle */}
      <div
        className={`p-5 rounded-lg border transition-colors ${
          exclusiveState.is_active
            ? 'bg-status-danger/10 border-status-danger/40'
            : 'fluent-card'
        }`}
      >
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center space-x-2">
              <span
                className={`px-2 py-0.5 rounded text-[11px] font-mono font-semibold uppercase ${
                  exclusiveState.is_active
                    ? 'bg-status-danger/20 text-status-danger border border-status-danger/40'
                    : 'fluent-subtle text-content-secondary'
                }`}
              >
                {exclusiveState.is_active ? 'Exclusive Mode Active' : 'Normal Network Mode'}
              </span>
              {serviceStatus.is_elevated && (
                <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-accent-subtle text-accent">
                  WFP ALE Sublayer
                </span>
              )}
            </div>

            <h2 className="text-base font-semibold text-content-primary">
              Exclusive Bandwidth Mode
            </h2>
            <p className="text-xs text-content-secondary max-w-2xl">
              Blocks all non-exempt applications at the Windows Filtering Platform ALE layer so only the selected target application and essential system networking remain active.
            </p>
          </div>

          <div className="flex items-center space-x-2.5 shrink-0">
            <button
              type="button"
              onClick={onEmergencyRestore}
              className="px-3.5 py-2 rounded-md bg-status-danger/10 hover:bg-status-danger/20 border border-status-danger/40 text-status-danger font-semibold text-xs transition-colors flex items-center space-x-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>Emergency Restore</span>
            </button>

            <button
              type="button"
              onClick={handleRequestToggle}
              disabled={!exclusiveState.is_active && !selectedProcess}
              className={`px-4 py-2 rounded-md font-semibold text-xs transition-colors flex items-center space-x-2 disabled:opacity-40 disabled:cursor-not-allowed ${
                exclusiveState.is_active
                  ? 'bg-status-danger hover:opacity-90 text-white'
                  : 'bg-accent hover:bg-accent-hover text-accent-fg'
              }`}
            >
              {exclusiveState.is_active ? (
                <>
                  <Unlock className="w-4 h-4" strokeWidth={1.75} />
                  <span>Disable Exclusive Mode</span>
                </>
              ) : (
                <>
                  <Lock className="w-4 h-4" strokeWidth={1.75} />
                  <span>Enable Exclusive Mode</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* 2. Side-Effects Warning */}
      <div className="p-3.5 rounded-lg bg-status-warning/10 border border-status-warning/30 flex items-start space-x-3 text-xs">
        <AlertTriangle className="w-4 h-4 text-status-warning shrink-0 mt-0.5" strokeWidth={1.75} />
        <div className="text-content-primary">
          <span className="font-semibold">Potential Impact on Background Services:</span>{' '}
          <span className="text-content-secondary">
            Enabling Exclusive Mode will interrupt VPN clients, cloud sync (OneDrive, Dropbox, Google Drive), remote desktop sessions, and game launcher / anti-cheat background services unless added to the allow-list below.
          </span>
        </div>
      </div>

      {/* 3. Plain-Language Allowed vs Blocked Summary */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="fluent-card p-4 rounded-lg space-y-2">
          <div className="flex items-center space-x-2 text-xs font-semibold text-status-success">
            <ShieldCheck className="w-4 h-4" strokeWidth={1.75} />
            <span>What Remains Allowed</span>
          </div>
          <ul className="text-xs text-content-secondary space-y-1 list-disc list-inside">
            <li>
              Target application:{' '}
              <span className="text-content-primary font-medium">
                {selectedProcess
                  ? selectedProcess.display_name || selectedProcess.name
                  : 'None selected'}
              </span>
            </li>
            <li>Core Windows networking: DNS (Port 53), DHCP (67/68, 546/547), Loopback</li>
            <li>Core OS services: svchost.exe, lsass.exe, services.exe, System</li>
            <li>Custom allow-list executables ({customExemptions.length} configured)</li>
          </ul>
        </div>

        <div className="fluent-card p-4 rounded-lg space-y-2">
          <div className="flex items-center space-x-2 text-xs font-semibold text-status-danger">
            <ShieldAlert className="w-4 h-4" strokeWidth={1.75} />
            <span>What Is Blocked</span>
          </div>
          <ul className="text-xs text-content-secondary space-y-1 list-disc list-inside">
            <li>All other user applications, browsers, updaters, and background tasks</li>
            <li>Existing non-exempt IPv4 TCP connections are forcibly closed on activation</li>
            <li>
              New outbound and inbound connections are blocked at the WFP ALE kernel layer
            </li>
          </ul>
          {exclusiveState.teardown_report && (
            <div className="mt-2 pt-2 border-t border-border text-[11px] font-mono text-content-secondary tabular-nums">
              IPv4 closed: {exclusiveState.teardown_report.ipv4_terminated} • Failed:{' '}
              {exclusiveState.teardown_report.ipv4_failed} • Unmanaged IPv6:{' '}
              {exclusiveState.teardown_report.ipv6_unmanaged}
            </div>
          )}
        </div>
      </div>

      {/* 4. Selected Target Card */}
      <div className="fluent-card p-4 rounded-lg space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-content-primary">Target Application</h3>
          {exclusiveState.is_active && (
            <span className="text-xs font-mono text-status-success flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>Active in WFP Sublayer</span>
            </span>
          )}
        </div>

        {selectedProcess ? (
          <div className="p-3.5 rounded-md fluent-subtle flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center space-x-2">
                <span className="text-sm font-semibold text-content-primary">
                  {selectedProcess.display_name || selectedProcess.name}
                </span>
                <span className="text-xs font-mono px-1.5 py-0.5 rounded bg-surface border border-border text-content-secondary tabular-nums">
                  PID {selectedProcess.pid}
                </span>
              </div>
              <div className="text-xs font-mono text-content-muted break-all mt-1">
                {selectedProcess.exe_path}
              </div>
            </div>

            <div className="flex items-center space-x-5 text-right font-mono text-xs shrink-0 tabular-nums">
              <div>
                <div className="font-semibold text-accent flex items-center gap-1 justify-end">
                  <ArrowDown className="w-3.5 h-3.5" strokeWidth={1.75} />
                  {formatSpeed(selectedProcess.download_bytes_sec)}
                </div>
                <div className="text-content-secondary flex items-center gap-1 justify-end">
                  <ArrowUp className="w-3 h-3" strokeWidth={1.75} />
                  {formatSpeed(selectedProcess.upload_bytes_sec)}
                </div>
              </div>
              <div className="border-l border-border pl-4 text-content-secondary">
                <div>{selectedProcess.connection_count} sockets</div>
                <div>
                  {formatBytes(
                    selectedProcess.total_download_bytes + selectedProcess.total_upload_bytes
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="p-6 text-center text-xs text-content-muted fluent-subtle rounded-md">
            Select a running application below to target for Exclusive Mode.
          </div>
        )}
      </div>

      {/* 5. Target Application Picker */}
      <div className="fluent-card p-4 rounded-lg space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-content-primary">
              Choose Target Application
            </h3>
            <p className="text-xs text-content-secondary">
              Protected OS processes are excluded from Exclusive targeting.
            </p>
          </div>

          <div className="relative w-full sm:w-64">
            <Search
              className="w-3.5 h-3.5 text-content-muted absolute left-3 top-1/2 -translate-y-1/2"
              strokeWidth={1.75}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter running applications..."
              className="w-full pl-8 pr-3 py-1.5 rounded-md fluent-subtle text-xs text-content-primary placeholder:text-content-muted"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 max-h-56 overflow-y-auto pr-1">
          {filteredProcesses.map((proc) => {
            const isSelected = selectedProcess?.pid === proc.pid;
            return (
              <button
                key={`${proc.pid}-${proc.name}`}
                type="button"
                onClick={() => setSelectedProcess(proc)}
                disabled={exclusiveState.is_active}
                className={`p-2.5 rounded-md border text-left transition-colors flex items-center justify-between disabled:opacity-50 disabled:cursor-not-allowed ${
                  isSelected
                    ? 'bg-accent-subtle border-accent text-content-primary'
                    : 'fluent-subtle hover:bg-surface-tertiary'
                }`}
              >
                <div className="min-w-0 pr-2">
                  <div className="font-semibold text-xs text-content-primary truncate">
                    {proc.display_name || proc.name}
                  </div>
                  <div className="text-[11px] font-mono text-content-muted tabular-nums">
                    PID {proc.pid}
                  </div>
                </div>
                <div className="text-right font-mono text-[11px] text-accent shrink-0 tabular-nums">
                  {formatSpeed(proc.download_bytes_sec)}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 6. Editable Allow-List */}
      <div className="fluent-card p-4 rounded-lg space-y-3">
        <div className="flex items-center space-x-2">
          <Server className="w-4 h-4 text-accent" strokeWidth={1.75} />
          <h3 className="text-sm font-semibold text-content-primary">
            Custom Allow-List Exemptions
          </h3>
        </div>
        <p className="text-xs text-content-secondary">
          Executables listed here remain permitted while Exclusive Mode is active (e.g., VPN client, cloud sync, or voice chat).
        </p>

        <form onSubmit={handleAddExemption} className="flex gap-2">
          <input
            type="text"
            value={newExemptionPath}
            onChange={(e) => setNewExemptionPath(e.target.value)}
            placeholder="Full executable path (e.g. C:\Program Files\WireGuard\wireguard.exe)"
            disabled={exclusiveState.is_active}
            className="flex-1 px-3 py-1.5 rounded-md fluent-subtle text-xs font-mono text-content-primary placeholder:text-content-muted disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={exclusiveState.is_active || !newExemptionPath.trim()}
            className="px-3 py-1.5 rounded-md bg-accent hover:bg-accent-hover text-accent-fg text-xs font-semibold flex items-center gap-1 disabled:opacity-40"
          >
            <Plus className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>Add</span>
          </button>
        </form>

        {customExemptions.length === 0 ? (
          <div className="text-xs text-content-muted">
            No custom exemptions configured. Only target app + core Windows networking will be allowed.
          </div>
        ) : (
          <div className="space-y-1.5">
            {customExemptions.map((path) => (
              <div
                key={path}
                className="flex items-center justify-between px-3 py-1.5 rounded-md fluent-subtle text-xs"
              >
                <span className="font-mono text-content-primary truncate pr-2" title={path}>
                  {path}
                </span>
                <button
                  type="button"
                  onClick={() => handleRemoveExemption(path)}
                  disabled={exclusiveState.is_active}
                  aria-label={`Remove exemption ${path}`}
                  className="p-1 rounded text-content-muted hover:text-status-danger disabled:opacity-40"
                >
                  <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 7. Safety & IPv6 Limitation Note */}
      <div className="fluent-card p-4 rounded-lg text-xs text-content-secondary space-y-1.5">
        <div className="font-semibold text-content-primary">
          Safety Guarantee &amp; Known IPv6 Teardown Limitation
        </div>
        <p className="leading-relaxed">
          BandwidthX uses dynamic WFP sessions (<code className="font-mono text-content-primary">FWPM_SESSION_FLAG_DYNAMIC</code>). If the application or service exits or the PC restarts, Windows immediately flushes all filters.
        </p>
        <p className="leading-relaxed">
          <span className="font-semibold text-content-primary">IPv6 Limitation:</span> Windows user-mode IP Helper lacks <code className="font-mono text-content-primary">SetTcp6Entry</code>, so existing established IPv6 connections cannot be forcibly torn down on activation; however, WFP ALE filters block all new IPv6 connection attempts.
        </p>
      </div>

      {/* Confirmation Dialog */}
      {confirmOpen && selectedProcess && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="exclusive-confirm-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
        >
          <div className="max-w-md w-full rounded-lg fluent-card p-5 shadow-xl space-y-4">
            <div className="flex items-start justify-between">
              <div className="flex items-center space-x-2.5 text-accent">
                <Lock className="w-5 h-5" strokeWidth={1.75} />
                <h3 id="exclusive-confirm-title" className="text-sm font-semibold text-content-primary">
                  Confirm Exclusive Bandwidth Mode
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                aria-label="Close confirmation dialog"
                className="p-1 rounded hover:bg-surface-tertiary text-content-muted"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <div className="text-xs text-content-secondary space-y-2 leading-relaxed">
              <p>
                Only{' '}
                <strong className="text-content-primary">
                  {selectedProcess.display_name || selectedProcess.name}
                </strong>{' '}
                (PID {selectedProcess.pid}), essential Windows networking (DNS/DHCP/Loopback), and{' '}
                <strong>{customExemptions.length}</strong> custom allow-list path(s) will be permitted.
              </p>
              <p>
                All other running applications will be blocked at the WFP ALE layer and their existing IPv4 TCP connections will be closed. You can click <strong>Emergency Restore</strong> at any time.
              </p>
            </div>

            <div className="flex justify-end space-x-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="px-3.5 py-1.5 rounded-md fluent-subtle hover:bg-surface-tertiary text-xs text-content-primary"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmEnable}
                className="px-3.5 py-1.5 rounded-md bg-accent hover:bg-accent-hover text-accent-fg text-xs font-semibold"
              >
                Activate Exclusive Mode
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
