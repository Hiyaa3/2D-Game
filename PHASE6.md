# Phase 6 — Dungeon Raids (design)

Status: **design approved by the owner (v3). Not built yet.** v1 was reviewed by four agents (game design, server and anti-cheat, economy and matchmaking, Unity and mobile). v2 and v3 apply the owner's decisions; anything they didn't comment on was approved as written. All open questions are answered (§11).

**In one paragraph:** every player owns a mine-shaft dungeon made of a **chain of portrait rooms**. They place **3 traps**, plus the start and the exit, and level the traps up to hit harder. Rival prospectors raid it. Raiders bring their **hero's health from the idle game**, auto-run from the start to the exit, **tap to jump** over hazards, and **jump over or parry** projectiles. Parrying is high risk and high reward. The health left at the exit decides how much loot the raider gets. Loot comes from the defender's **uncollected** gold, which ties raids into the Collect loop.

**Originality:** this shares the async-trap-dungeon idea with other mobile games, but the portrait chain-room format, the theme (rival prospectors raiding mine shafts), the mining-machinery traps, **parry**, health-based rewards, revenge raids and the economy are our own. No wall-jump, no thief/king framing, no orb or stash ritual. Parry should be visible in the first 30 seconds of play and in any store screenshots.

---

## 0. Decisions

| # | Decision | Status |
|---|---|---|
| D1 | Orientation | ✅ **The whole game is portrait.** Raid rooms are 12 × 20 tiles. Lock orientation to portrait in Player Settings (auto-rotate off). |
| D2 | Movement | ✅ **Auto-run**, turning around at walls |
| D3 | Parry input | ✅ **Screen zones:** left half = jump, right half = parry, both on touch-down |
| D4 | Raid health | ✅ **Raiders use their hero's health from the idle game.** Traps deal damage. Health left at the exit sets the reward tier (§3.2). |
| D5 | Gear in raids | ✅ **Gear affects raids** through hero health. Attack isn't used in raids. |
| D6 | How the simulation is shared with the server | ✅ **One C# simulation**, used by Unity and by a small .NET helper on the server (§6.1) |
| D7 | Names | ✅ **Torches** (raid energy), **Glimmerite** (dungeon currency), **Cave-in** (shield), **Backtrack** (revenge raid), **Renown** (weekly ranking points) |
| D8 | Rooms | ✅ **Chains of rooms.** Slice 6.1 builds one room; chains arrive in slice 6.3. |
| D9 | Matchmaking basis | ✅ **Dungeons owned** (how far through the dungeon progression a player is), plus hidden ratings. Moving to the next dungeon needs **combat stage 50 × dungeon number and a Glimmerite cost** (§2.4). |
| D10 | Visible tiers | ✅ **A separate weekly ranking with prizes** (§5.6). It doesn't affect matchmaking. |

---

## 1. Goals and constraints

- **Skill-based and fair.** A raid lasts about 60–90 s, works one-handed, and every trap gives a readable warning before it fires.
- **Server-authoritative.** The phone plays the raid. The server **replays the recorded inputs in the same deterministic simulation**, and its result is the official one (§6).
- **Works with a small player base.** Starter dungeons, ghost dungeons and NPC dungeons mean there's always someone to raid (§5.4).
- **Config-driven.** Layouts, traps, trap levels, physics, reward tiers and economy numbers are all config entries.
- **Gold amounts are measured in "minutes of income",** never flat amounts or percentages of a balance, because income grows quickly. That applies to caps, fees and payouts alike.

---

## 2. Dungeons

### 2.1 Rooms and chains
- A **room** is a hand-made **12 × 20 portrait** tile map with floors, walls, platforms and gaps.
  - Rooms connect through **doors** at fixed edge positions; the raider passes through one into the next room.
  - The camera cuts or slides to the next room.
  - Health carries over from room to room, and so does the timer.
- A **dungeon** is a chain of **1–3 rooms**. The number of rooms grows with dungeon progression (§2.4).
- **Source of truth:** JSON files in `shared/rooms/*.json`, using an ASCII grid so they're easy to edit and to compare in git:
  ```
  "rows": ["############",
           "#..........D",
           "#..###......", ...]
  ```
  `#` = solid, `.` = empty, `D` = door, `=` = one-way platform, `_` = gap/pit.
- Unity imports them with an editor menu (`Tools → Import Rooms`), which copies the JSON and builds a preview Tilemap. **Never export from a Tilemap**, or the two copies will drift apart.
- Later: neutral moving terrain such as moving platforms, one-way doors and conveyors. These aren't traps; they keep rooms fresh for repeat raiders.

### 2.2 What the owner arranges
The room shapes are preset. Everything else is the owner's choice, and **they can rearrange it at any time**:
- **The start tile and facing direction,** in the first room. Under auto-run, facing decides the route.
- **The exit tile,** in the last room.
- **Exactly 3 traps,** placed anywhere valid in any room of the chain.
  - Each player holds a **hand of 3 trap types** dealt randomly from the 10, and places one of each.
  - A 4th and 5th trap slot can be bought with Glimmerite later.
- **Per-trap tuning:** facing, cycle offset (0–2 s), and rail length where the trap has a rail.
- **Trap levels** (§4.2). Levels belong to the trap type, so a trap keeps its level when it's moved.
- **Reroll** one trap type in the hand: 5 Glimmerite. The new type starts at level 1. The old type's level is remembered if it's dealt again.
- The builder shows the **path length and the order the raider meets the traps**, so the layout is a tactical choice.

### 2.3 Placement rules and proof it can be cleared
The server enforces these rules; the client shows them as hints.
- Every trap has a **mount** (floor, wall or ceiling) and can only go on a matching surface.
- The start and the exit must be on floor tiles, at least **8 tiles apart along the walkable path**.
- No trap within **3 tiles of the start**. No trap on the exit, on a door, or on the only tile leading into one. No overlaps.
- Trap-specific rules are in §4 (for example, Crumble Plank only goes over gaps, and there's at most 1 Seeker Lamp per dungeon).
- **Beat it twice in a row:** after any change, the owner must clear their dungeon **twice in a row** with their own hero before it's published.
  - Both runs use the real trap levels.
  - A failed run resets the count to zero.
  - Both runs are verified by replay, like a raid.
  - Each run also passes the server's **±2–3 tick perturbation check**: the inputs are replayed slightly shifted, and most variants must still clear. That rejects dungeons only a frame-perfect run or a bot could clear.
- Validation attempts are unlimited, and there's a **practice mode with checkpoints** that doesn't count toward the two clears.
- Validation runs **never award** Renown, Glimmerite or Torches.
- **The live dungeon stays live while you edit.** The last published version keeps being raided until the new one has been cleared twice. Nobody can become un-raidable by leaving an edit unfinished.

### 2.4 Dungeon progression ("dungeons owned")
- A player moves through **dungeon numbers** 1, 2, 3, … Each new dungeon brings new room shapes, and the chain gets longer:

  | Dungeon | Rooms |
  |---|---|
  | 1 | 1 |
  | 2–3 | 2 |
  | 4+ | 3 |

- **Checkpoint to move to the next dungeon.** Both are required:
  - **Combat stage:** the highest stage cleared is at least **50 × current dungeon number**. So stage 50 moves you from dungeon 1 to 2, stage 100 from 2 to 3, and so on.
  - **Glimmerite:** **40 × current dungeon number**, a starting value.
  - The stage requirement uses 50 rather than 20 on purpose. It's slow enough that players spend time testing, improving and enjoying a dungeon before replacing it.
- **Moving up is optional and permanent.** There's an **Advance** button once the checkpoint is met. A higher dungeon number means tougher opponents and better loot, and you can't move back down.
- `dungeonNumber` is what **matchmaking** uses (§5.1).
- When a player moves up, their traps carry over at their levels, and they place them again in the new rooms. The new dungeon must be cleared twice before it's published; until then, the previous dungeon stays live.

---

## 3. Raid rules

### 3.1 Controls
- **Auto-run** in the facing direction, turning around at walls.
- **Jump** (left half of the screen): a fixed arc, with no double jump and no wall-jump.
  - Jump buffer: a tap up to 4 ticks before landing still counts.
  - Coyote time: you can still jump for 4 ticks after running off a ledge.
- **Parry** (right half of the screen). **High risk, high reward:**
  - **Commit:** pressing parry plants the raider in a parry stance for **8 ticks (about 133 ms)** (owner decision in slice 6.2; was 12). **You can't jump during the stance.**
  - **Success:** a parryable projectile that overlaps the raider during the stance is destroyed, with no damage.
  - **Perfect parry:** contact in the **last 4 ticks** of the stance deflects the shot back and **stuns that trap for 2 s**. Feedback: 4 ticks of hit-stop, a flash and a sound.
  - **Failure:**
    - A **mistimed** parry leaves **20 ticks of recovery**: no jump, no parry, and full exposure. The raider keeps running during recovery (it isn't planted).
    - Any projectile that reaches the raider during recovery, or while parry is on cooldown, **hits for full damage**.
    - Parrying a projectile that **can't be parried** goes through and hits for full damage.
    - You've committed, so there's no escape by jumping.
  - **Cooldown:** 40 ticks after a mistimed parry; 10 ticks after a successful one.
  - Only perfect parries can chain all three nails of a Triple Nailer, which gives skilled players something to master.
  - Parry does nothing to contact traps, which are half the roster, so parrying never dominates.
- Multi-touch is on. A jump and a parry on the same tick resolve as a parry (the stance takes priority).

### 3.2 Health, damage and reward tiers
- **Raider health:** the raider's **max health is their hero's health from the idle game** (base plus gear), snapshotted when the raid starts as an integer.
- **Taking damage:**
  - A trap hit deals that trap's damage at its **level** (§4.2).
  - After a hit, the raider is invulnerable for **45 ticks (0.75 s)** and flashes, so one touch doesn't drain health every tick.
  - Falling into a pit costs **25% of max health**, then the raider respawns on the last safe floor tile with invulnerability.
- **Time limit: 90 s** for the whole chain. Running out of time is a failure.
- **Result**, using integer math: `pct = remainingHealth × 100 / maxHealth`, truncated.

  | Health at the exit | Result | Rewards |
  |---|---|---|
  | 66–100% | Full clear | **100%** |
  | 33–65% | Clear | **50%** |
  | 1–32% (any health above 0) | Scraped through | **25%** |
  | 0 or out of time | **Failed** | none |

  The reward multiplier applies to the gold heist (§7.2), Glimmerite and Renown.
- If a hit and reaching the exit happen on the same tick, the hit applies first.
- **Pausing:** putting the app in the background freezes the raid. If it isn't finished before the raid expires (§6.3), it counts as a failure, and the game warns about this when you pause.

### 3.3 Physics (starting values; units are 1 tile = 256 subunits, at 60 ticks/s)

| Constant | Value | Result |
|---|---|---|
| Run speed | 24 sub/tick | about 5.6 tiles/s |
| Gravity | 6 sub/tick² | — |
| Jump velocity | 72 sub/tick | apex about 1.7 tiles, airtime 24 ticks (0.4 s), about 2.25 tiles of horizontal travel |
| Max fall speed | 96 sub/tick | — |
| Raider hitbox | 154 × 230 sub | about 0.6 × 0.9 tile |

### 3.4 Before each raid
- A **3 s preview** for each room, with trap paths and timing shown faintly. Raids are about reacting to what you can see, not memorizing hidden traps.
- Every trap has a **telegraph of at least 0.3 s** (a glow, hiss or muzzle flash) before it fires or activates.
- The preview also shows each **trap's level** and the raider's **max health**.

---

## 4. Traps

### 4.1 The 10 traps (mining machinery)
Five **contact** traps (jump or time them) and five **projectile** traps (jump or parry). All timings are config defaults; owners tune the offset and facing.

| # | Trap | Mount | Kind | Behavior | Counter | Rules |
|---|---|---|---|---|---|---|
| 1 | **Rebar Spikes** | floor | contact | Static spikes, 1 tile wide | Jump | — |
| 2 | **Ore Stamper** | floor | contact | Piston rises 1 tile for 0.8 s, then retracts for 1.5 s; 0.3 s rattle telegraph | Jump or time it | — |
| 3 | **Cart Saw** | floor or wall | contact | Saw blade on a 3–5 tile rail, back and forth | Jump or time it | Rail must be fully on valid tiles |
| 4 | **Steam Vent** | floor | contact | 0.5 s hiss, then a **2-tile** steam column for 0.8 s, every 2.5 s | Time it (too tall to jump while it's active) | — |
| 5 | **Crumble Plank** | floor | contact | Falls 0.4 s after being stepped on; resets after 3 s; falling counts as a pit fall | Keep moving or jump early | **Only over a gap or pit** |
| 6 | **Rivet Gun** | wall | projectile | Fast rivet fired horizontally **every 1 s**; 0.3 s muzzle flash | Jump or parry | — |
| 7 | **Triple Nailer** | wall | projectile | 3 nails, **12 ticks apart**, every 3 s | Parry plus jump; perfect parries chain | — |
| 8 | **Ricochet Orb** | wall | projectile | Slow orb that **bounces once** off a floor or wall, so the jump timing differs | Jump or parry | — |
| 9 | **Seeker Lamp** | any | projectile (homing) | Lamp wisp that steers toward the raider, one axis at a time | **Parry only** | Wakes within 6 tiles; fizzles after 4 s; respawns 3 s after it's gone; **max 1 per dungeon**; not within 4 tiles of another projectile trap's line of fire |
| 10 | **Ore Dropper** | ceiling | projectile (falling) | Drops ore when the raider is **3 tiles before** passing under it; falls for about 0.5 s and bursts 1 tile around where it lands | Keep moving or parry before it lands | — |

**Fairness rules:**
- Each trap teaches one rule, and combining them makes the puzzles.
- The Seeker Lamp restrictions prevent states you can't escape, such as a homing wisp while your parry is on cooldown from a Triple Nailer.
- Every raid **seed** adds ±4 ticks of cycle jitter to each trap, so a recorded winning input sequence doesn't work on the next attempt (§6.4).
- **A stunned trap** (from a perfect parry) stops firing and stops moving, and its warning dims. Its existing projectiles keep going.

### 4.2 Trap levels
- Every trap type in a player's hand has a **level**, starting at 1 and going up to `maxTrapLevel`.
- Levels raise **damage per hit only**. Timing and speed stay the same at every level, so a dungeon plays the same and is never made unbeatable by speed.
- Starting values, all in config:

  | Trap | Base damage (level 1) |
  |---|---|
  | Rebar Spikes, Ore Stamper, Cart Saw, Steam Vent | 20 |
  | Rivet Gun | 12 (it fires often) |
  | Triple Nailer | 10 per nail |
  | Ricochet Orb | 18 |
  | Seeker Lamp | 25 |
  | Ore Dropper | 22 |

  - **Damage** = `floor(baseDamage × 1.12^(level − 1))`.
- **Upgrade cost:** `floor(10 × 1.35^(level − 1))` Glimmerite. Glimmerite is the dungeon currency, so defending and raiding fund your traps.
- **Level cap:** `maxTrapLevel = 5 + 3 × dungeonNumber`. That stops one player from out-leveling their whole matchmaking bracket.
- **Balance note:** hero health grows with gear, by about 1.07× per combat stage, and trap damage grows with trap level. Matchmaking by dungeon number keeps the two roughly in step. Slice 6.6 includes a balance check: a fresh hero against level-1 traps, and a geared hero against capped traps, both aiming for about 3–6 hits to fail.
- **Outgeared attackers: no special handling (owner decision).** A heavily geared player clears traps easily and earns more. But the same gear moves them through combat stages, and so through dungeon numbers, faster, which brings tougher opponents. That keeps spending from deciding everything without punishing it.

---

## 5. Matchmaking and rankings

### 5.1 Matchmaking by dungeon number
- Attackers are matched with defenders whose **`dungeonNumber` is the same**, widening to **±1** and then **±2** if there are fewer than 3 candidates.
- **Hidden ratings** order the candidates inside that band. That stops players who keep failing from only facing easy dungeons, and players who always win from only facing weak ones.
  - **Attack rating** per player and **defense rating** per dungeon, both Elo-style with K = 32. A failure counts as a loss for the attacker. A partial clear counts as a fractional win of 1.0, 0.75 or 0.5 by tier.
  - Prefer an attack rating within **±150** of the defense rating, widening to ±300, then anything inside the band.
  - A dungeon's defense rating resets to the band's average after any edit.
- Failing on purpose to stay low doesn't pay: each failure costs a Torch, and rewards scale with the target's defense rating.

### 5.2 Who can be offered as a target
- **Excluded:**
  - yourself;
  - players under **Cave-in** (the shield);
  - players who already lost 2 raids in the last 24 h;
  - anyone you raided in the last 24 h, shortened to 8 h when fewer than 3 candidates exist;
  - players protected as new players (§5.5).
- **Included:** only players active in the last 7 days, plus ghosts (§5.4).
- **Stakes stay hidden until you've decided to skip or raid**, so nobody can fish for the richest targets. Loot never affects who gets offered.

### 5.3 Skipping a target
- Costs **2 minutes of your own Gold Mine income** (minimum 10 gold), so it costs a new player and a long-term player about the same.
  - It's paid from collected gold.
  - The fee is shown on the Skip button.
- The layout stays hidden until the raid starts, so skipping can't be used to scout.

### 5.4 Keeping the pool full
- **Starter dungeon:** every player gets a server-built dungeon (dungeon 1 with 3 random level-1 traps) that's published automatically when their new-player protection ends.
- **Ghosts:** players inactive for more than 7 days stay raidable. Their owner loses nothing; the loot is newly created instead (minted). The owner can still earn defense Glimmerite, within the daily cap.
- **NPC dungeons:** preset dungeons scaled to the attacker's dungeon number, used when there are fewer than 3 candidates. Loot is 20 min of the attacker's income (minted) plus 1 Glimmerite, so real players stay the better target.
- **Tutorial:** 3 scripted NPC raids with no stakes. They teach jumping, then parrying (including what a failed parry costs), then a combination of both.

### 5.5 New-player protection
A new player can't be raided until whichever comes first: 72 h after signup, Gold Mine level 15, or their first PvP raid.

### 5.6 Weekly ranking (visible tiers, separate from matchmaking)
- **Renown** is earned during the week. It resets every **Monday 00:00 UTC**.

  | Event | Renown |
  |---|---|
  | PvP raid win | +30 × tier multiplier (1.0 / 0.5 / 0.25), × 1.5 if the target's defense rating is above your attack rating |
  | NPC win | +5 × tier multiplier |
  | Qualifying failed raid on your dungeon (§7.3) | +10 |
  | Backtrack win | +20 × tier multiplier |

- **Tiers** are reached by weekly Renown, and you can't drop a tier within a week:

  | Tier | Weekly Renown |
  |---|---|
  | Shallows | 0 |
  | Tunnels | 150 |
  | Caverns | 400 |
  | Depths | 900 |
  | Core | 1,800 |

- **Weekly prize** for the highest tier reached:
  - Prizes are **gems and Glimmerite**, finally giving gems a source. More prize types (Torches, cosmetics) can be added later as config entries.
  - Prizes are claimed with a button the following week, and stay claimable for 7 days.
  - Starting values: Shallows 0, Tunnels 5 gems, Caverns 15 gems + 20 Glimmerite, Depths 30 gems + 40 Glimmerite, Core 60 gems + 80 Glimmerite.
- **Leaderboard:** the top 10 by Renown, shown within each tier. *Later:* extra prizes for the top 3.
- **Anti-farming:**
  - Renown from the same attacker/defender pair counts at most twice a week.
  - Defense Renown follows the same rules as defense Glimmerite (§7.3).

---

## 6. Server authority for a real-time raid

### 6.1 One simulation, two places it runs
Write the simulation **once in C#** as a plain library (`shared/RaidSim/`, netstandard2.1, **no UnityEngine references**).
- **Unity** uses it directly, through an asmdef with `noEngineReferences: true`, so Unity-only code like `Mathf` or `Time` can't sneak in.
- **The server** runs it through a small **.NET helper program** (`sim-cli`) that Node calls as a child process. It targets **`net10.0`** (the current long-term-support release, supported until November 2028) with `<RollForward>LatestMajor</RollForward>`, so it also runs on newer runtimes such as .NET 11. A replay takes well under 1 ms of simulation; process startup adds about 50–100 ms, which is fine.
- Deploying the server needs the **.NET 10 runtime** next to Node, through a Dockerfile. For local development, any **.NET SDK 10 or newer** works; the owner's PC has SDK 11.0.101. .NET 8 is past its end of support (November 2026), so don't use it.

### 6.2 Determinism rules
- **Integers only:**
  - Positions and velocities are int32 subunits (1 tile = 256), with values kept under 2^31. Health and damage are int32.
  - No `float` or `double` in the simulation. A test greps the folder to enforce this.
  - No trigonometry or square roots. The Seeker Lamp steers one axis at a time with clamped acceleration.
- Integer division **truncates toward zero**.
- **Fixed order each tick:**
  1. Apply inputs stamped for this tick.
  2. Parry stance and cooldown timers.
  3. Move the raider on x, resolve x collisions, then move on y and resolve y collisions.
  4. Update traps in placement order, including stun timers.
  5. Spawn projectiles.
  6. Move projectiles in the order they spawned.
  7. Check parries.
  8. Check hits and damage, then invulnerability.
  9. Check doors and the exit.

  Never iterate over dictionaries or hash sets.
- **Random numbers:** xorshift32 (`x ^= x << 13; x ^= x >> 17; x ^= x << 5`, unsigned), with a nonzero seed.
- **State hash:** FNV-1a 32 over a fixed list of fields. The client sends **one checksum every 60 ticks**, so a mismatch shows the exact tick the client and server diverged, which separates simulation bugs from cheating.
- **Conformance fixtures:** `shared/fixtures/*.json` files, each holding a dungeon, inputs, and the expected outcome and hash.
  - They run in Unity EditMode tests (callable through MCP for Unity) and through `sim-cli` in the server tests.
  - Run them once early on an IL2CPP phone build as well.

### 6.3 Raid flow
1. `POST /raids/offer` returns an `offerId` and a target summary (name, dungeon number, room count), with **no layout or traps**. Offers are stored, so targets can't be rerolled for free.
2. `POST /raids/skip { offerId }` pays the fee (§5.3) and returns a new offer.
3. `POST /raids/start { offerId }`, in **one transaction that locks both players in ascending-id order** so the locks can't deadlock:
   - pays 1 Torch;
   - moves the defender's pending gold into storage at its current rate, as purchases already do;
   - **moves the full possible stake into escrow** (`Raid.escrow`);
   - snapshots the dungeon (rooms, traps with levels and damage, start, exit) and the raider's **max health**, and creates a `seed`.

   It returns `raidId`, the snapshot, the seed, the stakes, and `expiresAt` (start + 113 s: the 3 s preview, the 90 s run and 20 s of slack).
   - **One active raid per attacker**, enforced by a partial unique index.
   - Defenders aren't exclusive: several players can raid the same dungeon at once, and escrow keeps that safe.
4. The client plays locally and records `inputs`, plus a checksum every 60 ticks.
5. `POST /raids/:id/finish { inputs, checksums }`:
   - Inputs are validated: at most 1024 entries, ticks strictly increasing and at most 5400 (90 s), at most one action per tick.
   - The **replay runs before any locks** are taken, since it's a pure function of the snapshot and inputs. The server's outcome, remaining health and end tick are official; any values the client claims are ignored.
   - Timing checks, against the real time since start (`config/raids.ts`):
     - **rejected:** the preview plus the replayed run is longer than that time plus 3 s (the run can't have been played).
     - **late:** the finish arrives more than 20 s after the preview plus the replayed run would have ended. This stops a modified client from retrying the run locally and sending only its best try. A long pause in the app fails the raid this way.
     - Either one settles the raid as **failed** (reason `rejected` or `late`, no rewards), so it can't be tried again with other inputs.
   - The first checkpoint where the client's checksum disagreed with the replay is stored on the raid (`checksumMismatchTick`, indexed) and logged, so divergent devices and tampered clients can be found.
   - Then, under the locks: the attacker receives **escrow × reward multiplier** (§3.2), and the rest goes back to the defender's storage.
   - Cave-in, ratings, Renown, counts and logs are updated.
   - **Retrying is safe:** if the raid is no longer active, the stored result is returned unchanged.
6. **Expiry:** a raid that isn't finished by `expiresAt` is a failure. It's settled lazily the next time the attacker or defender makes a request.
7. **Defense log and replays:** stored inputs let defenders watch every raid on their dungeon, including how much health the raider had left. That leads straight into a Backtrack raid (§7.3).

### 6.4 Abuse and cheating
- **Replaying a recording:** the per-raid seed jitters trap timing, so recorded inputs don't transfer.
- **Bots that compute perfect inputs:** this can't be prevented in principle. Limit the damage:
  - Torches cap how many raids anyone can attempt.
  - Finishes faster than real time are rejected.
  - Accounts with near-100% full-clear rates and exact-tick inputs are flagged.
- **Scouting by starting and then abandoning:** starting costs a Torch, abandoning counts as a failure, and the layout is never shown before starting.
- **Health manipulation:** max health comes from the server's gear data at the moment the raid starts, never from the client.
- **Old app versions:** snapshots record `simVersion` and `configHash`. `/raids/start` rejects clients below `minSimVersion`. Replays from old simulation versions show "replay unavailable".

---

## 7. Stakes and resources

### 7.1 New resources
- **Torches (raid energy).** 1 Torch per raid. Regenerates 1 every 45 min, up to 5 (3 h 45 min to fill).
  - Refill 1 Torch for 5 gems, at most 2 per day.
  - Regeneration is lazy, calculated from `torchesAt` when needed.
- **Glimmerite (dungeon currency).** Earned from raids, defense and weekly prizes. Spent on trap levels, rerolls and extra trap slots.

  | Earn | Spend |
  |---|---|
  | +3 per PvP win × tier multiplier (rounded down, minimum 1) | Trap level: 10 × 1.35^(level − 1) |
  | +1 per NPC win | Reroll a trap type: 5 |
  | +1 per qualifying failed raid on your dungeon (§7.3) | 4th trap slot: 60 |
  | Weekly prize (§5.6) | 5th trap slot: 150 |

### 7.2 Gold heist (ties raids to Collect)
Uncollected gold is at risk; **collected gold is always safe**.
- **Protected amount** = 2 h of income + 15 min per Vault level. Only uncollected gold above this can be stolen. So the Vault protects you, instead of only increasing what you can lose.
- **Full stake** L = 10% of the gold above the protected amount, capped at **45 min of the defender's income**. This is held in escrow when the raid starts.
- **The defender loses** L × reward multiplier (100% / 50% / 25%). The rest is returned.
- **The attacker gains** min(L × multiplier, 30 min of the attacker's own income) × 1.5.
  - The extra 0.5× is newly created gold. It's capped by the attacker's **own** income, so a well-stocked alt account is worth at most a little of the main account's own idle time.
- No gold payout if the defender's Gold Mine is below level 10.
- At most **2 successful raids per defender per 24 h**, counting any clear tier. The worst case is losing about 1.5 h of income per day.

### 7.3 Defender rewards (that can't be farmed while away)
- **+1 Glimmerite and +10 Renown per failed raid on your dungeon,** but only if the raider survived at least 300 ticks (5 s) and sent at least 3 inputs.
  - Instant deaths and abandons pay nothing, but still cost the raider their Torch.
  - Each attacker can pay a given defender at most once per day, and defenders can earn at most 8 per day.
  - Defense Glimmerite waits as pending and arrives with **Collect**.
- **Backtrack:** after a successful raid on you, at any clear tier, you get **1 free raid on that attacker within 24 h**. It costs no Torch and ignores the 24 h exclusion.

### 7.4 Cave-in (shield)
- **6 h** after a successful raid on you at the **full or 50% tier**; **3 h** at the 25% tier. Starting a raid of your own while shielded removes 2 h of it.
- No shield is granted if the gold lost was under 10 min of the defender's income. This stops an alt account from "raiding" a main to give it a shield.
- Attacker/defender pairs with more than 3 successful raids a week, or sharing a device ID, are flagged for review.

---

## 8. Data model

```
Dungeon        playerId (unique), dungeonNumber, rooms (JSON: room keys in order),
               draft (JSON: rooms, start{room,x,y,facing}, exit{room,x,y}, traps[{type,room,x,y,facing,offset,rail}]),
               draftClears (0..2), published (JSON snapshot), publishedAt, defenseRating
TrapHand       playerId, slot (0..4), trapKey, unlocked
TrapLevel      playerId, trapKey, level            (kept when a type is rerolled away)
Raid           id, attackerId, defenderId, kind (pvp|npc|ghost|backtrack|validation),
               snapshot (JSON: resolved rooms, traps with level and damage, start, exit),
               raiderMaxHealth, seed, simVersion, configHash, escrow (BigInt), stakes (JSON),
               startedAt, expiresAt, status (active|won|lost|expired),
               inputs (JSON), checksums (JSON), endTick, remainingHealth, rewardTier, result (JSON), checksumMismatchTick
               UNIQUE (attackerId) WHERE status = 'active'
RaidOffer      id, attackerId, defenderId, createdAt, used
RenownWeek     playerId, weekStart, renown, tier, prizeClaimedAt      @@id([playerId, weekStart])
Player +=      dungeonNumber, raidsWon, raidsAttempted, attackRating,
               shieldUntil, protectedUntil, torchesAt, lastActiveAt
Resources +=   torches, glimmerite   (defense Glimmerite pays into `stored`, arriving with Collect)
Indexes        Player(dungeonNumber, lastActiveAt), Player(shieldUntil), Dungeon(defenseRating),
               RenownWeek(weekStart, renown)
```

## 9. API

| Method | Path | Purpose |
|---|---|---|
| GET | `/dungeon` | Rooms, start, exit, traps (with levels), hand, draft and published status, `draftClears` |
| PUT | `/dungeon/draft` | Save a rearranged draft (start, exit, traps). It's validated against placement rules and resets `draftClears`; the published version stays live |
| POST | `/dungeon/validate/start`, `/dungeon/validate/:id/finish` | The owner's clear runs. Two in a row (with the perturbation check) → publish |
| POST | `/dungeon/traps/upgrade` | Level up a trap type (Glimmerite) |
| POST | `/dungeon/hand/reroll` | Reroll one trap type (5 Glimmerite) |
| POST | `/dungeon/advance` | Move to the next dungeon number. Needs stage ≥ 50 × dungeon number and costs 40 × dungeon number Glimmerite |
| POST | `/raids/offer` | Get a target offer (no layout) |
| POST | `/raids/skip` | Skip the offer (fee in minutes of income) and get a new one |
| POST | `/raids/start` | Pay a Torch, hold the stake in escrow, get the snapshot, seed, max health and expiry |
| POST | `/raids/:id/finish` | Submit inputs and checksums; the server replays and settles by reward tier (safe to retry) |
| POST | `/raids/backtrack/:raidId` | Revenge raid |
| GET | `/raids/log` | Raids on my dungeon (with replays) and my own raids |
| GET | `/rankings/week` | My Renown and tier, the tier leaderboard, and time until reset |
| POST | `/rankings/claim` | Claim last week's prize |

New error codes: `NO_TORCHES`, `RAID_ACTIVE`, `RAID_EXPIRED`, `OFFER_INVALID`, `INVALID_PLACEMENT`, `NOT_VALIDATED`, `CHECKPOINT_NOT_MET`, `PRIZE_UNAVAILABLE`, `CLIENT_OUTDATED`. (`REPLAY_REJECTED` was dropped: bad timing settles the raid as failed instead.)

---

## 10. Build order (minimum version first)

Each slice is playable.

**6.1 — One room, raid against an NPC**
- C# simulation library and `sim-cli`: auto-run, jump, **health and damage, reward tiers**, **3 contact traps** (Rebar Spikes, Ore Stamper, Steam Vent).
- **1 room.**
- Conformance fixtures.
- Server: `/raids/start` and `/raids/:id/finish` against NPC dungeons only, with Torches.
- Unity:
  - an additive `Raid.unity` scene;
  - a fixed-tick loop with interpolated rendering and no Unity physics;
  - `Application.targetFrameRate = 60`;
  - screen-zone input with `picking-mode="Ignore"` on the HUD so the UI doesn't swallow touches;
  - a health bar;
  - **portrait locked**.

**6.2 — Parry**
- Parry stance, perfect parry with a 2 s stun, and failure that costs health.
- Rivet Gun and Triple Nailer.
- Tutorial raids 1–3.

**6.3 — Dungeon builder and room chains**
- Trap hand, tap-to-place (not drag).
- Moving the start, exit and traps.
- Room chains with doors.
- Owner validation (two clears in a row, reusing the raid scene) with the perturbation check, and publishing.
- Trap levels with Glimmerite.
- Starter dungeons.

**6.4 — PvP**
- Offers, matchmaking by dungeon number with hidden ratings.
- Escrow stakes with reward tiers, skip fee in minutes of income.
- Cave-in, the defense log, new-player protection.

**6.5 — Weekly ranking and the rest of the content**
- Renown, tiers, leaderboard, prizes.
- Cart Saw, Crumble Plank, Ricochet Orb, Seeker Lamp, Ore Dropper.
- More rooms, dungeon progression (the Advance checkpoint), rerolls and extra trap slots.
- Replays, Backtrack, ghosts.

**6.6 — Balance pass**
- Trap timings and damage, hero health against trap levels, the parry window, physics, stakes, prize sizes.
- Run a fixture on an IL2CPP phone build.

### Unity structure
```
Assets/Scripts/RaidSim/     RaidSim.asmdef (noEngineReferences)  (or a link to shared/RaidSim)
Assets/Scripts/Raid/        RaidController (loop + API), RaidView (sprites per entity, interpolation),
                            RaidInput (EnhancedTouch zones, stamps the next tick), RaidHud.uxml (health, timer)
Assets/Scripts/Builder/     Builder UI (tap to select a trap / start / exit → valid tiles highlight → tap to place;
                            tap again to rotate, long-press to remove), trap level panel
Assets/Tests/EditMode/      Conformance fixtures (references RaidSim only)
```
- The Tilemap is for **visuals only**. Collision comes from the room grid inside the simulation.
- View sprites are pooled to avoid hitches. Visual effects can use floats freely, because only the simulation state is hashed.

---

## 11. Owner decisions on the open questions

1. **Q1 — Checkpoint for the next dungeon:** a mix. Combat stage **50 × dungeon number** plus a Glimmerite cost (40 × dungeon number). 50 stages rather than 20, so players live with a dungeon long enough to test it and enjoy it (§2.4).
2. **Q2 — Rooms per dungeon:** 1 / 2 / 3 (dungeon 1 / dungeons 2–3 / dungeon 4+). This can be revisited later.
3. **Q3 — Outgeared attackers:** no special handling. Strong players climb faster and meet harder opponents (§4.2).
4. **Q4 — Weekly prizes:** gems and Glimmerite for now; more can be added later (§5.6).
