# CLAUDE.md

2D mobile idle game: **Unity client** (`client/`) + **Node.js API** (`server/`) + **PostgreSQL**.
It mixes idle progression, hero gear upgrades, wave combat, and async PvP dungeon raids. The full plan and phase checklists are in [PLAN.md](PLAN.md). Read it before starting a phase, and tick its boxes when a phase is done.

Original game: don't copy names, characters, art, or UI from the games that inspired it.

## Status

- Phases 1–3 done: backend scaffold, guest login, idle income + upgrades.
- Phase 4 (Unity client) done and play-tested: `client/Assets/Scenes/SampleScene.unity`, object `Game` (`GameManager` + `UIDocument`).
- Phase 5 (combat and gear) built: server, tests, and the Unity Battle and Gear tabs (`GameManager.Battle.cs`, `GameManager.Gear.cs`).
- **Next: Phase 6**, dungeon raids. Design approved in [PHASE6.md](PHASE6.md) (decisions in §0 and §11). Slices 6.1 (NPC raids, Torches, shared sim in `shared/`, see `shared/README.md`) and 6.2 (parry, projectile traps, tutorial raids) done; next is 6.3. **The game is portrait-only.**
- Later: async PvP raids (6), production (7).

## Golden rule: the server is the authority

The server owns every number that matters: resources, levels, costs, earnings, time.
- The client **sends intents** (`collect`, `buy goldMine`) and **renders the `state` the server returns**.
- The client never decides whether something is affordable, never adds currency on its own, and never trusts the device clock for earnings.
- Between server calls the client may **animate** values (e.g. count gold up using `incomePerSecond`), but it re-syncs from `GET /state` on launch, on app resume, and after every action.
- After any mutation, replace local state with the returned `state`. Don't patch it.

## Repo layout

```
PLAN.md              Build plan and phase checklists
docker-compose.yml   Postgres 16 for local dev
server/              Node 22 + TypeScript + Fastify + Prisma 6
  prisma/schema.prisma        Player, PlayerResource, PlayerUpgrade
  src/config/resources.ts     Resource definitions (gold, gems)
  src/config/upgrades.ts      Upgrade definitions (goldMine, vault)
  src/services/economy.ts     Pure game math (unit-tested)
  src/services/game.ts        State / collect / buy, with transactions + row locks
  src/routes/                 health, auth, game
  test/                       Vitest tests (need Postgres running)
client/              Unity 6.7 (6000.7.0f1), Universal 2D (URP 2D renderer)
  Packages/manifest.json      Includes MCP for Unity and Newtonsoft.Json
```

## Running things (Windows, from the repo root)

```powershell
docker compose up -d          # Docker Desktop must be open ("Engine running")
cd server
npm install                   # also generates the Prisma client
npm run db:migrate            # first time, and after pulling schema changes
npm run dev                   # API at http://localhost:3000
npm test                      # 112 tests (needs `npm run sim:build` once, for sim-cli); needs Postgres. Works while `npm run dev` is running
# After pulling a schema change: stop `npm run dev`, then `npm run db:migrate` (it regenerates the
# Prisma client; on Windows that fails with EPERM while the server holds the engine file)
npm run typecheck; npm run lint
```

`server/.env` is not in git. Create it with `Copy-Item .env.example .env`.

**Unity + MCP:** open Unity with `client/` first, then start the server from **Window → MCP for Unity** (status must say Connected). After that, start Claude Code. Claude Code reaches it at `http://127.0.0.1:8080/mcp`.

## API (all JSON)

Errors always look like `{ "error": { "code": "...", "message": "..." } }`.
**Resource amounts are strings** (they are BigInts on the server). Parse them with `System.Numerics.BigInteger` or `long` in C#, never `int` or `float`.

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/health` | — | — | `{ status, db, time }` |
| POST | `/auth/guest` | — | `{ deviceId }`: 8–128 chars of `A-Z a-z 0-9 - _` | `{ token, created, player }` (201 if new, 200 if existing) |
| GET | `/me` | Bearer | — | `{ player: { id, displayName, createdAt, resources } }` |
| GET | `/state` | Bearer | — | `state` (below) |
| POST | `/collect` | Bearer | — | `{ earned: { seconds, capped, amounts }, state }` |
| POST | `/upgrades/buy` | Bearer | `{ key }` | `{ upgrade: { key, level, paid }, state }` |
| POST | `/combat/boss` | Bearer | — | `{ fight: { stage, won, hero, enemies, attacks }, rewards: { gold, item }, state }` |
| POST | `/items/equip` | Bearer | `{ itemId }` | `{ state }` (server picks the slot: a free matching one, else replaces the weakest) |
| POST | `/items/unequip` | Bearer | `{ itemId }` | `{ state }` (back to the bag; the slot stays empty) |
| POST | `/items/upgrade` | Bearer | `{ itemId }` | `{ state }` |
| POST | `/items/sell` | Bearer | `{ itemId }` | `{ state }` (equipped items can't be sold) |
| POST | `/raids/start` | Bearer | — | `{ raid: { id, kind, defender: { name, defenseLevel }, tutorial, snapshot, seed, maxHealth, expiresAt, stakes }, state }` (costs 1 torch; NPC dungeons get a handle generated from the seed and `defenseLevel` = trap level; the first 3 raids are tutorials, `tutorial` = `{ step, total }` or `null`; `state.raids.tutorial` is the same) |
| POST | `/raids/:id/finish` | Bearer | `{ inputs: [{tick, action}], checksums }` (action 1 jump, 2 parry) | `{ result: { defender, outcome, reason, tier, pct, remainingHealth, maxHealth, endTick, rewards, checksumMismatchTick }, state }` (server replays; retry-safe; at most 1024 inputs. `reason` is `exit`, `health`, `time`, or a failure the server imposed: `expired` (not finished within 113 s of start), `late` (sent over 20 s after the run would have ended) or `rejected` (claims more play time than had passed)) |

Auth header: `Authorization: Bearer <token>`. Tokens last 30 days. On any `401`, call `/auth/guest` again with the same `deviceId` and retry once.

Error codes the client should handle: `UNAUTHORIZED` (401), `INVALID_REQUEST` (400), `UNKNOWN_UPGRADE` (400), `INSUFFICIENT_FUNDS` (409), `MAX_LEVEL` (409), `NOT_AT_BOSS` (409), `ITEM_EQUIPPED` (409), `ITEM_NOT_FOUND` (404), `NOT_FOUND` (404), `NO_TORCHES` (409), `RAID_ACTIVE` (409), `RAID_NOT_FOUND` (404), `BUSY` (503), `INTERNAL` (500).

`state` also has `hero` (`{ attack, health }`), `combat` (`{ stage, nextStage, status, bossEvery, secondsPerStage, nextClearAt, enemies }`, status `advancing` | `boss` | `stuck`), `slots` (`[{ key, name, type, itemId }]`) and `items` (`[{ id, name, rarity, rarityName, stat, value, level, maxLevel, slot, upgradeCost, canAfford, sellValue, … }]`). Hero, enemy and item stats are JSON numbers (doubles), not strings. See `server/src/services/game.ts` `buildState`.

### `state` shape (real output for a new player)

```json
{
  "serverTime": "2026-12-13T00:25:39.406Z",
  "lastCollectedAt": "2026-12-13T00:25:39.374Z",
  "resources": { "gold": "0", "gems": "10" },
  "incomePerSecond": { "gold": "1", "gems": "0" },
  "offlineCapSeconds": 28800,
  "pending": { "seconds": 0, "capped": false, "amounts": { "gold": "0", "gems": "0" } },
  "upgrades": [
    {
      "key": "goldMine", "name": "Gold Mine", "description": "+1 gold per second per level",
      "level": 1, "maxLevel": null,
      "nextCost": { "resource": "gold", "amount": "11" }, "canAfford": false
    },
    {
      "key": "vault", "name": "Vault", "description": "+30 minutes of offline earnings per level",
      "level": 0, "maxLevel": 20,
      "nextCost": { "resource": "gold", "amount": "100" }, "canAfford": false
    }
  ]
}
```

- `nextCost` is `null` at max level. `maxLevel` is `null` when there is no limit.
- Build the upgrade list from `state.upgrades`. Don't hard-code upgrade keys in the client, so new upgrades appear without client changes.
- Resources are dictionaries keyed by resource key, so new resources also appear automatically.

## Game rules (current numbers, in `server/src/config/upgrades.ts`)

- New player: 0 gold, 10 gems, **Gold Mine level 1** (1 gold/sec).
- Gold Mine: +1 gold/sec per level; cost `floor(10 × 1.15^level)`; no max.
- Vault: +30 min offline cap per level; cost `floor(100 × 1.5^level)`; max 20.
- Offline cap starts at 8 hours. Earnings count whole seconds; leftover fractions carry over.
- **Only collected (banked) gold can be spent.** Uncollected gold must be collected first; `canAfford` reflects banked gold only. A failed buy changes nothing.
- A purchase locks in uncollected production at the old rate (it stays uncollected), so a new Gold Mine or Vault level never pays out for time before it was bought.
- Production flows: produced (from the clock) → stored (`PlayerResource.stored`, `Player.storedSeconds`) → banked (`PlayerResource.amount`). `pending` in `state` = stored + newly produced.

## Combat and gear rules (`server/src/config/combat.ts`, `items.ts`, math in `services/combat.ts`)

- `Player.stage` is the highest stage cleared. Normal stages clear automatically, one per 20 s after `Player.combatAt`, while the hero would win (3 waves, health carries over). Every 10th stage is a boss: auto-push stops until `POST /combat/boss`.
- If the hero would lose the next normal stage, status is `stuck`. Time spent stuck or waiting at a boss is thrown away (`combatAt` moves to now), so new gear never clears stages retroactively.
- Every action, including `GET /state`, locks the player and settles auto-push first (`lockAndSettle` in `game.ts`). Combat gold goes straight to banked gold.
- Fights are deterministic. Only loot is random (server RNG): 35% per normal stage, always from bosses. Rarity has a min/max roll; item power = type base × roll × 1.07^stage, stored in `PlayerItem.power`.
- 6 slots: weapon, armor, 2 rings, 2 accessories. Items level up with gold (+10% stat per level, max level by rarity) and sell for 2 × power plus half the gold spent upgrading them.

## Phase 4: Unity client checklist

- [x] `Assets/Scripts/Api/ApiClient.cs`: `UnityWebRequest` + async/await (or coroutines); configurable base URL; JSON via Newtonsoft; bearer token; maps error JSON to a typed exception; on 401 re-auths once and retries
- [x] `Assets/Scripts/Api/Dtos.cs`: classes matching the shapes above (amounts as `string`, converted to `BigInteger`)
- [x] Device ID: generate a GUID once and store it in `PlayerPrefs` (more stable than `SystemInfo.deviceUniqueIdentifier`); strip characters outside `A-Za-z0-9-_`
- [x] `GameManager`: login on start → `GET /state` → render; re-sync on `OnApplicationPause(false)` / focus
- [x] Main screen UI (prefer **UI Toolkit**: `.uxml` + `.uss`): resource bar (gold, gems), pending/income display, Collect button, upgrade list generated from `state.upgrades` (name, description, level, cost, Buy button disabled when `!canAfford`)
- [x] Display-only ticking: show `resources.gold + incomePerSecond × secondsSinceSync`, capped at `offlineCapSeconds`; never send it to the server
- [x] Show server error messages (e.g. a toast for `INSUFFICIENT_FUNDS`)
- [x] Placeholder sprites in `Assets/Art/Sprites/` (coin, gem, mine, vault, buttons, background)
- [x] **Done when:** in Play mode against `npm run dev`, you can log in, watch gold tick, collect, and buy both upgrades, and values match `GET /state`. (Verified by the owner.)
- If the server is down at startup, the client retries every 5 s until it connects.

### Networking gotchas

- In the Unity Editor the base URL is `http://localhost:3000`.
- On a phone, `localhost` is the phone itself. Use the PC's LAN IP (e.g. `http://192.168.1.20:3000`) and allow Node through Windows Firewall.
- Unity blocks plain `http://` on device builds by default. For local testing, set **Project Settings → Player → Other Settings → Allow downloads over HTTP** to "Allowed in development builds". Production will use HTTPS.

## Conventions

- **Server:** game math goes in pure functions in `services/economy.ts` and `services/combat.ts` with unit tests; routes stay thin. Every mutation runs in a transaction that locks the player row (see `services/game.ts`). New resources and upgrades are config entries, with no migration needed. Run `npm run typecheck`, `npm run lint`, and `npm test` before committing.
- **Unity:** keep **Force Text** serialization and **Visible Meta Files** on. Always commit `.meta` files with their assets. Never commit `Library/`, `Temp/`, `Logs/`, or `UserSettings/` (already in `.gitignore`).
- **Git:** small focused commits with clear messages. `git pull` before starting work, because the backend may be updated from another session.
