import { randomBytes } from 'node:crypto';
import type Redis from 'ioredis';

/** Deletes the key only if it still holds our token, so a slow holder never frees someone else's lock. */
const RELEASE = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

/**
 * Runs `fn` only if no other process holds `key` (P6: several API/worker instances).
 * Returns undefined when the lock is taken. The TTL is the longest the work may run:
 * if the holder dies, the lock frees itself after it.
 */
export async function withRedisLock<T>(redis: Redis, key: string, ttlMs: number, fn: () => Promise<T>): Promise<T | undefined> {
  const token = randomBytes(8).toString('hex');
  if ((await redis.set(key, token, 'PX', ttlMs, 'NX')) !== 'OK') return undefined;
  try {
    return await fn();
  } finally {
    await redis.eval(RELEASE, 1, key, token).catch(() => undefined);
  }
}
