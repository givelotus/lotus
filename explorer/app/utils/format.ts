import type { Json } from '~~/src/client';

export function blockTimeUtc(seconds: Json | undefined): string {
  const timestamp = new Date(Number(seconds) * 1000);
  return Number.isFinite(timestamp.getTime())
    ? timestamp.toISOString().replace('T', ' ').split('.')[0] + ' UTC'
    : String(seconds) + ' Unix seconds';
}

export function shortHash(value: string, start = 10, end = 8): string {
  return value.length <= start + end + 1 ? value : value.slice(0, start) + '…' + value.slice(-end);
}

export function formatBytes(value: Json | undefined): string {
  const bytes = Number(value);
  if (!Number.isFinite(bytes)) return String(value);
  if (bytes < 1000) return bytes + ' B';
  if (bytes < 1_000_000) return (bytes / 1000).toFixed(1) + ' kB';
  return (bytes / 1_000_000).toFixed(2) + ' MB';
}
