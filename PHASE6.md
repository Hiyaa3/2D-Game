# Phase 6 — Dungeon Raids (design)

Status: **design, reviewed. Not built yet.** This version folds in four reviews (game design, server and anti-cheat, economy and matchmaking, Unity and mobile). §0 lists the decisions still needed from the owner. Everything else is a recommendation with starting numbers that live in config.

**In one paragraph:** every player owns a mine-shaft dungeon. They pick a preset room layout, place **3 traps** from a random hand, and choose where raiders start and which way they face. Rival prospectors raid it. The raider auto-runs from the start to the exit, **taps to jump** over hazards, and **jumps over or parries** projectiles. A successful raid steals a small share of the defender's **uncollected** gold, which ties raids into the Collect loop. A failed raid rewards the defender.

**Originality:** this shares the async-trap-dungeon idea with other mobile games, but the theme (rival prospectors raiding mine shafts), the trap roster (mining machinery), the **parry** mechanic, lives, revenge raids and the economy are our own. No wall-jump, no thief/king framing, no orb or stash ritual. Parry and lives should be visible in the first 30 seconds of play and in any store screenshots.

---

## 0. Decisions needed from the owner

| # | Decision | Recommendation |
|---|---|---|
| D1 | Room shape: the game UI is **portrait** (1080×1920) | **Portrait rooms, 12 × 20 tiles**, fitting the screen with no scrolling. Landscape-only raid screens are janky on iOS. |
| D2 | Movement | **Auto-run**, turning around at walls. One-handed, fewer inputs, simpler to verify. |
| D3 | Parry input | **Screen zones:** left half = jump, right half = parry. Both trigger on touch-down, for zero delay and an exact tick. A swipe takes 50–100 ms to recognize, which eats the parry window. |
| D4 | One hit = fail, or lives | **3 lives per raid.** Death sends you back to the start and the timer keeps running. One-hit raids on a dungeon you've never seen reward memorizing, not skill. |
| D5 | Does gear affect raids? | **No.** Raids are pure skill. Gear stays for the Battle tab. |
| D6 | How the simulation is shared with the server | **One C# simulation** used by Unity and by a small .NET helper on the server (§6.1). The alternative is two copies (C# + TypeScript) kept in sync by tests. |
| D7 | Names for the new resources | **Torches** (raid energy) and **Glimmerite** (dungeon currency), plus **Cave-in** (shield) and **Backtrack** (revenge raid). |
| D8 | One room or a chain of rooms | **One room for launch.** Chains of 2–3 rooms can come later. |

---

## 1. Goals and constraints

- **Skill-based and fair.** A raid lasts about 60–90 s, works one-handed, and every trap has a readable telegraph (a warning before it fires).
- **Server-authoritative.** The phone plays the raid. The server **replays the recorded inputs in the same deterministic simulation**, and its result is the official one (§6).
- **Works with a small player base.** Starter dungeons, ghost dungeons and NPC dungeons keep there always being someone to raid (§5.4).
- **Config-driven.** Layouts, traps, physics and economy numbers are all config entries.
- **Caps are measured in "minutes of income",** never flat amounts or percentages of a balance, because income grows quickly.

---

## 2. Dungeons

### 2.1 Preset layouts
- A **layout** is a hand-made tile map (**12 × 20**, portrait) with floors, walls, platforms, gaps and one fixed **exit**.
- **Source of truth:** JSON files in `shared/layouts/*.json`, using an ASCII grid so they're easy to edit and to compare in git:
  ```
  "rows": ["############",
           "#..........E",
           "#..###......", ...]
  ```
  `#` = solid, `.` = empty, `E` = exit, `=` = one-way platform, `_` = gap/pit.
- Unity imports them with an editor menu (`Tools → Import Layouts`), which copies the JSON and builds a preview Tilemap. **Never export from a Tilemap**, or the two copies will drift apart.
- At launch: **2 layouts** for the minimum version (§10). The target is **6+**, with more unlocked with Glimmerite.
- Later: neutral moving terrain such as moving platforms, one-way doors and conveyors. These aren't traps; they keep layouts fresh for repeat raiders.

### 2.2 What the owner places
- **The start tile and the facing direction.** Under auto-run, facing decides the route. The start must be at least 8 tiles from the exit along the walkable path.
- **Exactly 3 traps.** Each player holds a **hand of 3 trap types** dealt randomly from the 10, and places one of each.
  - A 4th and 5th trap slot can be bought with Glimmerite later.
- **Per-trap tuning:** facing, cycle offset (0–2 s), and rail length where the trap has a rail.
- **Reroll** one trap type in the hand: 5 Glimmerite.
- The builder shows the **path length and the order traps are met**, so where to start is a tactical choice.

### 2.3 Placement rules (the server enforces them; the client shows them as hints)
- Every trap has a **mount** (floor, wall or ceiling) and can only go on a matching surface.
- No trap within **3 tiles of the start**. No trap on the exit or on its only entrance tile. No overlaps.
- Trap-specific rules are listed in §4 (for example, Crumble Plank only goes over gaps, and there's at most 1 Seeker Lamp).
- **Proof it can be cleared:** after an edit, the owner must clear the dungeon once in a validation run, verified like a raid.
  - The server also replays the owner's inputs **shifted by ±2–3 ticks** and requires most of those variants to still clear. That rejects dungeons only a frame-perfect run or a bot could clear.
  - Validation attempts are unlimited, and there's a **practice mode with checkpoints**. Publishing still needs one clean run.
  - Validation runs **never award** raid count, Glimmerite or Torches.
- **The live dungeon stays live while you edit.** The last published version keeps being raided until the new one is validated. Nobody can become un-raidable by leaving an edit unfinished.

---

## 3. Raid rules

### 3.1 Controls
- **Auto-run** in the facing direction, turning around at walls.
- **Jump** (left half of the screen): a fixed arc, with no double jump and no wall-jump.
  - Jump buffer: a tap up to 4 ticks before landing still counts.
  - Coyote time: you can still jump for 4 ticks after running off a ledge.
- **Parry** (right half of the screen):
  - **Window: 12 ticks (200 ms).** A parryable projectile that overlaps the raider on any tick in the window is destroyed.
  - **Perfect parry:** contact in the **last 4 ticks** of the window deflects the shot back and **disables that shooter for 3 s**. Feedback: 4 ticks of hit-stop, a flash and a sound.
  - **Cooldown:** 40 ticks after a missed parry, 10 ticks after a successful one. Only perfect parries can chain all three bolts of a Triple Nailer, which gives skilled players something to master.
  - Parry does nothing to contact traps, which are half the roster, so parrying never dominates.
- Multi-touch is on: jump and parry can happen on the same tick.

### 3.2 Win, lose, lives
- **Win:** reach the exit tile.
- **3 lives.** A hit or a fall costs one life and sends you back to the start; the timer keeps running.
- **Time limit: 90 s.** Losing all lives or running out of time is a failure.
- If a hit and reaching the exit happen on the same tick, it counts as a hit.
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
- A **3 s preview**: the camera pans the room with trap paths and timing shown faintly. Raids are about reacting to what you can see, not memorizing hidden traps.
- Every trap has a **telegraph of at least 0.3 s** (a glow, hiss or muzzle flash) before it fires or activates.

---

## 4. The 10 traps (mining machinery)

Five **contact** traps (jump or time them) and five **projectile** traps (jump or parry). All timings are config defaults; owners tune the offset and facing.

| # | Trap | Mount | Kind | Behavior | Counter | Rules |
|---|---|---|---|---|---|---|
| 1 | **Rebar Spikes** | floor | contact | Static spikes, 1 tile wide | Jump | — |
| 2 | **Ore Stamper** | floor | contact | Piston rises 1 tile for 0.8 s, then retracts for 1.5 s; 0.3 s rattle telegraph | Jump or time it | — |
| 3 | **Cart Saw** | floor or wall | contact | Saw blade on a 3–5 tile rail, back and forth | Jump or time it | Rail must be fully on valid tiles |
| 4 | **Steam Vent** | floor | contact | 0.5 s hiss, then a **2-tile** steam column for 0.8 s, every 2.5 s | Time it (too tall to jump while it's active) | — |
| 5 | **Crumble Plank** | floor | contact | Falls 0.4 s after being stepped on; resets after 3 s | Keep moving or jump early | **Only over a gap or pit** |
| 6 | **Rivet Gun** | wall | projectile | Fast rivet fired horizontally every 2 s; 0.3 s muzzle flash | Jump or parry | — |
| 7 | **Triple Nailer** | wall | projectile | 3 nails, **12 ticks apart**, every 3 s | Parry plus jump; perfect parries chain | — |
| 8 | **Ricochet Orb** | wall | projectile | Slow orb that **bounces once** off a floor or wall, so the jump timing differs | Jump or parry | Replaces the unparryable cannon from the draft |
| 9 | **Seeker Lamp** | any | projectile (homing) | Lamp wisp that steers toward the raider, one axis at a time | **Parry only** | Wakes within 6 tiles; fizzles after 4 s; respawns 3 s after it's gone; **max 1 per dungeon**; not within 4 tiles of another projectile trap's line of fire |
| 10 | **Ore Dropper** | ceiling | projectile (falling) | Drops ore when the raider is **3 tiles before** passing under it; falls for about 0.5 s and bursts 1 tile around where it lands | Keep moving or parry before it lands | — |

**Fairness rules:**
- Each trap teaches one rule, and combining them makes the puzzles.
- The Seeker Lamp restrictions prevent states you can't escape, such as a homing wisp while your parry is on cooldown from a Triple Nailer.
- Every raid **seed** adds ±4 ticks of cycle jitter to each trap, so a recorded winning input sequence doesn't work on the next attempt (§6.4).

---

## 5. Matchmaking

### 5.1 Visible brackets (by `raidsCompleted`)
`raidsCompleted` counts **successful PvP raids**. NPC wins only count while in Shallows.

| Bracket | raidsCompleted |
|---|---|
| Shallows | 0–9 |
| Tunnels | 10–29 |
| Caverns | 30–74 |
| Depths | 75–149 |
| Core | 150+ |

**The switch rule:** you move up a bracket when you cross its threshold **and** your hidden attack rating is at or above that bracket's floor. You **never move down**. Higher brackets pay more Glimmerite and raise the steal cap (§7), so climbing is worth it.

### 5.2 Hidden ratings (stop players who keep failing from staying on easy dungeons)
- **Attack rating** per player and **defense rating** per dungeon, both Elo-style with K = 32.
  - A dungeon's defense rating resets to its bracket's average after any edit.
  - The attack rating can't fall below the current bracket's floor, so failing on purpose doesn't pay. Failing also costs a Torch, and rewards scale with the target's defense rating.
- Matching pairs the attack rating with a defense rating within **±150**. It widens to ±300, then to any bracket ±1, then to anyone. A defender is never more than 1 bracket below the attacker.

### 5.3 Who can be offered as a target
- **Excluded:**
  - yourself;
  - players under **Cave-in** (the shield);
  - players who already lost 2 raids in the last 24 h;
  - anyone you raided in the last 24 h, shortened to 8 h when fewer than 3 candidates exist;
  - players protected as new players (§5.5).
- **Included:** only players active in the last 7 days, plus ghosts (§5.4).
- **Stakes stay hidden until you've decided to skip or raid**, so nobody can fish for the richest targets. Loot never affects who gets offered.
- **Skip:** costs a small gold fee. The layout stays hidden until the raid starts.

### 5.4 Keeping the pool full
- **Starter dungeon:** every player gets a server-built dungeon (layout 1 with 3 random traps) that's published automatically when their new-player protection ends.
- **Ghosts:** players inactive for more than 7 days stay raidable. Their owner loses nothing; the loot is newly created instead (minted). The owner can still earn defense Glimmerite, within the daily cap.
- **NPC dungeons:** preset dungeons scaled to the attacker's rating, used when there are fewer than 3 candidates. Loot is 20 min of the attacker's income (minted) plus 1 Glimmerite, so real players stay the better target.
- **Tutorial:** 3 scripted NPC raids with no stakes. They teach jumping, then parrying, then a combination of both.

### 5.5 New-player protection
A new player can't be raided until whichever comes first: 72 h after signup, Gold Mine level 15, or their first PvP raid.

---

## 6. Server authority for a real-time raid

### 6.1 One simulation, two places it runs (decision D6)
**Recommended:** write the simulation **once in C#** as a plain library (`shared/RaidSim/`, netstandard2.1, **no UnityEngine references**).
- **Unity** uses it directly, through an asmdef with `noEngineReferences: true`, so Unity-only code like `Mathf` or `Time` can't sneak in.
- **The server** runs it through a small **.NET 8 helper program** (`sim-cli`) that Node calls as a child process. A replay takes well under 1 ms of simulation; process startup adds about 50–100 ms, which is fine.
- **Cost:** deploying the server now needs a .NET runtime next to Node, through a Dockerfile.
- **Alternative:** two copies (C# + TypeScript), written trap by trap in the same commits. Every trap gets a fixture added to both test suites before it ships. That's workable, but chasing differences between the two copies is slow and painful for one person.

### 6.2 Determinism rules (apply whichever option is chosen)
- **Integers only:**
  - Positions and velocities are int32 subunits (1 tile = 256), with values kept under 2^31.
  - No `float` or `double` in the simulation. A test greps the folder to enforce this.
  - No trigonometry or square roots. The Seeker Lamp steers one axis at a time with clamped acceleration.
- Integer division **truncates toward zero**. In TypeScript, if a TS copy exists, use a single `divT(a, b) = (a / b) | 0` and `Math.imul` for multiplication. Never use `Math.round`, or `Math.floor` on negative numbers.
- **Fixed order each tick:**
  1. Apply inputs stamped for this tick.
  2. Move the raider on x, resolve x collisions, then move on y and resolve y collisions.
  3. Update traps in placement order.
  4. Spawn projectiles.
  5. Move projectiles in the order they spawned.
  6. Check parries.
  7. Check hits.
  8. Check the exit.

  Never iterate over dictionaries or hash sets.
- **Random numbers:** xorshift32 (`x ^= x << 13; x ^= x >>> 17; x ^= x << 5`), unsigned, with a nonzero seed. It's simple enough to write identically in any language.
- **State hash:** FNV-1a 32 over a fixed list of fields. The client sends **one checksum every 60 ticks**, so a mismatch shows the exact tick the client and server diverged, which separates simulation bugs from cheating.
- **Conformance fixtures:** `shared/fixtures/*.json` files, each holding a dungeon, inputs, and the expected outcome and hash. They run in Unity EditMode tests (callable through MCP for Unity) and in server tests. Run them once early on an IL2CPP phone build as well.

### 6.3 Raid flow
1. `POST /raids/offer` returns an `offerId` and a target summary (name, bracket, layout name), with **no layout or traps**. Offers are stored, so targets can't be rerolled for free.
2. `POST /raids/skip { offerId }` pays the gold fee and returns a new offer.
3. `POST /raids/start { offerId }`, in **one transaction that locks both players in ascending-id order** so the locks can't deadlock:
   - pays 1 Torch;
   - moves the defender's pending gold into storage at its current rate, as purchases already do;
   - **moves the stake into escrow** (`Raid.escrow`);
   - snapshots the dungeon and creates a `seed`.

   It returns `raidId`, the snapshot, the seed, the stakes, and `expiresAt` (start + 3 min).
   - **One active raid per attacker**, enforced by a partial unique index.
   - Defenders aren't exclusive: several players can raid the same dungeon at once, and escrow keeps that safe.
4. The client plays locally and records `inputs`, plus a checksum every 60 ticks.
5. `POST /raids/:id/finish { inputs, checksums }`:
   - Inputs are validated: at most 256 entries, ticks strictly increasing and at most 5400 (90 s), at most one action per tick.
   - The **replay runs before any locks** are taken, since it's a pure function of the snapshot and inputs. The server's outcome and end tick are official; any values the client claims are ignored.
   - A finish is rejected if the replayed time is longer than the real time since start plus some slack.
   - Then, under the locks: on a **win**, the escrow goes to the attacker. On a **loss**, it goes back to the defender's storage.
   - Cave-in, ratings, counts and logs are updated.
   - **Retrying is safe:** if the raid is no longer active, the stored result is returned unchanged.
6. **Expiry:** a raid that isn't finished by `expiresAt` is a failure. It's settled lazily the next time the attacker or defender makes a request.
7. **Defense log and replays:** stored inputs let defenders watch every raid on their dungeon. That leads straight into a Backtrack raid (§7).

### 6.4 Abuse and cheating
- **Replaying a recording:** the per-raid seed jitters trap timing, so recorded inputs don't transfer.
- **Bots that compute perfect inputs:** this can't be prevented in principle, because the client has the full dungeon. Accept it and limit the damage:
  - Torches cap how many raids anyone can attempt.
  - Finishes faster than real time are rejected.
  - Accounts with near-100% win rates and exact-tick inputs are flagged.
- **Scouting by starting and then abandoning:** starting costs a Torch, abandoning counts as a loss, and the layout is never shown before starting.
- **Old app versions:** snapshots record `simVersion` and `configHash`. `/raids/start` rejects clients below `minSimVersion`. Replays from old simulation versions show "replay unavailable".

---

## 7. Stakes and resources

### 7.1 New resources
- **Torches (raid energy).** 1 Torch per raid. Regenerates 1 every 45 min, up to 5 (3 h 45 min to fill, which matches how often players collect).
  - First use for gems: refill 1 Torch for 5 gems, at most 2 per day.
  - Regeneration is lazy, calculated from `torchesAt` when needed.
  - Stored as a resource row only (not also on `Player`).
- **Glimmerite (dungeon currency).** Earned from raids and defense; spent on dungeon customization.

  | Earn | Spend |
  |---|---|
  | +3 per PvP win (+1 for each bracket above Shallows) | Reroll a trap type: 5 |
  | +1 per NPC win | 4th trap slot: 60 |
  | +1 per qualifying failed raid on your dungeon (§7.3) | 5th trap slot: 150 |
  | | Unlock a layout: 30–100 |

### 7.2 Gold heist (ties raids to Collect)
Uncollected gold is at risk; **collected gold is always safe**.
- **Protected amount** = 2 h of income + 15 min per Vault level. Only uncollected gold **above** this can be stolen. So the Vault now protects you, instead of only increasing what you can lose.
- **The defender loses** L = 10% of the gold above the protected amount, capped at **45 min of the defender's income**.
- **The attacker gains** min(L, 30 min of the attacker's own income, + 5 min per bracket) × 1.5.
  - The extra 0.5× is newly created gold. It's capped by the attacker's **own** income, so a well-stocked alt account is worth at most a little of the main account's own idle time.
- No gold payout if the defender's Gold Mine is below level 10.
- At most **2 successful raids per defender per 24 h**. The worst case is losing about 1.5 h of income per day.

### 7.3 Defender rewards (that can't be farmed while away)
- **+1 Glimmerite per failed raid on your dungeon,** but only if the raider survived at least 300 ticks (5 s) and sent at least 3 inputs.
  - Instant deaths and abandons pay nothing, but still cost the raider their Torch.
  - Each attacker can pay a given defender at most once per day, and defenders can earn at most 8 per day.
  - Defense Glimmerite waits as pending and arrives with **Collect**, so it's a reason to log in.
- **Backtrack:** after a successful raid on you, you get **1 free raid on that attacker within 24 h**. It costs no Torch and ignores the 24 h exclusion.

### 7.4 Cave-in (shield)
- **6 h** after being successfully raided. Starting a raid of your own while shielded removes 2 h of it.
- No shield is granted if L was under 10 min of the defender's income. This stops an alt account from "raiding" a main to give it a shield.
- Attacker/defender pairs with more than 3 successful raids a week, or sharing a device ID, are flagged for review.

### 7.5 Ideas considered and dropped
- **Entry fees** for raiders: they tax new raiders.
- **A visible trophy rating:** the hidden ratings and brackets already cover it.

---

## 8. Data model

```
Dungeon        playerId (unique), layoutKey, startX, startY, facing,
               draft (JSON: layout, start, traps), published (JSON snapshot), publishedAt,
               defenseRating
TrapHand       playerId, slot (0..4), trapKey, unlocked
Raid           id, attackerId, defenderId, kind (pvp|npc|ghost|backtrack|validation),
               snapshot (JSON: resolved tiles, full trap params, start, facing),
               seed, simVersion, configHash, escrow (BigInt), stakes (JSON),
               startedAt, expiresAt, status (active|won|lost|expired),
               inputs (JSON), checksums (JSON), endTick, result (JSON)
               UNIQUE (attackerId) WHERE status = 'active'
RaidOffer      id, attackerId, defenderId, createdAt, used
Player +=      raidsCompleted, raidsAttempted, attackRating, bracket,
               shieldUntil, protectedUntil, torchesAt, lastActiveAt
Resources +=   torches, glimmerite   (defense Glimmerite pays into `stored`, arriving with Collect)
Indexes        Player(bracket, lastActiveAt), Player(shieldUntil), Dungeon(defenseRating)
```

## 9. API

| Method | Path | Purpose |
|---|---|---|
| GET | `/dungeon` | Layout, start, traps, hand, draft and published status |
| PUT | `/dungeon/draft` | Save the draft. It's validated against placement rules; the published version stays live |
| POST | `/dungeon/validate/start`, `/dungeon/validate/:id/finish` | The owner's clear run (perturbation check included) → publish |
| POST | `/dungeon/hand/reroll` | Reroll one trap type (5 Glimmerite) |
| POST | `/raids/offer` | Get a target offer (no layout) |
| POST | `/raids/skip` | Skip the offer (gold fee) and get a new one |
| POST | `/raids/start` | Pay a Torch, hold the stake in escrow, get the snapshot, seed and expiry |
| POST | `/raids/:id/finish` | Submit inputs and checksums; the server replays and settles (safe to retry) |
| POST | `/raids/backtrack/:raidId` | Revenge raid |
| GET | `/raids/log` | Raids on my dungeon (with replays) and my own raids |

New error codes: `NO_TORCHES`, `RAID_ACTIVE`, `RAID_EXPIRED`, `OFFER_INVALID`, `INVALID_PLACEMENT`, `NOT_VALIDATED`, `CLIENT_OUTDATED`, `REPLAY_REJECTED`.

---

## 10. Build order (minimum version first)

The full phase is several phases' worth of work for one person, so it ships in slices. Each slice is playable.

**6.1 — One raid against an NPC**
- Shared simulation (per D6): auto-run, jump, lives, **3 contact traps** (Rebar Spikes, Ore Stamper, Steam Vent).
- **1 layout.**
- Conformance fixtures.
- Server: `/raids/start` and `/raids/:id/finish` against NPC dungeons only, with Torches.
- Unity:
  - an additive `Raid.unity` scene;
  - a fixed-tick loop with interpolated rendering and no Unity physics;
  - `Application.targetFrameRate = 60`;
  - screen-zone input with `picking-mode="Ignore"` on the HUD so the UI doesn't swallow touches;
  - turn off auto-rotate.

**6.2 — Parry**
- Parry with perfect parries.
- Rivet Gun and Triple Nailer.
- Tutorial raids 1–3.

**6.3 — Dungeon builder**
- Trap hand, tap-to-place (not drag), start tile and facing.
- Validation run (reusing the raid scene) with the perturbation check, and publishing.
- Starter dungeons.

**6.4 — PvP**
- Offers, matchmaking with brackets and ratings, escrow stakes.
- Cave-in, the defense log, Glimmerite, new-player protection.

**6.5 — The rest of the content**
- Cart Saw, Crumble Plank, Ricochet Orb, Seeker Lamp, Ore Dropper.
- Layouts 2–6.
- Rerolls and extra trap slots.
- Replays, Backtrack, ghosts.

**6.6 — Balance pass**
- Trap timings, parry window, physics, stakes.
- Run a fixture on an IL2CPP phone build.

### Unity structure
```
Assets/Scripts/RaidSim/     RaidSim.asmdef (noEngineReferences)  (or a link to shared/RaidSim)
Assets/Scripts/Raid/        RaidController (loop + API), RaidView (sprites per entity, interpolation),
                            RaidInput (EnhancedTouch zones, stamps the next tick), RaidHud.uxml
Assets/Scripts/Builder/     Builder UI (tap to select a trap → valid tiles highlight → tap to place;
                            tap again to rotate, long-press to remove)
Assets/Tests/EditMode/      Conformance fixtures (references RaidSim only)
```
- The Tilemap is for **visuals only**. Collision comes from the layout grid inside the simulation.
- View sprites are pooled to avoid hitches. Visual effects can use floats freely, because only the simulation state is hashed.
