import type { RequestHandler } from 'express';
import type { MetricsService } from './metrics.service';
import { randomUUID } from 'node:crypto';
import {
  getRequestQueryContext,
  markRequestTiming,
  measureSynchronousStage,
  runWithRequestQueryMetrics,
} from './request-query-context';

const TIMED_ROUTES = new Set([
  '/api/students/me/results',
  '/api/students/me/results-page',
  '/api/students/me/results-window',
  '/api/students/me/quizzes/:id/submit',
  '/api/students/me/quizzes/:id/start',
  '/api/students/me/syllabi',
  '/api/auth/heartbeat',
  '/api/auth/student/login',
  '/api/auth/admin/login',
]);

export function normalizeMetricRoute(url: string): string {
  return (url.split('?')[0] || '/')
    .replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      ':uuid',
    )
    .replace(/[a-f0-9]{24}/gi, ':id')
    .replace(/\/\d+(?=\/|$)/g, '/:id');
}

/** Measure the final response, including guard, validation and rate-limit rejections. */
export function createHttpMetricsMiddleware(
  metrics: MetricsService,
): RequestHandler {
  return (req, res, next) => {
    const route = normalizeMetricRoute(req.originalUrl || req.url);
    if (
      route === '/api/metrics' ||
      route.startsWith('/api/metrics/') ||
      route === '/api/admin/metrics'
    ) {
      next();
      return;
    }
    const requestId = randomUUID();
    res.setHeader?.('x-correlation-id', requestId);
    const start = process.hrtime.bigint();
    runWithRequestQueryMetrics(requestId, () => {
      const context = getRequestQueryContext()!.request;
      context.method = req.method;
      context.route = route;
      if (TIMED_ROUTES.has(route)) {
        context.timeline = { start: performance.now(), spans: [] };
        markRequestTiming(context, 'request.arrival');
      }
      const originalJson = res.json;
      if (originalJson) {
        res.json = function (body) {
          markRequestTiming(context, 'response.ready');
          return measureSynchronousStage('response.serialization', () =>
            originalJson.call(this, body),
          );
        };
      }
      res.once('finish', () => {
        // SSE has its own readiness and lifetime metrics.
        if (
          res.statusCode >= 200 &&
          res.statusCode < 300 &&
          String(res.getHeader?.('content-type') ?? '').startsWith(
            'text/event-stream',
          )
        )
          return;
        markRequestTiming(context, 'response.finish');
        const matchedPath: unknown = req.route?.path;
        const recordedRoute =
          typeof matchedPath === 'string'
            ? normalizeMetricRoute(`${req.baseUrl || ''}${matchedPath}`)
            : res.statusCode === 404
              ? '/unmatched'
              : route;
        metrics.recordHttpRequest(
          req.method,
          recordedRoute,
          res.statusCode,
          Number(process.hrtime.bigint() - start) / 1e9,
        );
        metrics.recordRequestDatabaseMetrics?.(
          req.method,
          recordedRoute,
          context,
        );
        metrics.recordHttpOutcome?.(
          req.method,
          recordedRoute,
          res.statusCode,
          Number(process.hrtime.bigint() - start) / 1e9,
          Boolean(req.cookies?.access_token),
          context,
        );
      });
      next();
    });
  };
}
