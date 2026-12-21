import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { RequestContext } from '../context/request-context';
import * as Sentry from '@sentry/nestjs';

/**
 * Turns every error into `{ statusCode, code, message, errors?, requestId }`.
 * Unexpected errors are logged and returned without internals.
 */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const requestId = RequestContext.get()?.requestId;

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status === HttpStatus.TOO_MANY_REQUESTS) {
        // The throttler's own text ("ThrottlerException: …") is not for end users.
        res.status(status).json({
          statusCode: status,
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many attempts. Wait a minute and try again.',
          requestId,
        });
        return;
      }
      const body = exception.getResponse();
      const payload =
        typeof body === 'string'
          ? { code: HttpStatus[status] ?? 'ERROR', message: body }
          : { code: HttpStatus[status] ?? 'ERROR', ...(body as Record<string, unknown>) };
      // Nest's built-in errors put the text in `message` and the status name in `error`.
      delete (payload as Record<string, unknown>).error;
      res.status(status).json({ statusCode: status, ...payload, requestId });
      return;
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        res.status(409).json({ statusCode: 409, code: 'CONFLICT', message: 'That value is already in use', requestId });
        return;
      }
      if (exception.code === 'P2025') {
        res.status(404).json({ statusCode: 404, code: 'NOT_FOUND', message: 'Not found', requestId });
        return;
      }
      if (exception.code === 'P2003') {
        res.status(400).json({ statusCode: 400, code: 'INVALID_REFERENCE', message: 'A referenced record does not exist', requestId });
        return;
      }
    }

    this.logger.error({ err: exception, requestId }, 'Unhandled error');
    // A no-op unless SENTRY_DSN is set; the event carries no request data (see observability/instrument.ts).
    Sentry.captureException(exception, { tags: { requestId } });
    res.status(500).json({ statusCode: 500, code: 'INTERNAL_ERROR', message: 'Something went wrong', requestId });
  }
}
