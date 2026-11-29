import React from 'react';
import {
  Wifi,
  ShieldCheck,
  AlertTriangle,
  RotateCcw,
  Settings,
  CircleDot,
} from 'lucide-react';
import {
  ExclusiveModeState,
  ServiceStatus,
  GlobalNetworkStats,
  PageType,
} from '../../types';

interface HeaderProps {
  stats: GlobalNetworkStats;
  exclusiveState: ExclusiveModeState;
  serviceStatus: ServiceStatus;
  onEmergencyRestore: () => void;
  onRefresh: () => void;
  onNavigate: (page: PageType) => void;
}

export const Header: React.FC<HeaderProps> = ({
  stats,
  exclusiveState,
  serviceStatus,
  onEmergencyRestore,
  onRefresh,
  onNavigate,
}) => {
  return (
    <header className="h-12 border-b border-border bg-background-secondary px-4 flex items-center justify-between z-10 select-none shrink-0">
      {/* Left: Active Interface & Exclusive Status */}
      <div className="flex items-center space-x-2.5 min-w-0">
        <div className="flex items-center space-x-2 px-2.5 py-1 rounded-md fluent-card text-xs">
          <Wifi className="w-3.5 h-3.5 text-accent shrink-0" strokeWidth={1.75} />
          <span className="font-medium text-content-primary truncate max-w-[200px]">
            {stats.adapter_name || 'Detecting interface...'}
          </span>
          <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-surface-secondary text-content-secondary">
            {stats.adapter_type || 'Active'}
          </span>
        </div>

        {exclusiveState.is_active && (
          <div className="flex items-center space-x-1.5 px-2.5 py-1 rounded-md bg-status-danger/10 border border-status-danger/40 text-status-danger text-xs font-semibold">
            <span className="w-2 h-2 rounded-full bg-status-danger" />
            <span>Exclusive: {exclusiveState.target_app_name}</span>
          </div>
        )}
      </div>

      {/* Right: Service status & Quick Actions */}
      <div className="flex items-center space-x-2">
        <div className="flex items-center space-x-2 px-2.5 py-1 rounded-md fluent-card text-xs">
          <CircleDot
            className={`w-3 h-3 ${
              serviceStatus.is_running ? 'text-status-success' : 'text-status-danger'
            }`}
            strokeWidth={2}
          />
          <span className="text-content-secondary text-xs font-medium">
            {serviceStatus.is_running ? 'Service Running' : 'Service Offline'}
          </span>
          {serviceStatus.is_elevated && (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-accent-subtle text-accent flex items-center gap-1">
              <ShieldCheck className="w-3 h-3" strokeWidth={1.75} />
              Admin
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onRefresh}
          className="p-1.5 rounded-md fluent-card text-content-secondary hover:text-content-primary hover:bg-surface-tertiary transition-colors"
          aria-label="Refresh Network Telemetry"
          title="Refresh Network Telemetry"
        >
          <RotateCcw className="w-4 h-4" strokeWidth={1.75} />
        </button>

        <button
          type="button"
          onClick={onEmergencyRestore}
          className="flex items-center space-x-1.5 px-2.5 py-1 rounded-md bg-status-danger/10 hover:bg-status-danger/20 border border-status-danger/40 text-status-danger text-xs font-semibold transition-colors"
          title="Immediately remove all BandwidthX WFP filters and restore normal networking"
        >
          <AlertTriangle className="w-3.5 h-3.5" strokeWidth={1.75} />
          <span className="hidden sm:inline">Emergency Restore</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('settings')}
          className="p-1.5 rounded-md fluent-card text-content-secondary hover:text-content-primary hover:bg-surface-tertiary transition-colors"
          aria-label="Open Settings"
          title="Settings"
        >
          <Settings className="w-4 h-4" strokeWidth={1.75} />
        </button>
      </div>
    </header>
  );
};
