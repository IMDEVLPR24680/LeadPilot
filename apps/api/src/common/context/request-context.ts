import { AsyncLocalStorage } from 'node:async_hooks';

export type ActorType = 'user' | 'system' | 'agent' | 'webhook';

export interface RequestContextStore {
  requestId: string;
  ip?: string;
  userAgent?: string;
  actor?: { type: ActorType; id?: string };
}

const storage = new AsyncLocalStorage<RequestContextStore>();

/** Per-request context (actor, IP, request id) read by the audit layer. */
export const RequestContext = {
  run<T>(store: RequestContextStore, fn: () => T): T {
    return storage.run(store, fn);
  },
  get(): RequestContextStore | undefined {
    return storage.getStore();
  },
  setActor(type: ActorType, id?: string): void {
    const store = storage.getStore();
    if (store) store.actor = { type, id };
  },
};
