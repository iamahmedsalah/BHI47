import { measureDatabaseStage } from '../../../core/metrics/request-query-context';
import {
  Injectable,
  Optional,
  UnauthorizedException,
  NotFoundException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Response, Request, CookieOptions } from 'express';
import { randomBytes } from 'node:crypto';
import { UsersService } from '../../users/users.service';
import type { UserDocument } from '../../users/schemas/user.schema';
import {
  AuthSessionStore,
  sessionDigest,
  type SessionClaims,
} from './auth-session-store.service';
import { AuthSessionMetadataService } from './auth-session-metadata.service';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { inferDoctorPrefix } from '@student-portal/shared';
import {
  StudentProfile,
  type StudentProfileDocument,
} from '../../students/schemas/student-profile.schema';

@Injectable()
export class AuthSessionService {
  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    @Optional() private readonly sessionStore?: AuthSessionStore,
    @Optional() private readonly metadata?: AuthSessionMetadataService,
    @Optional()
    @InjectModel(StudentProfile.name)
    private readonly studentProfileModel?: Model<StudentProfileDocument>,
  ) {}

  generateToken(userId: string, role: string, tokenVersion: number): string {
    return this.jwtService.sign(
      {
        sub: userId,
        role,
        tokenVersion,
        sid: randomBytes(32).toString('base64url'),
      },
      {
        issuer: this.configService.get<string>('JWT_ISSUER', 'student-portal'),
        audience: this.configService.get<string>(
          'JWT_AUDIENCE',
          'student-portal-web',
        ),
      },
    );
  }

  async completeCredentialLogin(user: UserDocument) {
    await this.usersService.resetAttemptsAndUpdateLastLogin(
      user._id.toString(),
    );
    return {
      token: this.generateToken(
        user._id.toString(),
        user.role,
        user.tokenVersion ?? 0,
      ),
      user: await this.getMe(user._id.toString()),
    };
  }

  async getMe(userId: string) {
    const user = await this.usersService.findByIdForAuth(userId);
    if (!user) throw new NotFoundException('User not found');
    const profile =
      user.role === 'student' && this.studentProfileModel
        ? await this.studentProfileModel
            .findOne({ userId: user._id })
            .select('fullNameAr fullNameEn')
            .lean()
        : null;
    return {
      _id: user._id,
      name: user.name,
      nameAr: profile?.fullNameAr || user.nameAr,
      nameEn: profile?.fullNameEn,
      role: user.role,
      staffType: user.staffType,
      titlePrefix:
        user.titlePrefix ||
        (user.staffType === 'doctor'
          ? inferDoctorPrefix(user.nameAr) || inferDoctorPrefix(user.name)
          : undefined),
      email: user.email,
      phone: user.phone,
      studentCode: user.studentCode,
      googleEmail: user.googleEmail,
      googleLinkedAt: user.googleLinkedAt,
      googleLinkPending: user.googleLinkPending ?? false,
      permissions: user.permissions,
      mustChangePassword: user.mustChangePassword,
      tokenVersion: user.tokenVersion ?? 0,
      lastLoginAt: user.lastLoginAt,
    };
  }

  async setCookieToken(res: Response, token: string, req?: Request) {
    let claims = this.jwtService.verify<SessionClaims>(token, {
      algorithms: ['HS256'],
    });
    if (
      !this.sessionStore ||
      !Number.isSafeInteger(claims.exp) ||
      claims.exp * 1000 <= Date.now()
    )
      throw new UnauthorizedException('Session persistence unavailable');

    // Credentials have already been verified by the caller. A second sign-in in
    // the same browser can retain its active session instead of leaving orphans.
    const existingToken = req?.cookies?.access_token;
    if (typeof existingToken === 'string') {
      try {
        const existing = this.jwtService.verify<SessionClaims>(existingToken, {
          algorithms: ['HS256'],
        });
        if (
          existing.sid &&
          existing.sub === claims.sub &&
          (existing.tokenVersion ?? 0) === (claims.tokenVersion ?? 0)
        ) {
          const store = this.sessionStore;
          await measureDatabaseStage('auth.login.session.reuse', () =>
            store.assertActive(existing, existingToken),
          );
          token = existingToken;
          claims = existing;
        }
      } catch {
        /* Expired/revoked cookies require the freshly verified session. */
      }
    }
    const metadata = await measureDatabaseStage(
      'auth.login.session.metadata',
      async () => this.metadata?.resolve(req, true),
    );
    await this.sessionStore.register(claims, metadata);
    const store = this.sessionStore;
    if (metadata?.ip && this.metadata?.enrichLogin) {
      const ip = metadata.ip;
      void this.metadata
        .enrichLogin(metadata)
        .then(async (location) => {
          if (location) await store.saveLocation(claims, ip, location);
        })
        .catch(() => {
          // Optional metadata must never prevent sign-in or revive a revoked session.
        });
    }
    const maxAge = Math.max(0, claims.exp * 1000 - Date.now());
    res.cookie('access_token', token, {
      ...this.getCookieOptions(true),
      maxAge,
    });
    return this.setCsrfToken(res, maxAge);
  }

  clearCookieToken(res: Response) {
    const httpOnlyOpts = this.getCookieOptions(true);
    const nonHttpOnlyOpts = this.getCookieOptions(false);

    res.clearCookie('access_token', httpOnlyOpts);
    res.clearCookie('csrf_token', nonHttpOnlyOpts);

    if (httpOnlyOpts.domain) {
      res.clearCookie('access_token', { ...httpOnlyOpts, domain: undefined });
      res.clearCookie('csrf_token', { ...nonHttpOnlyOpts, domain: undefined });
    }
  }

  refreshCsrfToken(res: Response, token?: string) {
    const claims = token
      ? this.jwtService.verify<SessionClaims>(token, { algorithms: ['HS256'] })
      : undefined;
    return this.setCsrfToken(
      res,
      claims ? Math.max(0, claims.exp * 1000 - Date.now()) : undefined,
    );
  }

  private setCsrfToken(res: Response, maxAge = 7 * 24 * 60 * 60 * 1000) {
    const csrfToken = randomBytes(32).toString('hex');
    res.cookie('csrf_token', csrfToken, {
      ...this.getCookieOptions(false),
      maxAge,
    });
    return csrfToken;
  }

  async revokeSession(token: string) {
    if (!this.sessionStore)
      throw new UnauthorizedException('Session persistence unavailable');
    await this.sessionStore.revoke(
      this.jwtService.verify<SessionClaims>(token, { algorithms: ['HS256'] }),
      token,
    );
  }

  async touchSession(token?: string, visible = false) {
    if (!token || !this.sessionStore) return null;
    try {
      const claims = this.jwtService.verify<SessionClaims>(token, {
        algorithms: ['HS256'],
      });
      return await this.sessionStore.touch(claims, token, visible);
    } catch {
      return null;
    }
  }

  recordPresence(token: string) {
    const claims = this.jwtService.verify<SessionClaims>(token, {
      algorithms: ['HS256'],
    });
    return this.sessionStore?.recordPresence(claims, token);
  }

  async getSessionTiming(token?: string) {
    if (!token || !this.sessionStore) return null;
    try {
      const claims = this.jwtService.verify<SessionClaims>(token, {
        algorithms: ['HS256'],
      });
      return await this.sessionStore.getSessionTiming(claims, token);
    } catch {
      return null;
    }
  }

  async listSessions(userId: string, token: string, req?: Request) {
    if (!this.sessionStore) throw new UnauthorizedException();
    const claims = this.jwtService.verify<SessionClaims>(token, {
      algorithms: ['HS256'],
    });
    // Refresh only the requesting device. Historical sessions must never receive
    // this visitor's IP/network details. Public-IP lookups are cached by resolver.
    if (claims.sid && this.metadata) {
      await this.sessionStore.refreshMetadata(
        claims,
        await this.metadata.resolve(req),
      );
    }
    return this.sessionStore.list(
      userId,
      sessionDigest(claims.sid ?? `legacy:${token}`),
      claims.tokenVersion ?? 0,
    );
  }

  async revokeOwnedSession(userId: string, id: string) {
    if (!this.sessionStore) throw new UnauthorizedException();
    await this.sessionStore.revokeOwned(userId, id);
    return { ok: true };
  }

  private getCookieOptions(httpOnly: boolean): CookieOptions {
    const rawSameSite = this.configService
      .get<string>('COOKIE_SAME_SITE', 'lax')
      .toLowerCase();
    const sameSite: CookieOptions['sameSite'] =
      rawSameSite === 'none' || rawSameSite === 'strict' ? rawSameSite : 'lax';
    const cookieDomain = this.configService.get<string>('COOKIE_DOMAIN');
    const options: CookieOptions = {
      httpOnly,
      secure:
        this.configService.get('NODE_ENV') === 'production' ||
        sameSite === 'none',
      sameSite,
      path: '/',
    };

    if (cookieDomain?.trim()) {
      options.domain = cookieDomain.trim();
    }

    return options;
  }
}
