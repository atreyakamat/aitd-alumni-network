# Services, the worker, and when to split further

AIEM Connect is **one codebase and one database, deployed as a few containers**. This page says what runs where today, how the
background jobs run in their own container, and what has to be true before anything else is split out. The short answer to "should
this be microservices?" is **not yet, and not all of it**; the reasons and the order are below.

## What runs today

| Container | What it does | Scales by |
|---|---|---|
| `api` | HTTP API, WebSocket connections (Socket.IO), applies migrations at start-up | more replicas, behind the proxy (needs `SOCKET_REDIS=true`, see below) |
| `web` | Next.js pages | more replicas |
| `worker` (optional, profile `worker`) | broadcast and digest jobs (BullMQ), Kafka notification consumer | restarts and deploys on its own; more replicas share the Kafka partitions |
| `postgres`, `redis`, `kafka` | data, cache and job queue, notification events | managed services in a larger deployment |
| `nginx` (optional, profile `proxy`) | one address for web and API | |

## Run the background jobs in their own container

By default the API container also runs the jobs. That is the layout the Docker verification suite proves, and it stays the default.
To give the jobs their own container:

```
API_RUN_WORKERS=false docker compose --profile worker up -d --build
```

Both halves matter: `API_RUN_WORKERS=false` makes the API stop running the jobs, and `--profile worker` starts the container that does.
One without the other means the jobs run twice (harmless but wasteful) or nowhere (silent): check `docker compose ps` shows `worker` healthy.

How it fits together:

* The worker is the same image (`node dist/worker.js`), with the same settings as the API, no published port and no migrations (it waits for a healthy API).
* A job that creates a notification also pushes it live to the member's browser. The browser's connection is held by the API, so the worker sends the push through Redis and the API delivers it (`@socket.io/redis-emitter` in the worker, `@socket.io/redis-adapter` in the API, `src/utils/socket.ts`). With `API_RUN_WORKERS=false` the API turns the adapter on by itself; `SOCKET_REDIS=true` turns it on for several API replicas.
* The worker answers `GET /health` (database and Redis) on `WORKER_HEALTH_PORT` (5001, inside the compose network only) for the container health check.
* With neither Redis nor Kafka configured the worker has nothing to run and exits with a message instead of idling.
* Stop it the usual way (`docker compose stop worker`): it finishes the job in hand, closes its connections and exits.

**Status:** the settings, the compose file and every piece of code are covered by tests (`src/__tests__/workers`, `socketBridge`, `runtime`, `tests/ops/infrastructure.test.ts`). The split stack has **not yet been run on Docker**: run it on `atreya-2` or in CI before relying on it (checklist below).

### Prove it on a Docker machine

1. `API_RUN_WORKERS=false docker compose -f docker-compose.yml --profile worker up -d --build --wait` (with your `.env`).
2. `docker compose ps`: `api` and `worker` are `healthy`.
3. `docker compose logs worker`: "Worker running" and the jobs it listed; `docker compose logs api`: no "Notification worker ready" line (the API no longer runs it).
4. Register and approve a member (see [DOCKER_TEST_GUIDE.md](DOCKER_TEST_GUIDE.md)); the e-mails arrive and the member's bell updates **without a page reload** (that is the Redis bridge).
5. `docker compose stop worker`, create another registration: the notification waits in Kafka; `docker compose start worker` and it is delivered (nothing lost).

## Why not microservices now

| Question | Answer today |
|---|---|
| Does one part have a load the others don't? | No measurable one: the load test (`scripts/load`) and the per-route limits show the API is the only hot path |
| Does one part need a different release rhythm or team? | No: one maintainer |
| Does a failure need isolating? | The jobs: done (the worker). Payments go through a provider; a failure there already degrades only checkout |
| What would the cost be? | Approval, e-mail, audit entry and notification are one database transaction today; across services they become eventual consistency, retries and compensation. Each service needs its own deploy, secrets, monitoring and permission tests |

## Order for any further split

1. **Keep the layers one-way.** `src/__tests__/architecture/boundaries.test.ts` fails when a service imports a controller, a route points the wrong way, a worker pulls in HTTP code, or services start depending on each other in a loop. Today the layers are clean, with one known loop (`broadcastService` ↔ `notificationEventHandlers` ↔ `notificationBus`).
2. **Untangle that notification loop** (it is the seam). Then notifications are a module with one entry (publish an event) and one exit (deliver), which Kafka already carries.
3. **Give a module its own process first, with the same database** (what the worker is). Only when a part needs its own data, scaling or team, give it its own database and API, one at a time.
4. The first real candidates, in order: notifications and e-mail, then chat (many long-lived connections), then payments. Members, approval, the alumni list and the directory stay together: they share the same records and rules.

Do not split before there is a measured reason; this page is the plan for when there is one.
