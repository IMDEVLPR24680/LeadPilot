import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { preferencesSchema, type UnsubscribeInfo } from '@leadpilot/shared';
import { ApiZodBody } from '../common/zod/zod-swagger';
import { ZodPipe } from '../common/zod/zod.pipe';
import { Public } from '../rbac/decorators';
import { PublicService } from './public.service';
import { TRANSPARENT_GIF, verifyClick } from './tracking';

/** Reached from emails: no sign-in, the tracking token is the key. Paths sit under /api/v1/public. */
@ApiTags('public')
@Public()
@Controller('public')
export class PublicController {
  constructor(private readonly svc: PublicService) {}

  @Get('t/o/:file')
  @SkipThrottle()
  @Header('Cache-Control', 'no-store, private')
  async open(@Param('file') file: string, @Res() res: Response): Promise<void> {
    await this.svc.open(file.replace(/\.gif$/, ''));
    res.type('image/gif').send(TRANSPARENT_GIF);
  }

  /** Signed redirect: only URLs we wrapped ourselves, so it can't be used as an open redirect. */
  @Get('t/c/:token')
  @SkipThrottle()
  async click(@Param('token') token: string, @Query('u') u: string | undefined, @Query('s') s: string | undefined, @Res() res: Response): Promise<void> {
    const url = verifyClick(token, u, s);
    if (!url) {
      res.status(404).type('text/plain').send('This link is not valid.');
      return;
    }
    await this.svc.click(token, url);
    res.redirect(302, url);
  }

  @Get('u/:token')
  info(@Param('token') token: string): Promise<UnsubscribeInfo> {
    return this.svc.info(token);
  }

  /**
   * One-click unsubscribe (RFC 8058): mail clients POST `List-Unsubscribe=One-Click`, the
   * unsubscribe page POSTs an empty body. Both succeed even for unknown tokens.
   */
  @Post('u/:token')
  @HttpCode(200)
  async unsubscribe(@Param('token') token: string, @Body() body: unknown): Promise<{ unsubscribed: true }> {
    const oneClick = typeof body === 'object' && body !== null && 'List-Unsubscribe' in body;
    await this.svc.unsubscribe(token, oneClick ? 'one_click' : 'page');
    return { unsubscribed: true };
  }

  @Post('u/:token/preferences')
  @HttpCode(200)
  @ApiZodBody(preferencesSchema)
  preferences(@Param('token') token: string, @Body(new ZodPipe(preferencesSchema)) body: { whatsappOptIn: boolean }): Promise<UnsubscribeInfo> {
    return this.svc.preferences(token, body.whatsappOptIn);
  }

}
