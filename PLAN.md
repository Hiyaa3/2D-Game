# Idle Game — Build Plan

A 2D mobile idle game that blends idle progression, hero gear upgrades, wave combat, and async PvP dungeon raids.

---

## 1. Locked Decisions

| Area | Decision |
|---|---|
| Client / graphics | **Unity** (2D, C#), targeting iOS + Android |
| Backend | **Node.js 22 + TypeScript + Fastify** |
| Database | **PostgreSQL 16** via **Prisma** ORM |
| Authority model | **Server-authoritative** — server validates every meaningful action; internet required |
| Auth | Anonymous guest login (device ID → JWT); Google/Apple linking later |
| Local dev | Docker Compose for Postgres |
| Art (MVP) | Code-generated placeholder sprites (PNG); real art later |

**Design principle:** resources and upgrades are **data-driven**. Adding a new resource or upgradable item should mean adding a config entry, not changing the database schema.

---

## 2. Architecture

```
Unity client (C#)  ──HTTPS/JSON──►  Fastify API (TS)  ──Prisma──►  PostgreSQL
 render, input, UI,                  auth, validation,             players, resources,
 optimistic animations               game rules, timing            upgrades, (later) gear/raids
```

Request pattern for every action:
1. Client sends intent (`POST /upgrades/buy { key }`).
2. Server authenticates + validates (funds, unlocks, limits).
3. Server applies changes in a **single DB transaction**.
4. Server returns the **full updated state**; client re-renders from it.

---

## 3. Repository Layout

```
/
├── PLAN.md
├── docker-compose.yml          # Postgres
├── server/
│   ├── package.json
│   ├── tsconfig.json
│   ├── .env.example
│   ├── prisma/
│   │   └── schema.prisma
│   ├── src/
│   │   ├── index.ts            # Fastify bootstrap
│   │   ├── config/
│   │   │   ├── resources.ts    # resource definitions
│   │   │   └── upgrades.ts     # upgrade definitions + cost/effect curves
│   │   ├── plugins/            # auth (JWT), prisma, error handling
│   │   ├── routes/             # auth, state, collect, upgrades
│   │   ├── services/           # game logic (pure functions where possible)
│   │   └── lib/                # helpers (time, math, bigints)
│   └── test/                   # unit tests for game math + route tests
└── client/                     # Unity project (created in Unity Hub)
    └── Assets/
        ├── Scripts/
        │   ├── Api/            # ApiClient, DTOs, auth token storage
        │   ├── Game/           # GameState, managers
        │   └── UI/             # screen controllers
        └── Art/Sprites/        # placeholder sprites
```

---

## 4. Data Model (MVP)

Generic tables so new resources/upgrades need no migrations.

```prisma
model Player {
  id              String           @id @default(uuid())
  deviceId        String           @unique
  displayName     String?
  lastCollectedAt DateTime         @default(now())
  createdAt       DateTime         @default(now())
  resources       PlayerResource[]
  upgrades        PlayerUpgrade[]
}

model PlayerResource {
  playerId String
  key      String   // e.g. "gold", "gems"
  amount   BigInt   @default(0)
  player   Player   @relation(fields: [playerId], references: [id])
  @@id([playerId, key])
}

model PlayerUpgrade {
  playerId String
  key      String   // e.g. "goldMine", "heroSword"
  level    Int      @default(0)
  player   Player   @relation(fields: [playerId], references: [id])
  @@id([playerId, key])
}
```

> Amounts use `BigInt` for MVP. If numbers outgrow 9.2e18 (common in idle games), migrate to `Decimal`/numeric or a mantissa+exponent representation.

---

## 5. Game Config (data-driven)

`resources.ts`
```ts
export const RESOURCES = {
  gold: { name: "Gold", startingAmount: 0n },
  gems: { name: "Gems", startingAmount: 10n },
} as const;
```

`upgrades.ts`
```ts
export const UPGRADES = {
  goldMine: {
    name: "Gold Mine",
    startingLevel: 1,       // new players start with one mine (1 gold/sec)
    costResource: "gold",
    baseCost: 10,           // cost(level) = baseCost * costGrowth^level
    costGrowth: 1.15,
    effect: { type: "incomePerSecond", resource: "gold", perLevel: 1 },
    maxLevel: null,
  },
  storage: {
    name: "Vault",
    costResource: "gold",
    baseCost: 100,
    costGrowth: 1.5,
    effect: { type: "offlineCapSeconds", base: 8 * 3600, perLevel: 1800 },
    maxLevel: 20,
  },
} as const;
```

---

## 6. Core Formulas

- **Upgrade cost:** `floor(baseCost × costGrowth^level)`
- **Income/sec (per resource):** sum of `perLevel × level` across income upgrades
- **Idle earnings on collect:**
  `elapsed = min(now − lastCollectedAt, offlineCap)`
  `earned = floor(incomePerSecond × elapsed)`
- Server clock only. Client clock is never trusted.

---

## 7. API (MVP)

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/auth/guest` | — | Body `{ deviceId }`. Creates player if new; returns `{ token, player }` |
| `GET` | `/me` | JWT | Returns the player's id, name, and resources (built in Phase 2) |
| `GET` | `/state` | JWT | Returns resources, upgrades (level, next cost), income rates, pending idle earnings, server time |
| `POST` | `/collect` | JWT | Applies idle earnings, resets `lastCollectedAt`, returns state |
| `POST` | `/upgrades/buy` | JWT | Body `{ key }`. Spends collected gold only, locks in uncollected production at the old rate, increments level, returns state |
| `GET` | `/health` | — | Liveness check |

Errors return `{ error: { code, message } }` with codes like `INSUFFICIENT_FUNDS`, `MAX_LEVEL`, `UNKNOWN_UPGRADE`.

**Concurrency:** all mutating routes run inside a Prisma transaction with a row lock on the player (`SELECT ... FOR UPDATE`) to prevent double-spend from rapid taps.

---

## 8. Execution Phases

### Phase 1 — Backend scaffold
- [x] `docker-compose.yml` with Postgres 16 + volume
- [x] `server/` Node + TypeScript + Fastify project, ESLint/Prettier, `tsx` for dev
- [x] Prisma init, schema from §4, first migration
- [x] `.env.example` (`DATABASE_URL`, `JWT_SECRET`, `PORT`)
- [x] `/health` route
- **Done when:** `docker compose up -d && npm run dev` serves `/health` and migration applies cleanly.

### Phase 2 — Guest auth
- [x] `@fastify/jwt` plugin + `authenticate` hook
- [x] `POST /auth/guest` — upsert player, seed starting resources
- **Done when:** same `deviceId` always returns the same player; protected routes reject missing/invalid tokens.

### Phase 3 — Idle + upgrades
- [x] Config files from §5
- [x] Pure game-logic service (cost, income, earnings) with unit tests
- [x] `GET /state`, `POST /collect`, `POST /upgrades/buy` with transactions + row lock
- [x] Route tests (Vitest + Fastify `inject`)
- **Done when:** tests pass; buying with insufficient funds fails; rapid parallel buys never overspend.

### Phase 4 — Unity client
- [x] New Unity 2D (URP) project in `client/`
- [x] Newtonsoft.Json package
- [x] `ApiClient` (UnityWebRequest, base URL config, JWT in PlayerPrefs, error handling)
- [x] DTOs matching API responses
- [x] Main screen: resource bar, Collect button, upgrade list (name, level, cost, buy button)
- [x] Local ticking display between syncs (visual only; re-sync from server on actions/app resume)
- [x] Placeholder sprites (coins, gems, mine, vault, buttons, background)
- **Done when:** playing in the Unity editor against the local server earns, collects, and upgrades end-to-end.

### Phase 5 — Combat & gear
- [x] Config: `config/combat.ts` (stages, bosses, scaling, rewards), `config/items.ts` (stats, item types, 6 slots, rarities with min/max rolls, items)
- [x] `PlayerItem` table; `Player.stage` + `Player.combatAt` (migration `stages_and_gear`)
- [x] Pure combat math (`services/combat.ts`): enemies, deterministic fights, auto-push, loot rolls, item stats/costs, slot choice; unit tests
- [x] Auto-push of normal stages over time; boss checkpoint every 10 stages fought with `POST /combat/boss`
- [x] Gear: drops with rarity rolls, equip (server picks slot), unequip, gold upgrades, sell; route tests
- [x] Unity: Mine / Battle / Gear tabs; boss fight replays the server's log
- **Done when:** in Play mode, stages clear on their own, drops appear in Gear, equipping changes hero stats, and a boss can be fought.

### Phase 6 — Dungeon raids
- Full design: [PHASE6.md](PHASE6.md) (approved v3; all questions answered). Ships in slices 6.1–6.6.
- [x] 6.1: shared deterministic sim (`shared/RaidSim`, 20 fixtures), sim-cli replay on the server, `/raids/start` + `/raids/:id/finish` vs the NPC dungeon, Torches, Unity Raid scene + Raids tab, portrait lock
- [x] 6.2: parry (stance, perfect parry with stun and hit-stop, mistimed recovery), Rivet Gun and Triple Nailer, tutorial raids 1–3 as a player's first three raids (43 fixtures)

### Phase 7 — Production (later)
- Phone testing: set Player → Other Settings → **Allow downloads over HTTP** to "Allowed in development builds" and point the client at the PC's LAN IP (see CLAUDE.md "Networking gotchas"); production uses HTTPS.
- Hosting (Render/Railway/Fly + Neon/Supabase), rate limiting, account linking (Google/Apple), IAP receipt validation, analytics.

---

## 9. Adding New Content (after MVP)

- **New resource:** add an entry to `resources.ts`. No migration.
- **New upgradable item:** add an entry to `upgrades.ts` with cost + effect. No migration.
- **New effect type:** add a handler in the game-logic service + unit test.
- Client renders upgrades from `/state`, so new upgrades appear without a client update where possible.

---

## 10. Conventions

- Game math lives in pure, unit-tested functions — routes stay thin.
- Server returns full state after every mutation; client never computes authoritative values.
- All timestamps UTC from the server.
- BigInt values serialized as strings in JSON.
