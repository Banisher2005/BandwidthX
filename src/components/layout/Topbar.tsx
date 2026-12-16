import React, { useState } from 'react';
import {
  Activity,
  AppWindow,
  BarChart3,
  Crosshair,
  Moon,
  Play,
  RotateCcw,
  Server,
  Settings,
  Sun,
} from 'lucide-react';
import {
  ExclusiveModeState,
  NetHealthSnapshot,
  PageType,
  ServiceStatus,
} from '../../types';
import { SegmentedTabs, SegmentedTabItem } from '../ui/SegmentedTabs';

interface TopbarProps {
  currentPage: PageType;
  onNavigate: (page: PageType) => void;
  activeAppsCount: number;
  blockedCount: number;
  exclusiveState: ExclusiveModeState;
  serviceStatus: ServiceStatus;
  netHealth: NetHealthSnapshot;
  resolvedTheme: 'dark' | 'light';
  serviceActionBusy: boolean;
  onToggleTheme: () => void;
  onStartService: () => void;
  onEmergencyRestore: () => void;
  onQuickProbe: () => void;
}

export const Topbar: React.FC<TopbarProps> = ({
  currentPage,
  onNavigate,
  activeAppsCount,
  blockedCount,
  exclusiveState,
  serviceStatus,
  netHealth,
  resolvedTheme,
  serviceActionBusy,
  onToggleTheme,
  onStartService,
  onEmergencyRestore,
  onQuickProbe,
}) => {
  const [iconSrc, setIconSrc] = useState('/bandwidthx-icon.png');

  const tabs: SegmentedTabItem<Exclude<PageType, 'settings'>>[] = [
    {
      id: 'network',
      label: 'Network',
      icon: <Activity className="w-3.5 h-3.5" strokeWidth={1.9} />,
    },
    {
      id: 'applications',
      label: 'Applications',
      icon: <AppWindow className="w-3.5 h-3.5" strokeWidth={1.9} />,
      badge: activeAppsCount > 0 ? activeAppsCount : undefined,
    },
    {
      id: 'exclusive',
      label: 'Exclusive',
      icon: <Crosshair className="w-3.5 h-3.5" strokeWidth={1.9} />,
      pulseDot: exclusiveState.is_active,
    },
    {
      id: 'analytics',
      label: 'Analytics',
      icon: <BarChart3 className="w-3.5 h-3.5" strokeWidth={1.9} />,
    },
    {
      id: 'services',
      label: 'Services',
      icon: <Server className="w-3.5 h-3.5" strokeWidth={1.9} />,
    },
  ];

  const hasActiveRestrictions =
    exclusiveState.is_active || blockedCount > 0 || serviceStatus.active_filter_count > 0;

  const healthDotColor =
    netHealth.status === 'online'
      ? 'bg-status-success text-status-success'
      : netHealth.status === 'degraded'
      ? 'bg-status-warning text-status-warning'
      : 'bg-status-danger text-status-danger';

  return (
    <header className="relative z-30 px-4 pt-3 pb-2 shrink-0">
      <div className="max-w-[1440px] mx-auto bx-panel px-3.5 py-2 flex items-center justify-between gap-3">
        {/* Left Cluster: Brand + Service Status + Net Health */}
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => onNavigate('network')}
            className="flex items-center gap-2.5 pr-1 group focus-visible:rounded-[8px]"
            title="BandwidthX Home"
          >
            <div className="w-8 h-8 rounded-[9px] overflow-hidden border border-border-strong bg-[#120609] shrink-0 shadow-sm">
              <img
                src={iconSrc}
                onError={() => setIconSrc('/bandwidthx-icon.svg')}
                alt="BandwidthX"
                className="w-full h-full object-cover"
              />
            </div>
            <span className="font-display text-[15px] font-bold tracking-tight text-content-primary hidden sm:inline">
              BandwidthX
            </span>
          </button>

          <div className="h-4 w-px bg-border hidden md:block" />

          {/* Service Status / One-Click Start Pill */}
          {serviceStatus.is_running ? (
            <div
              className="hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bx-well text-[11px] font-medium text-content-secondary"
              title={`BandwidthX WFP Service v${serviceStatus.version} • ${
                serviceStatus.is_elevated ? 'Elevated Admin' : 'Standard Session'
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-status-success" />
              <span>Service Live</span>
            </div>
          ) : (
            <button
              type="button"
              onClick={onStartService}
              disabled={serviceActionBusy}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-accent/15 hover:bg-accent/25 border border-accent/40 text-accent-bright text-[11px] font-semibold transition-colors disabled:opacity-50"
              title="Start or install the BandwidthX WFP & ETW service"
            >
              <Play className="w-3 h-3 fill-current" strokeWidth={2} />
              <span>{serviceActionBusy ? 'Starting...' : 'Start Service'}</span>
            </button>
          )}

          {/* Live Net Health Ping Pill */}
          <button
            type="button"
            onClick={() => {
              onNavigate('network');
              onQuickProbe();
            }}
            className="hidden xl:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bx-well hover:bg-surface-tertiary text-[11px] font-data text-content-secondary transition-colors"
            title={`Net Health (${netHealth.target_host}): ${netHealth.status} • Loss ${netHealth.packet_loss_pct}% — click to probe`}
          >
            <span className={`relative w-1.5 h-1.5 rounded-full ${healthDotColor}`} />
            <span className="text-content-primary font-medium">
              {netHealth.ping_ms !== null ? `${Math.round(netHealth.ping_ms)} ms` : 'Offline'}
            </span>
          </button>
        </div>

        {/* Center Cluster: Spring-Animated Segmented Navigation */}
        <div className="flex-1 flex justify-center overflow-x-auto no-scrollbar">
          {currentPage === 'settings' ? (
            <SegmentedTabs
              items={tabs}
              value={'network'}
              onChange={(page) => onNavigate(page)}
              ariaLabel="Primary console views"
              className="opacity-85 hover:opacity-100 transition-opacity"
            />
          ) : (
            <SegmentedTabs
              items={tabs}
              value={currentPage}
              onChange={(page) => onNavigate(page)}
              ariaLabel="Primary console views"
            />
          )}
        </div>

        {/* Right Cluster: Emergency Restore + Theme Toggle + Settings */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onEmergencyRestore}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] text-xs font-semibold transition-all ${
              hasActiveRestrictions
                ? 'bg-accent hover:bg-accent-hover text-accent-fg shadow-crimson'
                : 'bx-control hover:bg-surface-tertiary text-content-secondary hover:text-content-primary'
            }`}
            title="Immediately purge all BandwidthX WFP filters and restore unrestricted network access"
          >
            <RotateCcw className="w-3.5 h-3.5" strokeWidth={2} />
            <span className="hidden md:inline">Restore</span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={resolvedTheme === 'dark' ? 'Switch to Alabaster-Rose Light' : 'Switch to Crimson-Obsidian Dark'}
            className="p-2 rounded-[8px] bx-control hover:bg-surface-tertiary text-content-secondary hover:text-content-primary transition-colors"
          >
            {resolvedTheme === 'dark' ? (
              <Sun className="w-4 h-4" strokeWidth={1.85} />
            ) : (
              <Moon className="w-4 h-4" strokeWidth={1.85} />
            )}
          </button>

          <button
            type="button"
            onClick={() => onNavigate('settings')}
            aria-label="Settings & Diagnostics"
            aria-current={currentPage === 'settings' ? 'page' : undefined}
            title="Settings & Diagnostics"
            className={`p-2 rounded-[8px] border transition-colors ${
              currentPage === 'settings'
                ? 'bg-accent/15 border-accent/45 text-accent-bright'
                : 'bx-control hover:bg-surface-tertiary text-content-secondary hover:text-content-primary'
            }`}
          >
            <Settings className="w-4 h-4" strokeWidth={1.85} />
          </button>
        </div>
      </div>
    </header>
  );
};
