import http from 'http';
import type { Worker } from 'bullmq';
import type { ConsumerHandle } from './notificationConsumer';

/**
 * The background jobs as their own process (`node dist/worker.js`, compose profile "worker"): the broadcast and digest jobs
 * (BullMQ on Redis) and the notification consumer (Kafka). Kept free of start-up side effects so it can be tested.
 */
type Env = Record<string, string | undefined>;

export interface WorkerDeps {
  startNotificationWorker: () => Worker | null;
  startDigestWorker: () => Worker | null;
  startNotificationConsumer: () => ConsumerHandle | null;
  pingDatabase: () => Promise<unknown>;
  /** Absent when there is no Redis (a Kafka-only worker). */
  pingRedis?: () => Promise<unknown>;
  /** A check that takes longer than this counts as down. */
  checkTimeoutMs?: number;
}

export interface Health {
  ok: boolean;
  checks: { database: 'up' | 'down'; redis: 'up' | 'down' | 'not used' };
}

/** What this worker would run with the given settings; empty means there is nothing to do. */
export const describeWork = (env: Env): string[] => {
  const work: string[] = [];
  if (env.REDIS_URL) work.push('broadcast and digest jobs (Redis)');
  const consumerOff = (env.KAFKA_CONSUMER_ENABLED ?? '').trim().toLowerCase() === 'false';
  if (env.KAFKA_BROKERS && !consumerOff) work.push('notification events (Kafka)');
  return work;
};

const withTimeout = async (check: () => Promise<unknown>, ms: number): Promise<boolean> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      check(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), ms);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export const createWorkerRuntime = (deps: WorkerDeps) => {
  const notificationWorker = deps.startNotificationWorker();
  const digestWorker = deps.startDigestWorker();
  const consumer = deps.startNotificationConsumer();
  const timeout = deps.checkTimeoutMs ?? 3000;

  const health = async (): Promise<Health> => {
    const database = await withTimeout(deps.pingDatabase, timeout);
    const redis = deps.pingRedis ? await withTimeout(deps.pingRedis, timeout) : null;
    return {
      ok: database && redis !== false,
      checks: { database: database ? 'up' : 'down', redis: redis === null ? 'not used' : redis ? 'up' : 'down' },
    };
  };

  const stop = async (): Promise<void> => {
    await Promise.all([
      notificationWorker?.close().catch(() => undefined),
      digestWorker?.close().catch(() => undefined),
      consumer?.stop().catch(() => undefined),
    ]);
  };

  return { health, stop };
};

/** Tiny HTTP endpoint for the container health check: GET /health only, nothing else is served. */
export const startHealthServer = (port: number, check: () => Promise<Health>, host = '0.0.0.0'): http.Server => {
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/health') {
      res.writeHead(404).end();
      return;
    }
    check()
      .then((result) => {
        res.writeHead(result.ok ? 200 : 503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: result.ok ? 'ok' : 'unhealthy', checks: result.checks }));
      })
      .catch(() => {
        res.writeHead(503).end();
      });
  });
  server.listen(port, host);
  return server;
};
