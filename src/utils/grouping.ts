import { ApplicationGroup, ProcessNetworkInfo } from '../types';

export function getGroupKey(proc: ProcessNetworkInfo): string {
  const lowerName = proc.name.toLowerCase();
  if (lowerName === 'svchost.exe') {
    return `svchost:${proc.pid}`;
  }
  if (proc.package_name) {
    return `uwp:${proc.package_name.toLowerCase()}`;
  }
  if (proc.exe_path && proc.exe_path.trim().length > 0) {
    return `exe:${proc.exe_path.toLowerCase()}`;
  }
  if (proc.pid <= 4) {
    return `sys:${proc.pid}`;
  }
  return `raw:${lowerName}`;
}

export function groupProcessesByApp(processes: ProcessNetworkInfo[]): ApplicationGroup[] {
  const groups = new Map<string, ApplicationGroup>();

  for (const proc of processes) {
    const key = getGroupKey(proc);
    const existing = groups.get(key);
    const displayName = proc.display_name && proc.display_name.trim() ? proc.display_name : proc.name;

    if (!existing) {
      groups.set(key, {
        groupKey: key,
        displayName,
        rawName: proc.name,
        exePath: proc.exe_path,
        publisher: proc.publisher ?? null,
        signatureStatus: proc.signature_status ?? 'unknown',
        iconDataUrl: proc.icon_data_url ?? null,
        hostedServices: proc.hosted_services ?? [],
        packageName: proc.package_name ?? null,
        isProtected: Boolean(proc.is_protected),
        isBlocked: proc.is_blocked,
        isExclusiveTarget: proc.is_exclusive_target,
        downloadBytesSec: proc.download_bytes_sec,
        uploadBytesSec: proc.upload_bytes_sec,
        totalDownloadBytes: proc.total_download_bytes,
        totalUploadBytes: proc.total_upload_bytes,
        connectionCount: proc.connection_count,
        activeTcpConnections: proc.active_tcp_connections,
        activeUdpEndpoints: proc.active_udp_endpoints,
        processes: [proc],
        primaryProcess: proc,
      });
    } else {
      existing.processes.push(proc);
      existing.downloadBytesSec += proc.download_bytes_sec;
      existing.uploadBytesSec += proc.upload_bytes_sec;
      existing.totalDownloadBytes += proc.total_download_bytes;
      existing.totalUploadBytes += proc.total_upload_bytes;
      existing.connectionCount += proc.connection_count;
      existing.activeTcpConnections += proc.active_tcp_connections;
      existing.activeUdpEndpoints += proc.active_udp_endpoints;
      existing.isBlocked = existing.isBlocked || proc.is_blocked;
      existing.isExclusiveTarget = existing.isExclusiveTarget || proc.is_exclusive_target;
      existing.isProtected = existing.isProtected || Boolean(proc.is_protected);

      if (!existing.iconDataUrl && proc.icon_data_url) {
        existing.iconDataUrl = proc.icon_data_url;
      }
      if (!existing.publisher && proc.publisher) {
        existing.publisher = proc.publisher;
      }

      const prevSpeed =
        existing.primaryProcess.download_bytes_sec + existing.primaryProcess.upload_bytes_sec;
      const curSpeed = proc.download_bytes_sec + proc.upload_bytes_sec;
      if (
        curSpeed > prevSpeed ||
        (curSpeed === prevSpeed && proc.connection_count > existing.primaryProcess.connection_count)
      ) {
        existing.primaryProcess = proc;
      }
    }
  }

  return Array.from(groups.values());
}
