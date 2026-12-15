import { BadRequestException } from '@nestjs/common';

const ranges = {
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '6h': 21600,
  '24h': 86400,
  '7d': 604800,
};
export const historyFields = [
  'usedBytes',
  'clients',
  'ops',
  'cpuPercent',
  'inKbps',
  'outKbps',
  'hitPercent',
  'p50',
  'p95',
  'p99',
  'wait',
  'oldestWaitingMs',
  'avgTtlMs',
  'completed',
] as const;
export type HistoryField = (typeof historyFields)[number];
export type Point = [number, number];

export async function history(
  field: HistoryField,
  range: keyof typeof ranges,
  local: Point[],
  cacheDb: number,
) {
  if (!Object.hasOwn(ranges, range) || !historyFields.includes(field))
    throw new BadRequestException('Unsupported Redis history');
  const end = Math.floor(Date.now() / 1000);
  const start = end - ranges[range];
  const step = Math.max(15, Math.ceil(ranges[range] / 120));
  const base = process.env.PROMETHEUS_URL;
  const job = process.env.PROMETHEUS_JOB;
  if (base && (!job || /^[\w.-]+$/.test(job))) {
    try {
      const scope = ['p50', 'p95', 'p99'].includes(field)
        ? 'ping'
        : field === 'avgTtlMs'
          ? 'db' + cacheDb
          : field === 'completed'
            ? 'quiz-quiz-queue'
            : ['wait', 'oldestWaitingMs'].includes(field)
              ? 'quiz-queue'
              : 'server';
      const selector =
        'student_portal_redis_snapshot{scope="' +
        scope +
        '",field="' +
        field +
        '"' +
        (job ? ',job="' + job + '"' : '') +
        '}';
      const query =
        field === 'completed'
          ? 'sum(rate(' + selector + '[2m]))'
          : 'max(' + selector + ')';
      const url = new URL(base.replace(/\/$/, '') + '/api/v1/query_range');
      url.search = new URLSearchParams({
        query,
        start: String(start),
        end: String(end),
        step: String(step),
      }).toString();
      const result = await fetch(url, {
        signal: AbortSignal.timeout(2000),
        redirect: 'error',
        headers: process.env.PROMETHEUS_BEARER_TOKEN
          ? { Authorization: 'Bearer ' + process.env.PROMETHEUS_BEARER_TOKEN }
          : {},
      });
      if (result.ok) {
        const body = (await result.json()) as {
          data?: { result?: { values: [number, string][] }[] };
        };
        const points = body.data?.result?.[0]?.values
          .slice(0, 125)
          .map(([t, v]): Point => [t, Number(v)])
          .filter((pair) => pair.every(Number.isFinite));
        if (points?.length)
          return {
            source: 'prometheus',
            points,
            covered:
              points[0][0] <= start + step &&
              points.at(-1)![0] >= end - step &&
              points.length >= (ranges[range] / step) * 0.9,
          };
      }
    } catch {
      /* fall back to the actual local observation period */
    }
  }
  const points = local.filter(([t]) => t >= start);
  return { source: 'process', points, covered: false };
}
