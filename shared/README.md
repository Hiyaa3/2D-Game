# shared/ — the raid simulation and its data

One deterministic C# simulation (PHASE6.md §6), used by Unity and by the server's `sim-cli`.
This file is the **contract** between the simulation, the server and the Unity client. Change it
only together with all three.

## Layout

```
shared/
  RaidSim/                  Local Unity package "com.idlegame.raidsim" (Unity loads it via Packages/manifest.json)
    package.json
    Runtime/RaidSim.asmdef  noEngineReferences: true, no other references
    Runtime/*.cs            The simulation. netstandard2.1, C# 9, no UnityEngine, no JSON library, no float/double
  dotnet/                   .NET projects that compile the same sources outside Unity (bin/ and obj/ are gitignored)
    RaidSim.Lib/            netstandard2.1 class library: <Compile Include="../../RaidSim/Runtime/**/*.cs" />
    SimCli/                 net10.0 console app, <RollForward>LatestMajor</RollForward>, references RaidSim.Lib
  rooms/*.json              Hand-made rooms (ASCII grid)
  npc/*.json                NPC dungeon layouts (room keys, start, exit, traps without damage)
  fixtures/*.json           Conformance fixtures: dungeon + inputs + expected result
```

The `.cs` files live inside the Unity package so Unity compiles them directly. The `dotnet/` projects
include them by path. Never put a `.csproj`, `bin/` or `obj/` inside `shared/RaidSim/`, because Unity
would import them.

## Units and coordinates

- 60 ticks per second. 1 tile = 256 subunits. Everything is `int` (or `uint` for seeds and hashes).
- Room grid: 12 columns × 20 rows. `x` = column 0–11 from the left, `y` = row 0–19 **from the top**.
  The simulation's y axis points **down** (gravity is +y, a jump is −y).
- Tiles: `#` solid, `.` empty, `D` door (empty in 6.1), `=` one-way platform (solid only from above,
  for a body falling onto it), `_` pit (empty; touching it is a pit fall).
- A floor trap at `(x, y)` sits **in the empty tile** `(x, y)`, with a solid or one-way tile at `(x, y+1)`.
- The start and the exit are empty tiles with floor below, given the same way.

## Room JSON (`shared/rooms/<key>.json`)

```json
{ "key": "shaft-1", "rows": ["############", "#..........#", "... 20 rows of 12 chars ..."] }
```

## Physics notes

- Each tick gravity is applied before the y move, so a jump (vy = −72) rises **396 sub ≈ 1.55 tiles** (not the
  1.7 in PHASE6.md §3.3), is airborne 23 ticks and covers about 552 sub horizontally. A room's climbs must be 1 tile.
- Jump buffer: a press is live on its own tick plus 4 more, and the jump check runs after landing, so a press up to
  4 ticks before landing jumps on the landing tick. Coyote: a jump still works on the first 4 airborne ticks after
  running off a ledge.
- `maxHealth` must be 1–10,000,000 (the server clamps hero health to that). The start and the exit must differ.

## Snapshot JSON (what the server stores, sends to the client, and feeds to sim-cli)

camelCase keys. C# classes in `RaidSim` use public fields with the same names in PascalCase
(Newtonsoft and System.Text.Json with case-insensitive matching both map them).

```json
{
  "simVersion": 3,
  "rooms": [ { "key": "shaft-1", "rows": ["...20 strings..."] } ],
  "start": { "room": 0, "x": 1, "y": 18, "facing": 1 },
  "exit":  { "room": 0, "x": 10, "y": 2 },
  "traps": [ { "type": "rebarSpikes", "room": 0, "x": 5, "y": 18, "facing": 1, "offset": 0, "damage": 20 } ]
}
```

- `facing`: `1` = right, `-1` = left. `offset`: 0–120 ticks added to the trap's cycle. `damage`: per hit,
  already computed by the server from the trap level.
- Trap `type`: floor traps `rebarSpikes`, `oreStamper`, `steamVent` (6.1); wall traps `rivetGun`, `tripleNailer` (6.2).
  Unknown types are an error.
- NPC layouts in `shared/npc/*.json` have the same shape but with `"rooms": ["shaft-1"]` (keys only) and no
  `damage`; the server resolves rooms and adds damage.

## Inputs and checksums

- `inputs`: `[{ "tick": 37, "action": 1 }]`. `action` 1 = jump, 2 = parry (any other value is bad input). Ticks strictly
  increasing, at most one input per tick. An input stamped for tick `t` is applied at step 1 of tick `t`.
- Tick numbering: the raid starts at tick 0, and each `Step()` simulates the current tick and then
  increments it. So the first `Step()` simulates tick 0.
- `checksums`: the state hash (FNV-1a 32), as unsigned 32-bit numbers. One is taken after every `Step()` that
  started with the raid running and left `Tick % 60 == 0` (so after simulating ticks 59, 119, 179, …), including
  a step that ended the raid on such a tick. `Step()` is a no-op once the raid has ended, so nothing comes after the end.
- `endTick` = the number of ticks simulated (`Raid.Tick` at the end): reaching the exit while simulating tick t gives
  t + 1, and running out of time gives 5400.
- Hash fields, each a little-endian int32, in order: Tick (next tick to simulate), Outcome, EndReason, raider room,
  X, Y, Vx, Vy, Facing, Grounded (0/1), Health, Invulnerable, Coyote, JumpBuffer, LastSafeX, LastSafeY, then each
  trap's cycle position in placement order. simVersion 2 and later append more fields (see "Hash v2" below).

## C# API (namespace `RaidSim`)

```csharp
public sealed class RoomData   { public string Key; public string[] Rows; }
public sealed class StartData  { public int Room, X, Y, Facing; }
public sealed class ExitData   { public int Room, X, Y; }
public sealed class TrapData   { public string Type; public int Room, X, Y, Facing, Offset, Damage; }
public sealed class Snapshot   { public int SimVersion; public RoomData[] Rooms; public StartData Start; public ExitData Exit; public TrapData[] Traps; }
public struct  InputEvent      { public int Tick; public int Action; }

public enum Outcome { Running, Cleared, Failed }
public enum EndReason { None, Exit, Health, Time }
public enum Tier { Failed, Scraped, Clear, Full }          // reward multiplier 0 / 25 / 50 / 100 percent

public sealed class Raid {
  public Raid(Snapshot snapshot, uint seed, int maxHealth);   // throws ArgumentException on a bad snapshot
  public int Tick { get; }                 // the next tick to simulate
  public Outcome Outcome { get; }
  public EndReason Reason { get; }
  public RaiderState Raider { get; }       // X, Y (top-left of hitbox, subunits), Vx, Vy, Facing, Grounded, Health, MaxHealth, Invulnerable (ticks left)
  public IReadOnlyList<TrapState> Traps { get; }  // Type, Room, X, Y, Phase (Idle | Telegraph | Active | Stunned), plus the current hazard box
  public IReadOnlyList<ProjectileState> Projectiles { get; }  // 6.2, see below
  public void Step(int action);            // simulate one tick; action 0 = none, 1 = jump, 2 = parry. No-op once Outcome != Running
  public uint Hash();
}

public static class Replay {
  // Runs to the end (exit, death or the 90 s limit), applying inputs on their ticks.
  public static ReplayResult Run(Snapshot snapshot, uint seed, int maxHealth, IReadOnlyList<InputEvent> inputs);
}
public sealed class ReplayResult { public Outcome Outcome; public EndReason Reason; public int RemainingHealth, MaxHealth, Pct, EndTick; public Tier Tier; public uint[] Checksums; }

public static class Rules { public static Tier TierFor(int pct, Outcome outcome); public static int RewardPercent(Tier tier); }
```

`Pct = RemainingHealth * 100 / MaxHealth` (integer, truncated). Tiers: Full 66–100, Clear 33–65, Scraped 1–32,
Failed when health is 0 or time runs out (PHASE6.md §3.2).

## sim-cli

Build: `dotnet build shared/dotnet/SimCli -c Release`. Run: `dotnet shared/dotnet/SimCli/bin/Release/net10.0/SimCli.dll <command>`.

- `replay`: reads one JSON object from **stdin**:
  `{ "snapshot": {...}, "seed": 123456, "maxHealth": 156, "inputs": [{ "tick": 30, "action": 1 }] }`
  and writes one JSON object to **stdout**:
  `{ "outcome": "cleared"|"failed", "reason": "exit"|"health"|"time", "remainingHealth": 120, "maxHealth": 156,
     "pct": 76, "tier": "full"|"clear"|"scraped"|"failed", "endTick": 1830, "checksums": [123, 456] }`.
  Exit code 0. Bad input: exit code 2 and a one-line message on stderr.
- `fixtures <dir>`: runs every `*.json` in the directory, prints one line per fixture, exit code 1 if any fails.
  Each fixture is replayed twice (must match), and also checked against `Raid.ParryWouldBeAccepted`: for every tick of
  its run up to 1200, the prediction before the step must equal "a parry press on that step entered Stance" (replayed
  from tick 0). A mismatch fails the fixture.

## Fixture JSON (`shared/fixtures/<name>.json`)

```json
{ "name": "...", "description": "...", "snapshot": {...}, "seed": 1, "maxHealth": 100,
  "inputs": [...],
  "expect": { "outcome": "cleared", "reason": "exit", "remainingHealth": 80, "endTick": 1234, "tier": "full", "checksums": [ ... ] } }
```

## Slice 6.2: parry and projectile traps (simVersion 3)

`simVersion` is now **3**. The sim rejects snapshots with any other version, and the server only stores v3 snapshots.
v2 added parry and projectile traps (the hash gained fields). **v3 (owner decision) changed the parry timing:** the stance
is 8 ticks (was 12, perfect window still its last 4), and recovery no longer plants the raider (it keeps running, but
can't jump or parry for its 20 ticks). The hash layout is the same as v2. Every fixture is regenerated for v3.

### Inputs
- `action` 1 = jump, 2 = parry. At most one input per tick. If the player presses both in the same frame, the client
  sends **2** (the stance takes priority, PHASE6.md §3.1).

### Parry state machine (all counts in ticks, run in step 2 of the tick)
- **Press parry** (action 2): accepted only when the raider is `Ready` (not in stance, not recovering, parry cooldown 0,
  no hit-stop). Accepted on the ground or in the air. Starts `Stance` with 8 ticks left. Otherwise ignored.
- **Stance (8 ticks)**: the raider is planted. Horizontal speed is 0 (no auto-run). Gravity and falling still apply, so a
  mid-air parry drops straight down. Jump presses are ignored and clear the jump buffer.
- **Recovery (20 ticks, after a mistimed stance)**: the raider is **not** planted; it keeps auto-running (and falling).
  Jump and parry presses are ignored, and jump presses clear the jump buffer.
- **Step 7, parry check:** while in `Stance`, every live, parryable, non-deflected projectile whose box overlaps the
  raider's hitbox is parried, in spawn order:
  - **Perfect** if the stance has **4 or fewer ticks left** (the last 4 of 8). The projectile is deflected (its x velocity
    flips, and it never hurts the raider again). Its source trap is **stunned for 120 ticks**. The stance ends at once
    with **no cooldown**. There's a **4-tick hit-stop** (below).
  - **Normal** otherwise. The projectile is destroyed, and the stance carries on to its end.
- **Stance end:**
  - At least one normal parry and no perfect one: parry cooldown 10, no recovery.
  - Nothing parried (mistimed): `Recovery` for 20 ticks, and a parry cooldown of 40 that counts from the stance's end.
    The raider runs through it, can jump again after the 20 ticks, and can't parry until the 40 are up.
- **Hit-stop (4 ticks):** steps 3–8 are skipped (no raider move, no trap or projectile update, no hits). All timers stay
  frozen except the hit-stop counter. Tick and time still advance. Parry presses are ignored. A jump press is
  buffered and kept until the hit-stop ends.
- Contact traps hit normally during stance, recovery and hit-stop rules above. Parry does nothing against them.

### Projectile traps (wall mount)
- A **wall trap** sits in an empty tile `(x, y)` with a **solid `#` tile at `(x − facing, y)`** (the wall it's bolted to).
  It fires horizontally in `facing` direction.
- Each projectile spawns at the trap tile's centre. Its box is **64 × 24** sub, centred on the tile (y band 116–139 of the
  tile), so it hits a raider standing on the floor of that row and is cleared by a jump, and a full jump from the lane
  below (head up to 142 sub into the row) never touches it. Speed **48 sub/tick**. It's removed when its box
  touches a solid tile, leaves the room, or has lived 300 ticks (a safety net only: crossing a 12-column room takes at
  most 64 ticks, so the lifetime is never reached in a valid room). At most 32 live projectiles; extra spawns are skipped.
- Projectile hits (step 8): a live, non-deflected projectile overlapping the raider's hitbox is destroyed and deals its
  trap's damage, unless the raider is invulnerable (then it's still destroyed, without damage). Hits give the usual
  45 ticks of invulnerability.
- **`rivetGun`**: cycle 60 ticks; Telegraph (muzzle flash) for 18 ticks, then 1 rivet at the end of the telegraph.
- **`tripleNailer`**: cycle 180 ticks; Telegraph 18 ticks, then 3 nails 12 ticks apart.
- **Stun** (from a perfect parry): for 120 ticks the trap's cycle position doesn't advance, it fires nothing, and its
  phase reads `Stunned`. Projectiles already in flight keep going. **When the stun ends with the cycle position in
  Telegraph or Active, the position resets to 0**: the rest of that burst is dropped and the next shot gets a full idle
  and telegraph (no shot ever fires without its telegraph). A stun ending in Idle just resumes.
- Jitter and `offset` work like the contact traps (offset 0–120, jitter ±4 per trap per seed).

### Projectile and parry API (additive, view-only use in Unity)
- `Raid.Projectiles` (`IReadOnlyList<ProjectileState>`: `X, Y` box top-left, `Vx`, `TrapIndex`, `Deflected`, `Box`).
- `RaiderState`: `Parry` (`Ready`, `Stance`, `Recovery`, `Cooldown`), `ParryTicks` (ticks left in the current state),
  `ParryCooldown`, `HitStop`.
- Per-tick events for feedback: `PerfectParryThisTick`, `ParryThisTick` (normal), `MistimedParryThisTick`.
- `TrapPhase.Stunned`.
- `bool Raid.ParryWouldBeAccepted` (view only, not hashed): true iff a parry press stamped for the next tick (`Tick`)
  would start a stance, using exactly step 2 (no hit-stop, and `Ready` after that tick's countdowns). The client can use it
  to avoid recording presses the sim would ignore. False once the raid has ended.
- Also added (all additive): `ProjectileState.Room` and `.Age` (ticks moved); `RaiderState.Planted` (Stance only), `RaiderState.JumpLocked` (Stance or Recovery);
  `TrapState.StunTicks`, `TrapState.IsProjectileTrap`, `TrapState.PhaseAt(int cyclePos)` (the phase table below, for
  previews, so the client doesn't have to copy the boundaries); `TrapTypes.RivetGun`, `TrapTypes.TripleNailer`,
  `TrapTypes.IsWallMounted(type)`; `Rules.ParryStanceTicks` (8), `PerfectParryTicks` (4), `ParryRecoveryTicks` (20),
  `MistimedCooldownTicks` (40), `ParryCooldownTicks` (10), `HitStopTicks` (4), `StunTicks` (120), `ProjectileWidth` (64),
  `ProjectileHeight` (24), `ProjectileSpeed` (48), `ProjectileLifetime` (300), `MaxProjectiles` (32).

```csharp
public enum TrapPhase  { Idle, Telegraph, Active, Stunned }      // 0..3
public enum ParryState { Ready, Stance, Recovery, Cooldown }     // 0..3, hashed as these ints
public sealed class ProjectileState { public int Room, X, Y, Vx, TrapIndex, Age; public bool Deflected; public Box Box; }  // read-only properties
```

### Exact rules (fixed by the 6.2 sim and its fixtures)
- **Timers.** Step 2 first counts down what was carried from the last tick, then accepts a press. So a stance pressed on
  tick P covers ticks P..P+7 (`ParryTicks` 8 down to 1 at the step 7 check; perfect on P+4..P+7) and ends in step 2 of
  P+8; the raider moves again on P+8. After a normal parry: `Cooldown` on P+8..P+17, a new press is accepted from P+18.
  After a mistimed stance: `Recovery` on P+8..P+27 (running, no jumps: a jump can fire again from P+28), `Cooldown`
  after that, a new press is accepted from P+48. In `Cooldown`, `ParryTicks` = `ParryCooldown`; in `Ready` both are 0.
  In `Stance` and `Recovery`, step 2 sets the jump buffer to 0.
- **Hit-stop.** A perfect parry on tick T sets `HitStop` 4; ticks T+1..T+4 are frozen (step 2 only counts it down), and the
  raider moves again on T+5, when a new parry press is accepted again.
- **Several projectiles in one parry check** all get the same result (perfect or normal, from `ParryTicks` at that check).
  A perfect parry ends the stance after the whole check.
- **Cycle position.** Each trap's cycle position starts at `(offset + jitter) mod cycle` (used on tick 0) and advances by 1
  on every later step 4 update; hit-stop skips step 4 for every trap. With no stun and no hit-stop this is the 6.1 formula
  `(tick + offset + jitter) mod cycle`.
- **Stun timing.** A perfect parry on tick T sets the trap's `StunTicks` to 120 and its phase to `Stunned` at once. Each
  step 4 update counts it down; while it stays above 0 the trap reads `Stunned`, keeps its position and fires nothing.
  The update that brings it to 0 ends the stun: if the frozen position is in Telegraph or Active it becomes 0 (Idle),
  otherwise it advances by 1 as usual. So the trap reads `Stunned` (StunTicks 120 down to 1) on tick T and the next
  119 updated ticks, 120 in all; hit-stop ticks in between don't count. A new perfect parry restarts the stun at 120.
- **Projectile trap phases** (cycle positions): `rivetGun` cycle 60: Idle 0-40, Telegraph 41-58, Active 59, the rivet fires on
  59. `tripleNailer` cycle 180: Idle 0-136, Telegraph 137-154, Active 155-179, nails fire on 155, 167 and 179. Projectile
  traps have no contact hazard (`HazardActive` is always false; `HazardBox` is just their tile).
- **Spawn and move.** A projectile spawns at box `(x·256 + 96, y·256 + 116)` with `vx = facing·48` and moves in step 6 of
  the tick it spawned. After each move, `Age` +1; it is removed when `Age` reaches 300 (a safety net), when its box overlaps any `#` tile,
  or when any part of it is outside the 12×20 room. `=`, `D` and `_` don't stop projectiles.
- **Step 8 order:** pit fall, else contact traps (only when not invulnerable, first hit wins), then projectiles in spawn
  order: each overlapping, non-deflected one is removed, and it deals damage only if the raider isn't invulnerable at that
  moment (so after a contact hit or a pit fall on the same tick, it's removed without damage). `HitTrapIndex` is the
  projectile's trap. The usual countdown follows.
- **Validation.** A wall trap's tile must be in the room and `.`, with `#` at `(x − facing, y)` inside the room (no floor
  needed). It may not share a tile with another trap, the start or the exit.
- **Geometry note for room and dungeon design.** A projectile's box covers 116–139 sub into its row. A full jump from the
  floor of the row below brings the raider's head to 142 sub into that row, 2 sub clear of the box. A solid `#` ceiling
  directly above a 1-row lane stops jumps (the head bumps after 26 sub), so rivets in such a lane can only be parried
  or taken.

### Hash v2
Appends, in this order: parry state, parry ticks, parry cooldown, hit-stop, then for each trap its stun ticks, then the
projectile count and, for each projectile in spawn order, `x, y, vx, trapIndex, deflected (0/1)`.

### Tutorial layouts
`shared/npc/tutorial-1.json` (jumping: contact traps only), `tutorial-2.json` (parrying: a Rivet Gun, room to practise
and to feel a missed parry), `tutorial-3.json` (both: Triple Nailer plus contact traps). Each has a fixture showing it can
be fully cleared. A player's first three raids use these in order. After that, raids use `npc-1` (until PvP in 6.4).

Rooms `shared/rooms/tutorial-1.json`, `tutorial-2.json` and `tutorial-3.json`: 1-row lanes on one-way floors, climbed by a
1-tile step at alternating ends, wide at the bottom and 5–6 tiles wide at the top, up to an exit on row 2 (about 11 s at a
clean pace). Fixtures 31–33 clear them at full health. `tutorial-2` is tutorial-1 mirrored, with a solid ceiling
(row 13 `########===#`) over the Rivet Gun's lane except the 3 tiles at the step: there a rivet can't be jumped, so a
clean clear needs parries (two normal parries in fixture 32); with jumps only the best clear takes one 12-damage hit.
