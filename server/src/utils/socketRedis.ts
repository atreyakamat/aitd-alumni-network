import IORedis from 'ioredis';
import { createAdapter } from '@socket.io/redis-adapter';
import { log } from './logger';

/**
 * The Socket.IO Redis adapter: lets a push made by another process (the worker) reach the sockets this process holds.
 * Uses its own pair of connections (publish and subscribe), separate from the cache connection.
 */
export const createSocketRedisAdapter = (redisUrl: string) => {
  const pub = new IORedis(redisUrl, { maxRetriesPerRequest: null });
  const sub = pub.duplicate();
  for (const client of [pub, sub]) {
    client.on('error', (err) => log.error('Socket Redis connection error', { error: err.message }));
  }
  return createAdapter(pub, sub);
};
