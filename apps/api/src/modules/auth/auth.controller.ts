import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Body,
  Res,
  Headers,
  HttpCode,
  HttpStatus,
  Req,
  Optional,
} from '@nestjs/common';
import * as express from 'express';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { AuthService } from './auth.service';
import { StudentLoginDto } from './dto/student-login.dto';
import { AdminLoginDto } from './dto/admin-login.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { StartGoogleLinkDto } from './dto/google-link.dto';
import { UpdateThemeDto } from './dto/update-theme.dto';
import {
  ForgotPasswordDto,
  ResetPasswordOtpDto,
  VerifyGoogleOtpDto,
  VerifyGoogleOAuthDto,
} from './dto/forgot-password.dto';
import { Public, OptionalAuth } from './decorators/public.decorator';
import { CurrentUser } from './decorators/current-user.decorator';
import { BrowserAuth } from './guards/auth-origin.guard';
import { SensitiveOperation } from './guards/recent-auth.guard';
import { measureDatabaseStage } from '../../core/metrics/request-query-context';
import { RealtimeBus } from '../../core/realtime/realtime-bus.service';

@ApiTags('Auth')
@Controller('auth')
@BrowserAuth()
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    @Optional() private readonly realtime?: RealtimeBus,
  ) {}

  @Public()
  @Post('student/login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Student login with studentCode + password' })
  async studentLogin(
    @Body() dto: StudentLoginDto,
    @Res({ passthrough: true }) res: express.Response,
    @Req() req: express.Request,
  ) {
    return measureDatabaseStage('auth.login', async () => {
      const result = await this.authService.studentLogin(dto);
      const csrfToken = await measureDatabaseStage(
        'auth.login.storeSession',
        () => this.authService.setCookieToken(res, result.token, req),
      );
      return { user: result.user, csrfToken };
    });
  }

  @Public()
  @Post('admin/login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Admin/Staff login with email + password' })
  async adminLogin(
    @Body() dto: AdminLoginDto,
    @Res({ passthrough: true }) res: express.Response,
    @Req() req: express.Request,
  ) {
    return measureDatabaseStage('auth.login', async () => {
      const result = await this.authService.adminLogin(dto);
      const csrfToken = await measureDatabaseStage(
        'auth.login.storeSession',
        () => this.authService.setCookieToken(res, result.token, req),
      );
      return { user: result.user, csrfToken };
    });
  }

  @Get('me')
  @ApiOperation({ summary: 'Get current authenticated user' })
  async getMe(
    @CurrentUser('_id') userId: string,
    @Req() req?: express.Request,
  ) {
    const [me, session] = await Promise.all([
      this.authService.getMe(userId),
      typeof this.authService.getSessionTiming === 'function'
        ? this.authService.getSessionTiming(req?.cookies?.access_token)
        : Promise.resolve(null),
    ]);
    return session ? { ...me, session } : me;
  }

  @Get('csrf')
  @ApiOperation({ summary: 'Refresh CSRF token for unsafe requests' })
  refreshCsrf(
    @Res({ passthrough: true }) res: express.Response,
    @Req() req: express.Request,
  ) {
    const csrfToken = this.authService.refreshCsrfToken(
      res,
      req.cookies?.access_token,
    );
    return { csrfToken };
  }

  @OptionalAuth()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Logout and clear cookie' })
  async logout(
    @CurrentUser('_id') userId: string | undefined,
    @Res({ passthrough: true }) res: express.Response,
    @Req() req: express.Request,
  ) {
    if (userId) {
      await this.authService.revokeSession(req.cookies?.access_token);
      try {
        await this.authService.recordLogout(userId);
      } catch {
        // Non-blocking: proceed with clearing cookies even if DB activity update fails
      }
      this.realtime?.publish('presence');
    }
    this.authService.clearCookieToken(res);
    return { message: 'تم تسجيل الخروج بنجاح' }; // Logged out successfully
  }

  @Post('change-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Change password' })
  async changePassword(
    @CurrentUser('_id') userId: string,
    @Body() dto: ChangePasswordDto,
    @Res({ passthrough: true }) res: express.Response,
    @Req() req: express.Request,
  ) {
    const result = await this.authService.changePassword(userId, dto);
    const csrfToken = await this.authService.setCookieToken(
      res,
      result.token,
      req,
    );
    return { message: result.message, csrfToken };
  }

  @Post('google/link/start')
  @SensitiveOperation('google-link:start')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Prepare current student account for Google linking',
  })
  async startGoogleLink(
    @CurrentUser('_id') userId: string,
    @Body() dto: StartGoogleLinkDto,
    @Headers('accept-language') acceptLanguage?: string,
  ) {
    return this.authService.startGoogleLink(userId, dto.email, acceptLanguage);
  }

  @Delete('google/link')
  @SensitiveOperation('google-link:remove')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Remove or cancel Google account linking for current student',
  })
  async unlinkGoogle(@CurrentUser('_id') userId: string) {
    return this.authService.unlinkGoogle(userId);
  }

  @Patch('theme')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update current user theme preference' })
  async updateTheme(
    @CurrentUser('_id') userId: string,
    @Body() dto: UpdateThemeDto,
  ) {
    return this.authService.updateTheme(userId, dto.theme);
  }

  @Public()
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send a 6-digit OTP code to student email for password recovery',
  })
  async forgotPassword(
    @Body() dto: ForgotPasswordDto,
    @Headers('accept-language') acceptLanguage?: string,
  ) {
    return this.authService.forgotPassword(dto, acceptLanguage);
  }

  @Public()
  @Post('reset-password-otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reset student password using OTP code' })
  async resetPasswordOtp(
    @Body() dto: ResetPasswordOtpDto,
    @Headers('accept-language') acceptLanguage?: string,
    @Res({ passthrough: true }) res?: express.Response,
    @Req() req?: express.Request,
  ) {
    const result = await this.authService.resetPasswordOtp(dto, acceptLanguage);
    const csrfToken = await this.authService.setCookieToken(
      res!,
      result.token,
      req,
    );
    return { user: result.user, csrfToken };
  }

  @Post('google/link/verify-otp')
  @SensitiveOperation('google-link:verify-otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify Google linking using the OTP sent to Gmail',
  })
  async verifyGoogleOtp(
    @CurrentUser('_id') userId: string,
    @Body() dto: VerifyGoogleOtpDto,
  ) {
    return this.authService.verifyGoogleOtp(userId, dto.otp);
  }

  @Post('google/link/verify-oauth')
  @SensitiveOperation('google-link:verify-oauth')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify Google linking directly using Google ID Token',
  })
  async verifyGoogleOAuth(
    @CurrentUser('_id') userId: string,
    @Body() dto: VerifyGoogleOAuthDto,
    @Headers('origin') origin: string,
  ) {
    return this.authService.verifyGoogleOAuth(
      userId,
      dto.credential,
      dto.nonceFlowId && dto.nonceProof
        ? { flowId: dto.nonceFlowId, proof: dto.nonceProof, origin }
        : undefined,
    );
  }

  @Public()
  @Post('google/login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Student login using Google OAuth ID Token' })
  async googleLogin(
    @Body() dto: VerifyGoogleOAuthDto,
    @Res({ passthrough: true }) res: express.Response,
    @Headers('origin') origin: string,
    @Req() req: express.Request,
  ) {
    const result = await this.authService.googleLogin(
      dto.credential,
      dto.nonceFlowId && dto.nonceProof
        ? { flowId: dto.nonceFlowId, proof: dto.nonceProof, origin }
        : undefined,
    );
    const csrfToken = await this.authService.setCookieToken(
      res,
      result.token,
      req,
    );
    return { user: result.user, csrfToken };
  }

  @Post('presence')
  @HttpCode(HttpStatus.NO_CONTENT)
  async presence(@Req() req: express.Request) {
    if (await this.authService.recordPresence(req.cookies.access_token)) {
      this.realtime?.publish('presence');
    }
  }

  @Post('heartbeat')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Record user activity heartbeat and extend sliding idle session',
  })
  async heartbeat(
    @CurrentUser('_id') userId: string,
    @Body()
    body: {
      route?: string;
      action?: string;
      actionAr?: string;
      visible?: boolean;
    },
    @Headers('user-agent') userAgent?: string,
    @Req() req?: express.Request,
  ) {
    if (!userId) return { ok: true };
    const [, session] = await measureDatabaseStage('auth.heartbeat', () =>
      Promise.all([
        measureDatabaseStage('auth.heartbeat.activity', () =>
          this.authService.recordHeartbeat(userId, body, userAgent),
        ),
        typeof this.authService.touchSession === 'function'
          ? measureDatabaseStage('auth.heartbeat.touch', () =>
              this.authService.touchSession(
                req?.cookies?.access_token,
                body?.visible === true,
              ),
            )
          : Promise.resolve(null),
      ]),
    );
    if (!session) return { ok: true };
    const { becameVisible, presenceRecordedAt, ...timing } = session;
    if (becameVisible) this.realtime?.publish('presence');
    return {
      ok: true,
      session: timing,
      ...(presenceRecordedAt ? { presenceRecordedAt } : {}),
    };
  }
}
