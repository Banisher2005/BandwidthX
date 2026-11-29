import React, { useState, useMemo, useCallback } from 'react';
import {
  Search,
  ArrowUpDown,
  ShieldCheck,
  ShieldX,
  ShieldAlert,
  AppWindow,
  X,
  Info,
  Skull,
  AlertTriangle,
  RotateCw,
  Layers,
  ArrowDown,
  ArrowUp,
  ChevronRight,
  ChevronDown,
  Lock,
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

interface ApplicationsPageProps {
  processes: ProcessNetworkInfo[];
  rules: NetworkRule[];
  onToggleBlock: (process: ProcessNetworkInfo) => void;
  onSelectExclusive: (process: ProcessNetworkInfo) => void;
  onRefresh: () => void;
  onNotification: (msg: string) => void;
}

type SortField = 'speed' | 'download' | 'upload' | 'total' | 'name' | 'connections';
type FilterType = 'all' | 'active' | 'blocked' | 'allowed';

function SignatureBadge({ status, publisher }: { status: SignatureStatus; publisher: string | null }) {
  if (status === 'microsoft') {
    return (
      <span
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-accent-secondary/15 text-accent-secondary border border-accent-secondary/30"
        title={publisher ? `Publisher: ${publisher}` : 'Verified Microsoft Windows Binary'}
      >
        <ShieldCheck className="w-2.5 h-2.5" />
        <span>Microsoft</span>
      </span>
    );
  }
  if (status === 'signed') {
    return (
      <span
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-accent-primary/15 text-accent-primary border border-accent-primary/30"
        title={publisher ? `Signed by ${publisher}` : 'Digitally Signed'}
      >
        <ShieldCheck className="w-2.5 h-2.5" />
        <span>Signed</span>
      </span>
    );
  }
  if (status === 'unsigned') {
    return (
      <span
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-status-warning/15 text-status-warning border border-status-warning/30"
        title="No valid Authenticode signature"
      >
        <ShieldAlert className="w-2.5 h-2.5" />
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
        className="w-6 h-6 rounded object-contain shrink-0"
        loading="lazy"
      />
    );
  }
  return (
    <div className="w-6 h-6 rounded bg-white/[0.06] border border-white/[0.08] flex items-center justify-center shrink-0">
      <AppWindow className="w-3.5 h-3.5 text-content-secondary" />
    </div>
  );
}

interface GroupRowProps {
  group: ApplicationGroup;
  isExpanded: boolean;
  onToggleExpand: (groupKey: string) => void;
  onSelectGroup: (group: ApplicationGroup) => void;
  onToggleBlock: (proc: ProcessNetworkInfo) => void;
  onRequestTerminate: (proc: ProcessNetworkInfo) => void;
}

const ApplicationGroupRow = React.memo<GroupRowProps>(
  ({
    group,
    isExpanded,
    onToggleExpand,
    onSelectGroup,
    onToggleBlock,
    onRequestTerminate,
  }) => {
    const hasChildren = group.processes.length > 1;
    const hasActiveSpeed = group.downloadBytesSec > 0 || group.uploadBytesSec > 0;
    const blockDisabled = group.isProtected || !group.exePath;
    const terminateDisabled = group.isProtected || group.primaryProcess.pid <= 4;

    return (
      <tr
        className="hover:bg-white/[0.03] transition-colors cursor-pointer"
        onClick={() => onSelectGroup(group)}
      >
        {/* App Identity */}
        <td className="py-2.5 px-4 max-w-sm">
          <div className="flex items-center space-x-2.5">
            {hasChildren ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleExpand(group.groupKey);
                }}
                className="p-0.5 rounded hover:bg-white/[0.08] text-content-secondary"
                aria-label={isExpanded ? `Collapse ${group.displayName}` : `Expand ${group.displayName}`}
              >
                {isExpanded ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
              </button>
            ) : (
              <span className="w-4 shrink-0" />
            )}

            <ProcessIcon iconDataUrl={group.iconDataUrl} alt={group.displayName} />

            <div className="min-w-0 flex-1">
              <div className="font-semibold text-content-primary truncate flex items-center gap-1.5">
                <span className="truncate" title={group.displayName}>
                  {group.displayName}
                </span>
                {hasChildren && (
                  <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-white/[0.06] text-content-secondary tabular-nums">
                    {group.processes.length}
                  </span>
                )}
                {group.isProtected && (
                  <span
                    className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.2 rounded bg-white/[0.05] text-content-muted border border-white/[0.08]"
                    title="Protected system process — Block and Terminate disabled"
                  >
                    <Lock className="w-2.5 h-2.5" />
                    <span>Protected</span>
                  </span>
                )}
                {group.isExclusiveTarget && (
                  <span className="text-[9px] px-1.5 py-0.2 rounded bg-accent-primary text-background font-bold">
                    TARGET
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 mt-0.5">
                <SignatureBadge status={group.signatureStatus} publisher={group.publisher} />
                <span
                  className="text-[10px] font-mono text-content-muted truncate"
                  title={group.exePath || group.rawName}
                >
                  {group.publisher
                    ? `${group.publisher} • ${group.rawName}`
                    : group.exePath
                    ? truncateMiddle(group.exePath, 38)
                    : group.rawName}
                </span>
              </div>
            </div>
          </div>
        </td>

        {/* PIDs / Sockets */}
        <td className="py-2.5 px-3 font-mono text-content-secondary tabular-nums">
          {hasChildren ? (
            <span className="text-[11px] text-content-secondary">
              {group.processes.length} PIDs
            </span>
          ) : (
            <span className="px-1.5 py-0.5 rounded bg-white/[0.04] border border-white/[0.08]">
              {group.primaryProcess.pid}
            </span>
          )}
        </td>

        {/* Download */}
        <td className="py-2.5 px-3 font-mono font-medium tabular-nums">
          {group.downloadBytesSec > 0 ? (
            <span className="text-accent-primary font-bold">
              {formatSpeed(group.downloadBytesSec)}
            </span>
          ) : (
            <span className="text-content-muted">0 B/s</span>
          )}
        </td>

        {/* Upload */}
        <td className="py-2.5 px-3 font-mono font-medium tabular-nums">
          {group.uploadBytesSec > 0 ? (
            <span className="text-accent-secondary font-bold">
              {formatSpeed(group.uploadBytesSec)}
            </span>
          ) : (
            <span className="text-content-muted">0 B/s</span>
          )}
        </td>

        {/* Total */}
        <td className="py-2.5 px-3 font-mono text-content-secondary tabular-nums">
          {formatBytes(group.totalDownloadBytes + group.totalUploadBytes)}
        </td>

        {/* Status */}
        <td className="py-2.5 px-3">
          {group.isBlocked ? (
            <span className="inline-flex items-center space-x-1 text-status-danger font-semibold text-[11px]">
              <ShieldX className="w-3.5 h-3.5" />
              <span>Blocked</span>
            </span>
          ) : hasActiveSpeed ? (
            <span className="inline-flex items-center space-x-1 text-accent-primary font-semibold text-[11px]">
              <span className="w-1.5 h-1.5 rounded-full bg-accent-primary"></span>
              <span>Active</span>
            </span>
          ) : (
            <span className="text-content-muted text-[11px] tabular-nums">
              Idle ({group.connectionCount} sockets)
            </span>
          )}
        </td>

        {/* Actions */}
        <td className="py-2.5 px-4 text-right" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-end space-x-1.5">
            <button
              onClick={() => onToggleBlock(group.primaryProcess)}
              disabled={blockDisabled}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                group.isBlocked
                  ? 'bg-status-danger/15 hover:bg-status-danger/25 text-status-danger border border-status-danger/30'
                  : 'bg-white/[0.04] hover:bg-white/[0.08] text-content-secondary hover:text-content-primary border border-white/[0.08]'
              }`}
              title={
                blockDisabled
                  ? 'Protected or inaccessible system process'
                  : group.isBlocked
                  ? 'Allow Network Access'
                  : 'Block Network Access via WFP'
              }
            >
              {group.isBlocked ? 'Allow' : 'Block'}
            </button>

            <button
              onClick={() => onRequestTerminate(group.primaryProcess)}
              disabled={terminateDisabled || hasChildren}
              className="p-1.5 rounded-lg bg-status-danger/10 hover:bg-status-danger/25 text-status-danger border border-status-danger/20 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              aria-label={`Terminate ${group.displayName}`}
              title={
                terminateDisabled
                  ? 'Protected system process cannot be terminated'
                  : hasChildren
                  ? 'Expand row to terminate an individual PID'
                  : `Terminate ${group.displayName} (PID ${group.primaryProcess.pid})`
              }
            >
              <Skull className="w-3.5 h-3.5" />
            </button>
          </div>
        </td>
      </tr>
    );
  }
);

type FlattenedRow =
  | { kind: 'group'; key: string; group: ApplicationGroup; isExpanded: boolean }
  | { kind: 'child'; key: string; group: ApplicationGroup; proc: ProcessNetworkInfo };

const ROW_HEIGHT_PX = 54;
const OVERSCAN_ROWS = 8;
const VIEWPORT_HEIGHT_PX = 520;

export const ApplicationsPage: React.FC<ApplicationsPageProps> = ({
  processes,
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
  const [selectedGroup, setSelectedGroup] = useState<ApplicationGroup | null>(null);
  const [scrollTop, setScrollTop] = useState(0);

  const [terminateTarget, setTerminateTarget] = useState<ProcessNetworkInfo | null>(null);
  const [isTerminating, setIsTerminating] = useState(false);

  const groupedApps = useMemo(() => groupProcessesByApp(processes), [processes]);

  const filteredGroups = useMemo(() => {
    return groupedApps
      .filter((g) => {
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase();
          const matchesDisplay = g.displayName.toLowerCase().includes(q);
          const matchesRaw = g.rawName.toLowerCase().includes(q);
          const matchesPath = g.exePath.toLowerCase().includes(q);
          const matchesPub = (g.publisher ?? '').toLowerCase().includes(q);
          const matchesSvc = g.hostedServices.some((s) => s.toLowerCase().includes(q));
          const matchesPid = g.processes.some((p) => p.pid.toString().includes(q));
          if (!matchesDisplay && !matchesRaw && !matchesPath && !matchesPub && !matchesSvc && !matchesPid) {
            return false;
          }
        }

        if (filterType === 'active') {
          return g.downloadBytesSec > 0 || g.uploadBytesSec > 0;
        }
        if (filterType === 'blocked') {
          return g.isBlocked;
        }
        if (filterType === 'allowed') {
          return !g.isBlocked;
        }
        return true;
      })
      .sort((a, b) => {
        let comparison = 0;
        if (sortField === 'speed') {
          comparison =
            b.downloadBytesSec + b.uploadBytesSec - (a.downloadBytesSec + a.uploadBytesSec);
        } else if (sortField === 'download') {
          comparison = b.downloadBytesSec - a.downloadBytesSec;
        } else if (sortField === 'upload') {
          comparison = b.uploadBytesSec - a.uploadBytesSec;
        } else if (sortField === 'total') {
          comparison =
            b.totalDownloadBytes +
            b.totalUploadBytes -
            (a.totalDownloadBytes + a.totalUploadBytes);
        } else if (sortField === 'connections') {
          comparison = b.connectionCount - a.connectionCount;
        } else if (sortField === 'name') {
          comparison = a.displayName.localeCompare(b.displayName);
        }
        return sortAsc ? -comparison : comparison;
      });
  }, [groupedApps, searchQuery, filterType, sortField, sortAsc]);

  const flattenedRows = useMemo<FlattenedRow[]>(() => {
    const rows: FlattenedRow[] = [];
    for (const g of filteredGroups) {
      const isExpanded = Boolean(expandedGroups[g.groupKey]);
      rows.push({ kind: 'group', key: g.groupKey, group: g, isExpanded });
      if (isExpanded && g.processes.length > 1) {
        for (const p of g.processes) {
          rows.push({ kind: 'child', key: `${g.groupKey}-pid-${p.pid}`, group: g, proc: p });
        }
      }
    }
    return rows;
  }, [filteredGroups, expandedGroups]);

  const shouldVirtualize = flattenedRows.length > 40;
  const visibleWindow = useMemo(() => {
    if (!shouldVirtualize) {
      return { items: flattenedRows, topPad: 0, bottomPad: 0 };
    }
    const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT_PX) - OVERSCAN_ROWS);
    const visibleCount = Math.ceil(VIEWPORT_HEIGHT_PX / ROW_HEIGHT_PX) + OVERSCAN_ROWS * 2;
    const endIdx = Math.min(flattenedRows.length, startIdx + visibleCount);
    return {
      items: flattenedRows.slice(startIdx, endIdx),
      topPad: startIdx * ROW_HEIGHT_PX,
      bottomPad: Math.max(0, (flattenedRows.length - endIdx) * ROW_HEIGHT_PX),
    };
  }, [flattenedRows, scrollTop, shouldVirtualize]);

  const handleSort = useCallback(
    (field: SortField) => {
      if (sortField === field) {
        setSortAsc((prev) => !prev);
      } else {
        setSortField(field);
        setSortAsc(false);
      }
    },
    [sortField]
  );

  const handleToggleExpand = useCallback((groupKey: string) => {
    setExpandedGroups((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }));
  }, []);

  const executeTermination = async () => {
    if (!terminateTarget) return;

    try {
      setIsTerminating(true);
      await api.terminateProcess(terminateTarget.pid, terminateTarget.creation_time);
      onNotification(
        `Terminated ${terminateTarget.display_name || terminateTarget.name} (PID ${terminateTarget.pid})`
      );
      setTerminateTarget(null);
      setSelectedGroup(null);
      onRefresh();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onNotification(`Termination failed: ${msg}`);
    } finally {
      setIsTerminating(false);
    }
  };

  return (
    <div className="space-y-5 max-w-6xl mx-auto pb-10">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center space-x-2.5">
          <div className="p-2 rounded-xl bg-accent-primary/15 border border-accent-primary/30 text-accent-primary">
            <Layers className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-content-primary tracking-tight">
              Applications ({filteredGroups.length})
            </h2>
            <p className="text-xs text-content-secondary mt-0.5">
              Grouped per-application network attribution via Windows TCP EStats &amp; Win32 identity.
            </p>
          </div>
        </div>

        <div className="flex items-center space-x-2 text-xs">
          <div
            className="px-3 py-1.5 rounded-xl glass-card text-content-secondary flex items-center space-x-1.5 cursor-help"
            title="TCP bytes are measured from live TCP EStats counters. UDP/QUIC sockets are tracked by endpoint presence."
          >
            <Info className="w-3.5 h-3.5 text-accent-secondary" />
            <span>TCP EStats (UDP unmeasured)</span>
          </div>

          <button
            onClick={onRefresh}
            className="p-1.5 rounded-xl glass-card text-content-secondary hover:text-content-primary glass-card-hover"
            aria-label="Refresh Process List"
            title="Refresh Process List"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Search Bar & Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-content-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search app, publisher, service name, PID, or path..."
            className="w-full pl-10 pr-4 py-2 rounded-xl glass-card bg-white/[0.03] text-sm text-content-primary placeholder:text-content-muted focus:outline-none focus:border-accent-primary/50 transition-colors"
          />
        </div>

        <div className="flex items-center space-x-1 p-1 rounded-xl glass-card shrink-0 text-xs overflow-x-auto">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'active', label: 'Network active only' },
              { id: 'blocked', label: 'Blocked' },
              { id: 'allowed', label: 'Allowed' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              onClick={() => setFilterType(tab.id)}
              className={`px-3 py-1.5 rounded-lg font-medium transition-colors whitespace-nowrap ${
                filterType === tab.id
                  ? 'bg-accent-primary text-background font-bold'
                  : 'text-content-secondary hover:text-content-primary'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Applications Table */}
      <div className="rounded-2xl glass-card overflow-hidden">
        {flattenedRows.length === 0 ? (
          <div className="py-16 text-center text-content-muted text-sm">
            No applications match your filter criteria.
          </div>
        ) : (
          <div
            className="overflow-x-auto overflow-y-auto max-h-[62vh]"
            onScroll={(e) => {
              if (shouldVirtualize) {
                setScrollTop(e.currentTarget.scrollTop);
              }
            }}
          >
            <table className="w-full text-left text-xs border-collapse">
              <thead className="sticky top-0 bg-surface z-10">
                <tr className="border-b border-white/[0.08] text-content-muted uppercase tracking-wider font-mono text-[10px]">
                  <th
                    onClick={() => handleSort('name')}
                    className="py-3 px-4 font-semibold cursor-pointer hover:text-content-primary select-none"
                  >
                    <div className="flex items-center space-x-1">
                      <span>Application</span>
                      <ArrowUpDown className="w-3 h-3 opacity-60" />
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('connections')}
                    className="py-3 px-3 font-semibold cursor-pointer hover:text-content-primary select-none"
                  >
                    PID / Count
                  </th>
                  <th
                    onClick={() => handleSort('download')}
                    className="py-3 px-3 font-semibold cursor-pointer hover:text-content-primary select-none"
                  >
                    <div className="flex items-center space-x-1">
                      <span>Download</span>
                      <ArrowDown className="w-3 h-3 text-accent-primary" />
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('upload')}
                    className="py-3 px-3 font-semibold cursor-pointer hover:text-content-primary select-none"
                  >
                    <div className="flex items-center space-x-1">
                      <span>Upload</span>
                      <ArrowUp className="w-3 h-3 text-accent-secondary" />
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('total')}
                    className="py-3 px-3 font-semibold cursor-pointer hover:text-content-primary select-none"
                  >
                    Total
                  </th>
                  <th className="py-3 px-3 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.04]">
                {visibleWindow.topPad > 0 && (
                  <tr style={{ height: `${visibleWindow.topPad}px` }}>
                    <td colSpan={7} />
                  </tr>
                )}
                {visibleWindow.items.map((row) =>
                  row.kind === 'group' ? (
                    <ApplicationGroupRow
                      key={row.key}
                      group={row.group}
                      isExpanded={row.isExpanded}
                      onToggleExpand={handleToggleExpand}
                      onSelectGroup={setSelectedGroup}
                      onToggleBlock={onToggleBlock}
                      onRequestTerminate={setTerminateTarget}
                    />
                  ) : (
                    <tr
                      key={row.key}
                      className="bg-white/[0.015] hover:bg-white/[0.03] text-[11px]"
                    >
                      <td className="py-2 pl-12 pr-4 font-mono text-content-secondary">
                        {row.proc.name} (worker)
                      </td>
                      <td className="py-2 px-3 font-mono text-content-secondary tabular-nums">
                        {row.proc.pid}
                      </td>
                      <td className="py-2 px-3 font-mono tabular-nums text-accent-primary">
                        {formatSpeed(row.proc.download_bytes_sec)}
                      </td>
                      <td className="py-2 px-3 font-mono tabular-nums text-accent-secondary">
                        {formatSpeed(row.proc.upload_bytes_sec)}
                      </td>
                      <td className="py-2 px-3 font-mono tabular-nums text-content-secondary">
                        {formatBytes(row.proc.total_download_bytes + row.proc.total_upload_bytes)}
                      </td>
                      <td className="py-2 px-3 text-content-muted tabular-nums">
                        {row.proc.active_tcp_connections} TCP / {row.proc.active_udp_endpoints} UDP
                      </td>
                      <td className="py-2 px-4 text-right">
                        <button
                          onClick={() => setTerminateTarget(row.proc)}
                          disabled={row.group.isProtected || row.proc.pid <= 4}
                          className="p-1 rounded-lg bg-status-danger/10 hover:bg-status-danger/25 text-status-danger border border-status-danger/20 disabled:opacity-40 disabled:cursor-not-allowed"
                          title={`Terminate PID ${row.proc.pid}`}
                        >
                          <Skull className="w-3 h-3" />
                        </button>
                      </td>
                    </tr>
                  )
                )}
                {visibleWindow.bottomPad > 0 && (
                  <tr style={{ height: `${visibleWindow.bottomPad}px` }}>
                    <td colSpan={7} />
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Terminate Confirmation Modal */}
      {terminateTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-background/90">
          <div className="max-w-md w-full rounded-2xl glass-panel-elevated p-6 border border-status-danger/30 shadow-2xl space-y-4">
            <div className="flex items-center space-x-3 text-status-danger">
              <div className="p-2 rounded-xl bg-status-danger/15 border border-status-danger/30">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-content-primary">Confirm Termination</h3>
                <p className="text-xs text-content-secondary">This action cannot be undone.</p>
              </div>
            </div>

            <p className="text-xs text-content-secondary leading-relaxed">
              Terminate{' '}
              <strong className="text-content-primary font-mono">
                {terminateTarget.display_name || terminateTarget.name}
              </strong>{' '}
              (PID {terminateTarget.pid})? Only this specific process instance will be terminated.
            </p>

            {terminateTarget.exe_path && (
              <div className="p-3 rounded-xl bg-white/[0.025] border border-white/[0.06] font-mono text-[11px] text-content-muted break-all">
                {terminateTarget.exe_path}
              </div>
            )}

            <div className="flex justify-end space-x-3 pt-2">
              <button
                onClick={() => setTerminateTarget(null)}
                disabled={isTerminating}
                className="px-4 py-2 rounded-xl glass-card text-content-secondary text-xs hover:text-content-primary"
              >
                Cancel
              </button>
              <button
                onClick={executeTermination}
                disabled={isTerminating}
                className="flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-status-danger hover:bg-status-danger/90 text-background font-bold text-xs transition-colors"
              >
                {isTerminating ? (
                  <>
                    <RotateCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Terminating...</span>
                  </>
                ) : (
                  <>
                    <Skull className="w-3.5 h-3.5" />
                    <span>Terminate Process</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Application Details Modal */}
      {selectedGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-background/90">
          <div className="max-w-lg w-full rounded-2xl glass-panel-elevated p-6 border border-white/10 shadow-2xl space-y-5">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-3">
                <ProcessIcon iconDataUrl={selectedGroup.iconDataUrl} alt={selectedGroup.displayName} />
                <div>
                  <h3 className="text-base font-bold text-content-primary tracking-tight">
                    {selectedGroup.displayName}
                  </h3>
                  <div className="text-xs font-mono text-content-muted mt-0.5 flex items-center gap-2">
                    <span>
                      {selectedGroup.processes.length === 1
                        ? `PID: ${selectedGroup.primaryProcess.pid}`
                        : `${selectedGroup.processes.length} processes`}
                    </span>
                    <span>•</span>
                    <span>{selectedGroup.connectionCount} sockets</span>
                  </div>
                </div>
              </div>
              <button
                onClick={() => setSelectedGroup(null)}
                aria-label="Close application details"
                className="p-1 rounded-lg text-content-muted hover:text-content-primary glass-card"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="p-3 rounded-xl bg-white/[0.025] border border-white/[0.06] space-y-2 tabular-nums">
                <div className="flex justify-between">
                  <span className="text-content-secondary">Publisher &amp; Signature</span>
                  <span className="flex items-center gap-2">
                    {selectedGroup.publisher && (
                      <span className="text-content-primary">{selectedGroup.publisher}</span>
                    )}
                    <SignatureBadge
                      status={selectedGroup.signatureStatus}
                      publisher={selectedGroup.publisher}
                    />
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-content-secondary">Current Download</span>
                  <span className="font-mono font-bold text-accent-primary">
                    {formatSpeed(selectedGroup.downloadBytesSec)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-content-secondary">Current Upload</span>
                  <span className="font-mono font-bold text-accent-secondary">
                    {formatSpeed(selectedGroup.uploadBytesSec)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-content-secondary">Total Inbound</span>
                  <span className="font-mono text-content-primary">
                    {formatBytes(selectedGroup.totalDownloadBytes)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-content-secondary">Total Outbound</span>
                  <span className="font-mono text-content-primary">
                    {formatBytes(selectedGroup.totalUploadBytes)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-content-secondary">Sockets (TCP / UDP)</span>
                  <span className="font-mono text-content-primary">
                    {selectedGroup.activeTcpConnections} / {selectedGroup.activeUdpEndpoints}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-content-secondary">WFP Policy</span>
                  <span
                    className={`font-semibold ${
                      selectedGroup.isBlocked ? 'text-status-danger' : 'text-accent-primary'
                    }`}
                  >
                    {selectedGroup.isBlocked ? 'BLOCKED (Kernel ALE)' : 'ALLOWED'}
                  </span>
                </div>
              </div>

              {selectedGroup.hostedServices.length > 0 && (
                <div className="p-3 rounded-xl bg-white/[0.025] border border-white/[0.06] space-y-1">
                  <span className="text-content-secondary block text-[11px]">
                    Hosted Windows Services
                  </span>
                  <div className="text-[11px] text-content-primary space-y-0.5">
                    {selectedGroup.hostedServices.map((svc) => (
                      <div key={svc} className="font-mono">
                        {svc}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="p-3 rounded-xl bg-white/[0.025] border border-white/[0.06] space-y-1">
                <span className="text-content-secondary block text-[11px]">Executable Path</span>
                <span className="font-mono text-[11px] text-content-primary break-all select-all block">
                  {selectedGroup.exePath || 'Protected or inaccessible process path'}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between pt-2">
              <button
                onClick={() => onSelectExclusive(selectedGroup.primaryProcess)}
                disabled={selectedGroup.isProtected || !selectedGroup.exePath}
                className="flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-accent-primary/10 hover:bg-accent-primary/20 text-accent-primary border border-accent-primary/30 text-xs font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <span>Target in Exclusive Mode</span>
              </button>

              <button
                onClick={() => setSelectedGroup(null)}
                className="px-5 py-2 rounded-xl glass-card text-content-primary font-medium text-xs hover:bg-white/[0.08]"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
