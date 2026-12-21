import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue, type JobsOptions } from 'bullmq';
import type IORedis from 'ioredis';
import { bullConnection } from './send.queue';

export const EVENTS_QUEUE = 'provider-events';

export interface EventJob {
  eventId: string;
}

/**
 * Stored provider events waiting to be applied (WEBHOOK_APPLY=queue, P6): the webhook answers
 * once the event is stored, and the worker applies it. One job per stored event, so a webhook
 * retry (already a duplicate row) never queues it twice. Failures stay on the event row and
 * the dispatcher retries them, so BullMQ itself doesn't retry.
 */
export const EVENT_JOB_OPTIONS: JobsOptions = { attempts: 1, removeOnComplete: { count: 1000 }, removeOnFail: { count: 1000 } };

@Injectable()
export class EventsQueue implements OnModuleDestroy {
  private connection?: IORedis;
  private _queue?: Queue<EventJob>;

  get queue(): Queue<EventJob> {
    if (!this._queue) {
      this.connection = bullConnection();
      this._queue = new Queue<EventJob>(EVENTS_QUEUE, { connection: this.connection, defaultJobOptions: EVENT_JOB_OPTIONS });
    }
    return this._queue;
  }

  async add(eventId: string): Promise<void> {
    await this.queue.add('apply', { eventId }, { jobId: `event-${eventId}` });
  }

  async onModuleDestroy(): Promise<void> {
    await this._queue?.close().catch(() => undefined);
    await this.connection?.quit().catch(() => undefined);
  }
}
