import React, { useState, useEffect, useRef } from 'react';
import {
  Play,
  Square,
  RotateCw,
  ArrowDown,
  ArrowUp,
  Activity,
  Clock,
  Globe,
} from 'lucide-react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import {
  GlobalNetworkStats,
  TrafficHistoryPoint,
  SpeedTestProgress,
} from '../../types';
import { api } from '../../services/api';
import {
  formatBytes,
  formatSpeed,
  formatSpeedWithHysteresis,
  formatBitsSpeedParts,
} from '../../utils/format';

interface NetworkPageProps {
  stats: GlobalNetworkStats;
  smoothedDownloadBps?: number;
  smoothedUploadBps?: number;
  history: TrafficHistoryPoint[];
  speedTestEndpoint?: string;
}

export const NetworkPage: React.FC<NetworkPageProps> = ({
  stats,
  smoothedDownloadBps,
  smoothedUploadBps,
  history,
  speedTestEndpoint,
}) => {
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
    server_name: 'Cloudflare Edge CDN (Default)',
    error_message: null,
    timestamp: null,
  });

  const [testActive, setTestActive] = useState(false);
  const downUnitRef = useRef(-1);
  const upUnitRef = useRef(-1);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval>;
    if (testActive) {
      timer = setInterval(async () => {
        try {
          const prog = await api.getSpeedTestProgress();
          setSpeedTest(prog);
          if (
            !prog.is_running &&
            prog.phase !== 'latency' &&
            prog.phase !== 'download' &&
            prog.phase !== 'upload'
          ) {
            setTestActive(false);
          }
        } catch (e) {
          console.error('Failed to query speed test progress:', e);
        }
      }, 200);
    }
    return () => clearInterval(timer);
  }, [testActive]);

  const handleStartTest = async () => {
    setTestActive(true);
    try {
      const initial = await api.startSpeedTest(speedTestEndpoint);
      setSpeedTest(initial);
    } catch (err: unknown) {
      console.error('Speed test error:', err);
      setTestActive(false);
    }
  };

  const handleCancelTest = async () => {
    try {
      await api.cancelSpeedTest();
      setTestActive(false);
    } catch (err) {
      console.error('Failed to cancel speed test:', err);
    }
  };

  const isTesting = speedTest.is_running;
  const currentSpeedValue =
    isTesting && speedTest.phase === 'download'
      ? speedTest.current_throughput_bps
      : speedTest.download_speed_bps;

  const downloadParts = formatBitsSpeedParts(currentSpeedValue);
  const uploadParts = formatBitsSpeedParts(speedTest.upload_speed_bps);

  const displayDownBps = smoothedDownloadBps ?? stats.download_speed_bps;
  const displayUpBps = smoothedUploadBps ?? stats.upload_speed_bps;
  const formattedDown = formatSpeedWithHysteresis(displayDownBps, downUnitRef.current);
  downUnitRef.current = formattedDown.unitIndex;
  const formattedUp = formatSpeedWithHysteresis(displayUpBps, upUnitRef.current);
  upUnitRef.current = formattedUp.unitIndex;

  return (
    <div className="space-y-4 max-w-6xl mx-auto pb-6">
      {/* 1. Always-On Adapter Telemetry & Rolling Chart */}
      <div className="rounded-lg fluent-card p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-content-primary">
              Adapter Throughput
            </h2>
            <p className="text-xs text-content-secondary mt-0.5">
              {stats.adapter_name} ({stats.adapter_type})
            </p>
          </div>
          <div className="flex items-center space-x-2 text-xs font-mono text-content-secondary tabular-nums">
            <span className="px-2 py-1 rounded fluent-subtle">
              {stats.active_connections} TCP sockets
            </span>
            <span className="px-2 py-1 rounded fluent-subtle">
              {stats.detected_applications} active processes
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="p-3.5 rounded-md fluent-subtle">
            <div className="flex items-center justify-between text-xs text-content-secondary mb-1">
              <span>Download (Smoothed)</span>
              <ArrowDown className="w-3.5 h-3.5 text-accent" strokeWidth={1.75} />
            </div>
            <div className="text-xl font-semibold font-mono text-accent tabular-nums">
              {formattedDown.text}
            </div>
          </div>

          <div className="p-3.5 rounded-md fluent-subtle">
            <div className="flex items-center justify-between text-xs text-content-secondary mb-1">
              <span>Upload (Smoothed)</span>
              <ArrowUp className="w-3.5 h-3.5 text-content-secondary" strokeWidth={1.75} />
            </div>
            <div className="text-xl font-semibold font-mono text-content-primary tabular-nums">
              {formattedUp.text}
            </div>
          </div>

          <div className="p-3.5 rounded-md fluent-subtle">
            <div className="text-xs text-content-secondary mb-1">Total Received</div>
            <div className="text-xl font-semibold font-mono text-content-primary tabular-nums">
              {formatBytes(stats.total_download_bytes)}
            </div>
          </div>

          <div className="p-3.5 rounded-md fluent-subtle">
            <div className="text-xs text-content-secondary mb-1">Total Sent</div>
            <div className="text-xl font-semibold font-mono text-content-primary tabular-nums">
              {formatBytes(stats.total_upload_bytes)}
            </div>
          </div>
        </div>

        {/* Rolling 60s Chart (Raw unsmoothed samples) */}
        <div className="pt-1">
          <div className="flex items-center justify-between text-xs text-content-muted mb-2">
            <span>60-Second Throughput History (Raw Samples)</span>
            <div className="flex items-center space-x-4">
              <span className="flex items-center space-x-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-accent"></span>
                <span>Download</span>
              </span>
              <span className="flex items-center space-x-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-accent-secondary"></span>
                <span>Upload</span>
              </span>
            </div>
          </div>

          <div className="h-48 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={history} margin={{ top: 6, right: 4, left: -16, bottom: 0 }}>
                <defs>
                  <linearGradient id="downloadGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--accent)" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="var(--accent)" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="uploadGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--chart-secondary)" stopOpacity={0.18} />
                    <stop offset="95%" stopColor="var(--chart-secondary)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis
                  dataKey="time"
                  stroke="var(--text-muted)"
                  fontSize={10}
                  tickLine={false}
                  axisLine={false}
                  interval={14}
                />
                <YAxis
                  stroke="var(--text-muted)"
                  fontSize={10}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(val: number) => formatSpeed(val, 0)}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: 'var(--surface-card)',
                    borderColor: 'var(--border-subtle)',
                    borderRadius: '6px',
                    fontSize: '11px',
                    fontFamily: 'monospace',
                    color: 'var(--text-primary)',
                  }}
                  formatter={(value: number | string | Array<number | string>, name: string) => [
                    formatSpeed(Number(value) || 0),
                    name === 'rawDownload' ? 'Download' : 'Upload',
                  ]}
                />
                <Area
                  type="monotone"
                  dataKey="rawDownload"
                  stroke="var(--accent)"
                  strokeWidth={2}
                  fillOpacity={1}
                  fill="url(#downloadGrad)"
                  isAnimationActive={false}
                />
                <Area
                  type="monotone"
                  dataKey="rawUpload"
                  stroke="var(--chart-secondary)"
                  strokeWidth={1.5}
                  fillOpacity={1}
                  fill="url(#uploadGrad)"
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* 2. On-Demand Internet Speed Test */}
      <div className="rounded-lg fluent-card p-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-border pb-4 mb-4">
          <div>
            <h2 className="text-base font-semibold text-content-primary">
              Internet Speed Test
            </h2>
            <div className="flex items-center space-x-2 text-xs text-content-secondary mt-0.5">
              <Globe className="w-3.5 h-3.5 text-content-muted" strokeWidth={1.75} />
              <span>{speedTest.server_name || 'Cloudflare Edge CDN'}</span>
              {speedTest.timestamp && (
                <span className="text-content-muted">
                  • Last run{' '}
                  {new Date(speedTest.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              )}
            </div>
          </div>

          <div>
            {!isTesting ? (
              <button
                type="button"
                onClick={handleStartTest}
                className="flex items-center space-x-2 px-4 py-2 rounded-md bg-accent hover:bg-accent-hover text-accent-fg font-semibold text-xs transition-colors"
              >
                {speedTest.phase === 'completed' ? (
                  <>
                    <RotateCw className="w-3.5 h-3.5" strokeWidth={1.75} />
                    <span>Rerun Speed Test</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" strokeWidth={1.75} />
                    <span>Run Speed Test</span>
                  </>
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleCancelTest}
                className="flex items-center space-x-2 px-4 py-2 rounded-md bg-status-danger/10 hover:bg-status-danger/20 border border-status-danger/40 text-status-danger font-semibold text-xs transition-colors"
              >
                <Square className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>Cancel Test</span>
              </button>
            )}
          </div>
        </div>

        {isTesting && (
          <div className="mb-4">
            <div className="h-1.5 w-full bg-surface-secondary rounded-full overflow-hidden">
              <div
                className="h-full bg-accent transition-all duration-150"
                style={{ width: `${Math.max(5, speedTest.progress_percent)}%` }}
              />
            </div>
            <div className="flex justify-between text-[11px] font-mono text-content-muted mt-1.5 tabular-nums">
              <span className="capitalize">Phase: {speedTest.phase}</span>
              <span>{speedTest.progress_percent}%</span>
            </div>
          </div>
        )}

        {speedTest.error_message && (
          <div className="mb-4 p-3 rounded-md bg-status-danger/10 border border-status-danger/30 text-status-danger text-xs">
            <p className="font-semibold">Speed test failed</p>
            <p className="mt-0.5">{speedTest.error_message}</p>
          </div>
        )}

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="p-3.5 rounded-md fluent-subtle">
            <div className="text-xs text-content-secondary mb-1">Download Speed</div>
            <div className="text-2xl font-bold font-mono text-accent tabular-nums">
              {downloadParts.value}{' '}
              <span className="text-xs font-medium text-content-secondary">{downloadParts.unit}</span>
            </div>
          </div>

          <div className="p-3.5 rounded-md fluent-subtle">
            <div className="text-xs text-content-secondary mb-1">Upload Speed</div>
            <div className="text-2xl font-bold font-mono text-content-primary tabular-nums">
              {uploadParts.value}{' '}
              <span className="text-xs font-medium text-content-secondary">{uploadParts.unit}</span>
            </div>
          </div>

          <div className="p-3.5 rounded-md fluent-subtle">
            <div className="flex items-center space-x-1 text-xs text-content-secondary mb-1">
              <Activity className="w-3.5 h-3.5 text-content-muted" strokeWidth={1.75} />
              <span>Latency</span>
            </div>
            <div className="text-2xl font-bold font-mono text-content-primary tabular-nums">
              {speedTest.ping_ms > 0 ? `${speedTest.ping_ms} ms` : '—'}
            </div>
          </div>

          <div className="p-3.5 rounded-md fluent-subtle">
            <div className="flex items-center space-x-1 text-xs text-content-secondary mb-1">
              <Clock className="w-3.5 h-3.5 text-content-muted" strokeWidth={1.75} />
              <span>Jitter</span>
            </div>
            <div className="text-2xl font-bold font-mono text-content-primary tabular-nums">
              {speedTest.jitter_ms > 0 ? `${speedTest.jitter_ms} ms` : '—'}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
