// The raid simulation (PHASE6.md sections 3 and 6.2). Deterministic: integers only, fixed order, no collections
// with undefined iteration order.
//
// Coordinates: subunits, 1 tile = 256, x to the right, y DOWN. The raider position is the top-left of its hitbox.
//
// Each Step() simulates tick `Tick`, then increments it:
//   1. Input: a jump press (action 1) makes the jump buffer live for this tick and 4 more.
//   2. Parry: in hit-stop, count it down and skip steps 3-8 (parry presses ignored, everything else frozen).
//      Otherwise advance the parry timers (stance end, recovery, cooldown), then accept a parry press (action 2)
//      when Ready. In Stance or Recovery the jump buffer is cleared (jump presses are ignored).
//   3. Movement: x first (auto-run, or 0 while planted in Stance; hitting a solid wall snaps flush and
//      flips facing), then gravity and y (land on solid tops, and on one-way tops only when falling with the feet
//      at or above the top before the move; a head hit on a solid ceiling snaps and zeroes vy). Then the last safe
//      tile is updated, and a live jump press fires if grounded or within coyote time (so a buffered press jumps
//      on the landing tick).
//   4. Traps update in placement order (a stunned trap counts its stun down instead of advancing).
//   5. Projectile traps that fire on this tick spawn a projectile, in placement order (at most 32 live).
//   6. Projectiles move in spawn order; one touching a solid tile, outside the room or 300 ticks old is removed.
//   7. Parry check (in Stance): overlapping, non-deflected projectiles are parried in spawn order.
//   8. Pit fall, otherwise contact trap hits (only when not invulnerable); then projectile hits (an overlapping,
//      non-deflected projectile is always destroyed, and hurts only when not invulnerable); then the
//      invulnerability countdown. Health 0 ends the raid as Failed/Health.
//   9. Exit: the hitbox center inside the exit tile ends the raid as Cleared/Exit.
// After the step, if 5400 ticks have been simulated and the raid is still running, it ends as Failed/Time.

using System;
using System.Collections.Generic;

namespace RaidSim
{
    public sealed class RaiderState
    {
        public int Room { get; internal set; }
        public int X { get; internal set; }
        public int Y { get; internal set; }
        public int Vx { get; internal set; }
        public int Vy { get; internal set; }
        public int Facing { get; internal set; }
        public bool Grounded { get; internal set; }
        public int Health { get; internal set; }
        public int MaxHealth { get; internal set; }

        /// <summary>Invulnerability ticks left.</summary>
        public int Invulnerable { get; internal set; }

        /// <summary>Coyote ticks left (refilled while grounded).</summary>
        public int Coyote { get; internal set; }

        /// <summary>Ticks the last jump press stays live, counting the current one.</summary>
        public int JumpBuffer { get; internal set; }

        /// <summary>Last safe floor tile (tile coordinates); pit falls respawn here.</summary>
        public int LastSafeX { get; internal set; }
        public int LastSafeY { get; internal set; }

        /// <summary>Parry state (slice 6.2).</summary>
        public ParryState Parry { get; internal set; }

        /// <summary>Ticks left in the current parry state, counting the current tick (0 when Ready).</summary>
        public int ParryTicks { get; internal set; }

        /// <summary>Ticks until a parry can be pressed again (runs through Recovery and Cooldown).</summary>
        public int ParryCooldown { get; internal set; }

        /// <summary>Hit-stop ticks left (after a perfect parry): the next HitStop ticks are frozen.</summary>
        public int HitStop { get; internal set; }

        /// <summary>True while the raider is planted (parry stance): no horizontal move, no jump.</summary>
        public bool Planted { get { return Parry == ParryState.Stance; } }

        /// <summary>True while jump presses are ignored (parry stance or recovery).</summary>
        public bool JumpLocked { get { return Parry == ParryState.Stance || Parry == ParryState.Recovery; } }

        public int Width { get { return Rules.RaiderWidth; } }
        public int Height { get { return Rules.RaiderHeight; } }
        public int CenterX { get { return X + Rules.RaiderWidth / 2; } }
        public int CenterY { get { return Y + Rules.RaiderHeight / 2; } }
    }

    public sealed class Raid
    {
        private readonly string[][] _rooms;
        private readonly TrapState[] _traps;
        private readonly RaiderState _raider;
        private readonly ExitData _exit;
        private readonly List<ProjectileState> _projectiles = new List<ProjectileState>(Rules.MaxProjectiles);
        private bool _parriedThisStance;

        public int Tick { get; private set; }
        public Outcome Outcome { get; private set; }
        public EndReason Reason { get; private set; }
        public RaiderState Raider { get { return _raider; } }
        public IReadOnlyList<TrapState> Traps { get { return _traps; } }

        /// <summary>Live projectiles in spawn order (slice 6.2).</summary>
        public IReadOnlyList<ProjectileState> Projectiles { get { return _projectiles; } }
        public uint Seed { get; }

        /// <summary>Number of rooms in the dungeon.</summary>
        public int RoomCount { get { return _rooms.Length; } }

        // Per-tick events for the view (not part of the hash).
        public bool HitThisTick { get; private set; }

        /// <summary>Index of the trap that hit this tick, or -1.</summary>
        public int HitTrapIndex { get; private set; } = -1;
        public bool PitFallThisTick { get; private set; }
        public bool JumpedThisTick { get; private set; }

        /// <summary>A perfect parry (deflect, stun, hit-stop) happened this tick.</summary>
        public bool PerfectParryThisTick { get; private set; }

        /// <summary>A normal parry (projectile destroyed) happened this tick.</summary>
        public bool ParryThisTick { get; private set; }

        /// <summary>A stance ended with nothing parried this tick (recovery starts).</summary>
        public bool MistimedParryThisTick { get; private set; }

        /// <summary>
        /// View only (not hashed): true if a parry press stamped for the next tick (Tick) would start a stance. Uses the
        /// step 2 logic: no hit-stop, and Ready after this tick's countdowns. Lets the client skip recording ignored presses.
        /// </summary>
        public bool ParryWouldBeAccepted
        {
            get
            {
                if (Outcome != Outcome.Running) return false;
                RaiderState r = _raider;
                if (r.HitStop > 0) return false;
                switch (r.Parry)
                {
                    case ParryState.Ready: return true;
                    case ParryState.Stance: return false; // ends in Cooldown or Recovery
                    case ParryState.Recovery: return r.ParryTicks - 1 <= 0 && r.ParryCooldown - 1 <= 0;
                    case ParryState.Cooldown: return r.ParryCooldown - 1 <= 0;
                    default: return false;
                }
            }
        }

        public Raid(Snapshot snapshot, uint seed, int maxHealth)
        {
            Validate(snapshot, maxHealth);

            _rooms = new string[snapshot.Rooms.Length][];
            for (int i = 0; i < snapshot.Rooms.Length; i++)
            {
                _rooms[i] = (string[])snapshot.Rooms[i].Rows.Clone();
            }

            _exit = new ExitData { Room = snapshot.Exit.Room, X = snapshot.Exit.X, Y = snapshot.Exit.Y };
            Seed = seed;

            // Trap jitter: one draw per trap, in placement order.
            var rng = new XorShift32(seed);
            int trapCount = snapshot.Traps == null ? 0 : snapshot.Traps.Length;
            _traps = new TrapState[trapCount];
            for (int i = 0; i < trapCount; i++)
            {
                int jitter = (int)(rng.Next() % 9u) - 4;
                _traps[i] = new TrapState(snapshot.Traps[i], jitter);
            }

            StartData s = snapshot.Start;
            _raider = new RaiderState
            {
                Room = s.Room,
                Facing = s.Facing,
                Vx = s.Facing * Rules.RunSpeed,
                Health = maxHealth,
                MaxHealth = maxHealth,
                LastSafeX = s.X,
                LastSafeY = s.Y,
            };
            PlaceOnTile(s.X, s.Y);

            Tick = 0;
            Outcome = Outcome.Running;
            Reason = EndReason.None;
        }

        /// <summary>The room's tile at (column, row): '#' outside the sides and top, '.' below the bottom.</summary>
        public char TileAt(int room, int col, int row)
        {
            if (col < 0 || col >= Rules.RoomColumns || row < 0) return '#';
            if (row >= Rules.RoomRows) return '.';
            return _rooms[room][row][col];
        }

        /// <summary>Simulates one tick. action: 0 none, 1 jump, 2 parry. No-op once the raid ended.</summary>
        public void Step(int action)
        {
            if (Outcome != Outcome.Running) return;

            HitThisTick = false;
            HitTrapIndex = -1;
            PitFallThisTick = false;
            JumpedThisTick = false;
            PerfectParryThisTick = false;
            ParryThisTick = false;
            MistimedParryThisTick = false;
            RaiderState r = _raider;

            // 1. Input.
            if (action == Rules.ActionJump) r.JumpBuffer = Rules.JumpBufferTicks + 1;

            // 2. Hit-stop, parry timers and a parry press.
            bool frozen = r.HitStop > 0;
            if (frozen) r.HitStop--;
            else UpdateParry(r, action == Rules.ActionParry);

            if (!frozen)
            {
                // 3. Movement.
                MoveX(r);
                MoveY(r);
                UpdateLastSafe(r);
                TryJump(r);

                // 4. Traps, in placement order.
                for (int i = 0; i < _traps.Length; i++) _traps[i].Update();

                // 5. Spawn projectiles, in placement order.
                SpawnProjectiles();

                // 6. Move projectiles, in spawn order.
                MoveProjectiles();

                // 7. Parries.
                if (r.Parry == ParryState.Stance) CheckParries(r);

                // 8. Hits and damage, then invulnerability.
                ResolveHits(r);
            }

            // 9. Exit.
            if (Outcome == Outcome.Running && r.Room == _exit.Room)
            {
                int ts = Rules.TileSize;
                if (FloorDiv(r.CenterX, ts) == _exit.X && FloorDiv(r.CenterY, ts) == _exit.Y)
                {
                    End(Outcome.Cleared, EndReason.Exit);
                }
            }

            Tick++;
            if (Outcome == Outcome.Running && Tick >= Rules.TimeLimitTicks) End(Outcome.Failed, EndReason.Time);
        }

        /// <summary>
        /// FNV-1a 32 over these fields, each as a little-endian int32, in this order:
        /// Tick (the next tick to simulate), Outcome, Reason, raider Room, X, Y, Vx, Vy, Facing, Grounded (0/1), Health,
        /// Invulnerable, Coyote, JumpBuffer, LastSafeX, LastSafeY, then each trap's CyclePos in placement order;
        /// then (v2) Parry, ParryTicks, ParryCooldown, HitStop, each trap's StunTicks in placement order, the projectile
        /// count, and for each projectile in spawn order X, Y, Vx, TrapIndex, Deflected (0/1).
        /// </summary>
        public uint Hash()
        {
            RaiderState r = _raider;
            var h = new Fnv1a32();
            h.Add(Tick);
            h.Add((int)Outcome);
            h.Add((int)Reason);
            h.Add(r.Room);
            h.Add(r.X);
            h.Add(r.Y);
            h.Add(r.Vx);
            h.Add(r.Vy);
            h.Add(r.Facing);
            h.Add(r.Grounded ? 1 : 0);
            h.Add(r.Health);
            h.Add(r.Invulnerable);
            h.Add(r.Coyote);
            h.Add(r.JumpBuffer);
            h.Add(r.LastSafeX);
            h.Add(r.LastSafeY);
            for (int i = 0; i < _traps.Length; i++) h.Add(_traps[i].CyclePos);
            h.Add((int)r.Parry);
            h.Add(r.ParryTicks);
            h.Add(r.ParryCooldown);
            h.Add(r.HitStop);
            for (int i = 0; i < _traps.Length; i++) h.Add(_traps[i].StunTicks);
            h.Add(_projectiles.Count);
            for (int i = 0; i < _projectiles.Count; i++)
            {
                ProjectileState p = _projectiles[i];
                h.Add(p.X);
                h.Add(p.Y);
                h.Add(p.Vx);
                h.Add(p.TrapIndex);
                h.Add(p.Deflected ? 1 : 0);
            }
            return h.Value;
        }

        // ---- Parry ----

        // Step 2 (not in hit-stop). Timers carried from the previous tick count down first, then a press is accepted.
        private void UpdateParry(RaiderState r, bool press)
        {
            switch (r.Parry)
            {
                case ParryState.Stance:
                    r.ParryTicks--;
                    if (r.ParryTicks <= 0) EndStance(r);
                    break;
                case ParryState.Recovery:
                    r.ParryCooldown--;
                    r.ParryTicks--;
                    if (r.ParryTicks <= 0)
                    {
                        r.Parry = r.ParryCooldown > 0 ? ParryState.Cooldown : ParryState.Ready;
                        r.ParryTicks = r.ParryCooldown;
                    }
                    break;
                case ParryState.Cooldown:
                    r.ParryCooldown--;
                    r.ParryTicks = r.ParryCooldown;
                    if (r.ParryCooldown <= 0)
                    {
                        r.ParryCooldown = 0;
                        r.ParryTicks = 0;
                        r.Parry = ParryState.Ready;
                    }
                    break;
            }

            if (press && r.Parry == ParryState.Ready)
            {
                r.Parry = ParryState.Stance;
                r.ParryTicks = Rules.ParryStanceTicks;
                _parriedThisStance = false;
            }

            // Stance or recovery: jump presses are ignored and the buffer is cleared.
            if (r.JumpLocked) r.JumpBuffer = 0;
        }

        // The stance ran its 8 ticks (a perfect parry ends it earlier, in CheckParries).
        private void EndStance(RaiderState r)
        {
            if (_parriedThisStance)
            {
                r.Parry = ParryState.Cooldown;
                r.ParryCooldown = Rules.ParryCooldownTicks;
                r.ParryTicks = Rules.ParryCooldownTicks;
            }
            else
            {
                r.Parry = ParryState.Recovery;
                r.ParryTicks = Rules.ParryRecoveryTicks;
                r.ParryCooldown = Rules.MistimedCooldownTicks;
                MistimedParryThisTick = true;
            }
        }

        // Step 7. Every overlapping projectile gets the same result: perfect in the last 4 stance ticks, else normal.
        private void CheckParries(RaiderState r)
        {
            bool perfect = r.ParryTicks <= Rules.PerfectParryTicks;
            bool any = false;
            int i = 0;
            while (i < _projectiles.Count)
            {
                ProjectileState p = _projectiles[i];
                if (p.Deflected || p.Room != r.Room || !OverlapsRaider(p, r))
                {
                    i++;
                    continue;
                }
                any = true;
                if (perfect)
                {
                    p.Deflected = true;
                    p.Vx = -p.Vx;
                    _traps[p.TrapIndex].Stun();
                    i++;
                }
                else
                {
                    _projectiles.RemoveAt(i);
                }
            }

            if (!any) return;
            if (perfect)
            {
                r.Parry = ParryState.Ready;
                r.ParryTicks = 0;
                r.ParryCooldown = 0;
                r.HitStop = Rules.HitStopTicks;
                PerfectParryThisTick = true;
            }
            else
            {
                _parriedThisStance = true;
                ParryThisTick = true;
            }
        }

        // ---- Projectiles ----

        // Step 5. A projectile spawns centred on the trap tile, moving along the trap's facing.
        private void SpawnProjectiles()
        {
            int ts = Rules.TileSize;
            for (int i = 0; i < _traps.Length; i++)
            {
                TrapState t = _traps[i];
                if (!t.FiresNow) continue;
                if (_projectiles.Count >= Rules.MaxProjectiles) continue;
                _projectiles.Add(new ProjectileState
                {
                    Room = t.Room,
                    X = t.X * ts + (ts - Rules.ProjectileWidth) / 2,
                    Y = t.Y * ts + (ts - Rules.ProjectileHeight) / 2,
                    Vx = t.Facing * Rules.ProjectileSpeed,
                    TrapIndex = i,
                });
            }
        }

        // Step 6. Order-preserving removal.
        private void MoveProjectiles()
        {
            int i = 0;
            while (i < _projectiles.Count)
            {
                ProjectileState p = _projectiles[i];
                p.X += p.Vx;
                p.Age++;
                if (p.Age >= Rules.ProjectileLifetime || ProjectileBlocked(p)) _projectiles.RemoveAt(i);
                else i++;
            }
        }

        // Touches a solid tile or is outside the room (TileAt is solid outside the sides and top).
        private bool ProjectileBlocked(ProjectileState p)
        {
            int ts = Rules.TileSize;
            int x1 = p.X + Rules.ProjectileWidth - 1;
            int y1 = p.Y + Rules.ProjectileHeight - 1;
            if (p.X < 0 || x1 >= Rules.RoomColumns * ts || p.Y < 0 || y1 >= Rules.RoomRows * ts) return true;
            int c1 = FloorDiv(x1, ts);
            int r1 = FloorDiv(y1, ts);
            for (int row = FloorDiv(p.Y, ts); row <= r1; row++)
            {
                for (int col = FloorDiv(p.X, ts); col <= c1; col++)
                {
                    if (TileAt(p.Room, col, row) == '#') return true;
                }
            }
            return false;
        }

        private static bool OverlapsRaider(ProjectileState p, RaiderState r)
        {
            return p.Box.Overlaps(r.X, r.Y, Rules.RaiderWidth, Rules.RaiderHeight);
        }

        // ---- Movement ----

        private void MoveX(RaiderState r)
        {
            if (r.Planted)
            {
                r.Vx = 0;
                return;
            }

            int ts = Rules.TileSize;
            r.Vx = r.Facing * Rules.RunSpeed;
            int newX = r.X + r.Vx;
            int top = r.Y;
            int bottom = r.Y + Rules.RaiderHeight - 1;

            if (r.Vx > 0)
            {
                int col = FloorDiv(newX + Rules.RaiderWidth - 1, ts);
                if (AnySolidInColumn(r.Room, col, top, bottom))
                {
                    newX = col * ts - Rules.RaiderWidth;
                    r.Facing = -1;
                }
            }
            else if (r.Vx < 0)
            {
                int col = FloorDiv(newX, ts);
                if (AnySolidInColumn(r.Room, col, top, bottom))
                {
                    newX = (col + 1) * ts;
                    r.Facing = 1;
                }
            }
            r.X = newX;
        }

        private void MoveY(RaiderState r)
        {
            int ts = Rules.TileSize;
            int vy = r.Vy + Rules.Gravity;
            if (vy > Rules.MaxFallSpeed) vy = Rules.MaxFallSpeed;
            int newY = r.Y + vy;
            int left = r.X;
            int right = r.X + Rules.RaiderWidth - 1;
            bool landed = false;

            if (vy > 0)
            {
                int oldFeet = r.Y + Rules.RaiderHeight;
                int row = FloorDiv(newY + Rules.RaiderHeight - 1, ts);
                int rowTop = row * ts;
                bool solid = AnyTileInRow(r.Room, row, left, right, '#');
                bool oneWay = !solid && oldFeet <= rowTop && AnyTileInRow(r.Room, row, left, right, '=');
                if (solid || oneWay)
                {
                    newY = rowTop - Rules.RaiderHeight;
                    vy = 0;
                    landed = true;
                }
            }
            else if (vy < 0)
            {
                int row = FloorDiv(newY, ts);
                if (AnyTileInRow(r.Room, row, left, right, '#'))
                {
                    newY = (row + 1) * ts;
                    vy = 0;
                }
            }

            r.Y = newY;
            r.Vy = vy;
            r.Grounded = landed;
        }

        private void UpdateLastSafe(RaiderState r)
        {
            if (!r.Grounded) return;
            int ts = Rules.TileSize;
            int col = FloorDiv(r.CenterX, ts);
            int row = FloorDiv(r.Y + Rules.RaiderHeight - 1, ts);
            char here = TileAt(r.Room, col, row);
            char below = TileAt(r.Room, col, row + 1);
            if (here != '.' && here != 'D') return;
            if (below != '#' && below != '=') return;
            if (OverlapsPit(r)) return;
            for (int i = 0; i < _traps.Length; i++)
            {
                TrapState t = _traps[i];
                if (t.Room == r.Room && t.X == col && t.Y == row) return;
            }
            r.LastSafeX = col;
            r.LastSafeY = row;
        }

        private void TryJump(RaiderState r)
        {
            if (r.Grounded) r.Coyote = Rules.CoyoteTicks;

            if (r.JumpBuffer > 0 && (r.Grounded || r.Coyote > 0))
            {
                r.Vy = -Rules.JumpVelocity;
                r.Grounded = false;
                r.Coyote = 0;
                r.JumpBuffer = 0;
                JumpedThisTick = true;
                return;
            }

            if (!r.Grounded && r.Coyote > 0) r.Coyote--;
            if (r.JumpBuffer > 0) r.JumpBuffer--;
        }

        // ---- Hits ----

        private void ResolveHits(RaiderState r)
        {
            bool hit = false;

            if (OverlapsPit(r) || r.Y + Rules.RaiderHeight > Rules.RoomRows * Rules.TileSize)
            {
                int loss = (int)((long)r.MaxHealth * Rules.PitDamagePercent / 100);
                if (loss < 1) loss = 1;
                r.Health = r.Health > loss ? r.Health - loss : 0;
                r.Invulnerable = Rules.InvulnerableTicks;
                hit = true;
                PitFallThisTick = true;
                if (r.Health > 0)
                {
                    PlaceOnTile(r.LastSafeX, r.LastSafeY);
                    r.JumpBuffer = 0;
                }
            }
            else if (r.Invulnerable == 0)
            {
                for (int i = 0; i < _traps.Length; i++)
                {
                    TrapState t = _traps[i];
                    if (t.Room != r.Room || !t.HazardActive) continue;
                    if (!t.HazardBox.Overlaps(r.X, r.Y, Rules.RaiderWidth, Rules.RaiderHeight)) continue;
                    r.Health = r.Health > t.Damage ? r.Health - t.Damage : 0;
                    r.Invulnerable = Rules.InvulnerableTicks;
                    hit = true;
                    HitThisTick = true;
                    HitTrapIndex = i;
                    break;
                }
            }

            // Projectiles: an overlapping, non-deflected one is always destroyed, and hurts only when not invulnerable.
            int k = 0;
            while (k < _projectiles.Count)
            {
                ProjectileState p = _projectiles[k];
                if (p.Deflected || p.Room != r.Room || !OverlapsRaider(p, r))
                {
                    k++;
                    continue;
                }
                _projectiles.RemoveAt(k);
                if (r.Invulnerable > 0) continue;
                int damage = _traps[p.TrapIndex].Damage;
                r.Health = r.Health > damage ? r.Health - damage : 0;
                r.Invulnerable = Rules.InvulnerableTicks;
                hit = true;
                HitThisTick = true;
                HitTrapIndex = p.TrapIndex;
            }

            // A fresh hit protects for the next 45 ticks, so the countdown starts on the following tick.
            if (!hit && r.Invulnerable > 0) r.Invulnerable--;

            if (r.Health <= 0) End(Outcome.Failed, EndReason.Health);
        }

        // ---- Helpers ----

        private void End(Outcome outcome, EndReason reason)
        {
            Outcome = outcome;
            Reason = reason;
        }

        /// <summary>Stands the raider on tile (col, row): hitbox bottom on the floor, centered horizontally.</summary>
        private void PlaceOnTile(int col, int row)
        {
            int ts = Rules.TileSize;
            _raider.X = col * ts + (ts - Rules.RaiderWidth) / 2;
            _raider.Y = (row + 1) * ts - Rules.RaiderHeight;
            _raider.Vy = 0;
            _raider.Grounded = true;
            _raider.Coyote = Rules.CoyoteTicks;
        }

        private bool OverlapsPit(RaiderState r)
        {
            int ts = Rules.TileSize;
            int c0 = FloorDiv(r.X, ts);
            int c1 = FloorDiv(r.X + Rules.RaiderWidth - 1, ts);
            int r0 = FloorDiv(r.Y, ts);
            int r1 = FloorDiv(r.Y + Rules.RaiderHeight - 1, ts);
            for (int row = r0; row <= r1; row++)
            {
                for (int col = c0; col <= c1; col++)
                {
                    if (TileAt(r.Room, col, row) == '_') return true;
                }
            }
            return false;
        }

        private bool AnySolidInColumn(int room, int col, int y0, int y1)
        {
            int ts = Rules.TileSize;
            int r1 = FloorDiv(y1, ts);
            for (int row = FloorDiv(y0, ts); row <= r1; row++)
            {
                if (TileAt(room, col, row) == '#') return true;
            }
            return false;
        }

        private bool AnyTileInRow(int room, int row, int x0, int x1, char tile)
        {
            int ts = Rules.TileSize;
            int c1 = FloorDiv(x1, ts);
            for (int col = FloorDiv(x0, ts); col <= c1; col++)
            {
                if (TileAt(room, col, row) == tile) return true;
            }
            return false;
        }

        private static int FloorDiv(int a, int b)
        {
            int q = a / b;
            if ((a % b != 0) && ((a < 0) != (b < 0))) q--;
            return q;
        }

        // ---- Validation ----

        private static void Validate(Snapshot s, int maxHealth)
        {
            if (s == null) throw new ArgumentException("snapshot is missing");
            if (s.SimVersion != Rules.SimVersion)
                throw new ArgumentException("simVersion " + s.SimVersion + " is not supported (expected " + Rules.SimVersion + ")");
            if (maxHealth < 1 || maxHealth > Rules.MaxHealthLimit)
                throw new ArgumentException("maxHealth must be 1-" + Rules.MaxHealthLimit);
            if (s.Rooms == null || s.Rooms.Length == 0) throw new ArgumentException("snapshot has no rooms");

            for (int i = 0; i < s.Rooms.Length; i++)
            {
                RoomData room = s.Rooms[i];
                if (room == null || room.Rows == null) throw new ArgumentException("room " + i + " has no rows");
                if (room.Rows.Length != Rules.RoomRows)
                    throw new ArgumentException("room " + i + " has " + room.Rows.Length + " rows (expected " + Rules.RoomRows + ")");
                for (int y = 0; y < room.Rows.Length; y++)
                {
                    string row = room.Rows[y];
                    if (row == null || row.Length != Rules.RoomColumns)
                        throw new ArgumentException("room " + i + " row " + y + " must be " + Rules.RoomColumns + " characters");
                    for (int x = 0; x < row.Length; x++)
                    {
                        char c = row[x];
                        if (c != '#' && c != '.' && c != 'D' && c != '=' && c != '_')
                            throw new ArgumentException("room " + i + " row " + y + " has an unknown tile '" + c + "'");
                    }
                }
            }

            if (s.Start == null) throw new ArgumentException("snapshot has no start");
            if (s.Start.Facing != 1 && s.Start.Facing != -1) throw new ArgumentException("start facing must be 1 or -1");
            CheckFloorSpot(s, "start", s.Start.Room, s.Start.X, s.Start.Y);

            if (s.Exit == null) throw new ArgumentException("snapshot has no exit");
            CheckFloorSpot(s, "exit", s.Exit.Room, s.Exit.X, s.Exit.Y);
            if (s.Exit.Room == s.Start.Room && s.Exit.X == s.Start.X && s.Exit.Y == s.Start.Y)
                throw new ArgumentException("exit is on the start");

            if (s.Traps == null) return;
            for (int i = 0; i < s.Traps.Length; i++)
            {
                TrapData t = s.Traps[i];
                string name = "trap " + i;
                if (t == null) throw new ArgumentException(name + " is missing");
                if (!TrapTypes.IsKnown(t.Type)) throw new ArgumentException(name + " has an unknown type '" + t.Type + "'");
                if (t.Facing != 1 && t.Facing != -1) throw new ArgumentException(name + " facing must be 1 or -1");
                if (t.Offset < 0 || t.Offset > 120) throw new ArgumentException(name + " offset must be 0-120");
                if (t.Damage < 0) throw new ArgumentException(name + " damage must be 0 or more");
                if (TrapTypes.IsWallMounted(t.Type)) CheckWallSpot(s, name, t.Room, t.X, t.Y, t.Facing);
                else CheckFloorSpot(s, name, t.Room, t.X, t.Y);
                if (t.Room == s.Exit.Room && t.X == s.Exit.X && t.Y == s.Exit.Y)
                    throw new ArgumentException(name + " is on the exit");
                if (t.Room == s.Start.Room && t.X == s.Start.X && t.Y == s.Start.Y)
                    throw new ArgumentException(name + " is on the start");
                for (int j = 0; j < i; j++)
                {
                    TrapData o = s.Traps[j];
                    if (o != null && o.Room == t.Room && o.X == t.X && o.Y == t.Y)
                        throw new ArgumentException(name + " overlaps trap " + j);
                }
            }
        }

        // An empty tile with a solid '#' tile on the side opposite the facing: (x - facing, y).
        private static void CheckWallSpot(Snapshot s, string name, int room, int x, int y, int facing)
        {
            if (room < 0 || room >= s.Rooms.Length) throw new ArgumentException(name + " room " + room + " is out of range");
            if (x < 0 || x >= Rules.RoomColumns || y < 0 || y >= Rules.RoomRows)
                throw new ArgumentException(name + " (" + x + ", " + y + ") is out of bounds");
            string[] rows = s.Rooms[room].Rows;
            if (rows[y][x] != '.') throw new ArgumentException(name + " (" + x + ", " + y + ") is not an empty tile");
            int wx = x - facing;
            if (wx < 0 || wx >= Rules.RoomColumns || rows[y][wx] != '#')
                throw new ArgumentException(name + " (" + x + ", " + y + ") has no solid wall at (" + wx + ", " + y + ")");
        }

        // An empty tile with a solid or one-way tile directly below.
        private static void CheckFloorSpot(Snapshot s, string name, int room, int x, int y)
        {
            if (room < 0 || room >= s.Rooms.Length) throw new ArgumentException(name + " room " + room + " is out of range");
            if (x < 0 || x >= Rules.RoomColumns || y < 0 || y >= Rules.RoomRows - 1)
                throw new ArgumentException(name + " (" + x + ", " + y + ") is out of bounds");
            string[] rows = s.Rooms[room].Rows;
            if (rows[y][x] != '.') throw new ArgumentException(name + " (" + x + ", " + y + ") is not an empty tile");
            char below = rows[y + 1][x];
            if (below != '#' && below != '=') throw new ArgumentException(name + " (" + x + ", " + y + ") has no floor below");
        }
    }

    /// <summary>xorshift32 (13, 17, 5). A zero seed is replaced by a fixed nonzero constant.</summary>
    internal struct XorShift32
    {
        public const uint ZeroSeedReplacement = 2463534242u;
        private uint _x;

        public XorShift32(uint seed)
        {
            _x = seed == 0u ? ZeroSeedReplacement : seed;
        }

        public uint Next()
        {
            uint x = _x;
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            _x = x;
            return x;
        }
    }

    /// <summary>FNV-1a 32-bit over little-endian int32 values.</summary>
    internal struct Fnv1a32
    {
        private const uint OffsetBasis = 2166136261u;
        private const uint Prime = 16777619u;
        private uint _h;
        private bool _started;

        public uint Value { get { return _started ? _h : OffsetBasis; } }

        public void Add(int value)
        {
            if (!_started)
            {
                _h = OffsetBasis;
                _started = true;
            }
            uint v = unchecked((uint)value);
            for (int i = 0; i < 4; i++)
            {
                _h ^= (v >> (8 * i)) & 0xFFu;
                _h = unchecked(_h * Prime);
            }
        }
    }
}
