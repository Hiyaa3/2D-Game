# 2D Idle Game

Unity client + Node.js (TypeScript, Fastify) API + PostgreSQL. See [PLAN.md](PLAN.md) for the full build plan.

## Backend quick start

Requirements: Node.js 22+, Docker Desktop.

```bash
# 1. Start Postgres
docker compose up -d

# 2. Install and configure the server
cd server
npm install
cp .env.example .env        # then set your own JWT_SECRET

# 3. Create the database tables (also generates the Prisma client)
npm run db:migrate

# 4. Run the API (auto-reloads on changes)
npm run dev
```

Check it: open http://localhost:3000/health and you should see `{"status":"ok","db":"ok",...}`.

## API so far

| Method | Path | Auth | What it does |
|---|---|---|---|
| `GET` | `/health` | — | API + database check |
| `POST` | `/auth/guest` | — | Body `{ "deviceId": "..." }` (8–128 letters, digits, `-`, `_`). Creates the player on first call; returns `{ token, created, player }` |
| `GET` | `/me` | Bearer token | The logged-in player and their resources |
| `GET` | `/state` | Bearer token | Everything the game screen needs: resources, income per second, pending idle earnings, offline cap, and each upgrade's level, next cost, and whether it's affordable |
| `POST` | `/collect` | Bearer token | Adds pending idle earnings. Returns `{ earned, state }` |
| `POST` | `/upgrades/buy` | Bearer token | Body `{ "key": "goldMine" }`. Buys one level using **collected** gold only (collect first). Returns `{ upgrade, state }`. Errors: `INSUFFICIENT_FUNDS`, `MAX_LEVEL`, `UNKNOWN_UPGRADE` |

Protected routes need the header `Authorization: Bearer <token>`.

Errors always look like `{ "error": { "code": "UNAUTHORIZED", "message": "..." } }`. Resource amounts are sent as strings because they can exceed what JSON numbers hold exactly.

## Tuning the game

- **Resources:** `server/src/config/resources.ts`
- **Upgrades** (cost, growth, starting level, max level, effect): `server/src/config/upgrades.ts`
- **Base offline cap** (8 hours): `BASE_OFFLINE_CAP_SECONDS` in the same file

Adding an entry needs no database migration. Existing players get new resources and upgrades at their starting values automatically.

## Server scripts

| Command | What it does |
|---|---|
| `npm run dev` | Run the API with auto-reload |
| `npm test` | Run tests (needs Postgres running; regenerates the Prisma client first) |
| `npm run typecheck` / `npm run lint` | Check types / lint |
| `npm run build` && `npm start` | Production build and run |
| `npm run db:migrate` | Apply schema changes and create a migration |
| `npm run db:studio` | Browse the database in a web UI |

## Layout

```
docker-compose.yml   Postgres for local dev
server/              Node.js API (Fastify + Prisma)
client/              Unity project (to be added)
```
