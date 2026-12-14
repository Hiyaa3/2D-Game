// Runs a whole raid from recorded inputs. This is what the server uses (through sim-cli) to get the official result.

using System;
using System.Collections.Generic;

namespace RaidSim
{
    public sealed class ReplayResult
    {
        public Outcome Outcome;
        public EndReason Reason;
        public int RemainingHealth, MaxHealth, Pct;

        /// <summary>Number of ticks simulated (the exit on tick t gives t + 1; running out of time gives 5400).</summary>
        public int EndTick;

        public Tier Tier;

        /// <summary>
        /// State hash after each Step that started with the raid running and left Tick % 60 == 0 (ticks 59, 119, ...),
        /// including a step that ended the raid on such a tick. Nothing after the end.
        /// </summary>
        public uint[] Checksums;
    }

    public static class Replay
    {
        /// <summary>
        /// Runs to the end (exit, death or the 90 s limit), applying each input at step 1 of its tick.
        /// Throws ArgumentException on a bad snapshot or bad inputs (ticks must be &gt;= 0 and strictly increasing;
        /// actions 1 or 2). Inputs stamped after the end are ignored.
        /// </summary>
        public static ReplayResult Run(Snapshot snapshot, uint seed, int maxHealth, IReadOnlyList<InputEvent> inputs)
        {
            int inputCount = inputs == null ? 0 : inputs.Count;
            int lastTick = -1;
            for (int i = 0; i < inputCount; i++)
            {
                InputEvent e = inputs[i];
                if (e.Tick <= lastTick) throw new ArgumentException("input " + i + ": ticks must be 0 or more and strictly increasing");
                if (e.Action != Rules.ActionJump && e.Action != Rules.ActionParry)
                    throw new ArgumentException("input " + i + ": unknown action " + e.Action);
                lastTick = e.Tick;
            }

            var raid = new Raid(snapshot, seed, maxHealth);
            var checksums = new List<uint>(Rules.TimeLimitTicks / Rules.ChecksumInterval);
            int next = 0;

            while (raid.Outcome == Outcome.Running)
            {
                int tick = raid.Tick;
                int action = Rules.ActionNone;
                if (next < inputCount && inputs[next].Tick == tick)
                {
                    action = inputs[next].Action;
                    next++;
                }
                raid.Step(action);
                if ((tick + 1) % Rules.ChecksumInterval == 0) checksums.Add(raid.Hash());
            }

            RaiderState r = raid.Raider;
            int pct = (int)((long)r.Health * 100 / r.MaxHealth);
            return new ReplayResult
            {
                Outcome = raid.Outcome,
                Reason = raid.Reason,
                RemainingHealth = r.Health,
                MaxHealth = r.MaxHealth,
                Pct = pct,
                EndTick = raid.Tick,
                Tier = Rules.TierFor(pct, raid.Outcome),
                Checksums = checksums.ToArray(),
            };
        }
    }
}
