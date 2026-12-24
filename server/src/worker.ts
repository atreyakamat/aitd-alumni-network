/**
 * Background-job process: `node dist/worker.js` (compose profile "worker", see docs/MICROSERVICES.md).
 * Runs the broadcast and digest jobs and the Kafka notification consumer without serving HTTP requests, so the API can scale
 * and restart on its own. Live pushes reach members' browsers through Redis (utils/socket.ts); start the API with RUN_WORKERS=false.
 */
import dotenv from 'dotenv';
dotenv.config();

import IORedis from 'ioredis';
import { Emitter } from '@socket.io/redis-emitter';
import prisma from './config/database';
import { assertProductionConfig } from './config/productionChecks';
import { log } from './utils/logger';
import { setSocketEmitter } from './utils/socket';
import { registerProcessHandlers } from './utils/processHandlers';
import { startNotificationWorker } from './workers/notificationWorker';
import { startDigestWorker } from './workers/digestWorker';
import { startNotificationConsumer } from './workers/notificationConsumer';
import { describeWork, createWorkerRuntime, startHealthServer } from './workers/runner';

const DATABASE_URL = process.env.DATABASE_URL || '';
if (!/^postgres(ql)?:\/\//i.test(DATABASE_URL)) {
  throw new Error('DATABASE_URL must be a PostgreSQL connection string (postgresql://...).');
}
if (process.env.NODE_ENV === 'production') {
  assertProductionConfig(process.env);
}

const work = describeWork(process.env);
if (work.length === 0) {
  // Without Redis or Kafka there is nothing to do: fail loudly instead of idling, which would look healthy and do nothing
  log.error('The worker has nothing to run: set REDIS_URL (broadcast and digest jobs) and/or KAFKA_BROKERS (notification events)');
  process.exit(1);
}

const redisUrl = process.env.REDIS_URL;
const redis = redisUrl ? new IORedis(redisUrl, { maxRetriesPerRequest: 1 }) : null;
redis?.on('error', (err) => log.error('Redis connection error', { error: err.message }));
if (redis) setSocketEmitter(new Emitter(redis));

const runtime = createWorkerRuntime({
  startNotificationWorker,
  startDigestWorker,
  startNotificationConsumer,
  pingDatabase: () => prisma.$queryRaw`SELECT 1`,
  pingRedis: redis ? () => redis.ping() : undefined,
});

const healthPort = Number(process.env.WORKER_HEALTH_PORT) || 5001;
const health = startHealthServer(healthPort, runtime.health);
log.info('Worker running', { work, health: `http://0.0.0.0:${healthPort}/health` });

let stopping: Promise<void> | null = null;
const shutdown = (signal: string, failed = false): Promise<void> => {
  if (stopping) return stopping;
  log.info(`${signal} received: worker shutting down gracefully`);
  const timer = setTimeout(() => process.exit(1), Number(process.env.SHUTDOWN_TIMEOUT_MS) || 8000);
  timer.unref?.();
  stopping = (async () => {
    await runtime.stop();
    await new Promise<void>((resolve) => health.close(() => resolve()));
    await prisma.$disconnect().catch(() => undefined);
    await redis?.quit().catch(() => undefined);
    process.exit(failed ? 1 : 0);
  })();
  return stopping;
};
registerProcessHandlers({ proc: process, shutdown });
