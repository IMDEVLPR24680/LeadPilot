import { Body, Controller, Get, HttpCode, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import {
  changePasswordSchema,
  challengeOnlySchema,
  COOKIES,
  disable2faSchema,
  enable2faSchema,
  forcedEnable2faSchema,
  loginSchema,
  regenerateRecoverySchema,
  verify2faSchema,
  type LoginResult,
} from '@leadpilot/shared';
import type { z } from 'zod';
import { ZodPipe } from '../common/zod/zod.pipe';
import { ApiZodBody } from '../common/zod/zod-swagger';
import { AllowPendingPasswordChange, AuthUser, CurrentUser, Public } from '../rbac/decorators';
import { AuthService, ClientMeta, LoginOutcome } from './auth.service';
import { clearAuthCookies, setAuthCookies } from './cookies';
import { assertCsrf } from './csrf';
import { TokenService } from './token.service';
import { AuditService } from '../audit/audit.service';
import { getEnv } from '../config/env';

const meta = (req: Request): ClientMeta => ({ ip: req.ip, userAgent: req.headers['user-agent'] });

/** Per-IP attempts per minute on credential endpoints (default 5), on top of account lockout. */
const STRICT = { default: { limit: () => getEnv().AUTH_RATE_LIMIT_PER_MINUTE, ttl: 60_000 } };

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
  ) {}

  private respond(res: Response, outcome: LoginOutcome): LoginResult {
    if (outcome.kind === 'challenge') return outcome.result;
    setAuthCookies(res, outcome.tokens);
    return { status: 'ok', user: outcome.me, accessToken: outcome.tokens.accessToken, expiresIn: outcome.tokens.expiresIn };
  }

  @Public()
  @Throttle(STRICT)
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Password step. Returns a session, or a challenge for 2FA / forced 2FA setup.' })
  @ApiZodBody(loginSchema)
  async login(
    @Body(new ZodPipe(loginSchema)) body: z.infer<typeof loginSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResult> {
    return this.respond(res, await this.auth.login(body.email, body.password, meta(req)));
  }

  @Public()
  @Throttle(STRICT)
  @Post('2fa/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Second step: TOTP or recovery code.' })
  @ApiZodBody(verify2faSchema)
  async verify2fa(
    @Body(new ZodPipe(verify2faSchema)) body: z.infer<typeof verify2faSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResult> {
    return this.respond(res, await this.auth.verifySecondFactor(body.challengeToken, body.code, meta(req)));
  }

  @Public()
  @Throttle(STRICT)
  @Post('2fa/forced-setup')
  @HttpCode(200)
  @ApiOperation({ summary: 'Start 2FA enrolment during sign-in, when the role requires 2FA.' })
  @ApiZodBody(challengeOnlySchema)
  forcedSetup(@Body(new ZodPipe(challengeOnlySchema)) body: z.infer<typeof challengeOnlySchema>) {
    return this.auth.forcedSetup(body.challengeToken);
  }

  @Public()
  @Throttle(STRICT)
  @Post('2fa/forced-enable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirm enrolment during sign-in. Returns a session and recovery codes.' })
  @ApiZodBody(forcedEnable2faSchema)
  async forcedEnable(
    @Body(new ZodPipe(forcedEnable2faSchema)) body: z.infer<typeof forcedEnable2faSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResult & { recoveryCodes: string[] }> {
    const { outcome, recoveryCodes } = await this.auth.forcedEnable(body.challengeToken, body.code, meta(req));
    return { ...this.respond(res, outcome), recoveryCodes };
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @ApiOperation({ summary: 'Rotate the refresh cookie and issue a new access token. Needs X-CSRF-Token.' })
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    assertCsrf(req);
    const token = (req.cookies as Record<string, string> | undefined)?.[COOKIES.refresh];
    try {
      if (!token) throw new UnauthorizedException({ code: 'REFRESH_INVALID', message: 'Session expired. Sign in again.' });
      const issued = await this.tokens.rotate(token, meta(req));
      setAuthCookies(res, issued);
      return { status: 'ok' as const, accessToken: issued.accessToken, expiresIn: issued.expiresIn };
    } catch (err) {
      clearAuthCookies(res);
      throw err;
    }
  }

  @Post('logout')
  @HttpCode(204)
  @AllowPendingPasswordChange()
  async logout(@CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.tokens.revokeSession(user.sessionId, 'logout');
    await this.audit.record({ action: 'logout', entity: 'Session', entityId: user.sessionId });
    clearAuthCookies(res);
  }

  @Post('logout-all')
  @HttpCode(200)
  async logoutAll(@CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    const count = await this.tokens.revokeAllForUser(user.id, 'logout_all');
    await this.audit.record({ action: 'logout_all', entity: 'User', entityId: user.id, after: { count } });
    clearAuthCookies(res);
    return { revoked: count };
  }

  @Get('me')
  @AllowPendingPasswordChange()
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.id);
  }

  @Post('2fa/setup')
  @HttpCode(200)
  @ApiOperation({ summary: 'Start 2FA enrolment. Returns the otpauth URL and a QR code.' })
  setup2fa(@CurrentUser() user: AuthUser) {
    return this.auth.beginSetup(user.id);
  }

  @Throttle(STRICT)
  @Post('2fa/enable')
  @HttpCode(200)
  @ApiZodBody(enable2faSchema)
  async enable2fa(@CurrentUser() user: AuthUser, @Body(new ZodPipe(enable2faSchema)) body: z.infer<typeof enable2faSchema>) {
    return { recoveryCodes: await this.auth.confirmSetup(user.id, body.code) };
  }

  @Throttle(STRICT)
  @Post('2fa/disable')
  @HttpCode(204)
  @ApiZodBody(disable2faSchema)
  async disable2fa(@CurrentUser() user: AuthUser, @Body(new ZodPipe(disable2faSchema)) body: z.infer<typeof disable2faSchema>) {
    await this.auth.disable2fa(user.id, body.password, body.code, user.roleSlug);
  }

  @Throttle(STRICT)
  @Post('2fa/recovery-codes')
  @HttpCode(200)
  @ApiZodBody(regenerateRecoverySchema)
  async recoveryCodes(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(regenerateRecoverySchema)) body: z.infer<typeof regenerateRecoverySchema>,
  ) {
    return { recoveryCodes: await this.auth.regenerateRecoveryCodes(user.id, body.code) };
  }

  @Throttle(STRICT)
  @Post('password/change')
  @HttpCode(200)
  @AllowPendingPasswordChange()
  @ApiZodBody(changePasswordSchema)
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(changePasswordSchema)) body: z.infer<typeof changePasswordSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResult> {
    return this.respond(res, await this.auth.changePassword(user.id, body.currentPassword, body.newPassword, meta(req)));
  }
}
