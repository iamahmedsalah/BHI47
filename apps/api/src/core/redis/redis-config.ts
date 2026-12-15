import type { ConfigService } from '@nestjs/config';

type Purpose = 'cache' | 'queue' | 'realtime';
export const CACHE_PREFIX = 'portal:cache:';
export const workerRoles = ['general', 'quiz', 'all'] as const;
export const heartbeatKey = (role: string) => 'portal:worker:' + role;

export function localRedis(url: URL) {
  return ['redis', 'localhost', '127.0.0.1', '[::1]'].includes(
    url.hostname.toLowerCase(),
  );
}

// Pick a single endpoint at startup. A connection failure never changes providers.
export function redisUrl(purpose: Purpose, config?: ConfigService) {
  const read = (key: string) =>
    (config ? config.get<string>(key) : process.env[key])?.trim();
  const external = read('REDIS_ALLOW_EXTERNAL') === 'true';
  const raw =
    read('REDIS_URL') ||
    (external && (read('UPSTASH_REDIS_URL') || read('BULLMQ_REDIS_URL')));
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Invalid REDIS_URL');
  }
  if (
    !['redis:', 'rediss:'].includes(url.protocol) ||
    url.search ||
    url.hash ||
    !/^\/?\d*$/.test(url.pathname)
  )
    throw new Error(
      'Expected redis:// or rediss:// with an optional numeric database',
    );
  if (!localRedis(url) && !external)
    throw new Error('Non-local Redis requires REDIS_ALLOW_EXTERNAL=true');
  if (/(^|\.)upstash\.io$/i.test(url.hostname)) url.protocol = 'rediss:';
  const db =
    read(purpose === 'queue' ? 'REDIS_QUEUE_DB' : 'REDIS_CACHE_DB') ??
    (url.pathname.slice(1) || '0');
  if (!/^\d+$/.test(db) || !Number.isSafeInteger(Number(db)))
    throw new Error('Invalid Redis database number');
  url.pathname = '/' + Number(db);
  return url.href;
}

export function monitorEnabled() {
  const url = redisUrl('queue');
  return (
    process.env.REDIS_METRICS_ENABLED === 'true' &&
    !!url &&
    localRedis(new URL(url))
  );
}

export const processName = () =>
  process.env.WORKER_ROLE
    ? 'portal-' + process.env.WORKER_ROLE + '-worker'
    : 'portal-api';
