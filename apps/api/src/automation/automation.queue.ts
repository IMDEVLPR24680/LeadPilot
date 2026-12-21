import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue, type JobsOptions } from 'bullmq';
import type IORedis from 'ioredis';
import { bullConnection } from '../messaging/send.queue';

export const AUTOMATION_QUEUE = 'automation';

export interface AutomationJob {
  runId: string;
}

/** Brief §6.5: retries with exponential backoff (30 s, 1, 2, 4 min); after the last one the run is a dead letter. */
export const AUTOMATION_JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: { count: 1000 },
  removeOnFail: { count: 1000 },
};

@Injectable()
export class AutomationQueue implements OnModuleDestroy {
  private connection?: IORedis;
  private _queue?: Queue<AutomationJob>;

  get queue(): Queue<AutomationJob> {
    if (!this._queue) {
      this.connection = bullConnection();
      this._queue = new Queue<AutomationJob>(AUTOMATION_QUEUE, { connection: this.connection, defaultJobOptions: AUTOMATION_JOB_OPTIONS });
    }
    return this._queue;
  }

  /** `key` makes a re-queue (after waiting for send hours, or a manual retry) a new job. */
  async add(runId: string, delayMs = 0, key = 'first'): Promise<void> {
    await this.queue.add('run', { runId }, { jobId: `run-${runId}-${key}`, delay: delayMs });
  }

  /** First jobs for many new runs in one round trip. */
  async addMany(runIds: string[]): Promise<void> {
    if (!runIds.length) return;
    await this.queue.addBulk(runIds.map((runId) => ({ name: 'run', data: { runId }, opts: { ...AUTOMATION_JOB_OPTIONS, jobId: `run-${runId}-first` } })));
  }

  async onModuleDestroy(): Promise<void> {
    await this._queue?.close().catch(() => undefined);
    await this.connection?.quit().catch(() => undefined);
  }
}
