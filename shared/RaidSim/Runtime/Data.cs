// Snapshot data (what the server stores and sends) and small public value types.
// Public fields so Newtonsoft and System.Text.Json (case-insensitive, IncludeFields) map the camelCase JSON.
// See shared/README.md for the JSON shapes.

namespace RaidSim
{
    public sealed class RoomData
    {
        public string Key;
        public string[] Rows;
    }

    public sealed class StartData
    {
        public int Room, X, Y, Facing;
    }

    public sealed class ExitData
    {
        public int Room, X, Y;
    }

    public sealed class TrapData
    {
        public string Type;
        public int Room, X, Y, Facing, Offset, Damage;
    }

    public sealed class Snapshot
    {
        public int SimVersion;
        public RoomData[] Rooms;
        public StartData Start;
        public ExitData Exit;
        public TrapData[] Traps;
    }

    public struct InputEvent
    {
        public int Tick;
        public int Action;

        public InputEvent(int tick, int action)
        {
            Tick = tick;
            Action = action;
        }
    }

    public enum Outcome { Running, Cleared, Failed }

    public enum EndReason { None, Exit, Health, Time }

    /// <summary>Reward tier. Multiplier 0 / 25 / 50 / 100 percent.</summary>
    public enum Tier { Failed, Scraped, Clear, Full }

    /// <summary>Stunned (slice 6.2): a perfect parry froze the trap's cycle; it fires nothing.</summary>
    public enum TrapPhase { Idle, Telegraph, Active, Stunned }

    /// <summary>
    /// The raider's parry state (slice 6.2). Hashed as its int value: Ready 0, Stance 1, Recovery 2, Cooldown 3.
    /// </summary>
    public enum ParryState { Ready, Stance, Recovery, Cooldown }

    /// <summary>Axis-aligned box in room subunits (y points down). Overlap is strict: touching edges don't overlap.</summary>
    public struct Box
    {
        public int X, Y, W, H;

        public Box(int x, int y, int w, int h)
        {
            X = x;
            Y = y;
            W = w;
            H = h;
        }

        public bool Overlaps(int x, int y, int w, int h)
        {
            return X < x + w && x < X + W && Y < y + h && y < Y + H;
        }
    }
}
