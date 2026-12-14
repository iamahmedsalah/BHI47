import {
  BadRequestException,
  Controller,
  ForbiddenException,
  HttpException,
  Get,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Response } from 'express';
import { PERMISSIONS } from '@student-portal/shared';
import { Counter, Gauge, Histogram } from 'prom-client';
import { AttendanceSessionAccessGuard } from '../../modules/attendance/guards/attendance-session-access.guard';
import {
  JwtStrategy,
  type JwtPayload,
} from '../../modules/auth/strategies/jwt.strategy';
import type {
  AuthenticatedRequest,
  AuthenticatedUser,
} from '../../modules/auth/types/authenticated-request';
import { ControlSheetsService } from '../../modules/control/services/control-sheets.service';
import { QuizzesService } from '../../modules/quizzes/quizzes.service';
import { MetricsService } from '../metrics/metrics.service';
import {
  getRequestQueryContext,
  invalidateRequestRead,
} from '../metrics/request-query-context';
import { RealtimeBus, type RealtimeTopic } from './realtime-bus.service';

const scopePattern =
  /^(presence|student-quizzes|(attendance|quiz|control-sheet):[a-f\d]{24})$/;

@Controller('realtime')
export class RealtimeController {
  private readonly connections: Gauge;
  private readonly delivered: Counter;
  private readonly reconnects: Counter;
  private readonly readySeconds: Histogram;
  private readonly lifetimeSeconds: Histogram<'reason'>;
  private readonly reauthorizationSeconds: Histogram<'outcome'>;

  constructor(
    private readonly bus: RealtimeBus,
    private readonly jwt: JwtService,
    private readonly auth: JwtStrategy,
    private readonly attendance: AttendanceSessionAccessGuard,
    private readonly quizzes: QuizzesService,
    private readonly controlSheets: ControlSheetsService,
    metrics: MetricsService,
  ) {
    const registry = metrics.getRegistry();
    this.connections = new Gauge({
      name: 'portal_realtime_connections',
      help: 'Open portal event streams',
      registers: [registry],
    });
    this.delivered = new Counter({
      name: 'portal_realtime_events_total',
      help: 'Portal stream events sent',
      labelNames: ['event'],
      registers: [registry],
    });
    this.reconnects = new Counter({
      name: 'portal_realtime_reconnects_total',
      help: 'Client-reported reconnects reaching the portal stream handler',
      registers: [registry],
    });
    this.readySeconds = new Histogram({
      name: 'portal_realtime_ready_seconds',
      help: 'API ingress to writing the initial ready event',
      buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [registry],
    });
    this.lifetimeSeconds = new Histogram({
      name: 'portal_realtime_lifetime_seconds',
      help: 'Time an opened stream remained connected',
      labelNames: ['reason'],
      buckets: [1, 5, 25, 60, 120, 300, 900, 3600],
      registers: [registry],
    });
    this.reauthorizationSeconds = new Histogram({
      name: 'portal_realtime_reauthorization_seconds',
      help: 'Time to verify session and scopes during stream renewal',
      labelNames: ['outcome'],
      buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [registry],
    });
  }

  @Get('events')
  async stream(
    @Query('scopes') raw: string,
    @Query('reconnect') reconnect: string | undefined,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    const receivedAt =
      getRequestQueryContext()?.request.receivedAt.getTime() ?? Date.now();
    if (reconnect === '1') this.reconnects.inc();
    if (typeof raw !== 'string' || raw.length > 480)
      throw new BadRequestException('Invalid realtime scopes');
    const scopes = [...new Set(raw.split(','))];
    if (
      scopes.length > 12 ||
      scopes.some((scope) => !scopePattern.test(scope))
    ) {
      throw new BadRequestException('Invalid realtime scopes');
    }

    let topics = await this.authorize(scopes, req.user!);
    if (res.destroyed) return;
    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'private, no-cache, no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    this.connections.inc();
    const finishLifetime = this.lifetimeSeconds.startTimer();
    let closeReason = 'peer_closed';

    const send = (type: 'ready' | 'change' | 'keepalive', data: object) => {
      if (res.destroyed || res.writableEnded) return;
      if (!res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`)) {
        closeReason = 'backpressure';
        res.end();
      }
      if (type === 'ready')
        this.readySeconds.observe(Math.max(0, Date.now() - receivedAt) / 1000);
      this.delivered.inc({ event: type });
    };
    const pending = new Set<string>();
    let flush: ReturnType<typeof setTimeout> | undefined;
    let renewing = false;
    const subscription = this.bus.listen().subscribe((topic) => {
      const changed = topic === 'resync' ? scopes : [topics.get(topic)];
      for (const scope of changed) if (scope) pending.add(scope);
      if (pending.size && !flush) {
        flush = setTimeout(() => {
          flush = undefined;
          if (renewing) return;
          send('change', { scopes: [...pending] });
          pending.clear();
        }, 750);
      }
    });
    const keepalive = setInterval(() => {
      if (renewing) return;
      renewing = true;
      const finishCheck = this.reauthorizationSeconds.startTimer();
      void (async () => {
        // The HTTP request can outlive its initial authentication context.
        invalidateRequestRead(`auth-user:${req.user!._id}`);
        const payload = this.jwt.verify<JwtPayload>(req.cookies.access_token, {
          algorithms: ['HS256'],
        });
        const user = await this.auth.validate(req, payload);
        if (user.mustChangePassword)
          throw new ForbiddenException('Password change required');
        topics = await this.authorize(scopes, user);
        send('keepalive', {});
        if (pending.size) {
          send('change', { scopes: [...pending] });
          pending.clear();
        }
      })()
        .then(() => {
          finishCheck({ outcome: 'success' });
        })
        .catch((error: unknown) => {
          const denied =
            (error instanceof HttpException &&
              [401, 403].includes(error.getStatus())) ||
            (error instanceof Error &&
              [
                'TokenExpiredError',
                'JsonWebTokenError',
                'NotBeforeError',
              ].includes(error.name));
          closeReason = denied ? 'authorization_lost' : 'renewal_failed';
          finishCheck({ outcome: denied ? 'denied' : 'failed' });
          res.end();
        })
        .finally(() => {
          renewing = false;
        });
    }, 25_000);
    res.once('close', () => {
      subscription.unsubscribe();
      clearInterval(keepalive);
      clearTimeout(flush);
      this.connections.dec();
      finishLifetime({ reason: closeReason });
    });
    send('ready', {});
  }

  private async authorize(scopes: string[], user: AuthenticatedUser) {
    const results = await Promise.all(
      scopes.map(async (scope): Promise<[RealtimeTopic, string][]> => {
        if (scope === 'presence' && user.role === 'admin')
          return [['presence', scope]];
        if (scope === 'student-quizzes' && user.role === 'student') {
          const ids = await this.quizzes.getRealtimeCourseIds(user._id);
          return [
            [`student-quiz:${user._id}`, scope],
            ...ids.map((id): [RealtimeTopic, string] => [
              `course-quizzes:${id}`,
              scope,
            ]),
          ];
        }
        const [type, id] = scope.split(':');
        if (type === 'control-sheet') {
          await this.controlSheets.getSheetStatus(user, id);
          return [[`control-sheet:${id}`, scope]];
        }
        if (
          type === 'attendance' &&
          (await this.attendance.canSeeSession(id, user))
        ) {
          return [[`attendance:${id}`, scope]];
        }
        if (
          type === 'quiz' &&
          (user.role === 'admin' ||
            (user.role === 'staff' &&
              user.permissions?.includes(PERMISSIONS.QUIZZES_SUBMISSIONS_READ)))
        ) {
          await this.quizzes.assertSubmissionAccess(id, user);
          return [[`quiz:${id}`, scope]];
        }
        throw new ForbiddenException('Realtime scope is not accessible');
      }),
    );
    return new Map(results.flat());
  }
}
