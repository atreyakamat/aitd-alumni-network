/**
 * How this process is deployed. By default one process does everything (the API, the background jobs and the Kafka consumer).
 * For a larger deployment the jobs can run in their own container (`node dist/worker.js`, compose profile "worker"):
 * set RUN_WORKERS=false on the API, and live pushes cross between the two through Redis (utils/socket.ts).
 */
type Env = Record<string, string | undefined>;

const isOff = (value: string | undefined) => (value ?? '').trim().toLowerCase() === 'false';
const isOn = (value: string | undefined) => (value ?? '').trim().toLowerCase() === 'true';

/**
 * Does this (API) process run the background jobs itself? Only an explicit "false" turns them off: a typo must not leave
 * the jobs running nowhere, which would be silent, whereas running twice is harmless and visible.
 */
export const shouldRunWorkers = (env: Env): boolean => !isOff(env.RUN_WORKERS);

/**
 * Do live pushes (Socket.IO) go through Redis? Needed when the jobs run in another process, or with several API
 * containers. Never without Redis and never under tests.
 */
export const shouldUseSocketRedis = (env: Env): boolean => {
  if (!env.REDIS_URL || env.NODE_ENV === 'test') return false;
  if (isOff(env.SOCKET_REDIS)) return false;
  return isOn(env.SOCKET_REDIS) || !shouldRunWorkers(env);
};
