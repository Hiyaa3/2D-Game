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
| `GET` | `/me` | `Authorization: Bearer <token>` | The logged-in player and their resources |

Errors always look like `{ "error": { "code": "UNAUTHORIZED", "message": "..." } }`. Resource amounts are sent as strings because they can exceed what JSON numbers hold exactly.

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
