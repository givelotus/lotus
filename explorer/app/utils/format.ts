import type { Json } from '~~/src/client';

export { formatBytes } from '~~/src/records';

export function blockTimeUtc(seconds: Json | undefined): string {
  const timestamp = new Date(Number(seconds) * 1000);
  return Number.isFinite(timestamp.getTime())
    ? timestamp.toISOString().replace('T', ' ').split('.')[0] + ' UTC'
    : String(seconds) + ' Unix seconds';
}

export function shortHash(value: string, start = 10, end = 8): string {
  return value.length <= start + end + 1 ? value : value.slice(0, start) + '…' + value.slice(-end);
}
