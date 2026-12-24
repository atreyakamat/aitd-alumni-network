import { shouldRunWorkers, shouldUseSocketRedis } from '../../config/runtime';

describe('shouldRunWorkers (does this process run the background jobs?)', () => {
  it('yes by default: one process does everything, exactly as before', () => {
    expect(shouldRunWorkers({})).toBe(true);
    expect(shouldRunWorkers({ RUN_WORKERS: '' })).toBe(true);
    expect(shouldRunWorkers({ RUN_WORKERS: 'true' })).toBe(true);
  });

  it('no only when the operator says so, in any case and with spaces', () => {
    expect(shouldRunWorkers({ RUN_WORKERS: 'false' })).toBe(false);
    expect(shouldRunWorkers({ RUN_WORKERS: ' FALSE ' })).toBe(false);
  });

  it('a typo does not switch the jobs off (a stopped job is silent, a doubled one is visible)', () => {
    expect(shouldRunWorkers({ RUN_WORKERS: 'flase' })).toBe(true);
    expect(shouldRunWorkers({ RUN_WORKERS: '0' })).toBe(true);
  });
});

describe('shouldUseSocketRedis (do live pushes cross processes through Redis?)', () => {
  const redis = { REDIS_URL: 'redis://redis:6379' };

  it('never without Redis, and never under tests', () => {
    expect(shouldUseSocketRedis({ RUN_WORKERS: 'false' })).toBe(false);
    expect(shouldUseSocketRedis({ ...redis, RUN_WORKERS: 'false', NODE_ENV: 'test' })).toBe(false);
  });

  it('not for a single process: nothing to bridge', () => {
    expect(shouldUseSocketRedis({ ...redis })).toBe(false);
  });

  it('yes when the jobs run in another process (RUN_WORKERS=false)', () => {
    expect(shouldUseSocketRedis({ ...redis, RUN_WORKERS: 'false' })).toBe(true);
  });

  it('yes when asked for, for example with several API containers', () => {
    expect(shouldUseSocketRedis({ ...redis, SOCKET_REDIS: 'true' })).toBe(true);
    expect(shouldUseSocketRedis({ ...redis, SOCKET_REDIS: 'false', RUN_WORKERS: 'false' })).toBe(false);
  });
});
