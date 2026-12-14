using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using IdleGame.Raids;
using Newtonsoft.Json.Linq;
using NUnit.Framework;
using RaidSim;
using UnityEngine;

namespace IdleGame.Tests
{
    // Conformance fixtures from shared/fixtures (PHASE6.md §6.2): the client's simulation must agree with sim-cli.
    public class RaidFixtureTests
    {
        static string FixtureDir => Path.GetFullPath(Path.Combine(Application.dataPath, "../../shared/fixtures"));

        static IEnumerable<string> Fixtures()
        {
            var dir = Path.GetFullPath(Path.Combine(Application.dataPath, "../../shared/fixtures"));
            return Directory.GetFiles(dir, "*.json").Select(Path.GetFileName).OrderBy(n => n, StringComparer.Ordinal);
        }

        sealed class Fixture
        {
            public Snapshot Snapshot;
            public uint Seed;
            public int MaxHealth;
            public List<InputEvent> Inputs;
            public JObject Expect;
        }

        static Fixture Load(string file)
        {
            var o = JObject.Parse(File.ReadAllText(Path.Combine(FixtureDir, file)));
            return new Fixture
            {
                Snapshot = o["snapshot"].ToObject<Snapshot>(),
                Seed = o["seed"].Value<uint>(),
                MaxHealth = o["maxHealth"].Value<int>(),
                Inputs = o["inputs"].Select(i => new InputEvent(i["tick"].Value<int>(), i["action"].Value<int>())).ToList(),
                Expect = (JObject)o["expect"],
            };
        }

        static void AssertExpected(JObject e, Outcome outcome, EndReason reason, int health, int endTick, Tier tier, IReadOnlyList<uint> checksums)
        {
            Assert.AreEqual(e["outcome"].Value<string>(), outcome.ToString().ToLowerInvariant(), "outcome");
            Assert.AreEqual(e["reason"].Value<string>(), reason.ToString().ToLowerInvariant(), "reason");
            Assert.AreEqual(e["remainingHealth"].Value<int>(), health, "remainingHealth");
            Assert.AreEqual(e["endTick"].Value<int>(), endTick, "endTick");
            Assert.AreEqual(e["tier"].Value<string>(), tier.ToString().ToLowerInvariant(), "tier");
            CollectionAssert.AreEqual(e["checksums"].Select(c => c.Value<uint>()).ToArray(), checksums.ToArray(), "checksums");
        }

        [Test]
        public void FixturesExist() => Assert.That(Fixtures().Count(), Is.GreaterThan(0), FixtureDir);

        [TestCaseSource(nameof(Fixtures))]
        public void ReplayMatchesFixture(string file)
        {
            var f = Load(file);
            var r = Replay.Run(f.Snapshot, f.Seed, f.MaxHealth, f.Inputs);
            AssertExpected(f.Expect, r.Outcome, r.Reason, r.RemainingHealth, r.EndTick, r.Tier, r.Checksums);
        }

        // One input per tick. An accepted parry on the same tick as a jump wins whichever came first;
        // otherwise the first press is kept (a later jump never replaces a parry, a repeat changes nothing).
        [Test]
        public void ParryWinsOverJumpOnTheSameTick()
        {
            var f = Load("10-fail-time.json");
            var rec = new RaidRecorder(f.Snapshot, f.Seed, f.MaxHealth);

            Assert.IsTrue(rec.Raid.ParryWouldBeAccepted);
            rec.Press(Rules.ActionJump);
            rec.Press(Rules.ActionParry);  // replaces the jump
            rec.Step();                    // tick 0: stance starts
            rec.Press(Rules.ActionJump);
            rec.Press(Rules.ActionJump);   // duplicate: ignored
            rec.Step();                    // tick 1
            while (!rec.Raid.ParryWouldBeAccepted) rec.Step();
            int t = rec.Raid.Tick;
            rec.Press(Rules.ActionParry);
            rec.Press(Rules.ActionJump);   // ignored: parry stays
            rec.Step();

            CollectionAssert.AreEqual(
                new[] { (0, 2), (1, 1), (t, 2) },
                rec.Inputs.Select(i => (i.Tick, i.Action)).ToArray());
            AssertReplays(f, rec);
        }

        // A parry the sim would ignore (here: in stance) is not recorded, so it can't replace a jump on that tick.
        [Test]
        public void RefusedParryKeepsTheJump()
        {
            var f = Load("10-fail-time.json");
            var rec = new RaidRecorder(f.Snapshot, f.Seed, f.MaxHealth);
            rec.Press(Rules.ActionParry);
            rec.Step();                    // tick 0: stance
            Assert.IsFalse(rec.Raid.ParryWouldBeAccepted);
            rec.Press(Rules.ActionJump);
            rec.Press(Rules.ActionParry);  // refused: the jump stays
            rec.Step();
            rec.Press(Rules.ActionParry);  // refused: nothing recorded on tick 2
            rec.Step();

            CollectionAssert.AreEqual(new[] { (0, 2), (1, 1) }, rec.Inputs.Select(i => (i.Tick, i.Action)).ToArray());
            AssertReplays(f, rec);
        }

        // Mashing parry every tick records only the presses the sim accepts, far below the MaxInputs cap.
        [Test]
        public void MashingParryRecordsOnlyAcceptedPresses()
        {
            var f = ClosedRange();
            var rec = new RaidRecorder(f.Snapshot, f.Seed, f.MaxHealth);
            var accepted = new List<int>();
            for (int i = 0; i < 1000 && rec.Running; i++)
            {
                bool ok = rec.Raid.ParryWouldBeAccepted;
                if (ok) accepted.Add(rec.Raid.Tick);
                rec.Press(Rules.ActionParry);
                rec.Press(Rules.ActionParry);
                rec.Step();
                if (ok) Assert.AreEqual(ParryState.Stance, rec.Raid.Raider.Parry, "accepted press starts a stance");
            }
            Assert.That(rec.Raid.Tick, Is.GreaterThanOrEqualTo(1000), "raid should still be running for the whole test");
            Assert.That(accepted.Count, Is.GreaterThan(1));
            Assert.That(accepted.Count, Is.LessThan(RaidRecorder.MaxInputs));
            CollectionAssert.AreEqual(accepted, rec.Inputs.Select(i => i.Tick).ToArray());
            Assert.That(rec.Inputs.All(i => i.Action == Rules.ActionParry));
            // Every recorded press really started a stance: a fresh replay of the same inputs matches checksums.
            AssertReplays(f, rec);
        }

        // Fixture 22's one-lane range with no traps and the exit on a ledge that can't be reached without jumping:
        // the raider runs back and forth until time runs out.
        static Fixture ClosedRange()
        {
            var f = Load("22-parry-perfect-deflect-stun.json");
            f.Snapshot.Traps = new TrapData[0];
            f.Snapshot.Rooms[0].Rows[3] = "############";
            f.Snapshot.Exit = new ExitData { Room = 0, X = 5, Y = 2 };
            return f;
        }

        // Finishes the raid and checks that what we'd send replays to the same checksums the recorder kept.
        static void AssertReplays(Fixture f, RaidRecorder rec)
        {
            while (rec.Running) rec.Step();
            CollectionAssert.AreEqual(Replay.Run(f.Snapshot, f.Seed, f.MaxHealth, rec.Inputs).Checksums, rec.Checksums.ToArray());
        }

        // Drives RaidRecorder the way RaidController does: uneven frames of 1-4 ticks, presses stamped for the
        // next tick to simulate, a duplicate press on the same tick (dropped), then the end-of-raid result.
        [TestCaseSource(nameof(Fixtures))]
        public void FrameLoopMatchesFixture(string file)
        {
            var f = Load(file);
            var rec = new RaidRecorder(f.Snapshot, f.Seed, f.MaxHealth);
            int[] pattern = { 1, 2, 1, 3, 4, 1 };
            int frame = 0, next = 0;
            var refused = new HashSet<int>(); // fixture parry presses the sim ignores: the recorder doesn't send them

            while (rec.Running)
            {
                if (next < f.Inputs.Count && f.Inputs[next].Tick == rec.Raid.Tick)
                {
                    if (f.Inputs[next].Action == Rules.ActionParry && !rec.Raid.ParryWouldBeAccepted) refused.Add(rec.Raid.Tick);
                    rec.Press(f.Inputs[next].Action);
                    rec.Press(f.Inputs[next].Action); // same frame, same tick: ignored
                    next++;
                }
                int steps = pattern[frame++ % pattern.Length];
                if (next < f.Inputs.Count) steps = Math.Min(steps, Math.Max(1, f.Inputs[next].Tick - rec.Raid.Tick));
                for (int i = 0; i < steps; i++) rec.Step();
            }
            rec.Step(); // a step after the end changes nothing
            rec.Press(Rules.ActionJump);

            var raid = rec.Raid;
            int pct = raid.Raider.Health * 100 / raid.Raider.MaxHealth;
            AssertExpected(f.Expect, raid.Outcome, raid.Reason, raid.Raider.Health, raid.Tick, Rules.TierFor(pct, raid.Outcome), rec.Checksums);

            // Every input before the end was recorded on its tick; Replay agrees with what we'd send.
            var sent = f.Inputs.Where(i => i.Tick < raid.Tick && !refused.Contains(i.Tick)).ToList();
            CollectionAssert.AreEqual(sent.Select(i => (i.Tick, i.Action)).ToArray(), rec.Inputs.Select(i => (i.Tick, i.Action)).ToArray(), "inputs");
            CollectionAssert.AreEqual(Replay.Run(f.Snapshot, f.Seed, f.MaxHealth, rec.Inputs).Checksums, rec.Checksums.ToArray());
        }
    }
}
