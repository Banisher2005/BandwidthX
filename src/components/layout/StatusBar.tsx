import React from 'react';
import { Wifi, WifiOff, ShieldCheck, ShieldAlert, Cpu, Activity } from 'lucide-react';
import { GlobalNetworkStats, ServiceStatus } from '../../types';

interface StatusBarProps {
  stats: GlobalNetworkStats;
  serviceStatus: ServiceStatus;
  isMonitoring: boolean;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  stats,
  serviceStatus,
  isMonitoring,
}) => {
  return (
    <footer className="h-8 bg-background-secondary border-t border-border px-4 flex items-center justify-between text-[11px] font-mono text-content-secondary select-none z-20 shrink-0">
      <div className="flex items-center space-x-5">
        <div className="flex items-center space-x-1.5">
          {stats.is_connected ? (
            <>
              <Wifi className="w-3.5 h-3.5 text-status-success" strokeWidth={1.75} />
              <span className="text-content-primary">Online</span>
            </>
          ) : (
            <>
              <WifiOff className="w-3.5 h-3.5 text-status-danger" strokeWidth={1.75} />
              <span className="text-status-danger">Disconnected</span>
            </>
          )}
        </div>

        <div className="flex items-center space-x-1.5 truncate max-w-[280px]">
          <span className="text-content-muted">Adapter:</span>
          <span className="text-content-primary truncate" title={stats.adapter_name}>
            {stats.adapter_name || 'Detecting interface...'}
          </span>
        </div>
      </div>

      <div className="flex items-center space-x-5">
        <div className="flex items-center space-x-1.5">
          <Activity
            className={`w-3.5 h-3.5 ${isMonitoring ? 'text-accent' : 'text-status-warning'}`}
            strokeWidth={1.75}
          />
          <span>Telemetry:</span>
          <span className={isMonitoring ? 'text-content-primary' : 'text-status-warning'}>
            {isMonitoring ? 'Active' : 'Throttled'}
          </span>
        </div>

        <div className="flex items-center space-x-1.5">
          <Cpu
            className={`w-3.5 h-3.5 ${
              serviceStatus.is_running ? 'text-status-success' : 'text-status-danger'
            }`}
            strokeWidth={1.75}
          />
          <span>WFP Service:</span>
          <span className={serviceStatus.is_running ? 'text-status-success' : 'text-status-danger'}>
            {serviceStatus.is_running ? 'Running' : 'Offline'}
          </span>
        </div>

        <div className="flex items-center space-x-1.5">
          {serviceStatus.is_elevated ? (
            <>
              <ShieldCheck className="w-3.5 h-3.5 text-accent" strokeWidth={1.75} />
              <span className="text-content-primary">Administrator</span>
            </>
          ) : (
            <>
              <ShieldAlert className="w-3.5 h-3.5 text-status-warning" strokeWidth={1.75} />
              <span className="text-status-warning">Standard User</span>
            </>
          )}
        </div>
      </div>
    </footer>
  );
};
