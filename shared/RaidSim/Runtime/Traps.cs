// Trap definitions and per-trap state (PHASE6.md section 4.1).
// Slice 6.1: three floor contact traps. Slice 6.2: two wall-mounted projectile traps.
//
// Each trap has a cycle position in [0, cycle). It starts at (offset + jitter) mod cycle and advances by 1 on every
// trap update (step 4) after the first, except while the trap is stunned or the raid is in hit-stop (step 4 is skipped).
// Without stuns or hit-stop this equals (tick + offset + jitter) mod cycle.
//   rebarSpikes  always Active. Hazard: bottom half of its tile, 32 sub in from each side.
//   oreStamper   cycle 138: Idle 0-71, Telegraph 72-89 (rattle), Active 90-137 (piston up). Hazard: its tile.
//   steamVent    cycle 150: Idle 0-71, Telegraph 72-101 (hiss), Active 102-149 (column). Hazard: its tile and the one above.
//   rivetGun     cycle 60:  Idle 0-40, Telegraph 41-58 (muzzle flash), Active 59 (fires 1 rivet at 59).
//   tripleNailer cycle 180: Idle 0-136, Telegraph 137-154, Active 155-179 (fires a nail at 155, 167 and 179).
// Projectile traps have no contact hazard (HazardActive is always false); they spawn projectiles (Raid.Projectiles).
// A stun (perfect parry on tick T) makes the trap read Stunned with StunTicks 120..1 on ticks T..T+119 (counted in trap
// updates, so hit-stop ticks don't count); it keeps its cycle position and fires nothing. On the update that ends the
// stun, a position in Telegraph or Active is reset to 0 (the rest of the burst is dropped, so the next shot gets a full
// idle and telegraph); a position in Idle just advances by 1.

using System;

namespace RaidSim
{
    public static class TrapTypes
    {
        public const string RebarSpikes = "rebarSpikes";
        public const string OreStamper = "oreStamper";
        public const string SteamVent = "steamVent";
        public const string RivetGun = "rivetGun";
        public const string TripleNailer = "tripleNailer";

        public static bool IsKnown(string type)
        {
            return type == RebarSpikes || type == OreStamper || type == SteamVent || type == RivetGun || type == TripleNailer;
        }

        /// <summary>Wall-mounted traps sit in an empty tile with a solid '#' at (x - facing, y) and fire along facing.</summary>
        public static bool IsWallMounted(string type)
        {
            return type == RivetGun || type == TripleNailer;
        }
    }

    public sealed class TrapState
    {
        public string Type { get; }
        public int Room { get; }
        public int X { get; }
        public int Y { get; }
        public int Facing { get; }
        public int Offset { get; }
        public int Damage { get; }

        /// <summary>Per-raid timing jitter in [-4, 4] ticks, drawn from the seed.</summary>
        public int Jitter { get; }

        /// <summary>Cycle length in ticks (1 for always-on traps).</summary>
        public int Cycle { get; }

        /// <summary>Position in the cycle for the most recently simulated tick.</summary>
        public int CyclePos { get; private set; }

        public TrapPhase Phase { get; private set; }

        /// <summary>Ticks until the phase changes; -1 if it never changes. While stunned: the stun ticks left.</summary>
        public int TicksToNextPhase { get; private set; }

        /// <summary>
        /// The area that hurts while Active (always the same box). For projectile traps this is just the trap's tile
        /// and never hurts (HazardActive is false); their projectiles do the damage.
        /// </summary>
        public Box HazardBox { get; }

        public bool HazardActive { get { return !IsProjectileTrap && Phase == TrapPhase.Active; } }

        /// <summary>True for wall-mounted projectile traps (rivetGun, tripleNailer).</summary>
        public bool IsProjectileTrap { get; }

        /// <summary>Stun ticks left (from a perfect parry); 0 when not stunned.</summary>
        public int StunTicks { get; private set; }

        // Phase boundaries inside the cycle: [0, idleEnd) Idle, [idleEnd, telegraphEnd) Telegraph, [telegraphEnd, Cycle) Active.
        private readonly bool _alwaysActive;
        private readonly int _idleEnd;
        private readonly int _telegraphEnd;

        // Projectile traps fire _shots times, _shotGap ticks apart, starting at _telegraphEnd.
        private readonly int _shots;
        private readonly int _shotGap;

        // False until the first update (tick 0 uses the start position).
        private bool _started;

        internal TrapState(TrapData data, int jitter)
        {
            Type = data.Type;
            Room = data.Room;
            X = data.X;
            Y = data.Y;
            Facing = data.Facing;
            Offset = data.Offset;
            Damage = data.Damage;
            Jitter = jitter;

            int t = Rules.TileSize;
            int left = data.X * t;
            int top = data.Y * t;

            switch (data.Type)
            {
                case TrapTypes.RebarSpikes:
                    _alwaysActive = true;
                    Cycle = 1;
                    HazardBox = new Box(left + 32, top + t / 2, t - 64, t / 2);
                    break;
                case TrapTypes.OreStamper:
                    Cycle = 138;
                    _idleEnd = 72;
                    _telegraphEnd = 90;
                    HazardBox = new Box(left, top, t, t);
                    break;
                case TrapTypes.SteamVent:
                    Cycle = 150;
                    _idleEnd = 72;
                    _telegraphEnd = 102;
                    HazardBox = new Box(left, top - t, t, 2 * t);
                    break;
                case TrapTypes.RivetGun:
                    IsProjectileTrap = true;
                    Cycle = 60;
                    _idleEnd = 41;
                    _telegraphEnd = 59;
                    _shots = 1;
                    _shotGap = 1;
                    HazardBox = new Box(left, top, t, t);
                    break;
                case TrapTypes.TripleNailer:
                    IsProjectileTrap = true;
                    Cycle = 180;
                    _idleEnd = 137;
                    _telegraphEnd = 155;
                    _shots = 3;
                    _shotGap = 12;
                    HazardBox = new Box(left, top, t, t);
                    break;
                default:
                    throw new ArgumentException("unknown trap type '" + data.Type + "'");
            }

            int pos = (Offset + Jitter) % Cycle;
            if (pos < 0) pos += Cycle;
            SetPos(pos);
        }

        /// <summary>The phase a non-stunned trap has at a cycle position (for previews; mirrors the table above).</summary>
        public TrapPhase PhaseAt(int cyclePos)
        {
            if (_alwaysActive) return TrapPhase.Active;
            if (cyclePos < _idleEnd) return TrapPhase.Idle;
            if (cyclePos < _telegraphEnd) return TrapPhase.Telegraph;
            return TrapPhase.Active;
        }

        /// <summary>True if a projectile trap fires on this tick (its cycle position is a shot and it isn't stunned).</summary>
        internal bool FiresNow
        {
            get
            {
                if (!IsProjectileTrap || StunTicks > 0 || Phase == TrapPhase.Stunned) return false;
                int k = CyclePos - _telegraphEnd;
                return k >= 0 && k % _shotGap == 0 && k / _shotGap < _shots;
            }
        }

        /// <summary>Step 4: advance the cycle by one tick, or count down a stun (the cycle position stays).</summary>
        internal void Update()
        {
            if (!_started)
            {
                // Tick 0 uses the start position (a stun can't happen before the first update).
                _started = true;
                SetPos(CyclePos);
                return;
            }
            if (StunTicks > 0)
            {
                StunTicks--;
                if (StunTicks > 0)
                {
                    Phase = TrapPhase.Stunned;
                    TicksToNextPhase = StunTicks;
                    return;
                }
                // The stun ends on this update.
                if (PhaseAt(CyclePos) != TrapPhase.Idle)
                {
                    SetPos(0);
                    return;
                }
            }
            SetPos(CyclePos + 1 < Cycle ? CyclePos + 1 : 0);
        }

        /// <summary>A perfect parry stuns this trap for Rules.StunTicks (restarts a running stun).</summary>
        internal void Stun()
        {
            StunTicks = Rules.StunTicks;
            Phase = TrapPhase.Stunned;
            TicksToNextPhase = StunTicks;
        }

        private void SetPos(int pos)
        {
            CyclePos = pos;

            if (_alwaysActive)
            {
                Phase = TrapPhase.Active;
                TicksToNextPhase = -1;
            }
            else if (pos < _idleEnd)
            {
                Phase = TrapPhase.Idle;
                TicksToNextPhase = _idleEnd - pos;
            }
            else if (pos < _telegraphEnd)
            {
                Phase = TrapPhase.Telegraph;
                TicksToNextPhase = _telegraphEnd - pos;
            }
            else
            {
                Phase = TrapPhase.Active;
                TicksToNextPhase = Cycle - pos;
            }
        }
    }

    /// <summary>A live projectile (rivet or nail). Box = (X, Y, 64, 32) in room subunits.</summary>
    public sealed class ProjectileState
    {
        public int Room { get; internal set; }

        /// <summary>Top-left of the box.</summary>
        public int X { get; internal set; }
        public int Y { get; internal set; }

        /// <summary>Horizontal speed in sub/tick (±48); flips when deflected.</summary>
        public int Vx { get; internal set; }

        /// <summary>Index (placement order) of the trap that fired it.</summary>
        public int TrapIndex { get; internal set; }

        /// <summary>Deflected by a perfect parry: it never hurts the raider again.</summary>
        public bool Deflected { get; internal set; }

        /// <summary>Ticks it has moved (removed at Rules.ProjectileLifetime).</summary>
        public int Age { get; internal set; }

        public Box Box { get { return new Box(X, Y, Rules.ProjectileWidth, Rules.ProjectileHeight); } }
    }
}
