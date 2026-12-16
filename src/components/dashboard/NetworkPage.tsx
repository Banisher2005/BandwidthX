import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AppWindow,
  ArrowDown,
  ArrowUp,
  Crosshair,
  Globe,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCw,
  ShieldAlert,
  Square,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ApplicationGroup,
  GlobalNetworkStats,
  NetHealthSnapshot,
  NetworkAdapterInfo,
  ProcessNetworkInfo,
  ServiceStatus,
  SpeedTestProgress,
  TrafficHistoryPoint,
} from '../../types';
import { api } from '../../services/api';
import {
  formatBitsSpeedParts,
  formatBytes,
  formatSpeed,
  formatSpeedWithHysteresis,
} from '../../utils/format';
import { groupProcessesByApp } from '../../utils/grouping';
import { SpotlightCard } from '../ui/SpotlightCard';

interface NetworkPageProps {
  stats: GlobalNetworkStats;
  smoothedDownloadBps: number;
  smoothedUploadBps: number;
  downUnitIndex: number;
  upUnitIndex: number;
  history: TrafficHistoryPoint[];
  processes: ProcessNetworkInfo[];
  serviceStatus: ServiceStatus;
  telemetrySource: string;
  netHealth: NetHealthSnapshot;
  probingHealth: boolean;
  selectedAdapter: string;
  speedTestEndpoint?: string;
  onSelectAdapter: (adapter: string) => void;
  onStartService: () => void;
  onRunHealthProbe: () => void;
  onFocusApp: (group: ApplicationGroup) => void;
  onNotification: (msg: string) => void;
}

/** Precision 240-degree SVG Radial Arc Speedometer Gauge */
const SpeedometerGauge: React.FC<{
  bps: number;
  phase: SpeedTestProgress['phase'];
  progressPercent: number;
}> = ({ bps, phase, progressPercent }) => {
  const mbps = (bps * 8) / 1_000_000;
  // Logarithmic curve so 10 Mbps -> 1000 Mbps feels responsive across consumer & fiber links
  const normalized =
    mbps <= 0 ? 0 : Math.min(1, Math.log10(1 + mbps / 6) / Math.log10(1 + 1000 / 6));

  const radius = 78;
  const cx = 100;
  const cy = 98;
  const startAngle = -210;
  const sweepAngle = 240;
  const circumference = 2 * Math.PI * radius;
  const arcLength = (sweepAngle / 360) * circumference;
  const dashOffset = arcLength * (1 - normalized);

  const isUpload = phase === 'upload';
  const isLatency = phase === 'latency';
  const strokeColor = isUpload
    ? 'var(--upload)'
    : isLatency
    ? 'var(--status-success)'
    : 'var(--accent-bright)';

  const parts = formatBitsSpeedParts(bps, mbps >= 100 ? 0 : 1);

  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const tickLabels = ['0', '25', '100', '350', '1G'];

  return (
    <div className="relative flex items-center justify-center w-[200px] h-[168px] mx-auto shrink-0">
      <svg viewBox="0 0 200 176" className="w-full h-full overflow-visible">
        <defs>
          <filter id="bx-gauge-glow" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Track Arc */}
        <circle
          cx={cx}
          cy={cy}
          r={radius}
          fill="none"
          stroke="var(--border-strong)"
          strokeOpacity="0.45"
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={`${arcLength} ${circumference}`}
          transform={`rotate(${startAngle} ${cx} ${cy})`}
        />

        {/* Active Value Arc */}
        <circle
          cx={cx}
          cy={cy}
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={`${arcLength} ${circumference}`}
          strokeDashoffset={dashOffset}
          transform={`rotate(${startAngle} ${cx} ${cy})`}
          filter="url(#bx-gauge-glow)"
          style={{
            transition: 'stroke-dashoffset 180ms cubic-bezier(0.22, 1, 0.36, 1), stroke 220ms ease',
          }}
        />

        {/* Scale Ticks */}
        {ticks.map((t, idx) => {
          const deg = startAngle + t * sweepAngle;
          const rad = (deg * Math.PI) / 180;
          const x1 = cx + Math.cos(rad) * (radius - 14);
          const y1 = cy + Math.sin(rad) * (radius - 14);
          const x2 = cx + Math.cos(rad) * (radius - 9);
          const y2 = cy + Math.sin(rad) * (radius - 9);
          const lx = cx + Math.cos(rad) * (radius - 25);
          const ly = cy + Math.sin(rad) * (radius - 25);
          return (
            <g key={idx}>
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke="var(--text-muted)"
                strokeWidth="1.4"
                strokeLinecap="round"
                opacity="0.55"
              />
              <text
                x={lx}
                y={ly + 3}
                textAnchor="middle"
                fill="var(--text-muted)"
                fontSize="8.5"
                fontFamily="JetBrains Mono, monospace"
              >
                {tickLabels[idx]}
              </text>
            </g>
          );
        })}
      </svg>

      {/* Center Readout */}
      <div className="absolute inset-0 flex flex-col items-center justify-center pt-5 pointer-events-none">
        <div
          className="font-data text-[28px] font-bold leading-none tracking-tight"
          style={{ color: bps > 0 ? strokeColor : 'var(--text-primary)' }}
        >
          {bps > 0 ? parts.value : '0.0'}
        </div>
        <div className="font-data text-[11px] font-medium text-content-muted mt-1">
          {parts.unit}
        </div>
        <div className="mt-2 px-2 py-0.5 rounded-full bx-well font-data text-[10px] text-content-secondary capitalize">
          {phase === 'idle'
            ? 'Ready'
            : phase === 'completed'
            ? 'Done'
            : `${phase} · ${progressPercent}%`}
        </div>
      </div>
    </div>
  );
};

const ENDPOINT_PRESETS = [
  { label: 'Cloudflare Edge', value: 'https://speed.cloudflare.com' },
  { label: 'Custom Endpoint', value: 'custom' },
] as const;

export const NetworkPage: React.FC<NetworkPageProps> = ({
  stats,
  smoothedDownloadBps,
  smoothedUploadBps,
  downUnitIndex,
  upUnitIndex,
  history,
  processes,
  serviceStatus,
  telemetrySource,
  netHealth,
  probingHealth,
  selectedAdapter,
  speedTestEndpoint,
  onSelectAdapter,
  onStartService,
  onRunHealthProbe,
  onFocusApp,
  onNotification,
}) => {
  const [adapters, setAdapters] = useState<NetworkAdapterInfo[]>([]);
  const [chartPaused, setChartPaused] = useState(false);
  const [timeScale, setTimeScale] = useState<30 | 60>(60);
  const [frozenHistory, setFrozenHistory] = useState<TrafficHistoryPoint[]>(history);

  const [speedTest, setSpeedTest] = useState<SpeedTestProgress>({
    is_running: false,
    phase: 'idle',
    progress_percent: 0,
    ping_ms: 0,
    jitter_ms: 0,
    download_speed_bps: 0,
    upload_speed_bps: 0,
    current_throughput_bps: 0,
    bytes_transferred: 0,
    server_name: 'Cloudflare Edge CDN',
    error_message: null,
    timestamp: null,
  });
  const [speedCurve, setSpeedCurve] = useState<{ idx: number; mbps: number }[]>([]);
  const [endpointMode, setEndpointMode] = useState<'https://speed.cloudflare.com' | 'custom'>(
    speedTestEndpoint && !speedTestEndpoint.includes('cloudflare')
      ? 'custom'
      : 'https://speed.cloudflare.com'
  );
  const [customEndpointUrl, setCustomEndpointUrl] = useState(
    speedTestEndpoint && !speedTestEndpoint.includes('cloudflare') ? speedTestEndpoint : ''
  );

  useEffect(() => {
    api.listNetworkAdapters().then(setAdapters).catch(console.error);
  }, []);

  // Subscribe to speedtest://progress events + fallback polling while active
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let mounted = true;

    api
      .subscribeSpeedTest((prog) => {
        if (!mounted) return;
        setSpeedTest(prog);
        if (prog.is_running && prog.current_throughput_bps > 0) {
          setSpeedCurve((prev) => [
            ...prev.slice(-27),
            { idx: prev.length, mbps: +((prog.current_throughput_bps * 8) / 1_000_000).toFixed(1) },
          ]);
        }
      })
      .then((fn) => {
        if (mounted) unlisten = fn;
        else fn();
      })
      .catch(() => {});

    return () => {
      mounted = false;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!speedTest.is_running) return;
    const timer = setInterval(async () => {
      try {
        const prog = await api.getSpeedTestProgress();
        setSpeedTest(prog);
        if (prog.is_running && prog.current_throughput_bps > 0) {
          setSpeedCurve((prev) => [
            ...prev.slice(-27),
            { idx: prev.length, mbps: +((prog.current_throughput_bps * 8) / 1_000_000).toFixed(1) },
          ]);
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 240);
    return () => clearInterval(timer);
  }, [speedTest.is_running]);

  const handleStartTest = async () => {
    const endpoint =
      endpointMode === 'custom' && customEndpointUrl.trim()
        ? customEndpointUrl.trim()
        : 'https://speed.cloudflare.com';
    setSpeedCurve([]);
    try {
      const initial = await api.startSpeedTest(endpoint);
      setSpeedTest(initial);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onNotification(`Speed test failed: ${msg}`);
    }
  };

  const handleCancelTest = async () => {
    try {
      await api.cancelSpeedTest();
      setSpeedTest((prev) => ({
        ...prev,
        is_running: false,
        phase: 'cancelled',
        current_throughput_bps: 0,
      }));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onNotification(`Could not cancel speed test: ${msg}`);
    }
  };

  const displayHistory = useMemo(() => {
    const src = chartPaused ? frozenHistory : history;
    return timeScale === 30 ? src.slice(-30) : src;
  }, [chartPaused, frozenHistory, history, timeScale]);

  const peakDownloadBps = useMemo(
    () => displayHistory.reduce((max, p) => Math.max(max, p.rawDownload), 0),
    [displayHistory]
  );

  const topConsumers = useMemo(() => {
    const grouped = groupProcessesByApp(processes);
    return grouped
      .sort(
        (a, b) =>
          b.downloadBytesSec + b.uploadBytesSec - (a.downloadBytesSec + a.uploadBytesSec)
      )
      .slice(0, 5);
  }, [processes]);

  const topConsumerMaxBps = useMemo(() => {
    const first = topConsumers[0];
    if (!first) return 1;
    return Math.max(1, first.downloadBytesSec + first.uploadBytesSec);
  }, [topConsumers]);

  const formattedDown = formatSpeedWithHysteresis(smoothedDownloadBps, downUnitIndex);
  const formattedUp = formatSpeedWithHysteresis(smoothedUploadBps, upUnitIndex);

  const gaugeBps = speedTest.is_running
    ? speedTest.current_throughput_bps
    : speedTest.phase === 'completed'
    ? speedTest.download_speed_bps
    : 0;

  const dlParts = formatBitsSpeedParts(speedTest.download_speed_bps);
  const ulParts = formatBitsSpeedParts(speedTest.upload_speed_bps);

  const needsServiceForRates =
    telemetrySource === 'estats_requires_service_or_admin' || !serviceStatus.is_running;

  const healthColor =
    netHealth.status === 'online'
      ? 'text-status-success'
      : netHealth.status === 'degraded'
      ? 'text-status-warning'
      : 'text-status-danger';

  const healthPillBg =
    netHealth.status === 'online'
      ? 'bg-status-success/12 border-status-success/30 text-status-success'
      : netHealth.status === 'degraded'
      ? 'bg-status-warning/12 border-status-warning/30 text-status-warning'
      : 'bg-status-danger/12 border-status-danger/30 text-status-danger';

  const latencySparkData = useMemo(
    () =>
      (netHealth.history ?? []).map((s, idx) => ({
        idx,
        time: s.timestamp.includes('T')
          ? new Date(s.timestamp).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            })
          : s.timestamp,
        ping: s.ping_ms ?? 0,
      })),
    [netHealth.history]
  );

  return (
    <div className="max-w-[1400px] mx-auto space-y-4 pb-8">
      {/* 1. Hero Live Telemetry Strip */}
      <SpotlightCard variant="panel" className="p-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-border">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-[10px] bg-accent/15 border border-accent/30 flex items-center justify-center text-accent-bright shrink-0">
              <Activity className="w-5 h-5" strokeWidth={1.9} />
            </div>
            <div className="min-w-0">
              <h1 className="font-display text-base font-bold text-content-primary tracking-tight">
                Live Network Telemetry
              </h1>
              <p className="text-xs text-content-secondary truncate mt-0.5">
                {stats.adapter_name} · {stats.adapter_type}
              </p>
            </div>
          </div>

          {/* Adapter Switcher + Telemetry Mode Pill */}
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Select network adapter"
              value={selectedAdapter}
              onChange={(e) => onSelectAdapter(e.target.value)}
              className="px-3 py-1.5 rounded-[8px] bx-well text-xs text-content-primary font-medium cursor-pointer max-w-[230px]"
            >
              <option value="Auto-detect active">Auto-detect physical adapter</option>
              {adapters
                .filter((a) => !a.is_virtual)
                .map((a) => (
                  <option key={a.luid} value={a.alias || String(a.luid)}>
                    {a.alias || a.description}
                  </option>
                ))}
            </select>

            {needsServiceForRates ? (
              <button
                type="button"
                onClick={onStartService}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] bg-accent/15 hover:bg-accent/25 border border-accent/40 text-accent-bright text-xs font-semibold transition-colors"
              >
                <ShieldAlert className="w-3.5 h-3.5" strokeWidth={2} />
                <span>Start Service for Per-App Rates</span>
              </button>
            ) : (
              <div
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[8px] bx-well text-[11px] font-data text-content-secondary"
                title="Per-PID TCP & UDP throughput captured via Windows Kernel ETW"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-status-success" />
                <span>{telemetrySource === 'etw' ? 'ETW Kernel' : 'TCP EStats'}</span>
              </div>
            )}
          </div>
        </div>

        {/* 4 Precision Readouts */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-4">
          {/* Download — Primary Crimson */}
          <div className="p-4 bx-well flex flex-col justify-between">
            <div className="flex items-center justify-between text-xs text-content-secondary">
              <span className="font-medium">Download</span>
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-[6px] bg-accent/15 text-accent-bright">
                <ArrowDown className="w-3.5 h-3.5" strokeWidth={2.2} />
              </span>
            </div>
            <div className="mt-2 flex items-baseline gap-1.5">
              <span className="font-data text-2xl sm:text-[26px] font-bold text-accent-bright leading-none">
                {formattedDown.value}
              </span>
              <span className="font-data text-xs font-medium text-content-muted">
                {formattedDown.unit}
              </span>
            </div>
            <div className="mt-2 font-data text-[11px] text-content-muted">
              Peak {formatSpeed(peakDownloadBps)}
            </div>
          </div>

          {/* Upload — Secondary Amber-Coral */}
          <div className="p-4 bx-well flex flex-col justify-between">
            <div className="flex items-center justify-between text-xs text-content-secondary">
              <span className="font-medium">Upload</span>
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-[6px] bg-upload-subtle text-upload">
                <ArrowUp className="w-3.5 h-3.5" strokeWidth={2.2} />
              </span>
            </div>
            <div className="mt-2 flex items-baseline gap-1.5">
              <span className="font-data text-2xl sm:text-[26px] font-bold text-upload leading-none">
                {formattedUp.value}
              </span>
              <span className="font-data text-xs font-medium text-content-muted">
                {formattedUp.unit}
              </span>
            </div>
            <div className="mt-2 font-data text-[11px] text-content-muted">
              Outbound stream
            </div>
          </div>

          {/* Session Volume */}
          <div className="p-4 bx-well flex flex-col justify-between">
            <div className="flex items-center justify-between text-xs text-content-secondary">
              <span className="font-medium">Session Transfer</span>
              <Zap className="w-3.5 h-3.5 text-content-muted" strokeWidth={1.8} />
            </div>
            <div className="mt-2 font-data text-xl sm:text-[22px] font-bold text-content-primary leading-none">
              {formatBytes(stats.total_download_bytes + stats.total_upload_bytes)}
            </div>
            <div className="mt-2 flex items-center gap-3 font-data text-[11px]">
              <span className="text-accent-bright">↓ {formatBytes(stats.total_download_bytes)}</span>
              <span className="text-upload">↑ {formatBytes(stats.total_upload_bytes)}</span>
            </div>
          </div>

          {/* Active Sockets & Apps */}
          <div className="p-4 bx-well flex flex-col justify-between">
            <div className="flex items-center justify-between text-xs text-content-secondary">
              <span className="font-medium">Active Endpoints</span>
              <Radio className="w-3.5 h-3.5 text-status-success" strokeWidth={1.8} />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="font-data text-2xl sm:text-[26px] font-bold text-content-primary leading-none">
                {stats.active_connections}
              </span>
              <span className="text-xs text-content-muted">sockets</span>
            </div>
            <div className="mt-2 font-data text-[11px] text-content-muted">
              Across {stats.detected_applications} tracked processes
            </div>
          </div>
        </div>
      </SpotlightCard>

      {/* 2. Live Throughput Waveform Deck + Top Live Consumers */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Waveform Chart */}
        <SpotlightCard className="lg:col-span-8 p-5 flex flex-col justify-between">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="font-display text-sm font-bold text-content-primary">
                Throughput Waveform
              </h2>
              <p className="text-xs text-content-muted mt-0.5">
                Real-time adapter bandwidth · Crimson download vs. amber-coral upload
              </p>
            </div>

            <div className="flex items-center gap-2">
              <div className="hidden sm:flex items-center gap-3 mr-2 text-[11px] text-content-secondary">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-1 rounded-full bg-accent-bright" />
                  <span>Download</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-1 rounded-full bg-upload" />
                  <span>Upload</span>
                </span>
              </div>

              <div className="inline-flex p-0.5 rounded-[7px] bx-well text-[11px] font-data">
                {([30, 60] as const).map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => setTimeScale(sec)}
                    className={`px-2 py-0.5 rounded-[5px] transition-colors ${
                      timeScale === sec
                        ? 'bg-accent/20 text-accent-bright font-semibold'
                        : 'text-content-muted hover:text-content-primary'
                    }`}
                  >
                    {sec}s
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => {
                  if (!chartPaused) {
                    setFrozenHistory(history);
                  }
                  setChartPaused((p) => !p);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[7px] bx-control hover:bg-surface-tertiary text-[11px] font-medium text-content-secondary hover:text-content-primary transition-colors"
                title={chartPaused ? 'Resume live waveform' : 'Pause waveform'}
              >
                {chartPaused ? (
                  <>
                    <Play className="w-3 h-3" strokeWidth={2} />
                    <span>Resume</span>
                  </>
                ) : (
                  <>
                    <Pause className="w-3 h-3" strokeWidth={2} />
                    <span>Pause</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="h-[228px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={displayHistory}
                margin={{ top: 8, right: 6, left: -12, bottom: 0 }}
              >
                <defs>
                  <linearGradient id="bxDownGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--accent-bright)" stopOpacity={0.34} />
                    <stop offset="100%" stopColor="var(--accent-bright)" stopOpacity={0.0} />
                  </linearGradient>
                  <linearGradient id="bxUpGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--upload)" stopOpacity={0.28} />
                    <stop offset="100%" stopColor="var(--upload)" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <XAxis
                  dataKey="time"
                  stroke="var(--text-muted)"
                  fontSize={10}
                  fontFamily="JetBrains Mono, monospace"
                  tickLine={false}
                  axisLine={false}
                  interval={timeScale === 30 ? 6 : 12}
                />
                <YAxis
                  stroke="var(--text-muted)"
                  fontSize={10}
                  fontFamily="JetBrains Mono, monospace"
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(val: number) => formatSpeed(val, 0)}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: 'var(--surface-card-solid)',
                    borderColor: 'var(--border-strong)',
                    borderRadius: '10px',
                    fontSize: '11px',
                    fontFamily: 'JetBrains Mono, monospace',
                    color: 'var(--text-primary)',
                    boxShadow: 'var(--shadow-card)',
                  }}
                  formatter={(value: number | string | Array<number | string>, name: string) => [
                    formatSpeed(Number(value) || 0),
                    name === 'rawDownload' ? 'Download' : 'Upload',
                  ]}
                />
                <Area
                  type="monotone"
                  dataKey="rawDownload"
                  stroke="var(--accent-bright)"
                  strokeWidth={2}
                  fillOpacity={1}
                  fill="url(#bxDownGrad)"
                  isAnimationActive={false}
                />
                <Area
                  type="monotone"
                  dataKey="rawUpload"
                  stroke="var(--upload)"
                  strokeWidth={1.75}
                  fillOpacity={1}
                  fill="url(#bxUpGrad)"
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </SpotlightCard>

        {/* Top Live Consumers */}
        <SpotlightCard className="lg:col-span-4 p-5 flex flex-col">
          <div className="flex items-center justify-between mb-3.5">
            <div>
              <h2 className="font-display text-sm font-bold text-content-primary">
                Top Live Consumers
              </h2>
              <p className="text-xs text-content-muted mt-0.5">
                Instant exclusive focus target
              </p>
            </div>
            <span className="font-data text-[11px] text-content-muted">
              {topConsumers.length} active
            </span>
          </div>

          <div className="flex-1 flex flex-col justify-between gap-2.5">
            {topConsumers.length === 0 ? (
              <div className="flex-1 flex items-center justify-center text-xs text-content-muted bx-well p-4">
                Waiting for per-app network activity...
              </div>
            ) : (
              topConsumers.map((group) => {
                const totalBps = group.downloadBytesSec + group.uploadBytesSec;
                const dlPct = Math.min(100, (group.downloadBytesSec / topConsumerMaxBps) * 100);
                const ulPct = Math.min(
                  100 - dlPct,
                  (group.uploadBytesSec / topConsumerMaxBps) * 100
                );

                return (
                  <div
                    key={group.groupKey}
                    className="p-2.5 bx-well flex items-center gap-2.5 group hover:border-border-strong transition-colors"
                  >
                    {group.iconDataUrl ? (
                      <img
                        src={group.iconDataUrl}
                        alt={group.displayName}
                        className="w-7 h-7 rounded-[6px] object-contain shrink-0"
                      />
                    ) : (
                      <div className="w-7 h-7 rounded-[6px] bg-surface-subtle border border-border flex items-center justify-center shrink-0">
                        <AppWindow className="w-3.5 h-3.5 text-content-secondary" strokeWidth={1.8} />
                      </div>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-content-primary truncate">
                          {group.displayName}
                        </span>
                        <span className="font-data text-[11px] font-semibold text-content-primary shrink-0">
                          {formatSpeed(totalBps)}
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full rounded-full bg-surface-hover overflow-hidden flex">
                        <div
                          className="h-full bg-accent-bright transition-all duration-300"
                          style={{ width: `${Math.max(dlPct, group.downloadBytesSec > 0 ? 4 : 0)}%` }}
                        />
                        <div
                          className="h-full bg-upload transition-all duration-300"
                          style={{ width: `${Math.max(ulPct, group.uploadBytesSec > 0 ? 3 : 0)}%` }}
                        />
                      </div>
                    </div>

                    {!group.isProtected && group.exePath && (
                      <button
                        type="button"
                        onClick={() => onFocusApp(group)}
                        title={`Focus all bandwidth on ${group.displayName}`}
                        className="px-2 py-1 rounded-[6px] bg-accent/12 hover:bg-accent hover:text-accent-fg border border-accent/30 text-accent-bright text-[11px] font-semibold inline-flex items-center gap-1 transition-colors shrink-0"
                      >
                        <Crosshair className="w-3 h-3" strokeWidth={2} />
                        <span>Focus</span>
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </SpotlightCard>
      </div>

      {/* 3. Operational Deck: Live Net Checker + Pro Speed Test */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Live Net Checker */}
        <SpotlightCard className="lg:col-span-5 p-5 flex flex-col justify-between gap-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="font-display text-sm font-bold text-content-primary">
                  Live Net Checker
                </h2>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-semibold capitalize ${healthPillBg}`}
                >
                  {netHealth.status === 'offline' ? (
                    <WifiOff className="w-2.5 h-2.5" strokeWidth={2.2} />
                  ) : (
                    <Wifi className="w-2.5 h-2.5" strokeWidth={2.2} />
                  )}
                  <span>{netHealth.status}</span>
                </span>
              </div>
              <p className="text-xs text-content-muted font-data mt-1">
                Target {netHealth.target_host}
                {netHealth.last_checked &&
                  ` · ${new Date(netHealth.last_checked).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}`}
              </p>
            </div>

            <button
              type="button"
              onClick={() => onRunHealthProbe()}
              disabled={probingHealth}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[7px] bx-control hover:bg-surface-tertiary text-xs font-semibold text-content-primary transition-colors disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-accent-bright ${probingHealth ? 'animate-spin' : ''}`}
                strokeWidth={2}
              />
              <span>Probe Now</span>
            </button>
          </div>

          {/* 5 Health Metrics */}
          <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
            <div className="p-2.5 bx-well">
              <div className="text-[10px] text-content-muted">Ping</div>
              <div className={`font-data text-sm font-bold mt-1 ${healthColor}`}>
                {netHealth.ping_ms !== null ? `${netHealth.ping_ms.toFixed(1)} ms` : '—'}
              </div>
            </div>
            <div className="p-2.5 bx-well">
              <div className="text-[10px] text-content-muted">Jitter</div>
              <div className="font-data text-sm font-bold text-content-primary mt-1">
                {netHealth.jitter_ms !== null ? `${netHealth.jitter_ms.toFixed(1)} ms` : '—'}
              </div>
            </div>
            <div className="p-2.5 bx-well">
              <div className="text-[10px] text-content-muted">Loss</div>
              <div
                className={`font-data text-sm font-bold mt-1 ${
                  netHealth.packet_loss_pct > 0 ? 'text-status-danger' : 'text-status-success'
                }`}
              >
                {netHealth.packet_loss_pct.toFixed(1)}%
              </div>
            </div>
            <div className="p-2.5 bx-well">
              <div className="text-[10px] text-content-muted">DNS</div>
              <div className="font-data text-sm font-bold text-content-primary mt-1">
                {netHealth.dns_ms !== null ? `${netHealth.dns_ms.toFixed(0)} ms` : '—'}
              </div>
            </div>
            <div className="p-2.5 bx-well">
              <div className="text-[10px] text-content-muted">Uptime</div>
              <div className="font-data text-sm font-bold text-status-success mt-1">
                {netHealth.uptime_pct.toFixed(1)}%
              </div>
            </div>
          </div>

          {/* Rolling 30-sample Latency Sparkline */}
          <div>
            <div className="flex items-center justify-between text-[11px] text-content-muted mb-1.5">
              <span>Rolling Latency ({latencySparkData.length} probes)</span>
              <span className="font-data">ms</span>
            </div>
            <div className="h-[108px] w-full bx-well p-2">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={latencySparkData}
                  margin={{ top: 4, right: 4, left: -24, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="bxPingGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--status-success)" stopOpacity={0.32} />
                      <stop offset="100%" stopColor="var(--status-success)" stopOpacity={0.0} />
                    </linearGradient>
                  </defs>
                  <YAxis
                    stroke="var(--text-muted)"
                    fontSize={9}
                    fontFamily="JetBrains Mono, monospace"
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'var(--surface-card-solid)',
                      borderColor: 'var(--border-strong)',
                      borderRadius: '8px',
                      fontSize: '11px',
                      fontFamily: 'JetBrains Mono, monospace',
                    }}
                    formatter={(val: number) => [`${val} ms`, 'RTT']}
                    labelFormatter={(_, payload) =>
                      payload?.[0]?.payload?.time ? `Time ${payload[0].payload.time}` : ''
                    }
                  />
                  <Area
                    type="monotone"
                    dataKey="ping"
                    stroke="var(--status-success)"
                    strokeWidth={1.75}
                    fill="url(#bxPingGrad)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        </SpotlightCard>

        {/* Pro Speed Test Deck */}
        <SpotlightCard className="lg:col-span-7 p-5 flex flex-col justify-between gap-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-bold text-content-primary">
                Pro Speed Test
              </h2>
              <div className="flex items-center gap-1.5 text-xs text-content-muted mt-0.5">
                <Globe className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>{speedTest.server_name}</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Speed test server preset"
                value={endpointMode}
                disabled={speedTest.is_running}
                onChange={(e) =>
                  setEndpointMode(e.target.value as 'https://speed.cloudflare.com' | 'custom')
                }
                className="px-2.5 py-1.5 rounded-[7px] bx-well text-xs text-content-primary cursor-pointer disabled:opacity-50"
              >
                {ENDPOINT_PRESETS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>

              {!speedTest.is_running ? (
                <button
                  type="button"
                  onClick={handleStartTest}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-[7px] bg-accent hover:bg-accent-hover text-accent-fg text-xs font-semibold shadow-crimson transition-all"
                >
                  {speedTest.phase === 'completed' ? (
                    <>
                      <RotateCw className="w-3.5 h-3.5" strokeWidth={2} />
                      <span>Rerun Test</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5 fill-current" strokeWidth={2} />
                      <span>Run Speed Test</span>
                    </>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleCancelTest}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-[7px] bg-accent/15 hover:bg-accent/25 border border-accent/40 text-accent-bright text-xs font-semibold transition-colors"
                >
                  <Square className="w-3 h-3 fill-current" strokeWidth={2} />
                  <span>Cancel</span>
                </button>
              )}
            </div>
          </div>

          {endpointMode === 'custom' && (
            <input
              type="text"
              value={customEndpointUrl}
              onChange={(e) => setCustomEndpointUrl(e.target.value)}
              disabled={speedTest.is_running}
              placeholder="https://your-speedtest-endpoint.example"
              className="w-full px-3 py-1.5 rounded-[7px] bx-well font-data text-xs text-content-primary placeholder:text-content-muted"
            />
          )}

          {speedTest.error_message && (
            <div className="p-2.5 rounded-[8px] bg-status-danger/12 border border-status-danger/30 text-xs text-status-danger">
              {speedTest.error_message}
            </div>
          )}

          {/* Gauge + Pipeline + Results */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-center">
            <div className="sm:col-span-5">
              <SpeedometerGauge
                bps={gaugeBps}
                phase={speedTest.phase}
                progressPercent={speedTest.progress_percent}
              />
            </div>

            <div className="sm:col-span-7 space-y-3">
              {/* 3-Step Pipeline Indicator */}
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'latency', label: '1. Latency' },
                    { id: 'download', label: '2. Download' },
                    { id: 'upload', label: '3. Upload' },
                  ] as const
                ).map((step, idx) => {
                  const phaseOrder = ['idle', 'latency', 'download', 'upload', 'completed'];
                  const currentIdx = phaseOrder.indexOf(speedTest.phase);
                  const stepIdx = idx + 1;
                  const active = speedTest.phase === step.id && speedTest.is_running;
                  const done =
                    speedTest.phase === 'completed' || (currentIdx > stepIdx && currentIdx <= 4);

                  return (
                    <div
                      key={step.id}
                      className={`px-2.5 py-1.5 rounded-[7px] border text-[11px] font-medium flex items-center justify-between transition-colors ${
                        active
                          ? 'bg-accent/15 border-accent/45 text-accent-bright'
                          : done
                          ? 'bg-status-success/10 border-status-success/30 text-status-success'
                          : 'bx-well text-content-muted'
                      }`}
                    >
                      <span>{step.label}</span>
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          active
                            ? 'bg-accent-bright animate-pulse'
                            : done
                            ? 'bg-status-success'
                            : 'bg-content-muted/40'
                        }`}
                      />
                    </div>
                  );
                })}
              </div>

              {/* Metric Result Grid */}
              <div className="grid grid-cols-3 gap-2">
                <div className="p-3 bx-well">
                  <div className="text-[10px] text-content-muted">Download</div>
                  <div className="font-data text-base font-bold text-accent-bright mt-1">
                    {speedTest.download_speed_bps > 0 ? dlParts.value : '—'}
                    {speedTest.download_speed_bps > 0 && (
                      <span className="text-[10px] text-content-muted ml-1">{dlParts.unit}</span>
                    )}
                  </div>
                </div>
                <div className="p-3 bx-well">
                  <div className="text-[10px] text-content-muted">Upload</div>
                  <div className="font-data text-base font-bold text-upload mt-1">
                    {speedTest.upload_speed_bps > 0 ? ulParts.value : '—'}
                    {speedTest.upload_speed_bps > 0 && (
                      <span className="text-[10px] text-content-muted ml-1">{ulParts.unit}</span>
                    )}
                  </div>
                </div>
                <div className="p-3 bx-well">
                  <div className="text-[10px] text-content-muted">Ping / Jitter</div>
                  <div className="font-data text-sm font-bold text-content-primary mt-1">
                    {speedTest.ping_ms > 0 ? `${speedTest.ping_ms.toFixed(0)} ms` : '—'}
                    {speedTest.jitter_ms > 0 && (
                      <span className="text-[10px] text-content-muted ml-1">
                        ±{speedTest.jitter_ms.toFixed(1)}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Live Speed Curve during/after test */}
              <div className="h-[52px] w-full bx-well px-2 py-1 flex items-center">
                {speedCurve.length > 1 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={speedCurve} margin={{ top: 2, right: 2, left: 2, bottom: 2 }}>
                      <defs>
                        <linearGradient id="bxTestCurve" x1="0" y1="0" x2="0" y2="1">
                          <stop
                            offset="0%"
                            stopColor={
                              speedTest.phase === 'upload'
                                ? 'var(--upload)'
                                : 'var(--accent-bright)'
                            }
                            stopOpacity={0.35}
                          />
                          <stop offset="100%" stopColor="var(--accent-bright)" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <Area
                        type="monotone"
                        dataKey="mbps"
                        stroke={
                          speedTest.phase === 'upload' ? 'var(--upload)' : 'var(--accent-bright)'
                        }
                        strokeWidth={1.75}
                        fill="url(#bxTestCurve)"
                        isAnimationActive={false}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="w-full text-center font-data text-[10px] text-content-muted">
                    {speedTest.is_running
                      ? 'Measuring live link throughput...'
                      : 'Start a test to plot live throughput telemetry'}
                  </div>
                )}
              </div>
            </div>
          </div>
        </SpotlightCard>
      </div>
    </div>
  );
};
