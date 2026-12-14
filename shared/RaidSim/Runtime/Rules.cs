// Constants and reward rules (PHASE6.md sections 3.2 and 3.3). Integers only.

namespace RaidSim
{
    public static class Rules
    {
        public const int SimVersion = 3;

        // Time
        public const int TicksPerSecond = 60;
        public const int TimeLimitTicks = 90 * TicksPerSecond; // 5400
        public const int ChecksumInterval = 60;

        // Space: 1 tile = 256 subunits, rooms are 12 x 20 tiles, y points down.
        public const int TileSize = 256;
        public const int RoomColumns = 12;
        public const int RoomRows = 20;

        // Physics (subunits per tick)
        public const int RunSpeed = 24;
        public const int Gravity = 6;
        public const int JumpVelocity = 72;
        public const int MaxFallSpeed = 96;
        public const int RaiderWidth = 154;
        public const int RaiderHeight = 230;

        // Input forgiveness
        public const int JumpBufferTicks = 4; // a press stays live on its own tick plus 4 more
        public const int CoyoteTicks = 4;     // jumps still allowed for 4 airborne ticks after leaving a ledge

        // Health
        public const int MaxHealthLimit = 10000000; // the server clamps hero health to this
        public const int InvulnerableTicks = 45;
        public const int PitDamagePercent = 25;

        // Actions
        public const int ActionNone = 0;
        public const int ActionJump = 1;
        public const int ActionParry = 2;

        // Parry (slice 6.2, PHASE6.md section 3.1)
        public const int ParryStanceTicks = 8;
        public const int PerfectParryTicks = 4;     // perfect when the stance has this many ticks left or fewer
        public const int ParryRecoveryTicks = 20;   // after a mistimed parry: no jump, no parry (the raider still runs)
        public const int MistimedCooldownTicks = 40; // counted from the stance's end
        public const int ParryCooldownTicks = 10;   // after a normal parry
        public const int HitStopTicks = 4;          // after a perfect parry
        public const int StunTicks = 120;           // the deflected projectile's trap

        // Projectiles (slice 6.2)
        public const int ProjectileWidth = 64;
        public const int ProjectileHeight = 24;
        public const int ProjectileSpeed = 48;
        public const int ProjectileLifetime = 300;  // safety net: unreachable in a 12-column room
        public const int MaxProjectiles = 32;

        /// <summary>Tier for a finished raid. pct = remainingHealth * 100 / maxHealth (truncated).</summary>
        public static Tier TierFor(int pct, Outcome outcome)
        {
            if (outcome != Outcome.Cleared) return Tier.Failed;
            if (pct >= 66) return Tier.Full;
            if (pct >= 33) return Tier.Clear;
            // A cleared raid always has health above 0, so 0-32 % is Scraped.
            return Tier.Scraped;
        }

        public static int RewardPercent(Tier tier)
        {
            switch (tier)
            {
                case Tier.Full: return 100;
                case Tier.Clear: return 50;
                case Tier.Scraped: return 25;
                default: return 0;
            }
        }
    }
}
