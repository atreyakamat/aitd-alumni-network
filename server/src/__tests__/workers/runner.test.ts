import http from 'http';
import { AddressInfo } from 'net';
import { describeWork, createWorkerRuntime, startHealthServer, WorkerDeps } from '../../workers/runner';

const handle = () => ({ close: jest.fn().mockResolvedValue(undefined), stop: jest.fn().mockResolvedValue(undefined) });

const deps = (over: Partial<WorkerDeps> = {}): WorkerDeps => ({
  startNotificationWorker: jest.fn(() => handle() as any),
  startDigestWorker: jest.fn(() => handle() as any),
  startNotificationConsumer: jest.fn(() => handle() as any),
  pingDatabase: jest.fn().mockResolvedValue(undefined),
  pingRedis: jest.fn().mockResolvedValue(undefined),
  ...over,
});

describe('describeWork (what would this worker do?)', () => {
  it('lists the broadcast and digest jobs with Redis, and the notification consumer with Kafka', () => {
    expect(describeWork({ REDIS_URL: 'redis://r', KAFKA_BROKERS: 'k:9092' })).toEqual(['broadcast and digest jobs (Redis)', 'notification events (Kafka)']);
  });

  it('lists only what is configured', () => {
    expect(describeWork({ REDIS_URL: 'redis://r' })).toEqual(['broadcast and digest jobs (Redis)']);
    expect(describeWork({ KAFKA_BROKERS: 'k:9092' })).toEqual(['notification events (Kafka)']);
  });

  it('is empty when there is nothing to run, so the worker refuses to start instead of idling', () => {
    expect(describeWork({})).toEqual([]);
  });

  it('does not list the consumer when it is switched off', () => {
    expect(describeWork({ KAFKA_BROKERS: 'k:9092', KAFKA_CONSUMER_ENABLED: 'false' })).toEqual([]);
  });
});

describe('createWorkerRuntime', () => {
  it('starts all three jobs', () => {
    const d = deps();
    createWorkerRuntime(d);
    expect(d.startNotificationWorker).toHaveBeenCalledTimes(1);
    expect(d.startDigestWorker).toHaveBeenCalledTimes(1);
    expect(d.startNotificationConsumer).toHaveBeenCalledTimes(1);
  });

  it('is healthy when the database and Redis answer', async () => {
    const runtime = createWorkerRuntime(deps());
    expect(await runtime.health()).toEqual({ ok: true, checks: { database: 'up', redis: 'up' } });
  });

  it('is unhealthy when the database does not answer, and says which part', async () => {
    const runtime = createWorkerRuntime(deps({ pingDatabase: jest.fn().mockRejectedValue(new Error('down')) }));
    expect(await runtime.health()).toEqual({ ok: false, checks: { database: 'down', redis: 'up' } });
  });

  it('is unhealthy when Redis does not answer', async () => {
    const runtime = createWorkerRuntime(deps({ pingRedis: jest.fn().mockRejectedValue(new Error('down')) }));
    expect((await runtime.health()).ok).toBe(false);
  });

  it('skips the Redis check when there is no Redis (Kafka-only worker)', async () => {
    const runtime = createWorkerRuntime(deps({ pingRedis: undefined }));
    expect(await runtime.health()).toEqual({ ok: true, checks: { database: 'up', redis: 'not used' } });
  });

  it('a check that hangs counts as down instead of hanging the health check', async () => {
    const never = new Promise<void>(() => undefined);
    const runtime = createWorkerRuntime(deps({ pingDatabase: () => never, checkTimeoutMs: 20 }));
    expect((await runtime.health()).checks.database).toBe('down');
  });

  it('stop closes every job that was started, and one failing close does not stop the others', async () => {
    const a = handle();
    const b = handle();
    const c = handle();
    a.close.mockRejectedValue(new Error('x'));
    const runtime = createWorkerRuntime(deps({ startNotificationWorker: () => a as any, startDigestWorker: () => b as any, startNotificationConsumer: () => c as any }));
    await expect(runtime.stop()).resolves.toBeUndefined();
    expect(a.close).toHaveBeenCalled();
    expect(b.close).toHaveBeenCalled();
    expect(c.stop).toHaveBeenCalled();
  });

  it('copes with jobs that are not running (null handles)', async () => {
    const runtime = createWorkerRuntime(deps({ startNotificationWorker: () => null, startDigestWorker: () => null, startNotificationConsumer: () => null }));
    await expect(runtime.stop()).resolves.toBeUndefined();
  });
});

describe('startHealthServer', () => {
  const get = (port: number, path: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      }).on('error', reject);
    });

  const start = async (ok: boolean) => {
    const server = startHealthServer(0, async () => ({ ok, checks: { database: ok ? 'up' : 'down', redis: 'up' } }), '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    return { server, port: (server.address() as AddressInfo).port };
  };

  it('answers /health with 200 and the checks when healthy', async () => {
    const { server, port } = await start(true);
    const res = await get(port, '/health');
    server.close();
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ status: 'ok', checks: { database: 'up' } });
  });

  it('answers 503 when unhealthy', async () => {
    const { server, port } = await start(false);
    const res = await get(port, '/health');
    server.close();
    expect(res.status).toBe(503);
  });

  it('answers 404 for anything else and never exposes more than the checks', async () => {
    const { server, port } = await start(true);
    const res = await get(port, '/metrics');
    server.close();
    expect(res.status).toBe(404);
  });
});
