import React, { useState, useEffect } from 'react';
import {
  Server,
  Search,
  ShieldAlert,
  Play,
  Square,
  RotateCw,
  CheckCircle2,
  Lock,
  X,
} from 'lucide-react';
import { WindowsServiceInfo, ServiceSafetyClassification } from '../../types';
import { api } from '../../services/api';

interface WindowsServicesPageProps {
  onNotification: (msg: string) => void;
}

export const WindowsServicesPage: React.FC<WindowsServicesPageProps> = ({
  onNotification,
}) => {
  const [services, setServices] = useState<WindowsServiceInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filterType, setFilterType] = useState<
    'all' | 'running' | 'protected' | 'system' | 'user'
  >('all');
  const [selectedService, setSelectedService] = useState<WindowsServiceInfo | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  const fetchServices = async () => {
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
  };

  useEffect(() => {
    let cancelled = false;
    api
      .getWindowsServicesList()
      .then((list) => {
        if (!cancelled) {
          setServices(list);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : String(err);
          onNotification(`Error loading services: ${msg}`);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [onNotification]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && selectedService) {
        setSelectedService(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedService]);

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

  const handleStop = async (service: WindowsServiceInfo) => {
    if (service.classification === 'Protected') {
      onNotification(`Action denied: ${service.display_name} is a protected core Windows service`);
      return;
    }

    if (service.classification === 'System') {
      const confirm = window.confirm(
        `Warning: "${service.display_name}" is a Windows System Service. Stopping it may affect OS components. Continue?`
      );
      if (!confirm) return;
    }

    try {
      setActionLoading(service.service_name);
      await api.stopWindowsService(service.service_name);
      onNotification(`Stopped service: ${service.display_name}`);
      await fetchServices();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onNotification(`Failed to stop ${service.display_name}: ${msg}`);
    } finally {
      setActionLoading(null);
    }
  };

  const handleRestart = async (service: WindowsServiceInfo) => {
    if (service.classification === 'Protected') {
      onNotification(`Action denied: ${service.display_name} is protected`);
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
    const matchesSearch =
      s.service_name.toLowerCase().includes(search.toLowerCase()) ||
      s.display_name.toLowerCase().includes(search.toLowerCase()) ||
      (s.pid !== null && s.pid.toString().includes(search));

    if (!matchesSearch) return false;
    if (filterType === 'running') return s.status === 'Running';
    if (filterType === 'protected') return s.classification === 'Protected';
    if (filterType === 'system') return s.classification === 'System';
    if (filterType === 'user') return s.classification === 'User';
    return true;
  });

  const getSafetyBadge = (c: ServiceSafetyClassification) => {
    switch (c) {
      case 'Protected':
        return (
          <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-accent-subtle text-accent">
            <Lock className="w-2.5 h-2.5" strokeWidth={1.75} />
            <span>Protected</span>
          </span>
        );
      case 'System':
        return (
          <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-status-warning/15 text-status-warning">
            <ShieldAlert className="w-2.5 h-2.5" strokeWidth={1.75} />
            <span>System</span>
          </span>
        );
      case 'User':
        return (
          <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-status-success/15 text-status-success">
            <CheckCircle2 className="w-2.5 h-2.5" strokeWidth={1.75} />
            <span>Third-Party</span>
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-mono text-content-muted fluent-subtle">
            Unknown
          </span>
        );
    }
  };

  return (
    <div className="space-y-4 max-w-6xl mx-auto pb-8">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-content-primary">
            Windows Services ({filtered.length})
          </h2>
          <p className="text-xs text-content-secondary mt-0.5">
            Service Control Manager inventory with automated safety classification.
          </p>
        </div>

        <div className="flex items-center space-x-2 text-xs">
          <span className="px-2.5 py-1 rounded-md fluent-card text-content-secondary flex items-center space-x-1.5">
            <Lock className="w-3 h-3 text-accent" strokeWidth={1.75} />
            <span>Core OS Locked</span>
          </span>
          <span className="px-2.5 py-1 rounded-md fluent-card text-content-secondary flex items-center space-x-1.5">
            <ShieldAlert className="w-3 h-3 text-status-warning" strokeWidth={1.75} />
            <span>Warn on Stop</span>
          </span>
          <button
            type="button"
            onClick={fetchServices}
            aria-label="Reload Windows Services"
            className="p-1.5 rounded-md fluent-card text-content-secondary hover:text-content-primary hover:bg-surface-tertiary transition-colors"
            title="Reload SCM Services"
          >
            <RotateCw className="w-3.5 h-3.5" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search
            className="w-4 h-4 text-content-muted absolute left-3 top-1/2 -translate-y-1/2"
            strokeWidth={1.75}
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search service by name, display name, or PID..."
            className="w-full pl-9 pr-3 py-1.5 rounded-md fluent-card text-xs text-content-primary placeholder:text-content-muted"
          />
        </div>

        <div className="flex items-center space-x-1 p-1 rounded-md fluent-card shrink-0 text-xs">
          {(['all', 'running', 'protected', 'system', 'user'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setFilterType(t)}
              className={`px-2.5 py-1 rounded font-medium capitalize transition-colors ${
                filterType === t
                  ? 'bg-accent text-accent-fg font-semibold'
                  : 'text-content-secondary hover:text-content-primary'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-lg fluent-card overflow-hidden">
        {loading ? (
          <div className="py-16 text-center text-content-muted text-xs flex flex-col items-center justify-center space-y-2">
            <RotateCw className="w-5 h-5 animate-spin text-accent" strokeWidth={1.75} />
            <span>Querying Windows Service Control Manager...</span>
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-12 text-center text-content-muted text-xs">
            No Windows services match your criteria.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[64vh] overflow-y-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="sticky top-0 bg-surface z-10">
                <tr className="border-b border-border text-content-muted uppercase tracking-wider font-mono text-[10px]">
                  <th className="py-2.5 px-4 font-semibold">Service</th>
                  <th className="py-2.5 px-3 font-semibold">PID</th>
                  <th className="py-2.5 px-3 font-semibold">Classification</th>
                  <th className="py-2.5 px-3 font-semibold">Status</th>
                  <th className="py-2.5 px-3 font-semibold">Startup</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.map((s) => {
                  const isRunning = s.status === 'Running';
                  const isProtected = s.classification === 'Protected';
                  const isActioning = actionLoading === s.service_name;

                  return (
                    <tr
                      key={s.service_name}
                      className="hover:bg-surface-tertiary transition-colors cursor-pointer"
                      onClick={() => setSelectedService(s)}
                    >
                      <td className="py-2.5 px-4 max-w-xs">
                        <div className="font-semibold text-content-primary truncate" title={s.display_name}>
                          {s.display_name}
                        </div>
                        <div className="text-[11px] font-mono text-content-muted truncate" title={s.service_name}>
                          {s.service_name}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 font-mono text-content-secondary tabular-nums">
                        {s.pid ? (
                          <span className="px-1.5 py-0.5 rounded fluent-subtle">{s.pid}</span>
                        ) : (
                          <span className="text-content-muted">—</span>
                        )}
                      </td>

                      <td className="py-2.5 px-3">{getSafetyBadge(s.classification)}</td>

                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-flex items-center space-x-1.5 font-medium ${
                            isRunning ? 'text-status-success' : 'text-content-muted'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              isRunning ? 'bg-status-success' : 'bg-content-muted'
                            }`}
                          />
                          <span>{s.status}</span>
                        </span>
                      </td>

                      <td className="py-2.5 px-3 text-content-secondary">{s.startup_type}</td>

                      <td className="py-2.5 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end space-x-1.5">
                          {isProtected ? (
                            <span
                              className="text-[11px] text-content-muted inline-flex items-center space-x-1 px-2 py-1 rounded fluent-subtle"
                              title="Core Windows service protected against modification"
                            >
                              <Lock className="w-3 h-3 text-accent" strokeWidth={1.75} />
                              <span>Locked</span>
                            </span>
                          ) : (
                            <>
                              {s.can_start && (
                                <button
                                  type="button"
                                  onClick={() => handleStart(s)}
                                  disabled={isActioning}
                                  aria-label={`Start ${s.display_name}`}
                                  className="p-1.5 rounded bg-status-success/10 hover:bg-status-success/20 text-status-success border border-status-success/30 transition-colors disabled:opacity-50"
                                  title="Start Service"
                                >
                                  <Play className="w-3.5 h-3.5" strokeWidth={1.75} />
                                </button>
                              )}

                              {s.can_stop && (
                                <button
                                  type="button"
                                  onClick={() => handleStop(s)}
                                  disabled={isActioning}
                                  aria-label={`Stop ${s.display_name}`}
                                  className="p-1.5 rounded bg-status-danger/10 hover:bg-status-danger/20 text-status-danger border border-status-danger/30 transition-colors disabled:opacity-50"
                                  title="Stop Service"
                                >
                                  <Square className="w-3.5 h-3.5" strokeWidth={1.75} />
                                </button>
                              )}

                              {s.can_restart && (
                                <button
                                  type="button"
                                  onClick={() => handleRestart(s)}
                                  disabled={isActioning}
                                  aria-label={`Restart ${s.display_name}`}
                                  className="p-1.5 rounded fluent-subtle hover:bg-surface-tertiary text-content-secondary hover:text-content-primary transition-colors disabled:opacity-50"
                                  title="Restart Service"
                                >
                                  <RotateCw className="w-3.5 h-3.5" strokeWidth={1.75} />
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
      </div>

      {selectedService && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="service-detail-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
        >
          <div className="max-w-lg w-full rounded-lg fluent-card p-5 shadow-xl space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <div className="flex items-center space-x-2">
                  <Server className="w-4 h-4 text-accent" strokeWidth={1.75} />
                  <h3 id="service-detail-title" className="text-sm font-semibold text-content-primary">
                    {selectedService.display_name}
                  </h3>
                </div>
                <div className="text-xs font-mono text-content-muted mt-0.5">
                  Service Name: {selectedService.service_name}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedService(null)}
                aria-label="Close service details"
                className="p-1 rounded text-content-muted hover:text-content-primary hover:bg-surface-tertiary"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="p-3 rounded-md fluent-subtle space-y-2 tabular-nums">
                <div className="flex justify-between">
                  <span className="text-content-secondary">Safety Level</span>
                  <span>{getSafetyBadge(selectedService.classification)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-content-secondary">Current State</span>
                  <span className="font-semibold text-content-primary">{selectedService.status}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-content-secondary">Process ID</span>
                  <span className="font-mono text-content-primary">
                    {selectedService.pid || 'Not running'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-content-secondary">Startup Type</span>
                  <span className="text-content-primary">{selectedService.startup_type}</span>
                </div>
              </div>

              {selectedService.exe_path && (
                <div className="p-3 rounded-md fluent-subtle space-y-1">
                  <span className="text-content-secondary block text-[11px]">Binary Path</span>
                  <span className="font-mono text-[11px] text-content-primary break-all select-all block">
                    {selectedService.exe_path}
                  </span>
                </div>
              )}

              {selectedService.classification === 'Protected' && (
                <div className="p-3 rounded-md bg-accent-subtle border border-accent/30 text-content-primary text-[11px] leading-relaxed">
                  This service is essential to Windows stability, authentication, or packet filtering. Stop and restart controls are locked.
                </div>
              )}
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => setSelectedService(null)}
                className="px-4 py-1.5 rounded-md fluent-subtle hover:bg-surface-tertiary text-content-primary font-medium text-xs"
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
