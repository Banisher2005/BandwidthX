import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Award,
  BarChart3,
  Download,
  Layers,
  RotateCw,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AnalyticsRecord } from '../../types';
import { api } from '../../services/api';
import { formatBytes, truncateMiddle } from '../../utils/format';
import { SpotlightCard } from '../ui/SpotlightCard';

interface AnalyticsPageProps {
  onNotification: (msg: string) => void;
}

type RangeKey = 'hourly' | 'daily' | 'weekly' | 'monthly';

const RANGES: { id: RangeKey; label: string }[] = [
  { id: 'hourly', label: 'Hourly' },
  { id: 'daily', label: 'Daily' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'Monthly' },
];

export const AnalyticsPage: React.FC<AnalyticsPageProps> = ({ onNotification }) => {
  const [range, setRange] = useState<RangeKey>('daily');
  const [records, setRecords] = useState<AnalyticsRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  const loadAnalytics = useCallback(
    async (selectedRange: RangeKey) => {
      try {
        setLoading(true);
        const data = await api.getAnalytics(selectedRange);
        setRecords(Array.isArray(data) ? data : []);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        onNotification(`Failed to load analytics: ${msg}`);
      } finally {
        setLoading(false);
      }
    },
    [onNotification]
  );

  useEffect(() => {
    let cancelled = false;
    api
      .getAnalytics(range)
      .then((data) => {
        if (!cancelled) {
          setRecords(Array.isArray(data) ? data : []);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : String(err);
          onNotification(`Failed to load analytics: ${msg}`);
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
  }, [range, onNotification]);

  const handleExportCsv = async () => {
    try {
      setExporting(true);
      const csv = await api.exportAnalyticsCsv(range);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `bandwidthx-analytics-${range}-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      onNotification(`Exported ${range} bandwidth analytics CSV.`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onNotification(`CSV export failed: ${msg}`);
    } finally {
      setExporting(false);
    }
  };

  const totals = useMemo(() => {
    const down = records.reduce((acc, r) => acc + r.bytes_downloaded, 0);
    const up = records.reduce((acc, r) => acc + r.bytes_uploaded, 0);
    const sorted = [...records].sort(
      (a, b) =>
        b.bytes_downloaded + b.bytes_uploaded - (a.bytes_downloaded + a.bytes_uploaded)
    );
    return {
      down,
      up,
      total: down + up,
      top: sorted[0] ?? null,
      sorted,
    };
  }, [records]);

  const barData = useMemo(
    () =>
      totals.sorted.slice(0, 8).map((r) => ({
        name: r.app_name.length > 16 ? `${r.app_name.slice(0, 15)}…` : r.app_name,
        fullName: r.app_name,
        download: r.bytes_downloaded,
        upload: r.bytes_uploaded,
      })),
    [totals.sorted]
  );

  const pieData = useMemo(
    () => [
      { name: 'Download', value: Math.max(totals.down, 1), color: 'var(--accent-bright)' },
      { name: 'Upload', value: Math.max(totals.up, 1), color: 'var(--upload)' },
    ],
    [totals.down, totals.up]
  );

  return (
    <div className="max-w-[1400px] mx-auto space-y-4 pb-8">
      {/* Range Picker & CSV Export Header */}
      <SpotlightCard variant="panel" className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-base font-bold text-content-primary tracking-tight">
            Bandwidth Analytics
          </h1>
          <p className="text-xs text-content-secondary mt-0.5">
            Local SQLite historical usage breakdown across applications and transfer directions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex p-1 rounded-[8px] bx-well text-xs">
            {RANGES.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setRange(r.id)}
                className={`px-3 py-1 rounded-[6px] font-medium transition-colors ${
                  range === r.id
                    ? 'bg-accent text-accent-fg font-semibold'
                    : 'text-content-secondary hover:text-content-primary'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void loadAnalytics(range)}
            aria-label="Refresh analytics"
            className="p-2 rounded-[8px] bx-control hover:bg-surface-tertiary text-content-secondary hover:text-content-primary transition-colors"
          >
            <RotateCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={2} />
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={exporting || records.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[8px] bg-accent hover:bg-accent-hover text-accent-fg text-xs font-semibold shadow-crimson transition-all disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" strokeWidth={2} />
            <span>{exporting ? 'Exporting...' : 'Export CSV'}</span>
          </button>
        </div>
      </SpotlightCard>

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <SpotlightCard className="p-4">
          <div className="flex items-center justify-between text-xs text-content-secondary">
            <span>Total Downloaded</span>
            <ArrowDown className="w-4 h-4 text-accent-bright" strokeWidth={2} />
          </div>
          <div className="font-data text-2xl font-bold text-accent-bright mt-2">
            {formatBytes(totals.down)}
          </div>
          <div className="text-[11px] text-content-muted mt-1">Inbound volume</div>
        </SpotlightCard>

        <SpotlightCard className="p-4">
          <div className="flex items-center justify-between text-xs text-content-secondary">
            <span>Total Uploaded</span>
            <ArrowUp className="w-4 h-4 text-upload" strokeWidth={2} />
          </div>
          <div className="font-data text-2xl font-bold text-upload mt-2">
            {formatBytes(totals.up)}
          </div>
          <div className="text-[11px] text-content-muted mt-1">Outbound volume</div>
        </SpotlightCard>

        <SpotlightCard className="p-4">
          <div className="flex items-center justify-between text-xs text-content-secondary">
            <span>Top Consumer</span>
            <Award className="w-4 h-4 text-accent-bright" strokeWidth={1.9} />
          </div>
          <div className="font-display text-lg font-bold text-content-primary truncate mt-2">
            {totals.top ? totals.top.app_name : '—'}
          </div>
          <div className="font-data text-[11px] text-content-muted mt-1">
            {totals.top
              ? formatBytes(totals.top.bytes_downloaded + totals.top.bytes_uploaded)
              : 'No data recorded'}
          </div>
        </SpotlightCard>

        <SpotlightCard className="p-4">
          <div className="flex items-center justify-between text-xs text-content-secondary">
            <span>Tracked Apps</span>
            <Layers className="w-4 h-4 text-status-success" strokeWidth={1.9} />
          </div>
          <div className="font-data text-2xl font-bold text-content-primary mt-2">
            {records.length}
          </div>
          <div className="font-data text-[11px] text-content-muted mt-1">
            Combined {formatBytes(totals.total)}
          </div>
        </SpotlightCard>
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <SpotlightCard className="lg:col-span-8 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-display text-sm font-bold text-content-primary flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-accent-bright" strokeWidth={2} />
                <span>Top Bandwidth Consumers</span>
              </h2>
              <p className="text-xs text-content-muted mt-0.5">
                Stacked download (crimson) &amp; upload (amber-coral) breakdown
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-content-secondary">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-[3px] bg-accent-bright" />
                Download
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-[3px] bg-upload" />
                Upload
              </span>
            </div>
          </div>

          <div className="h-[260px] w-full">
            {barData.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-content-muted bx-well">
                No historical usage records yet. BandwidthX flushes deltas every 60 seconds.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={barData}
                  layout="vertical"
                  margin={{ top: 4, right: 16, left: 16, bottom: 4 }}
                >
                  <XAxis
                    type="number"
                    stroke="var(--text-muted)"
                    fontSize={10}
                    fontFamily="JetBrains Mono, monospace"
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(v: number) => formatBytes(v, 0)}
                  />
                  <YAxis
                    type="category"
                    dataKey="name"
                    width={116}
                    stroke="var(--text-secondary)"
                    fontSize={11}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'var(--surface-card-solid)',
                      borderColor: 'var(--border-strong)',
                      borderRadius: '10px',
                      fontSize: '11px',
                      fontFamily: 'JetBrains Mono, monospace',
                    }}
                    formatter={(value: number | string | Array<number | string>, name: string) => [
                      formatBytes(Number(value) || 0),
                      name,
                    ]}
                  />
                  <Bar
                    dataKey="download"
                    name="Download"
                    stackId="a"
                    fill="var(--accent-bright)"
                    radius={[0, 0, 0, 0]}
                    barSize={18}
                  />
                  <Bar
                    dataKey="upload"
                    name="Upload"
                    stackId="a"
                    fill="var(--upload)"
                    radius={[0, 5, 5, 0]}
                    barSize={18}
                  />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </SpotlightCard>

        {/* Direction Split Donut */}
        <SpotlightCard className="lg:col-span-4 p-5 flex flex-col justify-between">
          <div>
            <h2 className="font-display text-sm font-bold text-content-primary">
              Direction Split
            </h2>
            <p className="text-xs text-content-muted mt-0.5">
              Inbound vs. outbound share
            </p>
          </div>

          <div className="h-[180px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={pieData}
                  cx="50%"
                  cy="50%"
                  innerRadius={52}
                  outerRadius={76}
                  paddingAngle={4}
                  dataKey="value"
                  stroke="none"
                >
                  {pieData.map((entry, idx) => (
                    <Cell key={idx} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip
                  formatter={(v: number) => formatBytes(v)}
                  contentStyle={{
                    backgroundColor: 'var(--surface-card-solid)',
                    borderColor: 'var(--border-strong)',
                    borderRadius: '10px',
                    fontSize: '11px',
                    fontFamily: 'JetBrains Mono, monospace',
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>

          <div className="space-y-2 pt-3 border-t border-border text-xs">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-2 text-content-secondary">
                <span className="w-2.5 h-2.5 rounded-full bg-accent-bright" />
                Inbound Download
              </span>
              <span className="font-data font-semibold text-content-primary">
                {totals.total > 0 ? `${((totals.down / totals.total) * 100).toFixed(1)}%` : '0%'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-2 text-content-secondary">
                <span className="w-2.5 h-2.5 rounded-full bg-upload" />
                Outbound Upload
              </span>
              <span className="font-data font-semibold text-content-primary">
                {totals.total > 0 ? `${((totals.up / totals.total) * 100).toFixed(1)}%` : '0%'}
              </span>
            </div>
          </div>
        </SpotlightCard>
      </div>

      {/* Historical Usage Ledger */}
      <SpotlightCard className="overflow-hidden">
        <div className="px-4 py-3 border-b border-border flex items-center justify-between">
          <h2 className="font-display text-sm font-bold text-content-primary">
            Historical Usage Ledger
          </h2>
          <span className="font-data text-[11px] text-content-muted">
            {totals.sorted.length} entries
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-border text-content-muted font-data text-[10px]">
                <th className="py-2.5 px-4 font-semibold">Application</th>
                <th className="py-2.5 px-3 font-semibold">Executable Path</th>
                <th className="py-2.5 px-3 font-semibold">Downloaded</th>
                <th className="py-2.5 px-3 font-semibold">Uploaded</th>
                <th className="py-2.5 px-3 font-semibold">Total</th>
                <th className="py-2.5 px-4 font-semibold text-right">Last Recorded</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {totals.sorted.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-content-muted">
                    No analytics records found for this window.
                  </td>
                </tr>
              ) : (
                totals.sorted.map((item, idx) => (
                  <tr
                    key={`${item.executable_path}-${idx}`}
                    className="hover:bg-surface-tertiary/60 transition-colors"
                  >
                    <td className="py-2.5 px-4 font-semibold text-content-primary">
                      {item.app_name}
                    </td>
                    <td
                      className="py-2.5 px-3 font-data text-content-muted"
                      title={item.executable_path}
                    >
                      {truncateMiddle(item.executable_path, 48)}
                    </td>
                    <td className="py-2.5 px-3 font-data text-accent-bright font-medium">
                      {formatBytes(item.bytes_downloaded)}
                    </td>
                    <td className="py-2.5 px-3 font-data text-upload font-medium">
                      {formatBytes(item.bytes_uploaded)}
                    </td>
                    <td className="py-2.5 px-3 font-data text-content-primary font-semibold">
                      {formatBytes(item.bytes_downloaded + item.bytes_uploaded)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-data text-content-muted">
                      {item.timestamp}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </SpotlightCard>
    </div>
  );
};
