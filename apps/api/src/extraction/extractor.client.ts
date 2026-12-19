import { Injectable, Logger } from '@nestjs/common';
import { getEnv } from '../config/env';
import { SERVICE_TOKEN_HEADER } from '../internal/service-token.guard';

/** Calls the Python extractor service, which queues the job on its Celery worker. */
@Injectable()
export class ExtractorClient {
  private readonly logger = new Logger(ExtractorClient.name);

  /** True when the extractor accepted the job. Never throws: the scheduler re-sends queued jobs. */
  async dispatch(jobId: string): Promise<boolean> {
    return this.post(`/jobs/${jobId}/run`);
  }

  private async post(path: string): Promise<boolean> {
    const env = getEnv();
    try {
      const res = await fetch(`${env.EXTRACTOR_URL}${path}`, {
        method: 'POST',
        headers: { [SERVICE_TOKEN_HEADER]: env.INTERNAL_SERVICE_TOKEN },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) this.logger.warn({ path, status: res.status }, 'Extractor refused the request');
      return res.ok;
    } catch (err) {
      this.logger.warn({ path, err: (err as Error).message }, 'Extractor unreachable');
      return false;
    }
  }
}
