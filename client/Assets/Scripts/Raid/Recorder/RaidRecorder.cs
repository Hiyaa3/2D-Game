using System.Collections.Generic;
using RaidSim;

namespace IdleGame.Raids
{
    // Steps a Raid and records what the server needs to replay it (shared/README.md "Inputs and checksums").
    // No Unity references, so the EditMode tests exercise exactly the logic RaidController runs.
    public sealed class RaidRecorder
    {
        /// The server rejects finishes with more inputs than this (server/src/config/raids.ts maxInputs).
        public const int MaxInputs = 1024; // matches the server's RAIDS.maxInputs

        public readonly Raid Raid;
        readonly List<InputEvent> inputs = new List<InputEvent>(64);
        readonly List<uint> checksums = new List<uint>(Rules.TimeLimitTicks / Rules.ChecksumInterval);
        int pendingTick = -1;
        int pendingAction;

        public RaidRecorder(Snapshot snapshot, uint seed, int maxHealth)
        {
            Raid = new Raid(snapshot, seed, maxHealth);
        }

        public IReadOnlyList<InputEvent> Inputs => inputs;
        public IReadOnlyList<uint> Checksums => checksums;
        public bool Running => Raid.Outcome == Outcome.Running;

        /// A press during a frame is stamped for the next tick to simulate. At most one per tick: the first wins,
        /// except that a parry replaces a jump on the same tick (shared/README.md "Slice 6.2": the stance takes priority).
        /// A parry the sim would ignore on that tick (stance, recovery, cooldown, hit-stop) isn't recorded at all:
        /// it neither replaces a jump nor uses one of the MaxInputs slots.
        public void Press(int action)
        {
            if (!Running) return;
            if (action == Rules.ActionParry && !Raid.ParryWouldBeAccepted) return;
            if (pendingTick == Raid.Tick)
            {
                if (action == Rules.ActionParry && pendingAction == Rules.ActionJump) pendingAction = Rules.ActionParry;
                return;
            }
            if (inputs.Count >= MaxInputs) return;
            pendingTick = Raid.Tick;
            pendingAction = action;
        }

        /// Simulates one tick; appends a checksum after every 60th. No-op once the raid has ended.
        public void Step()
        {
            if (!Running) return;
            int action = Rules.ActionNone;
            if (pendingTick == Raid.Tick)
            {
                action = pendingAction;
                inputs.Add(new InputEvent(Raid.Tick, action));
            }
            pendingTick = -1;
            Raid.Step(action);
            if (Raid.Tick % Rules.ChecksumInterval == 0) checksums.Add(Raid.Hash());
        }
    }
}
