import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Lock,
  Play,
  RotateCw,
  Search,
  Server,
  ShieldAlert,
  Square,
  X,
} from 'lucide-react';
import { ServiceSafetyClassification, WindowsServiceInfo } from '../../types';
import { api } from '../../services/api';
import { SpotlightCard } from '../ui/SpotlightCard';
import { ConfirmModal } from '../ui/ConfirmModal';

interface WindowsServicesPageProps {
  onNotification: (msg: string) => void;
}

export const WindowsServicesPage: React.FC<WindowsServicesPageProps> = ({ onNotification }) => {
  const [services, setServices] = useState<WindowsServiceInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filterType, setFilterType] = useState<'all' | 'running' | 'user' | 'system' | 'protected'>(
    'all'
  );
  const [selectedService, setSelectedService] = useState<WindowsServiceInfo | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [confirmStopTarget, setConfirmStopTarget] = useState<WindowsServiceInfo | null>(null);

  const fetchServices = useCallback(async () => {
    try {
      setLoading(true);
      const list = await api.getWindowsServicesList();
      setServices(list);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onNotification(`Error loading services: ${msg}`);
    } finally {
      setLoading(false);
    }
  }, [onNotification]);

  useEffect(() => {
    let cancelled = false;
    api
      .getWindowsServicesList()
      .then((list) => {
        if (!cancelled) setServices(list);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : String(err);
          onNotification(`Error loading services: ${msg}`);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onNotification]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && selectedService && !confirmStopTarget) {
        setSelectedService(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedService, confirmStopTarget]);

  const handleStart = async (service: WindowsServiceInfo) => {
    try {
      setActionLoading(service.service_name);
      await api.startWindowsService(service.service_name);
      onNotification(`Started service: ${service.display_name}`);
      await fetchServices();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onNotification(`Failed to start ${service.display_name}: ${msg}`);
    } finally {
      setActionLoading(null);
    }
  };

  const executeStop = async (service: WindowsServiceInfo) => {
    try {
      setActionLoading(service.service_name);
      await api.stopWindowsService(service.service_name);
      onNotification(`Stopped service: ${service.display_name}`);
      setConfirmStopTarget(null);
      await fetchServices();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onNotification(`Failed to stop ${service.display_name}: ${msg}`);
    } finally {
      setActionLoading(null);
    }
  };

  const handleStopRequest = (service: WindowsServiceInfo) => {
    if (service.classification === 'Protected') {
      onNotification(`Action denied: ${service.display_name} is a protected core Windows service.`);
      return;
    }
    if (service.classification === 'System') {
      setConfirmStopTarget(service);
      return;
    }
    void executeStop(service);
  };

  const handleRestart = async (service: WindowsServiceInfo) => {
    if (service.classification === 'Protected') {
      onNotification(`Action denied: ${service.display_name} is protected.`);
      return;
    }
    try {
      setActionLoading(service.service_name);
      await api.restartWindowsService(service.service_name);
      onNotification(`Restarted service: ${service.display_name}`);
      await fetchServices();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onNotification(`Failed to restart ${service.display_name}: ${msg}`);
    } finally {
      setActionLoading(null);
    }
  };

  const filtered = services.filter((s) => {
    const q = search.trim().toLowerCase();
    if (q) {
      const hit =
        s.service_name.toLowerCase().includes(q) ||
        s.display_name.toLowerCase().includes(q) ||
        (s.pid !== null && s.pid.toString().includes(q));
      if (!hit) return false;
    }
    if (filterType === 'running') return s.status === 'Running';
    if (filterType === 'user') return s.classification === 'User';
    if (filterType === 'system') return s.classification === 'System';
    if (filterType === 'protected') return s.classification === 'Protected';
    return true;
  });

  const getSafetyBadge = (c: ServiceSafetyClassification) => {
    switch (c) {
      case 'Protected':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[5px] text-[10px] font-data font-semibold bg-accent/15 text-accent-bright border border-accent/30">
            <Lock className="w-2.5 h-2.5" strokeWidth={2} />
            <span>Protected</span>
          </span>
        );
      case 'System':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[5px] text-[10px] font-data font-semibold bg-status-warning/15 text-status-warning">
            <ShieldAlert className="w-2.5 h-2.5" strokeWidth={2} />
            <span>System</span>
          </span>
        );
      case 'User':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[5px] text-[10px] font-data font-semibold bg-status-success/12 text-status-success">
            <CheckCircle2 className="w-2.5 h-2.5" strokeWidth={2} />
            <span>User</span>
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center px-2 py-0.5 rounded-[5px] text-[10px] font-data text-content-muted bx-well">
            Unknown
          </span>
        );
    }
  };

  return (
    <div className="max-w-[1400px] mx-auto space-y-4 pb-8">
      <SpotlightCard variant="panel" className="p-4 space-y-3.5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-base font-bold text-content-primary tracking-tight">
              Windows Services{' '}
              <span className="font-data text-xs font-medium text-content-muted ml-1">
                {filtered.length} listed
              </span>
            </h1>
            <p className="text-xs text-content-secondary mt-0.5">
              Service Control Manager inventory with automated safety guardrails.
            </p>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="px-2.5 py-1 rounded-[7px] bx-well text-content-secondary inline-flex items-center gap-1.5">
              <Lock className="w-3 h-3 text-accent-bright" strokeWidth={2} />
              <span>Core OS Locked</span>
            </span>
            <button
              type="button"
              onClick={() => void fetchServices()}
              aria-label="Reload Windows Services"
              title="Reload Service Control Manager inventory"
              className="p-1.5 rounded-[7px] bx-control hover:bg-surface-tertiary text-content-secondary hover:text-content-primary transition-colors"
            >
              <RotateCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={2} />
            </button>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search
              className="w-4 h-4 text-content-muted absolute left-3 top-1/2 -translate-y-1/2"
              strokeWidth={1.8}
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search service name, display name, or PID..."
              className="w-full pl-9 pr-3 py-1.5 rounded-[8px] bx-well text-xs text-content-primary placeholder:text-content-muted"
            />
          </div>

          <div className="inline-flex items-center gap-1 p-1 rounded-[8px] bx-well shrink-0 text-xs overflow-x-auto">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'running', label: 'Running' },
                { id: 'user', label: 'User' },
                { id: 'system', label: 'System' },
                { id: 'protected', label: 'Protected' },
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
        </div>
      </SpotlightCard>

      <SpotlightCard className="overflow-hidden">
        {loading ? (
          <div className="py-16 text-center text-content-muted text-xs flex flex-col items-center justify-center gap-2.5">
            <RotateCw className="w-5 h-5 animate-spin text-accent-bright" strokeWidth={2} />
            <span>Querying Windows Service Control Manager...</span>
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-14 text-center text-content-muted text-xs">
            No Windows services match your search or filter.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[calc(100vh-280px)] overflow-y-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="sticky top-0 z-10 bg-surface-solid/95 backdrop-blur-md">
                <tr className="border-b border-border text-content-muted font-data text-[10px]">
                  <th className="py-2.5 px-4 font-semibold">Service</th>
                  <th className="py-2.5 px-3 font-semibold">PID</th>
                  <th className="py-2.5 px-3 font-semibold">Classification</th>
                  <th className="py-2.5 px-3 font-semibold">Status</th>
                  <th className="py-2.5 px-3 font-semibold">Startup</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.map((s) => {
                  const isRunning = s.status === 'Running';
                  const isProtected = s.classification === 'Protected';
                  const isBusy = actionLoading === s.service_name;

                  return (
                    <tr
                      key={s.service_name}
                      onClick={() => setSelectedService(s)}
                      className="hover:bg-surface-tertiary/70 transition-colors cursor-pointer"
                    >
                      <td className="py-2.5 px-4 max-w-sm">
                        <div className="font-semibold text-content-primary truncate">
                          {s.display_name}
                        </div>
                        <div className="font-data text-[11px] text-content-muted truncate">
                          {s.service_name}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 font-data text-content-secondary">
                        {s.pid ? (
                          <span className="px-1.5 py-0.5 rounded-[5px] bx-well">{s.pid}</span>
                        ) : (
                          <span className="text-content-muted">—</span>
                        )}
                      </td>

                      <td className="py-2.5 px-3">{getSafetyBadge(s.classification)}</td>

                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-flex items-center gap-1.5 font-medium ${
                            isRunning ? 'text-status-success' : 'text-content-muted'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              isRunning ? 'bg-status-success' : 'bg-content-muted/50'
                            }`}
                          />
                          <span>{s.status}</span>
                        </span>
                      </td>

                      <td className="py-2.5 px-3 text-content-secondary">{s.startup_type}</td>

                      <td
                        className="py-2.5 px-4 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {isProtected ? (
                            <span
                              className="text-[11px] text-content-muted inline-flex items-center gap-1 px-2 py-1 rounded-[6px] bx-well"
                              title="Core Windows service protected against modification"
                            >
                              <Lock className="w-3 h-3 text-accent-bright" strokeWidth={2} />
                              <span>Locked</span>
                            </span>
                          ) : (
                            <>
                              {s.can_start && (
                                <button
                                  type="button"
                                  onClick={() => void handleStart(s)}
                                  disabled={isBusy}
                                  aria-label={`Start ${s.display_name}`}
                                  title="Start Service"
                                  className="p-1.5 rounded-[6px] bg-status-success/12 hover:bg-status-success/22 text-status-success border border-status-success/30 transition-colors disabled:opacity-45"
                                >
                                  <Play className="w-3.5 h-3.5" strokeWidth={2} />
                                </button>
                              )}
                              {s.can_stop && (
                                <button
                                  type="button"
                                  onClick={() => handleStopRequest(s)}
                                  disabled={isBusy}
                                  aria-label={`Stop ${s.display_name}`}
                                  title="Stop Service"
                                  className="p-1.5 rounded-[6px] bg-status-danger/12 hover:bg-status-danger/22 text-status-danger border border-status-danger/30 transition-colors disabled:opacity-45"
                                >
                                  <Square className="w-3.5 h-3.5" strokeWidth={2} />
                                </button>
                              )}
                              {s.can_restart && (
                                <button
                                  type="button"
                                  onClick={() => void handleRestart(s)}
                                  disabled={isBusy}
                                  aria-label={`Restart ${s.display_name}`}
                                  title="Restart Service"
                                  className="p-1.5 rounded-[6px] bx-control hover:bg-surface-tertiary text-content-secondary hover:text-content-primary transition-colors disabled:opacity-45"
                                >
                                  <RotateCw
                                    className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`}
                                    strokeWidth={2}
                                  />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </SpotlightCard>

      {/* Service Detail Modal */}
      {selectedService && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="bx-service-detail-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm"
          onClick={() => setSelectedService(null)}
        >
          <div
            className="max-w-lg w-full bx-panel p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Server className="w-4 h-4 text-accent-bright" strokeWidth={1.9} />
                  <h3
                    id="bx-service-detail-title"
                    className="font-display text-sm font-bold text-content-primary"
                  >
                    {selectedService.display_name}
                  </h3>
                </div>
                <div className="font-data text-[11px] text-content-muted mt-0.5">
                  {selectedService.service_name}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedService(null)}
                aria-label="Close service details"
                className="p-1.5 rounded-[6px] text-content-muted hover:text-content-primary hover:bg-surface-tertiary"
              >
                <X className="w-4 h-4" strokeWidth={1.9} />
              </button>
            </div>

            {selectedService.description && (
              <p className="text-xs text-content-secondary leading-relaxed">
                {selectedService.description}
              </p>
            )}

            <div className="p-3 bx-well space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-content-secondary">Classification</span>
                <span>{getSafetyBadge(selectedService.classification)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-content-secondary">State</span>
                <span className="font-semibold text-content-primary">{selectedService.status}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-content-secondary">Process ID</span>
                <span className="font-data text-content-primary">
                  {selectedService.pid ?? 'Stopped'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-content-secondary">Startup Type</span>
                <span className="text-content-primary">{selectedService.startup_type}</span>
              </div>
            </div>

            {selectedService.exe_path && (
              <div className="p-3 bx-well space-y-1">
                <span className="text-[10px] text-content-muted block">Binary Path</span>
                <span className="font-data text-[11px] text-content-primary break-all select-all block">
                  {selectedService.exe_path}
                </span>
              </div>
            )}

            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => setSelectedService(null)}
                className="px-4 py-1.5 rounded-[7px] bx-control hover:bg-surface-tertiary text-content-primary text-xs font-medium"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Stop System Service Modal */}
      <ConfirmModal
        open={Boolean(confirmStopTarget)}
        title="Stop Windows System Service"
        description={
          confirmStopTarget ? (
            <p>
              <strong className="text-content-primary">{confirmStopTarget.display_name}</strong> is
              classified as a Windows System Service. Stopping it may interrupt OS features until
              restarted. Continue?
            </p>
          ) : null
        }
        details={confirmStopTarget?.exe_path || confirmStopTarget?.service_name || null}
        confirmLabel="Stop Service"
        tone="warning"
        loading={Boolean(confirmStopTarget && actionLoading === confirmStopTarget.service_name)}
        onConfirm={() => {
          if (confirmStopTarget) void executeStop(confirmStopTarget);
        }}
        onCancel={() => setConfirmStopTarget(null)}
      />
    </div>
  );
};
