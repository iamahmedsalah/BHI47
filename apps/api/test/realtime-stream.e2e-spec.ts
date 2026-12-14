import { Test } from '@nestjs/testing';
import { type INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import compression from 'compression';
import { json } from 'express';
import cookieParser from 'cookie-parser';
import { randomBytes } from 'node:crypto';
import { Types, type Model } from 'mongoose';
import { PERMISSIONS } from '@student-portal/shared';
import { AppModule } from '../src/app.module';
import { RealtimeBus } from '../src/core/realtime/realtime-bus.service';
import { MetricsService } from '../src/core/metrics/metrics.service';
import { TransformInterceptor } from '../src/common/interceptors/transform.interceptor';
import { AuthSessionService } from '../src/modules/auth/services/auth-session.service';
import {
  AuthSessionStore,
  type SessionClaims,
} from '../src/modules/auth/services/auth-session-store.service';
import {
  User,
  type UserDocument,
} from '../src/modules/users/schemas/user.schema';

describe('portal SSE (isolated localhost)', () => {
  let app: INestApplication;
  let users: Model<UserDocument>;
  let root: URL;
  const ids: Types.ObjectId[] = [];

  beforeAll(async () => {
    if (
      !/^mongodb:\/\/(localhost|127\.0\.0\.1):\d+\/[^?]*(test|e2e)$/.test(
        process.env.MONGODB_URI ?? '',
      )
    ) {
      throw new Error('Realtime tests require an isolated localhost database');
    }
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.use(cookieParser());
    app.use(compression());
    app.use(json({ limit: '4mb' }));
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.listen(0, '127.0.0.1');
    root = new URL(await app.getUrl());
    users = app.get(getModelToken(User.name));
  });

  async function signIn(
    role: 'admin' | 'student' | 'staff',
    permissions: string[] = [],
  ) {
    const id = new Types.ObjectId();
    const csrf = randomBytes(16).toString('hex');
    ids.push(id);
    await users.collection.insertOne({
      _id: id,
      name: 'Realtime fixture',
      role,
      ...(role === 'staff' && { staffType: 'doctor' }),
      passwordHash: 'unused',
      isActive: true,
      mustChangePassword: false,
      tokenVersion: 0,
      permissions,
      email: `realtime-${randomBytes(8).toString('hex')}@example.test`,
    });
    const token = app
      .get(AuthSessionService)
      .generateToken(String(id), role, 0);
    const claims = app.get(JwtService).verify<SessionClaims>(token);
    const sessions = app.get(AuthSessionStore);
    await sessions.register(claims);
    return {
      id,
      cookie: `access_token=${token}; csrf_token=${csrf}`,
      csrf,
      revoke: () => sessions.revoke(claims, token),
    };
  }

  afterAll(async () => {
    if (users) {
      await users.db
        .collection('auth_sessions')
        .deleteMany({ userId: { $in: ids.map(String) } });
      await users.deleteMany({ _id: { $in: ids } });
    }
    await app?.close();
  });

  it('checks permissions, delivers scoped events and stops when a session is revoked', async () => {
    const url = new URL(
      '/api/realtime/events?scopes=presence&reconnect=1',
      root,
    );
    const student = await signIn('student');
    const forbidden = await fetch(url, { headers: { cookie: student.cookie } });
    expect(forbidden.status).toBe(403);
    await forbidden.body?.cancel();

    const admin = await signIn('admin');
    const connection = new AbortController();
    try {
      const response = await fetch(url, {
        headers: { cookie: admin.cookie },
        signal: connection.signal,
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain(
        'text/event-stream',
      );
      expect(response.headers.get('x-accel-buffering')).toBe('no');
      const reader = response
        .body!.pipeThrough(new TextDecoderStream())
        .getReader();
      expect((await reader.read()).value).toContain('event: ready');
      const registry = app.get(MetricsService).getRegistry();
      const ready = await registry.getSingleMetricAsString(
        'portal_realtime_ready_seconds',
      );
      expect(ready).toContain('portal_realtime_ready_seconds_count 1');
      const reconnects = await registry.getSingleMetricAsString(
        'portal_realtime_reconnects_total',
      );
      expect(reconnects).toContain('portal_realtime_reconnects_total 2');
      const bus = app.get(RealtimeBus);
      bus.publish(`quiz:${new Types.ObjectId().toString()}`);
      const list = async () => {
        const response = await fetch(
          new URL(
            '/api/admin/students/active-sessions?status=online&role=students',
            root,
          ),
          { headers: { cookie: admin.cookie } },
        );
        expect(response.status).toBe(200);
        return (await response.json()).data as {
          items: { _id: string; isOnline: boolean }[];
          summary: { onlineStudents: number };
        };
      };
      const before = await list();
      expect(before.items).not.toContainEqual(
        expect.objectContaining({ _id: String(student.id) }),
      );

      const heartbeat = (path: string, body: string) =>
        fetch(new URL(`/api/auth/${path}`, root), {
          method: 'POST',
          headers: {
            cookie: student.cookie,
            'content-type': 'application/json',
            'x-csrf-token': student.csrf,
            origin: process.env.CLIENT_URL ?? 'http://localhost:3000',
          },
          body,
        });
      const rejected = await heartbeat('presence', 'null');
      expect(rejected.status).toBe(400);
      await rejected.body?.cancel();
      const idleOnly = await heartbeat('heartbeat', '{}');
      expect(idleOnly.status).toBe(200);
      expect((await idleOnly.json()).data.presenceRecordedAt).toBeUndefined();
      const combined = await heartbeat('heartbeat', '{"visible":true}');
      expect(combined.status).toBe(200);
      expect((await combined.json()).data.presenceRecordedAt).toEqual(
        expect.any(String),
      );
      expect((await reader.read()).value).toContain(
        'data: {"scopes":["presence"]}',
      );

      const online = await list();
      expect(online.summary.onlineStudents).toBe(
        before.summary.onlineStudents + 1,
      );
      expect(online.items).toContainEqual(
        expect.objectContaining({ _id: String(student.id), isOnline: true }),
      );
      expect((await heartbeat('presence', '{}')).status).toBe(204);

      await admin.revoke();
      expect((await reader.read()).done).toBe(true);
      const reconnect = await fetch(url, { headers: { cookie: admin.cookie } });
      expect(reconnect.status).toBe(401);
      await reconnect.body?.cancel();
      const lifetime = await registry.getSingleMetricAsString(
        'portal_realtime_lifetime_seconds',
      );
      expect(lifetime).toContain(
        'portal_realtime_lifetime_seconds_count{reason="authorization_lost"} 1',
      );
    } finally {
      connection.abort();
    }
  }, 38_000);

  it('streams sheet changes only to staff with read permission and course scope', async () => {
    const permissions = [
      PERMISSIONS.CONTROL_ACCESS,
      PERMISSIONS.CONTROL_SHEETS_VIEW,
    ];
    const doctor = await signIn('staff', permissions);
    const outOfScope = await signIn('staff', permissions);
    const noView = await signIn('staff', [PERMISSIONS.CONTROL_ACCESS]);
    const courseId = new Types.ObjectId();
    const sheetId = new Types.ObjectId();
    const courses = users.db.collection('courses');
    const sheets = users.db.collection('control_sheets');
    const scope = `control-sheet:${sheetId.toHexString()}` as const;
    const url = new URL(`/api/realtime/events?scopes=${scope}`, root);
    const connection = new AbortController();
    try {
      await courses.insertOne({
        _id: courseId,
        code: `RT-${courseId.toHexString()}`,
        doctorId: doctor.id,
        doctorIds: [noView.id],
      });
      await sheets.insertOne({
        _id: sheetId,
        courseId,
        component: 'midterm',
        academicYear: '2026-2027',
        semester: 'first',
        workflowState: 'DRAFT',
      });
      for (const viewer of [outOfScope, noView]) {
        const forbidden = await fetch(url, {
          headers: { cookie: viewer.cookie },
        });
        expect(forbidden.status).toBe(403);
        await forbidden.body?.cancel();
      }

      const response = await fetch(url, {
        headers: { cookie: doctor.cookie },
        signal: AbortSignal.any([connection.signal, AbortSignal.timeout(8000)]),
      });
      expect(response.status).toBe(200);
      const reader = response
        .body!.pipeThrough(new TextDecoderStream())
        .getReader();
      expect((await reader.read()).value).toContain('event: ready');
      app.get(RealtimeBus).publish(scope);
      expect((await reader.read()).value).toContain(
        `event: change\ndata: ${JSON.stringify({ scopes: [scope] })}`,
      );
    } finally {
      connection.abort();
      await sheets.deleteOne({ _id: sheetId });
      await courses.deleteOne({ _id: courseId });
    }
  });
});
