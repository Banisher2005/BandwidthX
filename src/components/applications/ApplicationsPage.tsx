import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AppWindow,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Info,
  Lock,
  RotateCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Skull,
  X,
} from 'lucide-react';
import {
  ApplicationGroup,
  NetworkRule,
  ProcessNetworkInfo,
  SignatureStatus,
} from '../../types';
import { formatBytes, formatSpeed, truncateMiddle } from '../../utils/format';
import { groupProcessesByApp } from '../../utils/grouping';
import { api } from '../../services/api';
import { SpotlightCard } from '../ui/SpotlightCard';
import { ConfirmModal } from '../ui/ConfirmModal';

interface ApplicationsPageProps {
  processes: ProcessNetworkInfo[];
  rules: NetworkRule[];
  telemetrySource?: string;
  onToggleBlock: (process: ProcessNetworkInfo) => Promise<void> | void;
  onSelectExclusive: (group: ApplicationGroup) => void;
  onRefresh: () => void;
  onNotification: (msg: string) => void;
}

type SortField = 'speed' | 'download' | 'upload' | 'total' | 'name' | 'connections';
type FilterType = 'all' | 'active' | 'blocked' | 'allowed';

function SignatureBadge({
  status,
  publisher,
}: {
  status: SignatureStatus;
  publisher: string | null;
}) {
  if (status === 'microsoft') {
    return (
      <span
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] text-[10px] font-medium bg-status-success/12 text-status-success border border-status-success/25"
        title={publisher ? `Verified: ${publisher}` : 'Verified Microsoft Windows Binary'}
      >
        <ShieldCheck className="w-2.5 h-2.5" strokeWidth={2} />
        <span>Microsoft</span>
      </span>
    );
  }
  if (status === 'signed') {
    return (
      <span
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] text-[10px] font-medium bg-status-success/10 text-status-success"
        title={publisher ? `Signed by ${publisher}` : 'Digitally Signed'}
      >
        <ShieldCheck className="w-2.5 h-2.5" strokeWidth={2} />
        <span>Signed</span>
      </span>
    );
  }
  if (status === 'unsigned') {
    return (
      <span
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] text-[10px] font-medium bg-status-warning/15 text-status-warning"
        title="No valid Authenticode signature"
      >
        <ShieldAlert className="w-2.5 h-2.5" strokeWidth={2} />
        <span>Unsigned</span>
      </span>
    );
  }
  return null;
}

function ProcessIcon({ iconDataUrl, alt }: { iconDataUrl: string | null; alt: string }) {
  if (iconDataUrl) {
    return (
      <img
        src={iconDataUrl}
        alt={alt}
        className="w-7 h-7 rounded-[7px] object-contain shrink-0"
        loading="lazy"
      />
    );
  }
  return (
    <div className="w-7 h-7 rounded-[7px] bx-well flex items-center justify-center shrink-0">
      <AppWindow className="w-3.5 h-3.5 text-content-secondary" strokeWidth={1.8} />
    </div>
  );
}

export const ApplicationsPage: React.FC<ApplicationsPageProps> = ({
  processes,
  telemetrySource = 'etw',
  onToggleBlock,
  onSelectExclusive,
  onRefresh,
  onNotification,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [filterType, setFilterType] = useState<FilterType>('all');
  const [sortField, setSortField] = useState<SortField>('speed');
  const [sortAsc, setSortAsc] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [selectedGroupKey, setSelectedGroupKey] = useState<string | null>(null);
  const [blockingKeys, setBlockingKeys] = useState<Record<string, boolean>>({});
  const [terminateTarget, setTerminateTarget] = useState<ProcessNetworkInfo | null>(null);
  const [isTerminating, setIsTerminating] = useState(false);

  const groupedApps = useMemo(() => groupProcessesByApp(processes), [processes]);

  // Keep inspected drawer live-updating from current telemetry snapshot
  const selectedGroup = useMemo(
    () => (selectedGroupKey ? groupedApps.find((g) => g.groupKey === selectedGroupKey) ?? null : null),
    [groupedApps, selectedGroupKey]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && selectedGroupKey && !terminateTarget) {
        setSelectedGroupKey(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedGroupKey, terminateTarget]);

  const filteredGroups = useMemo(() => {
    return groupedApps
      .filter((g) => {
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase();
          const hit =
            g.displayName.toLowerCase().includes(q) ||
            g.rawName.toLowerCase().includes(q) ||
            g.exePath.toLowerCase().includes(q) ||
            (g.publisher ?? '').toLowerCase().includes(q) ||
            g.hostedServices.some((s) => s.toLowerCase().includes(q)) ||
            g.processes.some((p) => p.pid.toString().includes(q));
          if (!hit) return false;
        }
        if (filterType === 'active') return g.downloadBytesSec > 0 || g.uploadBytesSec > 0;
        if (filterType === 'blocked') return g.isBlocked;
        if (filterType === 'allowed') return !g.isBlocked;
        return true;
      })
      .sort((a, b) => {
        let cmp = 0;
        if (sortField === 'speed') {
          cmp = b.downloadBytesSec + b.uploadBytesSec - (a.downloadBytesSec + a.uploadBytesSec);
        } else if (sortField === 'download') {
          cmp = b.downloadBytesSec - a.downloadBytesSec;
        } else if (sortField === 'upload') {
          cmp = b.uploadBytesSec - a.uploadBytesSec;
        } else if (sortField === 'total') {
          cmp =
            b.totalDownloadBytes + b.totalUploadBytes - (a.totalDownloadBytes + a.totalUploadBytes);
        } else if (sortField === 'connections') {
          cmp = b.connectionCount - a.connectionCount;
        } else if (sortField === 'name') {
          cmp = a.displayName.localeCompare(b.displayName);
        }
        return sortAsc ? -cmp : cmp;
      });
  }, [groupedApps, searchQuery, filterType, sortField, sortAsc]);

  const maxGroupBps = useMemo(() => {
    let max = 1;
    for (const g of filteredGroups) {
      const sum = g.downloadBytesSec + g.uploadBytesSec;
      if (sum > max) max = sum;
    }
    return max;
  }, [filteredGroups]);

  const handleSort = useCallback(
    (field: SortField) => {
      if (sortField === field) setSortAsc((p) => !p);
      else {
        setSortField(field);
        setSortAsc(false);
      }
    },
    [sortField]
  );

  const handleToggleExpand = useCallback((key: string) => {
    setExpandedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleBlockClick = async (group: ApplicationGroup) => {
    setBlockingKeys((prev) => ({ ...prev, [group.groupKey]: true }));
    try {
      await onToggleBlock(group.primaryProcess);
    } finally {
      setBlockingKeys((prev) => ({ ...prev, [group.groupKey]: false }));
    }
  };

  const executeTermination = async () => {
    if (!terminateTarget) return;
    try {
      setIsTerminating(true);
      await api.terminateProcess(terminateTarget.pid, terminateTarget.creation_time);
      onNotification(
        `Terminated ${terminateTarget.display_name || terminateTarget.name} (PID ${terminateTarget.pid})`
      );
      setTerminateTarget(null);
      setSelectedGroupKey(null);
      onRefresh();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onNotification(`Termination failed: ${msg}`);
    } finally {
      setIsTerminating(false);
    }
  };

  const activeCount = useMemo(
    () => groupedApps.filter((g) => g.downloadBytesSec > 0 || g.uploadBytesSec > 0).length,
    [groupedApps]
  );
  const blockedCount = useMemo(() => groupedApps.filter((g) => g.isBlocked).length, [groupedApps]);

  return (
    <div className="max-w-[1400px] mx-auto space-y-4 pb-8">
      {/* Header & Controls */}
      <SpotlightCard variant="panel" className="p-4 space-y-3.5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-base font-bold text-content-primary tracking-tight">
              Applications{' '}
              <span className="font-data text-xs font-medium text-content-muted ml-1">
                {filteredGroups.length} grouped · {activeCount} active
              </span>
            </h1>
            <p className="text-xs text-content-secondary mt-0.5">
              Per-application live bandwidth, WFP firewall blocking, and one-click Exclusive Focus.
            </p>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <div
              className="px-2.5 py-1.5 rounded-[7px] bx-well text-content-secondary inline-flex items-center gap-1.5 cursor-help"
              title={
                telemetrySource === 'etw'
                  ? 'Per-PID TCP+UDP bytes collected by privileged ETW Kernel Network session.'
                  : 'Service ETW inactive: TCP rates measured via EStats. Start the BandwidthX Service for full TCP+UDP accuracy.'
              }
            >
              <Info className="w-3.5 h-3.5 text-accent-bright" strokeWidth={1.9} />
              <span className="font-data text-[11px]">
                {telemetrySource === 'etw' ? 'ETW Kernel (TCP+UDP)' : 'TCP EStats Fallback'}
              </span>
            </div>

            <button
              type="button"
              onClick={onRefresh}
              aria-label="Refresh applications"
              title="Refresh process telemetry"
              className="p-1.5 rounded-[7px] bx-control hover:bg-surface-tertiary text-content-secondary hover:text-content-primary transition-colors"
            >
              <RotateCw className="w-3.5 h-3.5" strokeWidth={1.9} />
            </button>
          </div>
        </div>

        {/* Search + Filter + Sort Row */}
        <div className="flex flex-col lg:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search
              className="w-4 h-4 text-content-muted absolute left-3 top-1/2 -translate-y-1/2"
              strokeWidth={1.8}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search app, publisher, hosted service, PID, or path..."
              className="w-full pl-9 pr-3 py-1.5 rounded-[8px] bx-well text-xs text-content-primary placeholder:text-content-muted"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 p-1 rounded-[8px] bx-well text-xs">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'active', label: `Active (${activeCount})` },
                  { id: 'blocked', label: `Blocked (${blockedCount})` },
                  { id: 'allowed', label: 'Allowed' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterType(tab.id)}
                  className={`px-2.5 py-1 rounded-[6px] font-medium transition-colors whitespace-nowrap ${
                    filterType === tab.id
                      ? 'bg-accent text-accent-fg font-semibold'
                      : 'text-content-secondary hover:text-content-primary'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <select
              aria-label="Sort applications"
              value={sortField}
              onChange={(e) => setSortField(e.target.value as SortField)}
              className="px-2.5 py-1.5 rounded-[8px] bx-well text-xs text-content-primary cursor-pointer"
            >
              <option value="speed">Sort: Live Speed</option>
              <option value="download">Sort: Download</option>
              <option value="upload">Sort: Upload</option>
              <option value="total">Sort: Session Volume</option>
              <option value="connections">Sort: Sockets</option>
              <option value="name">Sort: Name</option>
            </select>
          </div>
        </div>
      </SpotlightCard>

      {/* Applications Table */}
      <SpotlightCard className="overflow-hidden">
        {filteredGroups.length === 0 ? (
          <div className="py-16 text-center text-content-muted text-xs">
            No applications match your current filter.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[calc(100vh-280px)] overflow-y-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="sticky top-0 z-10 bg-surface-solid/95 backdrop-blur-md">
                <tr className="border-b border-border text-content-muted font-data text-[10px]">
                  <th
                    onClick={() => handleSort('name')}
                    className="py-2.5 px-4 font-semibold cursor-pointer hover:text-content-primary select-none"
                  >
                    <span className="inline-flex items-center gap-1">
                      Application <ArrowUpDown className="w-3 h-3 opacity-60" />
                    </span>
                  </th>
                  <th
                    onClick={() => handleSort('connections')}
                    className="py-2.5 px-3 font-semibold cursor-pointer hover:text-content-primary select-none"
                  >
                    Processes
                  </th>
                  <th
                    onClick={() => handleSort('download')}
                    className="py-2.5 px-3 font-semibold cursor-pointer hover:text-content-primary select-none"
                  >
                    <span className="inline-flex items-center gap-1">
                      Download <ArrowDown className="w-3 h-3 text-accent-bright" />
                    </span>
                  </th>
                  <th
                    onClick={() => handleSort('upload')}
                    className="py-2.5 px-3 font-semibold cursor-pointer hover:text-content-primary select-none"
                  >
                    <span className="inline-flex items-center gap-1">
                      Upload <ArrowUp className="w-3 h-3 text-upload" />
                    </span>
                  </th>
                  <th
                    onClick={() => handleSort('total')}
                    className="py-2.5 px-3 font-semibold cursor-pointer hover:text-content-primary select-none"
                  >
                    Session Total
                  </th>
                  <th className="py-2.5 px-3 font-semibold">State</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredGroups.map((group) => {
                  const hasChildren = group.processes.length > 1;
                  const isExpanded = Boolean(expandedGroups[group.groupKey]);
                  const hasSpeed = group.downloadBytesSec > 0 || group.uploadBytesSec > 0;
                  const blockDisabled = group.isProtected || !group.exePath;
                  const terminateDisabled = group.isProtected || group.primaryProcess.pid <= 4;
                  const isBlocking = Boolean(blockingKeys[group.groupKey]);
                  const dlPct = Math.min(100, (group.downloadBytesSec / maxGroupBps) * 100);
                  const ulPct = Math.min(100, (group.uploadBytesSec / maxGroupBps) * 100);

                  return (
                    <React.Fragment key={group.groupKey}>
                      <tr
                        className="hover:bg-surface-tertiary/70 transition-colors cursor-pointer"
                        onClick={() => setSelectedGroupKey(group.groupKey)}
                      >
                        {/* Application Identity */}
                        <td className="py-3 px-4 max-w-sm">
                          <div className="flex items-center gap-2.5">
                            {hasChildren ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleToggleExpand(group.groupKey);
                                }}
                                aria-label={
                                  isExpanded
                                    ? `Collapse ${group.displayName}`
                                    : `Expand ${group.displayName}`
                                }
                                className="p-1 rounded-[5px] hover:bg-surface-hover text-content-secondary"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="w-3.5 h-3.5" strokeWidth={2} />
                                ) : (
                                  <ChevronRight className="w-3.5 h-3.5" strokeWidth={2} />
                                )}
                              </button>
                            ) : (
                              <span className="w-5 shrink-0" />
                            )}

                            <ProcessIcon iconDataUrl={group.iconDataUrl} alt={group.displayName} />

                            <div className="min-w-0 flex-1">
                              <div className="font-semibold text-content-primary truncate flex items-center gap-1.5">
                                <span className="truncate" title={group.displayName}>
                                  {group.displayName}
                                </span>
                                {group.isProtected && (
                                  <span
                                    className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded-[5px] bx-well text-content-muted"
                                    title="Protected Windows process"
                                  >
                                    <Lock className="w-2.5 h-2.5" strokeWidth={2} />
                                    <span>System</span>
                                  </span>
                                )}
                                {group.isExclusiveTarget && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded-[5px] bg-accent text-accent-fg font-semibold">
                                    Focused
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2 mt-0.5">
                                <SignatureBadge
                                  status={group.signatureStatus}
                                  publisher={group.publisher}
                                />
                                <span
                                  className="text-[10px] font-data text-content-muted truncate"
                                  title={group.exePath || group.rawName}
                                >
                                  {group.publisher
                                    ? `${group.publisher} · ${group.rawName}`
                                    : truncateMiddle(group.exePath || group.rawName, 36)}
                                </span>
                              </div>
                            </div>
                          </div>
                        </td>

                        {/* PIDs / Sockets */}
                        <td className="py-3 px-3 font-data text-content-secondary">
                          <div>
                            {hasChildren
                              ? `${group.processes.length} PIDs`
                              : `PID ${group.primaryProcess.pid}`}
                          </div>
                          <div className="text-[10px] text-content-muted">
                            {group.connectionCount} sockets
                          </div>
                        </td>

                        {/* Download + Micro Bar */}
                        <td className="py-3 px-3 font-data">
                          <div
                            className={
                              group.downloadBytesSec > 0
                                ? 'text-accent-bright font-semibold'
                                : 'text-content-muted'
                            }
                          >
                            {formatSpeed(group.downloadBytesSec)}
                          </div>
                          <div className="mt-1 h-1 w-20 rounded-full bg-surface-hover overflow-hidden">
                            <div
                              className="h-full bg-accent-bright transition-all duration-300"
                              style={{
                                width: `${group.downloadBytesSec > 0 ? Math.max(6, dlPct) : 0}%`,
                              }}
                            />
                          </div>
                        </td>

                        {/* Upload + Micro Bar */}
                        <td className="py-3 px-3 font-data">
                          <div
                            className={
                              group.uploadBytesSec > 0
                                ? 'text-upload font-semibold'
                                : 'text-content-muted'
                            }
                          >
                            {formatSpeed(group.uploadBytesSec)}
                          </div>
                          <div className="mt-1 h-1 w-20 rounded-full bg-surface-hover overflow-hidden">
                            <div
                              className="h-full bg-upload transition-all duration-300"
                              style={{
                                width: `${group.uploadBytesSec > 0 ? Math.max(6, ulPct) : 0}%`,
                              }}
                            />
                          </div>
                        </td>

                        {/* Total */}
                        <td className="py-3 px-3 font-data text-content-secondary">
                          {formatBytes(group.totalDownloadBytes + group.totalUploadBytes)}
                        </td>

                        {/* Status */}
                        <td className="py-3 px-3">
                          {group.isBlocked ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-status-danger/12 border border-status-danger/30 text-status-danger text-[11px] font-semibold">
                              <ShieldX className="w-3 h-3" strokeWidth={2} />
                              <span>Blocked</span>
                            </span>
                          ) : hasSpeed ? (
                            <span className="inline-flex items-center gap-1.5 text-status-success text-[11px] font-semibold">
                              <span className="w-1.5 h-1.5 rounded-full bg-status-success" />
                              <span>Active</span>
                            </span>
                          ) : (
                            <span className="text-content-muted text-[11px]">Idle</span>
                          )}
                        </td>

                        {/* Actions */}
                        <td
                          className="py-3 px-4 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => onSelectExclusive(group)}
                              disabled={blockDisabled}
                              title={`Focus all bandwidth onto ${group.displayName}`}
                              className="px-2.5 py-1 rounded-[6px] bg-accent/12 hover:bg-accent hover:text-accent-fg border border-accent/30 text-accent-bright text-[11px] font-semibold inline-flex items-center gap-1 transition-colors disabled:opacity-35 disabled:cursor-not-allowed"
                            >
                              <Crosshair className="w-3 h-3" strokeWidth={2} />
                              <span>Focus</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => handleBlockClick(group)}
                              disabled={blockDisabled || isBlocking}
                              className={`px-2.5 py-1 rounded-[6px] text-[11px] font-semibold inline-flex items-center gap-1 transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${
                                group.isBlocked
                                  ? 'bg-status-success/15 hover:bg-status-success/25 text-status-success border border-status-success/30'
                                  : 'bx-control hover:bg-surface-tertiary text-content-primary'
                              }`}
                            >
                              {isBlocking && <RotateCw className="w-3 h-3 animate-spin" />}
                              <span>{group.isBlocked ? 'Unblock' : 'Block'}</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setTerminateTarget(group.primaryProcess)}
                              disabled={terminateDisabled || hasChildren}
                              aria-label={`Terminate ${group.displayName}`}
                              title={
                                terminateDisabled
                                  ? 'Protected system process'
                                  : hasChildren
                                  ? 'Expand row to terminate an individual worker PID'
                                  : `Terminate ${group.displayName} (PID ${group.primaryProcess.pid})`
                              }
                              className="p-1.5 rounded-[6px] bg-status-danger/10 hover:bg-status-danger/20 border border-status-danger/30 text-status-danger transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                            >
                              <Skull className="w-3.5 h-3.5" strokeWidth={1.8} />
                            </button>
                          </div>
                        </td>
                      </tr>

                      {/* Smooth Expanded Child Worker PIDs */}
                      {isExpanded &&
                        hasChildren &&
                        group.processes.map((proc) => (
                          <tr
                            key={`${group.groupKey}-${proc.pid}`}
                            className="bg-surface-well/65 hover:bg-surface-tertiary/60 text-[11px]"
                          >
                            <td className="py-2 pl-14 pr-4 font-data text-content-secondary">
                              {proc.name} <span className="text-content-muted">(worker)</span>
                            </td>
                            <td className="py-2 px-3 font-data text-content-secondary">
                              PID {proc.pid}
                            </td>
                            <td className="py-2 px-3 font-data text-accent-bright">
                              {formatSpeed(proc.download_bytes_sec)}
                            </td>
                            <td className="py-2 px-3 font-data text-upload">
                              {formatSpeed(proc.upload_bytes_sec)}
                            </td>
                            <td className="py-2 px-3 font-data text-content-secondary">
                              {formatBytes(proc.total_download_bytes + proc.total_upload_bytes)}
                            </td>
                            <td className="py-2 px-3 font-data text-content-muted">
                              {proc.active_tcp_connections} TCP · {proc.active_udp_endpoints} UDP
                            </td>
                            <td className="py-2 px-4 text-right">
                              <button
                                type="button"
                                onClick={() => setTerminateTarget(proc)}
                                disabled={group.isProtected || proc.pid <= 4}
                                aria-label={`Terminate PID ${proc.pid}`}
                                className="p-1 rounded-[5px] bg-status-danger/10 hover:bg-status-danger/20 text-status-danger border border-status-danger/30 disabled:opacity-35"
                              >
                                <Skull className="w-3 h-3" strokeWidth={1.8} />
                              </button>
                            </td>
                          </tr>
                        ))}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </SpotlightCard>

      {/* Application Inspector Drawer / Modal */}
      {selectedGroup && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="bx-app-inspector-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm"
          onClick={() => setSelectedGroupKey(null)}
        >
          <div
            className="max-w-lg w-full bx-panel p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <ProcessIcon
                  iconDataUrl={selectedGroup.iconDataUrl}
                  alt={selectedGroup.displayName}
                />
                <div className="min-w-0">
                  <h3
                    id="bx-app-inspector-title"
                    className="font-display text-sm font-bold text-content-primary truncate"
                  >
                    {selectedGroup.displayName}
                  </h3>
                  <div className="font-data text-[11px] text-content-muted mt-0.5">
                    {selectedGroup.processes.length === 1
                      ? `PID ${selectedGroup.primaryProcess.pid}`
                      : `${selectedGroup.processes.length} processes`}{' '}
                    · {selectedGroup.activeTcpConnections} TCP / {selectedGroup.activeUdpEndpoints}{' '}
                    UDP
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedGroupKey(null)}
                aria-label="Close details"
                className="p-1.5 rounded-[6px] text-content-muted hover:text-content-primary hover:bg-surface-tertiary"
              >
                <X className="w-4 h-4" strokeWidth={1.9} />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-3 bx-well">
                <div className="text-[11px] text-content-muted">Live Download</div>
                <div className="font-data text-base font-bold text-accent-bright mt-1">
                  {formatSpeed(selectedGroup.downloadBytesSec)}
                </div>
                <div className="font-data text-[10px] text-content-muted mt-0.5">
                  Session {formatBytes(selectedGroup.totalDownloadBytes)}
                </div>
              </div>
              <div className="p-3 bx-well">
                <div className="text-[11px] text-content-muted">Live Upload</div>
                <div className="font-data text-base font-bold text-upload mt-1">
                  {formatSpeed(selectedGroup.uploadBytesSec)}
                </div>
                <div className="font-data text-[10px] text-content-muted mt-0.5">
                  Session {formatBytes(selectedGroup.totalUploadBytes)}
                </div>
              </div>
            </div>

            <div className="p-3 bx-well space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-content-secondary">Publisher &amp; Trust</span>
                <span className="flex items-center gap-2">
                  {selectedGroup.publisher && (
                    <span className="text-content-primary font-medium">
                      {selectedGroup.publisher}
                    </span>
                  )}
                  <SignatureBadge
                    status={selectedGroup.signatureStatus}
                    publisher={selectedGroup.publisher}
                  />
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-content-secondary">WFP Access Policy</span>
                <span
                  className={`font-semibold ${
                    selectedGroup.isBlocked ? 'text-status-danger' : 'text-status-success'
                  }`}
                >
                  {selectedGroup.isBlocked ? 'Blocked via WFP' : 'Allowed'}
                </span>
              </div>
              {selectedGroup.exePath && (
                <div className="pt-2 border-t border-border">
                  <div className="text-[10px] text-content-muted mb-1">Executable Path</div>
                  <div className="font-data text-[11px] text-content-primary break-all select-all">
                    {selectedGroup.exePath}
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              {!selectedGroup.isProtected && selectedGroup.exePath && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const target = selectedGroup;
                      setSelectedGroupKey(null);
                      onSelectExclusive(target);
                    }}
                    className="px-3.5 py-1.5 rounded-[7px] bg-accent hover:bg-accent-hover text-accent-fg text-xs font-semibold inline-flex items-center gap-1.5 shadow-crimson"
                  >
                    <Crosshair className="w-3.5 h-3.5" strokeWidth={2} />
                    <span>Focus Bandwidth</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleBlockClick(selectedGroup)}
                    className="px-3.5 py-1.5 rounded-[7px] bx-control hover:bg-surface-tertiary text-content-primary text-xs font-semibold"
                  >
                    {selectedGroup.isBlocked ? 'Unblock Internet' : 'Block Internet'}
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => setSelectedGroupKey(null)}
                className="px-3 py-1.5 rounded-[7px] bx-control hover:bg-surface-tertiary text-content-secondary text-xs font-medium"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Process Termination Modal */}
      <ConfirmModal
        open={Boolean(terminateTarget)}
        title="Terminate Process"
        description={
          terminateTarget ? (
            <p>
              Immediately terminate{' '}
              <strong className="text-content-primary font-data">
                {terminateTarget.display_name || terminateTarget.name}
              </strong>{' '}
              (PID <span className="font-data">{terminateTarget.pid}</span>)? Unsaved data in this
              process instance will be lost.
            </p>
          ) : null
        }
        details={terminateTarget?.exe_path || null}
        confirmLabel="Terminate Process"
        tone="danger"
        loading={isTerminating}
        onConfirm={executeTermination}
        onCancel={() => setTerminateTarget(null)}
      />
    </div>
  );
};
