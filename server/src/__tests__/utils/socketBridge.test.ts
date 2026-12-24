/**
 * Live pushes from a process that holds no sockets (the worker) go through a Redis emitter; the API process, which does hold
 * them, receives them through the Redis adapter. Without this a notification created by a background job would be stored but never
 * reach a signed-in member until the next page load.
 */
type SocketModule = typeof import('../../utils/socket');

const emit = jest.fn();
const to = jest.fn(() => ({ emit }));
const ServerCtor = jest.fn(() => ({ to, in: jest.fn(), use: jest.fn(), on: jest.fn(), adapter: jest.fn() }));
jest.mock('socket.io', () => ({ Server: jest.fn((...args: unknown[]) => (ServerCtor as any)(...args)) }));

const loadFresh = (): SocketModule => {
  let mod!: SocketModule;
  jest.isolateModules(() => {
    mod = require('../../utils/socket');
  });
  return mod;
};

const fakeEmitter = () => {
  const emitterEmit = jest.fn();
  const emitterTo = jest.fn(() => ({ emit: emitterEmit }));
  return { to: emitterTo, emit: emitterEmit };
};

beforeEach(() => {
  emit.mockClear();
  to.mockClear();
});

describe('socket bridge for a process without sockets', () => {
  it('sends a user push through the emitter to that user\'s room', () => {
    const socket = loadFresh();
    const emitter = fakeEmitter();
    socket.setSocketEmitter(emitter as any);
    socket.emitToUser('u1', 'notification', { id: 'n1' });
    expect(emitter.to).toHaveBeenCalledWith('user:u1');
    expect(emitter.emit).toHaveBeenCalledWith('notification', { id: 'n1' });
  });

  it('sends a room push through the emitter', () => {
    const socket = loadFresh();
    const emitter = fakeEmitter();
    socket.setSocketEmitter(emitter as any);
    socket.emitToRoom('chat:abc', 'typing', { x: 1 });
    expect(emitter.to).toHaveBeenCalledWith('chat:abc');
    expect(emitter.emit).toHaveBeenCalledWith('typing', { x: 1 });
  });

  it('ignores an empty user or room, as the in-process path does', () => {
    const socket = loadFresh();
    const emitter = fakeEmitter();
    socket.setSocketEmitter(emitter as any);
    socket.emitToUser('', 'e', {});
    socket.emitToRoom('', 'e', {});
    expect(emitter.to).not.toHaveBeenCalled();
  });

  it('a failing emitter never breaks the job that wanted to push', () => {
    const socket = loadFresh();
    socket.setSocketEmitter({ to: () => { throw new Error('redis down'); } } as any);
    expect(() => socket.emitToUser('u1', 'e', {})).not.toThrow();
  });

  it('without an emitter and without sockets it stays a silent no-op (tests, scripts)', () => {
    const socket = loadFresh();
    expect(() => socket.emitToUser('u1', 'e', {})).not.toThrow();
  });

  it('a process that holds the sockets pushes to them directly and ignores the emitter', () => {
    const socket = loadFresh();
    const emitter = fakeEmitter();
    socket.setSocketEmitter(emitter as any);
    socket.initSocket({} as any);
    socket.emitToUser('u1', 'e', { a: 1 });
    expect(to).toHaveBeenCalledWith('user:u1');
    expect(emitter.to).not.toHaveBeenCalled();
  });
});

describe('initSocket with the Redis adapter', () => {
  it('uses the adapter factory it is given, so pushes from other processes arrive', () => {
    const socket = loadFresh();
    const adapter = jest.fn();
    const io = socket.initSocket({} as any, { adapter: adapter as any }) as any;
    expect(io.adapter).toHaveBeenCalledWith(adapter);
  });

  it('does not touch the adapter when none is given', () => {
    const socket = loadFresh();
    const io = socket.initSocket({} as any) as any;
    expect(io.adapter).not.toHaveBeenCalled();
  });
});
