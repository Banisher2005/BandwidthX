import React, { useEffect, useMemo, useState } from 'react';
import {
  AppWindow,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Crosshair,
  Lock,
  Plus,
  RotateCcw,
  Search,
  Shield,
  ShieldAlert,
  Unlock,
  X,
} from 'lucide-react';
import {
  ApplicationGroup,
  ExclusiveModeState,
  ProcessNetworkInfo,
  ServiceStatus,
} from '../../types';
import { formatBytes, formatSpeed, getFileNameFromPath } from '../../utils/format';
import { groupProcessesByApp } from '../../utils/grouping';
import { SpotlightCard } from '../ui/SpotlightCard';
import { ConfirmModal } from '../ui/ConfirmModal';

interface ExclusiveModePageProps {
  exclusiveState: ExclusiveModeState;
  serviceStatus: ServiceStatus;
  processes: ProcessNetworkInfo[];
  customExemptions: string[];
  preselectedExePath?: string | null;
  onClearPreselection?: () => void;
  onUpdateExemptions: (exemptions: string[]) => void;
  onToggleExclusive: (
    targetPid?: number,
    exePath?: string,
    appName?: string,
    creationTime?: number,
    exemptions?: string[]
  ) => Promise<void> | void;
  onEmergencyRestore: () => void;
  onElevateSession?: () => void;
}

const CORE_WINDOWS_ESSENTIALS = ['System', 'svchost.exe', 'lsass.exe', 'services.exe'];

function formatElapsed(isoStart: string | null, nowMs: number): string {
  if (!isoStart) return '00:00:00';
  const start = Date.parse(isoStart);
  if (Number.isNaN(start)) return '00:00:00';
  const totalSec = Math.max(0, Math.floor((nowMs - start) / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

export const ExclusiveModePage: React.FC<ExclusiveModePageProps> = ({
  exclusiveState,
  serviceStatus,
  processes,
  customExemptions,
  preselectedExePath,
  onClearPreselection,
  onUpdateExemptions,
  onToggleExclusive,
  onEmergencyRestore,
  onElevateSession,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [userSelectedExe, setUserSelectedExe] = useState<string | null>(null);
  const [newExemption, setNewExemption] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [showTechNote, setShowTechNote] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Tick elapsed lockdown timer every second while active
  useEffect(() => {
    if (!exclusiveState.is_active) return;
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [exclusiveState.is_active]);

  // Live grouped selectable apps (always freshly derived from live telemetry!)
  const selectableGroups = useMemo<ApplicationGroup[]>(() => {
    return groupProcessesByApp(processes)
      .filter((g) => !g.isProtected && Boolean(g.exePath))
      .sort(
        (a, b) =>
          b.downloadBytesSec + b.uploadBytesSec - (a.downloadBytesSec + a.uploadBytesSec) ||
          a.displayName.localeCompare(b.displayName)
      );
  }, [processes]);

  // Keep locked onto active exclusive target if running, otherwise honor preselection or user choice
  const preferredExe = preselectedExePath || userSelectedExe;
  const activeSelectedExe = useMemo(() => {
    if (exclusiveState.is_active && exclusiveState.target_exe_path) {
      return exclusiveState.target_exe_path;
    }
    if (preferredExe) {
      const stillExists = selectableGroups.some(
        (g) => g.exePath.toLowerCase() === preferredExe.toLowerCase()
      );
      if (stillExists) return preferredExe;
    }
    return selectableGroups[0]?.exePath ?? null;
  }, [exclusiveState.is_active, exclusiveState.target_exe_path, preferredExe, selectableGroups]);

  const handleSelectTarget = (exePath: string) => {
    setUserSelectedExe(exePath);
    if (preselectedExePath) {
      onClearPreselection?.();
    }
  };

  // Always resolve the live ApplicationGroup object from current telemetry!
  const targetGroup = useMemo<ApplicationGroup | null>(() => {
    if (!activeSelectedExe) return null;
    return (
      selectableGroups.find((g) => g.exePath.toLowerCase() === activeSelectedExe.toLowerCase()) ??
      null
    );
  }, [activeSelectedExe, selectableGroups]);

  const filteredGroups = useMemo(() => {
    if (!searchQuery.trim()) return selectableGroups;
    const q = searchQuery.toLowerCase();
    return selectableGroups.filter(
      (g) =>
        g.displayName.toLowerCase().includes(q) ||
        g.rawName.toLowerCase().includes(q) ||
        g.exePath.toLowerCase().includes(q) ||
        (g.publisher ?? '').toLowerCase().includes(q)
    );
  }, [selectableGroups, searchQuery]);

  // Suggested quick-add companion apps (running apps other than current target & already exempt)
  const companionSuggestions = useMemo(() => {
    const exemptSet = new Set(customExemptions.map((e) => e.toLowerCase()));
    return selectableGroups
      .filter((g) => {
        if (activeSelectedExe && g.exePath.toLowerCase() === activeSelectedExe.toLowerCase()) {
          return false;
        }
        return (
          !exemptSet.has(g.exePath.toLowerCase()) && !exemptSet.has(g.rawName.toLowerCase())
        );
      })
      .slice(0, 4);
  }, [selectableGroups, customExemptions, activeSelectedExe]);

  const handleAddExemption = (val: string) => {
    const trimmed = val.trim();
    if (!trimmed) return;
    if (!customExemptions.some((ex) => ex.toLowerCase() === trimmed.toLowerCase())) {
      onUpdateExemptions([...customExemptions, trimmed]);
    }
    setNewExemption('');
  };

  const handleRemoveExemption = (path: string) => {
    onUpdateExemptions(customExemptions.filter((ex) => ex !== path));
  };

  const handleConfirmEngage = async () => {
    if (!targetGroup) return;
    setActionBusy(true);
    try {
      await onToggleExclusive(
        targetGroup.primaryProcess.pid,
        targetGroup.exePath,
        targetGroup.displayName,
        targetGroup.primaryProcess.creation_time,
        customExemptions
      );
      setConfirmOpen(false);
    } finally {
      setActionBusy(false);
    }
  };

  const handleDisengage = async () => {
    setActionBusy(true);
    try {
      await onToggleExclusive();
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="max-w-[1400px] mx-auto pb-8">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN: Live-Updating Grouped App Picker */}
        <SpotlightCard variant="panel" className="lg:col-span-5 p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="font-display text-base font-bold text-content-primary tracking-tight">
                Select Focus Target
              </h1>
              <p className="text-xs text-content-muted mt-0.5">
                Live throughput updates every tick · Protected OS processes excluded
              </p>
            </div>
            <span className="font-data text-[11px] px-2 py-0.5 rounded-full bx-well text-content-secondary">
              {selectableGroups.length} apps
            </span>
          </div>

          <div className="relative">
            <Search
              className="w-4 h-4 text-content-muted absolute left-3 top-1/2 -translate-y-1/2"
              strokeWidth={1.8}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter running apps..."
              className="w-full pl-9 pr-3 py-1.5 rounded-[8px] bx-well text-xs text-content-primary placeholder:text-content-muted"
            />
          </div>

          <div className="space-y-1.5 max-h-[calc(100vh-260px)] overflow-y-auto pr-1">
            {filteredGroups.length === 0 ? (
              <div className="py-12 text-center text-xs text-content-muted bx-well">
                No eligible running applications found.
              </div>
            ) : (
              filteredGroups.map((group) => {
                const isSelected =
                  activeSelectedExe?.toLowerCase() === group.exePath.toLowerCase();
                return (
                  <button
                    key={group.groupKey}
                    type="button"
                    disabled={exclusiveState.is_active}
                    onClick={() => handleSelectTarget(group.exePath)}
                    className={`w-full p-3 rounded-[10px] border text-left transition-all flex items-center gap-3 disabled:cursor-not-allowed ${
                      isSelected
                        ? 'bg-accent/14 border-accent/55 shadow-sm'
                        : 'bx-well hover:bg-surface-tertiary/70 disabled:opacity-45'
                    }`}
                  >
                    {group.iconDataUrl ? (
                      <img
                        src={group.iconDataUrl}
                        alt={group.displayName}
                        className="w-8 h-8 rounded-[7px] object-contain shrink-0"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-[7px] bg-surface-subtle border border-border flex items-center justify-center shrink-0">
                        <AppWindow className="w-4 h-4 text-content-secondary" strokeWidth={1.8} />
                      </div>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-content-primary truncate">
                          {group.displayName}
                        </span>
                        {group.processes.length > 1 && (
                          <span className="font-data text-[10px] px-1.5 py-0.2 rounded bx-well text-content-muted">
                            {group.processes.length} PIDs
                          </span>
                        )}
                      </div>
                      <div className="font-data text-[10px] text-content-muted truncate mt-0.5">
                        {group.publisher || group.rawName} · {group.connectionCount} sockets
                      </div>
                    </div>

                    <div className="text-right font-data text-[11px] shrink-0">
                      <div
                        className={
                          group.downloadBytesSec > 0
                            ? 'text-accent-bright font-semibold'
                            : 'text-content-muted'
                        }
                      >
                        ↓ {formatSpeed(group.downloadBytesSec)}
                      </div>
                      <div
                        className={
                          group.uploadBytesSec > 0 ? 'text-upload' : 'text-content-muted'
                        }
                      >
                        ↑ {formatSpeed(group.uploadBytesSec)}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </SpotlightCard>

        {/* RIGHT COLUMN: Tactical Exclusive Focus Control Deck */}
        <div className="lg:col-span-7 space-y-4">
          {/* Primary Target & Master Switch Card */}
          <SpotlightCard
            variant={exclusiveState.is_active ? 'danger' : 'panel'}
            className="p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-semibold ${
                    exclusiveState.is_active
                      ? 'bg-accent/20 border-accent/50 text-accent-bright'
                      : 'bx-well text-content-secondary'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      exclusiveState.is_active
                        ? 'bg-accent-bright animate-pulse'
                        : 'bg-content-muted'
                    }`}
                  />
                  <span>
                    {exclusiveState.is_active ? 'Exclusive Focus Locked' : 'Standby · Normal Routing'}
                  </span>
                </span>
                {serviceStatus.is_elevated && (
                  <span className="px-2 py-1 rounded-full bx-well font-data text-[10px] text-content-secondary">
                    WFP ALE Kernel Layer
                  </span>
                )}
              </div>

              {exclusiveState.is_active && (
                <div className="inline-flex items-center gap-1.5 font-data text-xs font-semibold text-accent-bright">
                  <Clock className="w-3.5 h-3.5" strokeWidth={2} />
                  <span>{formatElapsed(exclusiveState.activated_at, nowMs)}</span>
                </div>
              )}
            </div>

            {/* Selected Target Hero Readout */}
            {targetGroup ? (
              <div className="p-4 bx-well flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  {targetGroup.iconDataUrl ? (
                    <img
                      src={targetGroup.iconDataUrl}
                      alt={targetGroup.displayName}
                      className="w-11 h-11 rounded-[10px] object-contain shrink-0"
                    />
                  ) : (
                    <div className="w-11 h-11 rounded-[10px] bg-accent/15 border border-accent/35 flex items-center justify-center shrink-0 text-accent-bright">
                      <Crosshair className="w-5 h-5" strokeWidth={2} />
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="font-display text-base font-bold text-content-primary truncate">
                      {targetGroup.displayName}
                    </div>
                    <div className="font-data text-[11px] text-content-muted truncate mt-0.5">
                      {targetGroup.processes.length} process
                      {targetGroup.processes.length === 1 ? '' : 'es'} ·{' '}
                      {targetGroup.connectionCount} sockets ·{' '}
                      {formatBytes(targetGroup.totalDownloadBytes + targetGroup.totalUploadBytes)}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-4 shrink-0 font-data">
                  <div className="text-right">
                    <div className="text-sm font-bold text-accent-bright inline-flex items-center gap-1">
                      <ArrowDown className="w-3.5 h-3.5" strokeWidth={2.2} />
                      {formatSpeed(targetGroup.downloadBytesSec)}
                    </div>
                    <div className="text-xs font-medium text-upload flex items-center justify-end gap-1 mt-0.5">
                      <ArrowUp className="w-3 h-3" strokeWidth={2.2} />
                      {formatSpeed(targetGroup.uploadBytesSec)}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="p-5 bx-well text-center text-xs text-content-muted">
                Choose a running application on the left to focus all available bandwidth onto it.
              </div>
            )}

            {/* Primary Authoritative Engage / Disengage Action */}
            <div className="flex flex-wrap items-center gap-2.5">
              {exclusiveState.is_active ? (
                <button
                  type="button"
                  onClick={handleDisengage}
                  disabled={actionBusy}
                  className="flex-1 py-2.5 px-4 rounded-[9px] bg-accent hover:bg-accent-hover text-accent-fg font-display text-sm font-bold shadow-crimson inline-flex items-center justify-center gap-2 transition-all disabled:opacity-50"
                >
                  <Unlock className="w-4 h-4" strokeWidth={2.2} />
                  <span>Disengage Exclusive Focus</span>
                </button>
              ) : !serviceStatus.is_elevated && onElevateSession ? (
                <button
                  type="button"
                  onClick={onElevateSession}
                  className="flex-1 py-2.5 px-4 rounded-[9px] bg-accent hover:bg-accent-hover text-accent-fg font-display text-sm font-bold shadow-crimson inline-flex items-center justify-center gap-2 transition-all"
                >
                  <Shield className="w-4 h-4" strokeWidth={2.2} />
                  <span>Elevate as Administrator (UAC) to Unlock Focus</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmOpen(true)}
                  disabled={!targetGroup || actionBusy}
                  className="flex-1 py-2.5 px-4 rounded-[9px] bg-accent hover:bg-accent-hover text-accent-fg font-display text-sm font-bold shadow-crimson inline-flex items-center justify-center gap-2 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Lock className="w-4 h-4" strokeWidth={2.2} />
                  <span>
                    Engage Exclusive Focus
                    {targetGroup ? ` · ${targetGroup.displayName}` : ''}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={onEmergencyRestore}
                className="py-2.5 px-3.5 rounded-[9px] bx-control hover:bg-surface-tertiary text-content-secondary hover:text-content-primary text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                title="Purge all BandwidthX WFP filters immediately"
              >
                <RotateCcw className="w-3.5 h-3.5" strokeWidth={2} />
                <span>Emergency Restore</span>
              </button>
            </div>

            {/* Active Lockdown Telemetry Strip */}
            {exclusiveState.is_active && (
              <div className="pt-3 border-t border-accent/25 space-y-2.5">
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="p-2.5 bx-well">
                    <div className="text-[10px] text-content-muted">Blocked Apps</div>
                    <div className="font-data text-sm font-bold text-accent-bright mt-0.5">
                      {exclusiveState.restricted_apps_count} isolated
                    </div>
                  </div>
                  <div className="p-2.5 bx-well">
                    <div className="text-[10px] text-content-muted">Active WFP Filters</div>
                    <div className="font-data text-sm font-bold text-content-primary mt-0.5">
                      {serviceStatus.active_filter_count} rules
                    </div>
                  </div>
                  <div className="p-2.5 bx-well">
                    <div className="text-[10px] text-content-muted">IPv4 Sockets Closed</div>
                    <div className="font-data text-sm font-bold text-status-success mt-0.5">
                      {exclusiveState.teardown_report?.ipv4_terminated ?? 0} torn down
                    </div>
                  </div>
                </div>
                {exclusiveState.teardown_report?.ipv6_notice && (
                  <div className="px-3 py-2 rounded-[8px] bx-well text-[11px] text-content-secondary flex items-center gap-2">
                    <CheckCircle2 className="w-3.5 h-3.5 text-status-success shrink-0" />
                    <span>{exclusiveState.teardown_report.ipv6_notice}</span>
                  </div>
                )}
              </div>
            )}
          </SpotlightCard>

          {/* Compact Allow-List (Exemptions) Manager */}
          <SpotlightCard className="p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4 text-accent-bright" strokeWidth={1.9} />
                <h2 className="font-display text-sm font-bold text-content-primary">
                  Allow-List Exemptions
                </h2>
              </div>
              <span className="font-data text-[11px] text-content-muted">
                {CORE_WINDOWS_ESSENTIALS.length} core + {customExemptions.length} custom
              </span>
            </div>

            {/* Core Windows Essentials Pills */}
            <div className="flex flex-wrap items-center gap-1.5">
              {CORE_WINDOWS_ESSENTIALS.map((name) => (
                <span
                  key={name}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-full bx-well font-data text-[11px] text-content-secondary"
                  title="Always permitted to preserve Windows DNS, DHCP, and networking"
                >
                  <Lock className="w-2.5 h-2.5 text-status-success" strokeWidth={2} />
                  <span>{name}</span>
                </span>
              ))}

              {customExemptions.map((path) => (
                <span
                  key={path}
                  className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-full bg-accent/12 border border-accent/30 font-data text-[11px] text-content-primary"
                  title={path}
                >
                  <span>{getFileNameFromPath(path)}</span>
                  <button
                    type="button"
                    disabled={exclusiveState.is_active}
                    onClick={() => handleRemoveExemption(path)}
                    aria-label={`Remove ${path} exemption`}
                    className="p-0.5 rounded-full hover:bg-accent/25 text-content-secondary hover:text-accent-bright disabled:opacity-40"
                  >
                    <X className="w-3 h-3" strokeWidth={2} />
                  </button>
                </span>
              ))}
            </div>

            {/* Add Custom Companion App */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleAddExemption(newExemption);
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={newExemption}
                onChange={(e) => setNewExemption(e.target.value)}
                disabled={exclusiveState.is_active}
                placeholder="Add companion app name or full exe path (e.g. Discord.exe)"
                className="flex-1 px-3 py-1.5 rounded-[8px] bx-well font-data text-xs text-content-primary placeholder:text-content-muted disabled:opacity-45"
              />
              <button
                type="submit"
                disabled={exclusiveState.is_active || !newExemption.trim()}
                className="px-3 py-1.5 rounded-[8px] bg-accent hover:bg-accent-hover text-accent-fg text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5" strokeWidth={2} />
                <span>Add</span>
              </button>
            </form>

            {/* Quick-Add Companion Chips from Running Apps */}
            {companionSuggestions.length > 0 && !exclusiveState.is_active && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[11px] text-content-muted mr-1">Quick exempt:</span>
                {companionSuggestions.map((g) => (
                  <button
                    key={g.groupKey}
                    type="button"
                    onClick={() => handleAddExemption(g.rawName)}
                    className="px-2 py-0.5 rounded-full bx-control hover:bg-surface-tertiary text-[11px] text-content-secondary hover:text-content-primary inline-flex items-center gap-1 transition-colors"
                  >
                    <Plus className="w-2.5 h-2.5 text-accent-bright" strokeWidth={2} />
                    <span>{g.displayName}</span>
                  </button>
                ))}
              </div>
            )}
          </SpotlightCard>

          {/* Compact Collapsible WFP Technical & Safety Note */}
          <SpotlightCard className="p-3.5">
            <button
              type="button"
              onClick={() => setShowTechNote((v) => !v)}
              className="w-full flex items-center justify-between text-xs font-medium text-content-secondary hover:text-content-primary transition-colors"
            >
              <span className="inline-flex items-center gap-2">
                <ShieldAlert className="w-3.5 h-3.5 text-status-warning" strokeWidth={2} />
                <span>Dynamic WFP Session Safety &amp; IPv6 Details</span>
              </span>
              {showTechNote ? (
                <ChevronUp className="w-4 h-4 text-content-muted" />
              ) : (
                <ChevronDown className="w-4 h-4 text-content-muted" />
              )}
            </button>
            {showTechNote && (
              <div className="mt-3 pt-3 border-t border-border text-xs text-content-secondary space-y-2 leading-relaxed">
                <p>
                  All rules run inside a dynamic Windows Filtering Platform session (
                  <code className="font-data text-content-primary">FWPM_SESSION_FLAG_DYNAMIC</code>
                  ). If BandwidthX closes or Windows restarts, the OS automatically removes every
                  filter.
                </p>
                <p>
                  Existing non-exempt IPv4 TCP connections are closed immediately on activation.
                  Windows user-mode IP Helper cannot force-close pre-existing IPv6 sockets, though
                  all new IPv6 attempts are blocked at the ALE layer.
                </p>
              </div>
            )}
          </SpotlightCard>
        </div>
      </div>

      {/* Confirmation Modal */}
      <ConfirmModal
        open={confirmOpen && Boolean(targetGroup)}
        title="Engage Exclusive Bandwidth Focus"
        description={
          targetGroup ? (
            <>
              <p>
                Only <strong className="text-content-primary">{targetGroup.displayName}</strong>,
                essential Windows networking (DNS/DHCP/Loopback), and{' '}
                <strong className="text-content-primary">{customExemptions.length}</strong> custom
                exemption(s) will retain internet access.
              </p>
              <p>
                All other running applications will be isolated at the WFP ALE layer and their
                active IPv4 sockets closed. Click <strong>Restore</strong> in the topbar at any
                time to revert instantly.
              </p>
            </>
          ) : null
        }
        details={targetGroup?.exePath || null}
        confirmLabel="Engage Focus Lockdown"
        tone="crimson"
        loading={actionBusy}
        onConfirm={handleConfirmEngage}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
};
