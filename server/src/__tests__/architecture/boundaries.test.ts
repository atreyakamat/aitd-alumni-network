/**
 * The shape of the server, pinned. The code is one deployable but already layered, and the layers are what make it possible to
 * move a part into its own process later (docs/MICROSERVICES.md): the background jobs already run as their own container.
 * This test fails when a change adds a dependency that points the wrong way or closes a loop between services, long before
 * the cost shows up as a split that cannot be done.
 */
import fs from 'fs';
import path from 'path';

const SRC = path.resolve(__dirname, '../..');
const IMPORT = /(?:import|export)\s[^;]*?from\s+['"](\.[^'"]+)['"]|require\(\s*['"](\.[^'"]+)['"]\s*\)|import\(\s*['"](\.[^'"]+)['"]\s*\)|import\s+['"](\.[^'"]+)['"]/gs;

const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : walk(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [full] : [];
  });

const files = walk(SRC);
const known = new Set(files);

const resolve = (from: string, rel: string): string | null => {
  const base = path.resolve(path.dirname(from), rel);
  return [`${base}.ts`, path.join(base, 'index.ts')].find((candidate) => known.has(candidate)) ?? null;
};

const rel = (file: string) => path.relative(SRC, file).split(path.sep).join('/');
const layerOf = (file: string) => {
  const parts = rel(file).split('/');
  return parts.length > 1 ? parts[0] : '(entry)';
};

const edges = new Map<string, string[]>();
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  const targets = new Set<string>();
  for (const match of text.matchAll(IMPORT)) {
    const target = resolve(file, (match[1] ?? match[2] ?? match[3] ?? match[4]) as string);
    if (target && target !== file) targets.add(target);
  }
  edges.set(file, [...targets]);
}

/** What each layer may import. Everything not listed is a dependency pointing the wrong way. */
const ALLOWED: Record<string, string[]> = {
  config: ['config', 'utils'],
  utils: ['config', 'utils', 'middleware'],
  middleware: ['config', 'utils', 'middleware'],
  services: ['config', 'utils', 'services', 'middleware'],
  workers: ['config', 'utils', 'services', 'workers'],
  controllers: ['config', 'utils', 'services', 'middleware'],
  routes: ['config', 'utils', 'controllers', 'middleware'],
};

/** Services and utilities may use the shared error type and the auth helpers of middleware, nothing else from it. */
const SHARED_MIDDLEWARE = ['middleware/errorHandler.ts', 'middleware/auth.ts'];

describe('layers point one way', () => {
  it('knows every layer of the server', () => {
    const layers = new Set(files.map(layerOf));
    for (const layer of layers) {
      if (layer === '(entry)' || layer === 'scripts' || layer === 'types') continue;
      expect(Object.keys(ALLOWED)).toContain(layer);
    }
  });

  it.each(Object.keys(ALLOWED))('%s imports only what it may', (layer) => {
    const wrong: string[] = [];
    for (const file of files.filter((f) => layerOf(f) === layer)) {
      for (const target of edges.get(file) ?? []) {
        const targetLayer = layerOf(target);
        if (targetLayer === '(entry)') {
          wrong.push(`${rel(file)} imports the entry file ${rel(target)}`);
        } else if (!ALLOWED[layer].includes(targetLayer) && targetLayer !== 'types') {
          wrong.push(`${rel(file)} -> ${rel(target)}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it('services and utils use only the shared parts of middleware (errors, auth), never request handling', () => {
    const wrong: string[] = [];
    for (const file of files.filter((f) => ['services', 'utils'].includes(layerOf(f)))) {
      for (const target of edges.get(file) ?? []) {
        if (layerOf(target) === 'middleware' && !SHARED_MIDDLEWARE.includes(rel(target))) wrong.push(`${rel(file)} -> ${rel(target)}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('nothing imports the two entry points (index.ts, worker.ts): they only start things', () => {
    const wrong = files.flatMap((file) => (edges.get(file) ?? []).filter((t) => ['index.ts', 'worker.ts'].includes(rel(t))).map((t) => `${rel(file)} -> ${rel(t)}`));
    expect(wrong).toEqual([]);
  });
});

describe('services do not depend on each other in circles', () => {
  const serviceFiles = files.filter((f) => layerOf(f) === 'services');
  const graph = new Map(serviceFiles.map((f) => [f, (edges.get(f) ?? []).filter((t) => layerOf(t) === 'services')]));

  /** Strongly connected components with more than one member (Tarjan). */
  const cycles = (): string[][] => {
    let counter = 0;
    const index = new Map<string, number>();
    const low = new Map<string, number>();
    const stack: string[] = [];
    const onStack = new Set<string>();
    const found: string[][] = [];
    const visit = (v: string) => {
      index.set(v, counter);
      low.set(v, counter++);
      stack.push(v);
      onStack.add(v);
      for (const w of graph.get(v) ?? []) {
        if (!index.has(w)) {
          visit(w);
          low.set(v, Math.min(low.get(v)!, low.get(w)!));
        } else if (onStack.has(w)) {
          low.set(v, Math.min(low.get(v)!, index.get(w)!));
        }
      }
      if (low.get(v) === index.get(v)) {
        const component: string[] = [];
        let w: string;
        do {
          w = stack.pop()!;
          onStack.delete(w);
          component.push(w);
        } while (w !== v);
        if (component.length > 1) found.push(component.map(rel).sort());
      }
    };
    for (const v of graph.keys()) if (!index.has(v)) visit(v);
    return found;
  };

  /**
   * The one loop that exists today: the notification services call each other. It is the first thing to untangle if
   * notifications are ever moved out; fixing it makes this list empty and this test then requires removing the entry.
   */
  const KNOWN_CYCLES = [['services/broadcastService.ts', 'services/notificationBus.ts', 'services/notificationEventHandlers.ts']];

  it('has no loop other than the known notification one (and that one is still there, or the list must shrink)', () => {
    expect(cycles()).toEqual(KNOWN_CYCLES);
  });
});

describe('the worker process', () => {
  it('reaches only the job code, services, config and utils: no controllers, routes or request middleware', () => {
    const reachable = new Set<string>();
    const queue = [path.join(SRC, 'worker.ts')];
    while (queue.length) {
      const file = queue.pop()!;
      if (reachable.has(file)) continue;
      reachable.add(file);
      queue.push(...(edges.get(file) ?? []));
    }
    const forbidden = [...reachable].map(rel).filter((f) => f.startsWith('controllers/') || f.startsWith('routes/') || f === 'app.ts' || f === 'index.ts');
    expect(forbidden).toEqual([]);
  });
});
