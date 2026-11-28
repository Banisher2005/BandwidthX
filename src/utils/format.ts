export function formatBytes(bytes: number, decimals = 1): string {
  if (bytes <= 0 || isNaN(bytes)) return '0 B';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  if (i < 0) return '0 B';
  const val = parseFloat((bytes / Math.pow(k, i)).toFixed(dm));
  return `${val} ${sizes[i] || 'PB'}`;
}

export function formatSpeed(bytesPerSec: number, decimals = 1): string {
  if (bytesPerSec <= 0 || isNaN(bytesPerSec)) return '0 B/s';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  const i = Math.floor(Math.log(bytesPerSec) / Math.log(k));
  if (i < 0) return '0 B/s';
  const val = parseFloat((bytesPerSec / Math.pow(k, i)).toFixed(dm));
  return `${val} ${sizes[i] || 'GB/s'}`;
}

const SPEED_UNITS = ['B/s', 'KB/s', 'MB/s', 'GB/s'] as const;

/**
 * Formats throughput with a 15% hysteresis band around 1024 boundaries
 * so readouts hovering near a threshold do not flicker between units.
 */
export function formatSpeedWithHysteresis(
  bytesPerSec: number,
  prevUnitIndex: number,
  decimals = 1
): { text: string; value: string; unit: string; unitIndex: number } {
  if (bytesPerSec <= 0 || isNaN(bytesPerSec)) {
    return { text: '0 B/s', value: '0', unit: 'B/s', unitIndex: 0 };
  }

  const k = 1024;
  let unitIndex = Math.max(0, Math.min(prevUnitIndex, SPEED_UNITS.length - 1));

  if (prevUnitIndex < 0) {
    unitIndex = Math.max(0, Math.min(Math.floor(Math.log(bytesPerSec) / Math.log(k)), SPEED_UNITS.length - 1));
  } else {
    // Step up only if >= 1.15 * next threshold
    while (unitIndex < SPEED_UNITS.length - 1 && bytesPerSec >= 1.15 * Math.pow(k, unitIndex + 1)) {
      unitIndex++;
    }
    // Step down only if < 0.85 * current threshold
    while (unitIndex > 0 && bytesPerSec < 0.85 * Math.pow(k, unitIndex)) {
      unitIndex--;
    }
  }

  const dm = decimals < 0 ? 0 : decimals;
  const scaled = bytesPerSec / Math.pow(k, unitIndex);
  const value = unitIndex === 0 ? Math.round(scaled).toString() : scaled.toFixed(dm);
  const unit = SPEED_UNITS[unitIndex];
  return { text: `${value} ${unit}`, value, unit, unitIndex };
}

export function formatBitsSpeed(bytesPerSec: number, decimals = 1): string {
  const bits = bytesPerSec * 8;
  if (bits <= 0 || isNaN(bits)) return '0 bps';
  const k = 1000;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['bps', 'Kbps', 'Mbps', 'Gbps'];
  const i = Math.floor(Math.log(bits) / Math.log(k));
  if (i < 0) return '0 bps';
  const val = parseFloat((bits / Math.pow(k, i)).toFixed(dm));
  return `${val} ${sizes[i] || 'Gbps'}`;
}

export function formatBitsSpeedParts(bytesPerSec: number, decimals = 1): { value: string; unit: string } {
  const bits = bytesPerSec * 8;
  if (bits <= 0 || isNaN(bits)) return { value: '0.0', unit: 'Mbps' };
  const k = 1000;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['bps', 'Kbps', 'Mbps', 'Gbps'];
  const i = Math.max(2, Math.floor(Math.log(bits) / Math.log(k))); // Default to at least Mbps for hero view
  const unitIndex = Math.min(i, sizes.length - 1);
  const val = (bits / Math.pow(k, unitIndex)).toFixed(dm);
  return { value: val, unit: sizes[unitIndex] };
}

export function truncateMiddle(text: string, maxLength: number): string {
  if (!text || text.length <= maxLength) return text;
  const half = Math.floor((maxLength - 3) / 2);
  return `${text.slice(0, half)}...${text.slice(-half)}`;
}

export function getFileNameFromPath(path: string): string {
  if (!path) return '';
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || path;
}
