import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue, type JobsOptions } from 'bullmq';
import IORedis from 'ioredis';
import { getEnv } from '../config/env';

export const SEND_QUEUE = 'send';

export type SendJob =
  | { kind: 'recipient'; campaignId: string; contactId: string }
  /** A conversation message (staff reply, or the opt-out confirmation, which may go to a suppressed contact). */
  | { kind: 'message'; messageId: string; allowSuppressed?: boolean };

/** Retries with exponential backoff; jobs that still fail stay in the failed set (the dead-letter queue). */
export const SEND_JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: { count: 1000 },
  removeOnFail: false,
};

/** BullMQ needs its own connections with no per-request retry limit. */
export function bullConnection(): IORedis {
  return new IORedis(getEnv().REDIS_URL, { maxRetriesPerRequest: null, enableReadyCheck: false });
}

@Injectable()
export class SendQueue implements OnModuleDestroy {
  private connection?: IORedis;
  private _queue?: Queue<SendJob>;

  /** Connects on first use, so processes that never send hold no Redis connection. */
  get queue(): Queue<SendJob> {
    if (!this._queue) {
      this.connection = bullConnection();
      this._queue = new Queue<SendJob>(SEND_QUEUE, { connection: this.connection, defaultJobOptions: SEND_JOB_OPTIONS });
    }
    return this._queue;
  }

  /**
   * One job per recipient per queuing: `queuedAt` is part of the id, so a double enqueue is a
   * no-op while a recipient paused and queued again later gets a fresh job.
   */
  async addRecipient(campaignId: string, contactId: string, queuedAt: Date): Promise<void> {
    await this.queue.add('recipient', { kind: 'recipient', campaignId, contactId }, { jobId: `r-${campaignId}-${contactId}-${queuedAt.getTime()}` });
  }

  async addMessage(messageId: string, allowSuppressed = false): Promise<void> {
    await this.queue.add('message', { kind: 'message', messageId, allowSuppressed }, { jobId: `m-${messageId}` });
  }

  async onModuleDestroy(): Promise<void> {
    await this._queue?.close().catch(() => undefined);
    await this.connection?.quit().catch(() => undefined);
  }
}
