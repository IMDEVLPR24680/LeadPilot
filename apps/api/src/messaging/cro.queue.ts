import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue, type JobsOptions } from 'bullmq';
import type IORedis from 'ioredis';
import { bullConnection } from './send.queue';

export const CRO_QUEUE = 'cro';

export interface CroJob {
  conversationId: string;
}

/** A few quick retries for a busy or briefly-down agents service; after that the conversation is escalated. */
export const CRO_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 20_000 },
  removeOnComplete: { count: 1000 },
  removeOnFail: { count: 1000 },
};

/**
 * Asks the CRO agent to answer a conversation. Each inbound message adds a delayed job;
 * the job answers everything received so far, and later jobs for messages it already
 * covered find nothing new and stop (see CroRunnerService.run).
 */
@Injectable()
export class CroQueue implements OnModuleDestroy {
  private connection?: IORedis;
  private _queue?: Queue<CroJob>;

  get queue(): Queue<CroJob> {
    if (!this._queue) {
      this.connection = bullConnection();
      this._queue = new Queue<CroJob>(CRO_QUEUE, { connection: this.connection, defaultJobOptions: CRO_JOB_OPTIONS });
    }
    return this._queue;
  }

  async schedule(conversationId: string, inboundAt: Date, delaySeconds: number): Promise<void> {
    await this.queue.add('turn', { conversationId }, { jobId: `cro-${conversationId}-${inboundAt.getTime()}`, delay: delaySeconds * 1000 });
  }

  async onModuleDestroy(): Promise<void> {
    await this._queue?.close().catch(() => undefined);
    await this.connection?.quit().catch(() => undefined);
  }
}
