import React from 'react';
import {
  Gauge,
  Layers,
  Server,
  Shield,
  Settings,
  ShieldCheck,
} from 'lucide-react';
import { PageType } from '../../types';

interface SidebarProps {
  currentPage: PageType;
  onNavigate: (page: PageType) => void;
  exclusiveActive: boolean;
  blockedCount: number;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentPage,
  onNavigate,
  exclusiveActive,
  blockedCount,
}) => {
  const navItems = [
    {
      id: 'network' as PageType,
      label: 'Network',
      icon: Gauge,
    },
    {
      id: 'applications' as PageType,
      label: 'Applications',
      icon: Layers,
      badge: blockedCount > 0 ? `${blockedCount}` : undefined,
      badgeTone: 'danger' as const,
    },
    {
      id: 'services' as PageType,
      label: 'Windows Services',
      icon: Server,
    },
    {
      id: 'exclusive' as PageType,
      label: 'Exclusive Mode',
      icon: Shield,
      badge: exclusiveActive ? 'Active' : undefined,
      badgeTone: 'danger' as const,
    },
    {
      id: 'settings' as PageType,
      label: 'Settings',
      icon: Settings,
    },
  ];

  return (
    <aside
      aria-label="Primary Navigation"
      className="w-56 border-r border-border bg-background-secondary flex flex-col justify-between p-3 select-none shrink-0 z-20"
    >
      <div className="space-y-4">
        <div className="px-2.5 pt-1 pb-2 border-b border-border">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold tracking-tight text-content-primary">
              BandwidthX
            </span>
            <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-surface-secondary border border-border text-content-secondary">
              3.0
            </span>
          </div>
          <div className="text-[11px] text-content-muted mt-0.5">
            Traffic Monitor &amp; App Firewall
          </div>
        </div>

        <nav className="space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive =
              currentPage === item.id ||
              (item.id === 'network' &&
                (currentPage === 'overview' || currentPage === 'analytics')) ||
              (item.id === 'applications' && currentPage === 'rules');

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative w-full flex items-center justify-between px-3 py-2 rounded-md text-xs font-medium transition-colors ${
                  isActive
                    ? 'bg-surface text-content-primary border border-border font-semibold'
                    : 'text-content-secondary hover:text-content-primary hover:bg-surface-tertiary border border-transparent'
                }`}
              >
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r bg-accent"
                  />
                )}
                <div className="flex items-center space-x-2.5">
                  <Icon
                    className={`w-4 h-4 ${isActive ? 'text-accent' : 'text-content-secondary'}`}
                    strokeWidth={1.75}
                  />
                  <span>{item.label}</span>
                </div>
                {item.badge && (
                  <span
                    className={`text-[10px] font-mono px-1.5 py-0.5 rounded tabular-nums ${
                      item.badgeTone === 'danger'
                        ? 'bg-status-danger/15 text-status-danger font-semibold'
                        : 'bg-surface-secondary text-content-secondary'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="rounded-md fluent-card p-3 text-xs">
        <div className="flex items-center space-x-1.5 text-status-success font-semibold mb-1">
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
          <span className="text-[11px]">Dynamic WFP Session</span>
        </div>
        <p className="text-[11px] leading-relaxed text-content-secondary">
          Kernel filters revert automatically if BandwidthX closes or the system restarts.
        </p>
      </div>
    </aside>
  );
};
