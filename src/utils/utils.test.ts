import { describe, expect, it } from 'vitest';
import { formatBytes, formatSpeedWithHysteresis } from './format';
import { groupProcessesByApp } from './grouping';
import type { ProcessNetworkInfo } from '../types';

function makeProc(overrides: Partial<ProcessNetworkInfo>): ProcessNetworkInfo {
  return {
    pid: 1000,
    name: 'app.exe',
    display_name: 'App',
    exe_path: 'C:\\Program Files\\App\\app.exe',
    publisher: 'Vendor',
    signature_status: 'signed',
    icon_data_url: null,
    hosted_services: [],
    package_name: null,
    is_protected: false,
    download_bytes_sec: 0,
    upload_bytes_sec: 0,
    total_download_bytes: 0,
    total_upload_bytes: 0,
    connection_count: 1,
    active_tcp_connections: 1,
    active_udp_endpoints: 0,
    is_blocked: false,
    has_rules: false,
    is_exclusive_target: false,
    ...overrides,
  };
}

describe('formatSpeedWithHysteresis', () => {
  it('stays in KB/s within the 15% hysteresis band around 1 MB/s', () => {
    const first = formatSpeedWithHysteresis(500 * 1024, -1);
    expect(first.unit).toBe('KB/s');
    expect(first.unitIndex).toBe(1);

    // 1.10 MB/s is < 1.15 * 1024 KB/s, so should remain KB/s
    const stayUp = formatSpeedWithHysteresis(1.1 * 1024 * 1024, first.unitIndex);
    expect(stayUp.unit).toBe('KB/s');
    expect(stayUp.unitIndex).toBe(1);

    // 1.20 MB/s is >= 1.15 * 1024 KB/s, so steps up to MB/s
    const stepUp = formatSpeedWithHysteresis(1.2 * 1024 * 1024, stayUp.unitIndex);
    expect(stepUp.unit).toBe('MB/s');
    expect(stepUp.unitIndex).toBe(2);

    // 0.90 MB/s is >= 0.85 * 1 MB/s, so stays MB/s
    const stayDown = formatSpeedWithHysteresis(0.9 * 1024 * 1024, stepUp.unitIndex);
    expect(stayDown.unit).toBe('MB/s');
    expect(stayDown.unitIndex).toBe(2);

    // 0.80 MB/s drops below 0.85 MB/s -> steps back to KB/s
    const stepDown = formatSpeedWithHysteresis(0.8 * 1024 * 1024, stayDown.unitIndex);
    expect(stepDown.unit).toBe('KB/s');
    expect(stepDown.unitIndex).toBe(1);
  });

  it('formats zero and byte totals cleanly', () => {
    expect(formatSpeedWithHysteresis(0, 1).text).toBe('0 B/s');
    expect(formatBytes(1024 * 1024)).toBe('1 MB');
  });
});

describe('groupProcessesByApp', () => {
  it('groups multi-process apps by exe_path while keeping svchost instances separate', () => {
    const procs: ProcessNetworkInfo[] = [
      makeProc({
        pid: 101,
        name: 'chrome.exe',
        display_name: 'Google Chrome',
        exe_path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        download_bytes_sec: 1200,
        upload_bytes_sec: 300,
        connection_count: 2,
      }),
      makeProc({
        pid: 102,
        name: 'chrome.exe',
        display_name: 'Google Chrome',
        exe_path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        download_bytes_sec: 4800,
        upload_bytes_sec: 700,
        connection_count: 5,
      }),
      makeProc({
        pid: 201,
        name: 'svchost.exe',
        display_name: 'Windows Update (svchost)',
        exe_path: 'C:\\Windows\\System32\\svchost.exe',
        hosted_services: ['Windows Update'],
        is_protected: true,
      }),
      makeProc({
        pid: 202,
        name: 'svchost.exe',
        display_name: 'DNS Client (svchost)',
        exe_path: 'C:\\Windows\\System32\\svchost.exe',
        hosted_services: ['DNS Client'],
        is_protected: true,
      }),
    ];

    const groups = groupProcessesByApp(procs);
    expect(groups).toHaveLength(3);

    const chrome = groups.find((g) => g.rawName === 'chrome.exe');
    expect(chrome).toBeDefined();
    expect(chrome?.processes).toHaveLength(2);
    expect(chrome?.downloadBytesSec).toBe(6000);
    expect(chrome?.uploadBytesSec).toBe(1000);
    expect(chrome?.connectionCount).toBe(7);
    expect(chrome?.primaryProcess.pid).toBe(102);

    const svcGroups = groups.filter((g) => g.rawName === 'svchost.exe');
    expect(svcGroups).toHaveLength(2);
  });
});
